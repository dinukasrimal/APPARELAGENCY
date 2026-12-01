-- Minimum stock per agency, and the "what to order" report.
--
-- The level is set per product AND size, because that is how stock actually
-- runs out: XL can be empty while L is full. It is deliberately NOT stored on
-- inventory_items — that table is still being written to but its totals are
-- far from reality (one agency reads -87,144 there against +24,035 of real
-- movements), so it cannot be the basis for telling anyone what to buy.

CREATE TABLE IF NOT EXISTS public.agency_min_stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  size text NOT NULL DEFAULT '',
  minimum_stock integer NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  UNIQUE (agency_id, product_id, size)
);

CREATE INDEX IF NOT EXISTS idx_agency_min_stock_agency ON public.agency_min_stock (agency_id)
  WHERE minimum_stock > 0;

ALTER TABLE public.agency_min_stock ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "superuser manages minimum stock" ON public.agency_min_stock;
CREATE POLICY "superuser manages minimum stock"
  ON public.agency_min_stock FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role)
  WITH CHECK (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

DROP POLICY IF EXISTS "agency reads own minimum stock" ON public.agency_min_stock;
CREATE POLICY "agency reads own minimum stock"
  ON public.agency_min_stock FOR SELECT TO authenticated
  USING (
    agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
    OR public.is_area_manager_for(agency_id)
  );

-- When each agency's report goes out, and where.
CREATE TABLE IF NOT EXISTS public.agency_report_settings (
  agency_id uuid PRIMARY KEY REFERENCES public.agencies(id) ON DELETE CASCADE,
  whatsapp_group_id text,
  enabled boolean NOT NULL DEFAULT false,
  frequency text NOT NULL DEFAULT 'weekly'
    CHECK (frequency IN ('daily', 'weekly', 'fortnightly', 'monthly')),
  day_of_week smallint NOT NULL DEFAULT 1 CHECK (day_of_week BETWEEN 0 AND 6),
  day_of_month smallint NOT NULL DEFAULT 1 CHECK (day_of_month BETWEEN 1 AND 28),
  send_hour smallint NOT NULL DEFAULT 6 CHECK (send_hour BETWEEN 0 AND 23),
  last_sent_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE public.agency_report_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "superuser manages report settings" ON public.agency_report_settings;
CREATE POLICY "superuser manages report settings"
  ON public.agency_report_settings FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role)
  WITH CHECK (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

DROP POLICY IF EXISTS "agency reads own report settings" ON public.agency_report_settings;
CREATE POLICY "agency reads own report settings"
  ON public.agency_report_settings FOR SELECT TO authenticated
  USING (
    agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
    OR public.is_area_manager_for(agency_id)
  );

CREATE TABLE IF NOT EXISTS public.reorder_report_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid REFERENCES public.agencies(id) ON DELETE CASCADE,
  sent_at timestamptz NOT NULL DEFAULT now(),
  line_count integer NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  detail text,
  triggered_by text NOT NULL DEFAULT 'schedule' CHECK (triggered_by IN ('schedule', 'manual'))
);

CREATE INDEX IF NOT EXISTS idx_reorder_log_agency ON public.reorder_report_log (agency_id, sent_at DESC);

ALTER TABLE public.reorder_report_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "superuser reads reorder log" ON public.reorder_report_log;
CREATE POLICY "superuser reads reorder log"
  ON public.reorder_report_log FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

-- Whether an agency is due a report right now, in Sri Lanka time. Kept in SQL
-- so the schedule is decided in one place and the sender just obeys it.
CREATE OR REPLACE FUNCTION public.reorder_report_due(
  setting public.agency_report_settings,
  now_utc timestamptz DEFAULT now()
) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  local_date date := (now_utc AT TIME ZONE 'Asia/Colombo')::date;
  local_hour int := EXTRACT(HOUR FROM (now_utc AT TIME ZONE 'Asia/Colombo'));
  last_local_date date;
  matches_day boolean;
BEGIN
  IF NOT setting.enabled OR setting.whatsapp_group_id IS NULL OR setting.whatsapp_group_id = '' THEN
    RETURN false;
  END IF;

  IF local_hour < setting.send_hour THEN RETURN false; END IF;

  last_local_date := (setting.last_sent_at AT TIME ZONE 'Asia/Colombo')::date;
  -- Never twice in one day, whatever the frequency.
  IF last_local_date IS NOT NULL AND last_local_date >= local_date THEN RETURN false; END IF;

  matches_day := CASE setting.frequency
    WHEN 'daily'       THEN true
    WHEN 'weekly'      THEN EXTRACT(DOW FROM local_date) = setting.day_of_week
    WHEN 'fortnightly' THEN EXTRACT(DOW FROM local_date) = setting.day_of_week
                            AND (last_local_date IS NULL OR local_date - last_local_date >= 14)
    WHEN 'monthly'     THEN EXTRACT(DAY FROM local_date) = setting.day_of_month
    ELSE false
  END;

  RETURN matches_day;
END;
$$;

-- One row per stock line for an agency, already summed, so the sender fetches
-- hundreds of rows instead of tens of thousands.
CREATE OR REPLACE FUNCTION public.agency_stock_by_line(target_agency uuid)
RETURNS TABLE (product_name text, size text, quantity numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.product_name,
         COALESCE(e.size, '') AS size,
         SUM(e.quantity)::numeric AS quantity
  FROM public.external_inventory_management e
  WHERE e.agency_id = target_agency
    AND NOT EXISTS (
      SELECT 1 FROM public.inventory_ignored_products i
      WHERE i.product_name = e.product_name
    )
  GROUP BY e.product_name, COALESCE(e.size, '');
$$;

GRANT EXECUTE ON FUNCTION public.agency_stock_by_line(uuid) TO authenticated, service_role;

-- One hourly job; each agency's own setting decides whether it is due, so a
-- single schedule covers every frequency and send time.
SELECT cron.schedule(
  'reorder-reports-hourly',
  '0 * * * *',
  $cron$
    select net.http_post(
      url:='https://ejpwmgluazqcczrpwjlo.supabase.co/functions/v1/send-reorder-reports',
      headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer <ANON_KEY>'),
      body:='{}'::jsonb,
      timeout_milliseconds:=60000
    );
  $cron$
);
