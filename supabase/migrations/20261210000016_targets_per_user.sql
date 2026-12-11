-- A target belongs to a person, not to an agency.
--
-- The agency stays the way targets are found and set, because in practice an
-- agency is one salesperson, and picking the agency is how the office thinks
-- about it. But commission is paid to a person, so the target has to name one.
-- A target with no person named is the whole agency's, and is used as the
-- fallback for everyone at that agency.

ALTER TABLE public.agency_sales_targets
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE;

COMMENT ON COLUMN public.agency_sales_targets.user_id IS
  'The person this target is for. NULL means the whole agency, which is used as a fallback for anyone at that agency who has no target of their own.';

-- The old uniqueness was one target per agency per period. It is now one per
-- person per period, plus one agency-wide row per period. A NULL user_id does
-- not compare equal to itself, so this needs two partial indexes rather than
-- one over the three columns.
DROP INDEX IF EXISTS public.idx_agency_target_period;

CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_target_period_user
  ON public.agency_sales_targets (agency_id, year, months, user_id)
  WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_target_period_agency
  ON public.agency_sales_targets (agency_id, year, months)
  WHERE user_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_agency_target_user
  ON public.agency_sales_targets (user_id);

-- ---------------------------------------------------------------------------
-- One person's target for one month, whatever period it was set over.
--
-- A quarterly or yearly target is divided by the months it covers, so payroll
-- always compares a month of billing against a month of target. A period with
-- no value yields no row at all rather than a zero: a zero target would make
-- any sale at all read as infinite achievement and pay the top commission
-- band.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.user_monthly_target_internal(
  in_year integer,
  in_month integer,
  target_user uuid DEFAULT NULL
)
RETURNS TABLE (
  user_id uuid,
  agency_id uuid,
  monthly_target numeric,
  period_target numeric,
  months_covered integer,
  is_agency_fallback boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH covering AS (
    SELECT t.id, t.agency_id, t.user_id, t.months,
           COALESCE(SUM(l.value), 0)::numeric AS period_value
      FROM public.agency_sales_targets t
      LEFT JOIN public.agency_sales_target_lines l ON l.target_id = t.id
     WHERE t.year = in_year
       AND in_month::smallint = ANY (t.months)
     GROUP BY t.id, t.agency_id, t.user_id, t.months
  ),
  -- Everyone who could be measured, so an agency-wide target can be handed to
  -- the people at that agency.
  candidates AS (
    SELECT p.id AS user_id, p.agency_id
      FROM public.profiles p
     WHERE p.agency_id IS NOT NULL
       AND (target_user IS NULL OR p.id = target_user)
  ),
  matched AS (
    -- Named for the person.
    SELECT c.user_id, c.agency_id, cv.period_value, array_length(cv.months, 1) AS n,
           false AS fallback, 1 AS priority
      FROM candidates c
      JOIN covering cv ON cv.user_id = c.user_id AND cv.agency_id = c.agency_id
    UNION ALL
    -- The agency as a whole.
    SELECT c.user_id, c.agency_id, cv.period_value, array_length(cv.months, 1),
           true, 2
      FROM candidates c
      JOIN covering cv ON cv.user_id IS NULL AND cv.agency_id = c.agency_id
  )
  SELECT DISTINCT ON (m.user_id)
         m.user_id, m.agency_id,
         ROUND(m.period_value / GREATEST(m.n, 1), 2),
         m.period_value,
         m.n,
         m.fallback
    FROM matched m
   WHERE m.period_value > 0
   ORDER BY m.user_id, m.priority;
$$;

-- Supabase grants EXECUTE to anon and authenticated by default, and those are
-- explicit grants that REVOKE ... FROM PUBLIC does not remove. Name them.
REVOKE ALL ON FUNCTION public.user_monthly_target_internal(integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_monthly_target_internal(integer, integer, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.user_monthly_target_internal(integer, integer, uuid) FROM authenticated;

-- The caller sees their own target; anyone signing off commission or running
-- payroll sees everyone's; a manager sees the agencies they may act for.
CREATE OR REPLACE FUNCTION public.user_monthly_target(
  in_year integer,
  in_month integer,
  target_user uuid DEFAULT NULL
)
RETURNS TABLE (
  user_id uuid,
  agency_id uuid,
  monthly_target numeric,
  period_target numeric,
  months_covered integer,
  is_agency_fallback boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.*
    FROM public.user_monthly_target_internal(in_year, in_month, target_user) r
   WHERE r.user_id = auth.uid()
      OR public.has_permission('achievement.approve')
      OR public.has_permission('payroll.view')
      OR public.has_permission('payroll.manage')
      OR public.can_write_agency(r.agency_id);
$$;

REVOKE ALL ON FUNCTION public.user_monthly_target(integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_monthly_target(integer, integer, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.user_monthly_target(integer, integer, uuid) TO authenticated;
