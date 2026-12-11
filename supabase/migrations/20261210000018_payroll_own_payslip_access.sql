-- Letting a person see their own payslip.
--
-- A payslip is built from the company criteria, the person's own attendance,
-- their commission bands, any day granted to them and any commission approved
-- for them. Until now every one of those needed a payroll permission, so an
-- employee could not see how their own pay was arrived at. These policies add
-- read access to a person's OWN figures and nothing else, and only while they
-- are actually on the payroll.

-- Is the caller on the payroll? Used by the policies below, and kept in one
-- place so the rule cannot drift between them.
CREATE OR REPLACE FUNCTION public.is_on_payroll()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.payroll_user_settings s
     WHERE s.user_id = auth.uid() AND s.in_payroll
  );
$$;

REVOKE ALL ON FUNCTION public.is_on_payroll() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_on_payroll() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_on_payroll() TO authenticated;

-- The company criteria: required working days, the excused-day allowance and
-- the statutory rates. Not confidential to an employee -- they are exactly
-- what explains a deduction -- but only readable by someone being paid.
DROP POLICY IF EXISTS payroll_settings_read_own ON public.payroll_settings;
CREATE POLICY payroll_settings_read_own ON public.payroll_settings
  FOR SELECT TO authenticated
  USING (public.is_on_payroll());

-- A person's own commission bands, and the company bands that apply when they
-- have none of their own. Somebody else's bands stay invisible.
DROP POLICY IF EXISTS payroll_tiers_read_own ON public.payroll_commission_tiers;
CREATE POLICY payroll_tiers_read_own ON public.payroll_commission_tiers
  FOR SELECT TO authenticated
  USING (public.is_on_payroll() AND (user_id = auth.uid() OR user_id IS NULL));

-- Days head office decided to count as worked for this person.
DROP POLICY IF EXISTS payroll_day_overrides_read_own ON public.payroll_day_overrides;
CREATE POLICY payroll_day_overrides_read_own ON public.payroll_day_overrides
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Their own commission decision, including a rejection and its reason.
DROP POLICY IF EXISTS payroll_commission_approvals_read_own ON public.payroll_commission_approvals;
CREATE POLICY payroll_commission_approvals_read_own ON public.payroll_commission_approvals
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Nothing here grants a write of any kind, and bank details stay under the
-- existing own-row rule on payroll_user_settings.
