-- Targets set in this app instead of the external one.
--
-- The shape deliberately mirrors the external project's sales_targets: a year,
-- the months it covers, and a quantity and value per product category, so a
-- target set here and one that came from the old app can be listed together.
--
-- "Category" means products.sub_category (VEST, BOXER, SOLACE ...), because
-- that is the level the external targets and the Odoo invoice lines both use.

CREATE TABLE IF NOT EXISTS public.agency_sales_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  year integer NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  months smallint[] NOT NULL CHECK (
    array_length(months, 1) BETWEEN 1 AND 12
    AND months <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]
  ),
  base_year integer,
  notes text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One target per agency per period. The app sorts the months before saving, so
-- {4,5,6} and {6,5,4} cannot both exist.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_target_period
  ON public.agency_sales_targets (agency_id, year, months);

CREATE TABLE IF NOT EXISTS public.agency_sales_target_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_id uuid NOT NULL REFERENCES public.agency_sales_targets(id) ON DELETE CASCADE,
  product_category text NOT NULL,
  quantity numeric NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  value numeric NOT NULL DEFAULT 0 CHECK (value >= 0),
  -- The average price used when the target was set. Kept so a later price
  -- change cannot silently rewrite what was agreed.
  avg_unit_price numeric,
  UNIQUE (target_id, product_category)
);

CREATE INDEX IF NOT EXISTS idx_agency_target_lines_target
  ON public.agency_sales_target_lines (target_id);

ALTER TABLE public.agency_sales_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_sales_target_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "read targets for your agencies" ON public.agency_sales_targets;
CREATE POLICY "read targets for your agencies"
  ON public.agency_sales_targets FOR SELECT TO authenticated
  USING (public.can_write_agency(agency_id));

DROP POLICY IF EXISTS "read target lines for your agencies" ON public.agency_sales_target_lines;
CREATE POLICY "read target lines for your agencies"
  ON public.agency_sales_target_lines FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.agency_sales_targets t
    WHERE t.id = target_id AND public.can_write_agency(t.agency_id)
  ));

-- Writing needs the targets.set permission AND the right to write that agency.
-- Both, so granting the permission to a role does not let someone set targets
-- for another agency.
DROP POLICY IF EXISTS "set targets with permission" ON public.agency_sales_targets;
CREATE POLICY "set targets with permission"
  ON public.agency_sales_targets FOR ALL TO authenticated
  USING (public.has_permission('targets.set') AND public.can_write_agency(agency_id))
  WITH CHECK (public.has_permission('targets.set') AND public.can_write_agency(agency_id));

DROP POLICY IF EXISTS "set target lines with permission" ON public.agency_sales_target_lines;
CREATE POLICY "set target lines with permission"
  ON public.agency_sales_target_lines FOR ALL TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.agency_sales_targets t
    WHERE t.id = target_id
      AND public.has_permission('targets.set') AND public.can_write_agency(t.agency_id)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.agency_sales_targets t
    WHERE t.id = target_id
      AND public.has_permission('targets.set') AND public.can_write_agency(t.agency_id)
  ));

-- Off for everyone but head office until switched on in
-- User Management -> What each user type can do.
INSERT INTO public.role_permissions (role, permission, allowed)
VALUES ('agent', 'targets.set', false),
       ('agency', 'targets.set', false),
       ('area_manager', 'targets.set', false)
ON CONFLICT (role, permission) DO NOTHING;
