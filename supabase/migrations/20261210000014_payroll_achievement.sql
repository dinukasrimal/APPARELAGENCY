-- What each person actually billed in a period, which is the figure commission
-- is measured against. Voided invoices are excluded, so a duplicate struck out
-- by the sales manager stops counting the moment it is voided.
--
-- Aggregated in the database rather than by adding up rows in the browser,
-- because a month of invoices can exceed the row cap on a plain select and
-- would silently come back short - which on a commission figure means paying
-- someone the wrong amount.
CREATE OR REPLACE FUNCTION public.payroll_achievement_internal(
  from_date date,
  to_date date,
  target_user uuid DEFAULT NULL
) RETURNS TABLE (
  user_id uuid,
  invoice_count bigint,
  achievement_value numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT i.created_by,
         COUNT(*)::bigint,
         COALESCE(SUM(i.total), 0)::numeric
    FROM public.invoices i
   WHERE i.cancelled_at IS NULL
     AND i.created_by IS NOT NULL
     AND (i.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN from_date AND to_date
     AND (target_user IS NULL OR i.created_by = target_user)
   GROUP BY 1;
$function$;

REVOKE ALL ON FUNCTION public.payroll_achievement_internal(date, date, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.payroll_achievement_internal(date, date, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.payroll_achievement_internal(date, date, uuid) FROM authenticated;

-- Readable by the person it concerns, by whoever approves achievement, and by
-- payroll. Nobody else sees what a colleague billed.
CREATE OR REPLACE FUNCTION public.payroll_achievement(
  from_date date,
  to_date date,
  target_user uuid DEFAULT NULL
) RETURNS TABLE (
  user_id uuid,
  invoice_count bigint,
  achievement_value numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT r.*
    FROM public.payroll_achievement_internal(from_date, to_date, target_user) r
   WHERE r.user_id = auth.uid()
      OR public.has_permission('achievement.approve')
      OR public.has_permission('payroll.view')
      OR public.has_permission('payroll.manage');
$function$;

REVOKE ALL ON FUNCTION public.payroll_achievement(date, date, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.payroll_achievement(date, date, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.payroll_achievement(date, date, uuid) TO authenticated;
