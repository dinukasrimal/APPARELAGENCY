-- Per person, per day: did they clock in, and how many things did they log.
--
-- "Activity" is counted exactly as the expense report counts it - invoices,
-- orders, collections, visits and new customers - so attendance for pay and
-- attendance for the expense audit can never tell two different stories.
--
-- Cancelled invoices and orders do not count. That matters here: a duplicate
-- invoice voided by the sales manager stops propping up someone's activity
-- count, and their attendance recalculates on the next payroll view.
CREATE OR REPLACE FUNCTION public.payroll_day_activity_internal(
  from_date date,
  to_date date,
  target_user uuid DEFAULT NULL
) RETURNS TABLE (
  user_id uuid,
  day date,
  clocked_in boolean,
  activity_count bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  WITH bounds AS (SELECT from_date AS lo, to_date AS hi),

  worked AS (
    SELECT t.user_id, t.date AS day,
           COUNT(*) FILTER (WHERE t.clock_in_time IS NOT NULL) > 0 AS clocked_in
      FROM public.time_tracking t, bounds b
     WHERE t.date BETWEEN b.lo AND b.hi
       AND (target_user IS NULL OR t.user_id = target_user)
     GROUP BY 1, 2
  ),

  acts AS (
    SELECT user_id, day, SUM(cnt) AS cnt FROM (
      SELECT i.created_by AS user_id,
             (i.created_at AT TIME ZONE 'Asia/Colombo')::date AS day,
             COUNT(*) AS cnt
        FROM public.invoices i, bounds b
       WHERE (i.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
         AND i.cancelled_at IS NULL
         AND (target_user IS NULL OR i.created_by = target_user)
       GROUP BY 1, 2
      UNION ALL
      SELECT s.created_by,
             (s.created_at AT TIME ZONE 'Asia/Colombo')::date,
             COUNT(*)
        FROM public.sales_orders s, bounds b
       WHERE (s.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
         AND s.cancelled_at IS NULL
         AND (target_user IS NULL OR s.created_by = target_user)
       GROUP BY 1, 2
      UNION ALL
      SELECT c.created_by,
             (c.created_at AT TIME ZONE 'Asia/Colombo')::date,
             COUNT(*)
        FROM public.collections c, bounds b
       WHERE (c.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
         AND (target_user IS NULL OR c.created_by = target_user)
       GROUP BY 1, 2
      UNION ALL
      SELECT v.user_id,
             (v.created_at AT TIME ZONE 'Asia/Colombo')::date,
             COUNT(*)
        FROM public.non_productive_visits v, bounds b
       WHERE (v.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
         AND (target_user IS NULL OR v.user_id = target_user)
       GROUP BY 1, 2
      UNION ALL
      SELECT cu.created_by,
             (cu.created_at AT TIME ZONE 'Asia/Colombo')::date,
             COUNT(*)
        FROM public.customers cu, bounds b
       WHERE (cu.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN b.lo AND b.hi
         AND cu.created_by IS NOT NULL
         AND (target_user IS NULL OR cu.created_by = target_user)
       GROUP BY 1, 2
    ) parts
    GROUP BY 1, 2
  ),

  -- A day with activity but no clock record still has to appear, otherwise
  -- work done without clocking in would vanish from the count entirely.
  keys AS (
    SELECT user_id, day FROM worked
    UNION SELECT user_id, day FROM acts
  )

  SELECT k.user_id, k.day,
         COALESCE(w.clocked_in, false),
         COALESCE(a.cnt, 0)
    FROM keys k
    LEFT JOIN worked w ON w.user_id = k.user_id AND w.day = k.day
    LEFT JOIN acts a ON a.user_id = k.user_id AND a.day = k.day
   WHERE k.user_id IS NOT NULL
   ORDER BY k.user_id, k.day;
$function$;

REVOKE ALL ON FUNCTION public.payroll_day_activity_internal(date, date, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.payroll_day_activity_internal(date, date, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.payroll_day_activity_internal(date, date, uuid) FROM authenticated;

-- The way in. Attendance for pay is nobody's business but the person's own and
-- payroll's, so the rows are filtered to the caller's rights.
CREATE OR REPLACE FUNCTION public.payroll_day_activity(
  from_date date,
  to_date date,
  target_user uuid DEFAULT NULL
) RETURNS TABLE (
  user_id uuid,
  day date,
  clocked_in boolean,
  activity_count bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT r.*
    FROM public.payroll_day_activity_internal(from_date, to_date, target_user) r
   WHERE r.user_id = auth.uid()
      OR public.has_permission('payroll.view')
      OR public.has_permission('payroll.manage');
$function$;

REVOKE ALL ON FUNCTION public.payroll_day_activity(date, date, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.payroll_day_activity(date, date, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.payroll_day_activity(date, date, uuid) TO authenticated;
