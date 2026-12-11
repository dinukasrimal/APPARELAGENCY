-- Expense claims set against the work actually done, one row per person per day.
--
-- Built for a specific suspicion: a rep takes a private trip, claims the food
-- and the fuel, and does no company selling. That shows up as money claimed on
-- a day with nothing in the activity log, so the report puts the claims and the
-- day's work side by side and lets the reader judge. It does not accuse anyone;
-- it makes the pattern visible.
--
-- A row appears whenever there is either a claim or some activity, so a day
-- with claims and no work cannot be hidden by being absent from the result.
--
-- Everything is bucketed by the Sri Lanka calendar day, because that is the day
-- the rep worked and claimed for.
--
-- The heavy query reads every agency's data and so must run as SECURITY
-- DEFINER. It is therefore internal, and reachable only through the wrapper at
-- the foot of this file, which applies the caller's own rights.
CREATE OR REPLACE FUNCTION public.expense_activity_report_internal(
  from_date date,
  to_date date,
  target_agency uuid DEFAULT NULL
) RETURNS TABLE (
  user_id uuid,
  user_name text,
  agency_id uuid,
  agency_name text,
  day date,
  food_amount numeric,
  other_expense_amount numeric,
  expense_count bigint,
  fuel_amount numeric,
  fuel_litres numeric,
  fuel_fills bigint,
  distance_km numeric,
  odometer_readings bigint,
  odometer_goes_backwards boolean,
  clocked_in boolean,
  hours_worked numeric,
  invoice_count bigint,
  invoice_value numeric,
  sales_order_count bigint,
  sales_order_value numeric,
  collection_count bigint,
  collection_value numeric,
  visit_count bigint,
  customer_count bigint,
  activity_count bigint,
  rack_photo_count bigint,
  is_no_pay_day boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  WITH
  bounds AS (SELECT from_date AS lo, to_date AS hi),

  expenses AS (
    SELECT e.user_id, e.agency_id,
           (e.occurred_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           SUM(CASE WHEN upper(e.category) = 'FOOD' THEN e.amount ELSE 0 END) AS food_amount,
           SUM(CASE WHEN upper(e.category) <> 'FOOD' THEN e.amount ELSE 0 END) AS other_amount,
           COUNT(*) AS expense_count
      FROM public.agency_expenses e, bounds b
     WHERE (e.occurred_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR e.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  fuel AS (
    SELECT f.user_id, f.agency_id,
           (f.occurred_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           SUM(COALESCE(f.amount, 0)) AS fuel_amount,
           SUM(COALESCE(f.litres, 0)) AS fuel_litres,
           COUNT(*) AS fuel_fills
      FROM public.fuel_recharges f, bounds b
     WHERE (f.occurred_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR f.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  -- Distance from the day's clock-in and clock-out readings. A day with one
  -- reading yields no distance rather than a zero, because zero would read as
  -- "did not travel" when the truth is "we do not know".
  odo AS (
    SELECT o.user_id, o.agency_id,
           (o.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) AS readings,
           MAX(o.odometer_km) AS high,
           MIN(o.odometer_km) AS low
      FROM public.time_tracking_odometer_entries o, bounds b
     WHERE (o.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR o.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  -- An odometer that falls over time is either a typo or a reading bent to hide
  -- distance. Either way the day's distance cannot be trusted, so it is marked
  -- rather than quietly used. Judged against every earlier reading for that
  -- person, not only the ones inside the report window.
  odo_flags AS (
    SELECT ranked.user_id,
           (ranked.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           bool_or(ranked.odometer_km < ranked.running_high) AS goes_backwards
      FROM (
        SELECT o.user_id, o.created_at, o.odometer_km,
               MAX(o.odometer_km) OVER (
                 PARTITION BY o.user_id ORDER BY o.created_at
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
               ) AS running_high
          FROM public.time_tracking_odometer_entries o
      ) ranked, bounds b
     WHERE (ranked.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
     GROUP BY 1, 2
  ),

  worked AS (
    SELECT t.user_id, t.agency_id, t.date AS day,
           COUNT(*) FILTER (WHERE t.clock_in_time IS NOT NULL) > 0 AS clocked_in,
           ROUND(
             EXTRACT(EPOCH FROM SUM(COALESCE(t.total_hours, interval '0')))::numeric / 3600,
             2
           ) AS hours
      FROM public.time_tracking t, bounds b
     WHERE t.date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR t.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  inv AS (
    SELECT i.created_by AS user_id, i.agency_id,
           (i.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) AS cnt, SUM(COALESCE(i.total, 0)) AS value
      FROM public.invoices i, bounds b
     WHERE (i.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND i.cancelled_at IS NULL
       AND (target_agency IS NULL OR i.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  so AS (
    SELECT s.created_by AS user_id, s.agency_id,
           (s.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) AS cnt, SUM(COALESCE(s.total, 0)) AS value
      FROM public.sales_orders s, bounds b
     WHERE (s.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND s.cancelled_at IS NULL
       AND (target_agency IS NULL OR s.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  coll AS (
    SELECT c.created_by AS user_id, c.agency_id,
           (c.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) AS cnt, SUM(COALESCE(c.total_amount, 0)) AS value
      FROM public.collections c, bounds b
     WHERE (c.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR c.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  npv AS (
    SELECT v.user_id, v.agency_id,
           (v.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) AS cnt
      FROM public.non_productive_visits v, bounds b
     WHERE (v.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR v.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  cust AS (
    SELECT c.created_by AS user_id, c.agency_id,
           (c.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) AS cnt
      FROM public.customers c, bounds b
     WHERE (c.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR c.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  racks AS (
    SELECT s.user_id, s.agency_id,
           (s.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
           COUNT(*) FILTER (WHERE s.rack_photo IS NOT NULL) AS cnt
      FROM public.shop_presence_checks s, bounds b
     WHERE (s.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
       AND (target_agency IS NULL OR s.agency_id = target_agency)
     GROUP BY 1, 2, 3
  ),

  -- Every person-day that either claimed money or did something.
  keys AS (
    SELECT user_id, agency_id, day FROM expenses
    UNION SELECT user_id, agency_id, day FROM fuel
    UNION SELECT user_id, agency_id, day FROM odo
    UNION SELECT user_id, agency_id, day FROM worked
    UNION SELECT user_id, agency_id, day FROM inv
    UNION SELECT user_id, agency_id, day FROM so
    UNION SELECT user_id, agency_id, day FROM coll
    UNION SELECT user_id, agency_id, day FROM npv
    UNION SELECT user_id, agency_id, day FROM cust
    UNION SELECT user_id, agency_id, day FROM racks
  )

  SELECT k.user_id,
         COALESCE(p.name, '(unknown user)')::text,
         k.agency_id,
         COALESCE(a.name, '(no agency)')::text,
         k.day,
         COALESCE(e.food_amount, 0),
         COALESCE(e.other_amount, 0),
         COALESCE(e.expense_count, 0),
         COALESCE(f.fuel_amount, 0),
         COALESCE(f.fuel_litres, 0),
         COALESCE(f.fuel_fills, 0),
         CASE WHEN o.readings >= 2 AND o.high >= o.low THEN o.high - o.low END,
         COALESCE(o.readings, 0),
         COALESCE(ob.goes_backwards, false),
         COALESCE(w.clocked_in, false),
         COALESCE(w.hours, 0),
         COALESCE(i.cnt, 0), COALESCE(i.value, 0),
         COALESCE(s.cnt, 0), COALESCE(s.value, 0),
         COALESCE(c.cnt, 0), COALESCE(c.value, 0),
         COALESCE(v.cnt, 0),
         COALESCE(cu.cnt, 0),
         COALESCE(i.cnt, 0) + COALESCE(s.cnt, 0) + COALESCE(c.cnt, 0)
           + COALESCE(v.cnt, 0) + COALESCE(cu.cnt, 0),
         COALESCE(r.cnt, 0),
         EXISTS (SELECT 1 FROM public.no_pay_days n
                  WHERE n.user_id = k.user_id AND n.date = k.day)
    FROM keys k
    LEFT JOIN public.profiles p ON p.id = k.user_id
    LEFT JOIN public.agencies a ON a.id = k.agency_id
    LEFT JOIN expenses e ON e.user_id = k.user_id AND e.agency_id = k.agency_id AND e.day = k.day
    LEFT JOIN fuel f ON f.user_id = k.user_id AND f.agency_id = k.agency_id AND f.day = k.day
    LEFT JOIN odo o ON o.user_id = k.user_id AND o.agency_id = k.agency_id AND o.day = k.day
    LEFT JOIN odo_flags ob ON ob.user_id = k.user_id AND ob.day = k.day
    LEFT JOIN worked w ON w.user_id = k.user_id AND w.agency_id = k.agency_id AND w.day = k.day
    LEFT JOIN inv i ON i.user_id = k.user_id AND i.agency_id = k.agency_id AND i.day = k.day
    LEFT JOIN so s ON s.user_id = k.user_id AND s.agency_id = k.agency_id AND s.day = k.day
    LEFT JOIN coll c ON c.user_id = k.user_id AND c.agency_id = k.agency_id AND c.day = k.day
    LEFT JOIN npv v ON v.user_id = k.user_id AND v.agency_id = k.agency_id AND v.day = k.day
    LEFT JOIN cust cu ON cu.user_id = k.user_id AND cu.agency_id = k.agency_id AND cu.day = k.day
    LEFT JOIN racks r ON r.user_id = k.user_id AND r.agency_id = k.agency_id AND r.day = k.day
   ORDER BY k.day DESC, COALESCE(p.name, '');
$function$;

-- Supabase's default privileges grant EXECUTE on every new function to anon,
-- authenticated and service_role explicitly, so REVOKE ... FROM PUBLIC does not
-- remove them. Each role has to be named. Without this an unauthenticated
-- request could call the definer function above and read the whole company's
-- expense and sales data.
REVOKE ALL ON FUNCTION public.expense_activity_report_internal(date, date, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.expense_activity_report_internal(date, date, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.expense_activity_report_internal(date, date, uuid) FROM authenticated;

-- The public way in. It must itself be a definer to be allowed to call the
-- internal function, but that does not weaken anything: has_permission() and
-- can_write_agency() both read auth.uid(), which comes from the caller's JWT
-- and is unaffected by the security context, so the filter is the caller's own
-- rights. The effect is that a reader sees only agencies they may already act
-- for, and only if they hold the audit permission.
CREATE OR REPLACE FUNCTION public.expense_activity_report(
  from_date date,
  to_date date,
  target_agency uuid DEFAULT NULL
) RETURNS TABLE (
  user_id uuid,
  user_name text,
  agency_id uuid,
  agency_name text,
  day date,
  food_amount numeric,
  other_expense_amount numeric,
  expense_count bigint,
  fuel_amount numeric,
  fuel_litres numeric,
  fuel_fills bigint,
  distance_km numeric,
  odometer_readings bigint,
  odometer_goes_backwards boolean,
  clocked_in boolean,
  hours_worked numeric,
  invoice_count bigint,
  invoice_value numeric,
  sales_order_count bigint,
  sales_order_value numeric,
  collection_count bigint,
  collection_value numeric,
  visit_count bigint,
  customer_count bigint,
  activity_count bigint,
  rack_photo_count bigint,
  is_no_pay_day boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT r.*
    FROM public.expense_activity_report_internal(from_date, to_date, target_agency) r
   WHERE public.has_permission('reports.expense_audit')
     AND public.can_write_agency(r.agency_id);
$function$;

REVOKE ALL ON FUNCTION public.expense_activity_report(date, date, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.expense_activity_report(date, date, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.expense_activity_report(date, date, uuid) TO authenticated;

-- This report exists to catch staff, and it exposes every colleague's claims
-- and sales, so it stays off for everyone below head office until granted
-- deliberately.
INSERT INTO public.role_permissions (role, permission, allowed)
SELECT r, 'reports.expense_audit', false
  FROM (VALUES ('agent'::user_role), ('agency'), ('area_manager')) AS v(r)
ON CONFLICT DO NOTHING;
