-- When each person was last doing something in the app.
--
-- Shown beside people in payroll settings, where the question being asked is
-- "should this person be on the payroll at all". A name that has not appeared
-- in a year is almost certainly someone who has left, and paying them is worse
-- than not paying them.
--
-- "Doing something" is the same definition the payroll attendance and the
-- expense report use - clocking in, or raising an invoice, order, collection,
-- visit or customer - so the date here cannot contradict those screens.
-- Cancelled work does not count, so a rep whose only invoice was voided reads
-- as inactive that day rather than active.
CREATE OR REPLACE FUNCTION public.user_last_active_internal()
RETURNS TABLE (
  user_id uuid,
  last_active date,
  last_source text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  WITH parts AS (
    SELECT t.user_id, MAX(t.date) AS d, 'clocked in' AS src
      FROM public.time_tracking t
     WHERE t.user_id IS NOT NULL
     GROUP BY 1
    UNION ALL
    SELECT i.created_by, MAX((i.created_at AT TIME ZONE 'Asia/Colombo')::date), 'invoice'
      FROM public.invoices i
     WHERE i.cancelled_at IS NULL AND i.created_by IS NOT NULL
     GROUP BY 1
    UNION ALL
    SELECT s.created_by, MAX((s.created_at AT TIME ZONE 'Asia/Colombo')::date), 'sales order'
      FROM public.sales_orders s
     WHERE s.cancelled_at IS NULL AND s.created_by IS NOT NULL
     GROUP BY 1
    UNION ALL
    SELECT c.created_by, MAX((c.created_at AT TIME ZONE 'Asia/Colombo')::date), 'collection'
      FROM public.collections c
     WHERE c.created_by IS NOT NULL
     GROUP BY 1
    UNION ALL
    SELECT v.user_id, MAX((v.created_at AT TIME ZONE 'Asia/Colombo')::date), 'visit'
      FROM public.non_productive_visits v
     WHERE v.user_id IS NOT NULL
     GROUP BY 1
    UNION ALL
    SELECT cu.created_by, MAX((cu.created_at AT TIME ZONE 'Asia/Colombo')::date), 'new customer'
      FROM public.customers cu
     WHERE cu.created_by IS NOT NULL
     GROUP BY 1
  )
  -- The most recent of those, and which one it was.
  SELECT DISTINCT ON (p.user_id) p.user_id, p.d, p.src
    FROM parts p
   WHERE p.d IS NOT NULL
   ORDER BY p.user_id, p.d DESC;
$function$;

REVOKE ALL ON FUNCTION public.user_last_active_internal() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_last_active_internal() FROM anon;
REVOKE ALL ON FUNCTION public.user_last_active_internal() FROM authenticated;

CREATE OR REPLACE FUNCTION public.user_last_active()
RETURNS TABLE (
  user_id uuid,
  last_active date,
  last_source text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT r.*
    FROM public.user_last_active_internal() r
   WHERE r.user_id = auth.uid()
      OR public.has_permission('payroll.view')
      OR public.has_permission('payroll.manage');
$function$;

REVOKE ALL ON FUNCTION public.user_last_active() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_last_active() FROM anon;
GRANT EXECUTE ON FUNCTION public.user_last_active() TO authenticated;
