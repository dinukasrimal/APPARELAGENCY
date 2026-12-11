-- Fuel and expense claims are filed by a person, so the database should say so.
-- Both tables had row-level security switched off entirely, which meant any
-- signed-in user could read, alter or delete every claim in the company,
-- including someone else's. Now:
--
--   * a claim can only be filed in your own name, and only against the agency
--     on your own profile, so one rep cannot put a claim in another's name;
--   * you always see your own claims, and otherwise only the agencies you may
--     already act for, which keeps the agency expense totals in the reports
--     working for managers and head office;
--   * a filed claim cannot be edited by anyone, because it is evidence - the
--     app has never had an edit screen for one, and a rep being able to revise
--     a flagged day would defeat the expense report;
--   * only head office can delete one, for correcting a genuine mistake.
--
-- The expense report reads these tables through a SECURITY DEFINER function, so
-- it is unaffected and still sees every agency.
ALTER TABLE public.fuel_recharges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fuel_recharges_select ON public.fuel_recharges;
CREATE POLICY fuel_recharges_select ON public.fuel_recharges
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.can_write_agency(agency_id));

DROP POLICY IF EXISTS fuel_recharges_insert ON public.fuel_recharges;
CREATE POLICY fuel_recharges_insert ON public.fuel_recharges
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
  );

DROP POLICY IF EXISTS fuel_recharges_delete ON public.fuel_recharges;
CREATE POLICY fuel_recharges_delete ON public.fuel_recharges
  FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.role = 'superuser'
  ));

DROP POLICY IF EXISTS agency_expenses_select ON public.agency_expenses;
CREATE POLICY agency_expenses_select ON public.agency_expenses
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.can_write_agency(agency_id));

DROP POLICY IF EXISTS agency_expenses_insert ON public.agency_expenses;
CREATE POLICY agency_expenses_insert ON public.agency_expenses
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
  );

DROP POLICY IF EXISTS agency_expenses_delete ON public.agency_expenses;
CREATE POLICY agency_expenses_delete ON public.agency_expenses
  FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.role = 'superuser'
  ));
