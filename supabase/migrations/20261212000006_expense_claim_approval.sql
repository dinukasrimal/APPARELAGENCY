-- Fuel and food claims are reimbursed only once approved.
--
-- Every claim starts pending. Only someone with the 'expenses.approve'
-- permission (head office always; the sales manager by default) can approve
-- or reject it, never their own claim, and only through decide_expense_claim().
-- Approved claims are paid as a reimbursement, shown apart from the payslip.

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fuel_recharges', 'agency_expenses'] LOOP
    EXECUTE format($f$
      ALTER TABLE public.%I
        ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'pending'
          CHECK (approval_status IN ('pending', 'approved', 'rejected')),
        ADD COLUMN IF NOT EXISTS decided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS decided_at timestamptz,
        ADD COLUMN IF NOT EXISTS decision_note text
    $f$, t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (approval_status, occurred_at)',
                   t || '_approval_idx', t);
  END LOOP;
END $$;

-- A new claim is always pending, whatever the app sends.
CREATE OR REPLACE FUNCTION public.expense_claim_starts_pending()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.approval_status := 'pending';
  NEW.decided_by := NULL;
  NEW.decided_at := NULL;
  NEW.decision_note := NULL;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fuel_claim_pending ON public.fuel_recharges;
CREATE TRIGGER trg_fuel_claim_pending BEFORE INSERT ON public.fuel_recharges
  FOR EACH ROW EXECUTE FUNCTION public.expense_claim_starts_pending();
DROP TRIGGER IF EXISTS trg_expense_claim_pending ON public.agency_expenses;
CREATE TRIGGER trg_expense_claim_pending BEFORE INSERT ON public.agency_expenses
  FOR EACH ROW EXECUTE FUNCTION public.expense_claim_starts_pending();

-- The permission. Sales manager on by default; others off until granted.
INSERT INTO public.role_permissions (role, permission, allowed)
SELECT r.role::public.user_role, 'expenses.approve', r.role = 'sales_manager'
  FROM (VALUES ('agent'), ('agency'), ('area_manager'), ('sales_manager')) AS r(role)
ON CONFLICT (role, permission) DO NOTHING;

-- Approvers and payroll readers see every claim; the existing policy already
-- covers a person's own claims and their agency's.
DROP POLICY IF EXISTS fuel_recharges_select_approver ON public.fuel_recharges;
CREATE POLICY fuel_recharges_select_approver ON public.fuel_recharges
  FOR SELECT TO authenticated
  USING (public.has_permission('expenses.approve') OR public.has_permission('payroll.view'));
DROP POLICY IF EXISTS agency_expenses_select_approver ON public.agency_expenses;
CREATE POLICY agency_expenses_select_approver ON public.agency_expenses
  FOR SELECT TO authenticated
  USING (public.has_permission('expenses.approve') OR public.has_permission('payroll.view'));

-- The only way a claim's decision changes.
CREATE OR REPLACE FUNCTION public.decide_expense_claim(
  claim_kind text,
  claim_id uuid,
  approve boolean,
  note text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  owner uuid;
  tbl text;
  hits integer;
  new_status text := CASE WHEN approve THEN 'approved' ELSE 'rejected' END;
BEGIN
  IF NOT public.has_permission('expenses.approve') THEN
    RAISE EXCEPTION 'You are not allowed to approve expense claims';
  END IF;

  tbl := CASE claim_kind WHEN 'fuel' THEN 'fuel_recharges'
                         WHEN 'expense' THEN 'agency_expenses' END;
  IF tbl IS NULL THEN
    RAISE EXCEPTION 'Unknown claim type %', claim_kind;
  END IF;

  -- EXECUTE ... INTO does not set FOUND, so count the row instead.
  EXECUTE format('SELECT user_id FROM public.%I WHERE id = $1', tbl)
    INTO owner USING claim_id;
  GET DIAGNOSTICS hits = ROW_COUNT;
  IF hits = 0 THEN
    RAISE EXCEPTION 'Claim not found';
  END IF;

  IF owner = auth.uid() THEN
    RAISE EXCEPTION 'You cannot approve or reject your own claim';
  END IF;

  IF NOT approve AND coalesce(btrim(note), '') = '' THEN
    RAISE EXCEPTION 'Give a reason when rejecting a claim';
  END IF;

  EXECUTE format(
    'UPDATE public.%I SET approval_status = $1, decided_by = $2, decided_at = now(),
            decision_note = nullif(btrim($3), '''') WHERE id = $4', tbl)
    USING new_status, auth.uid(), note, claim_id;

  RETURN new_status;
END;
$$;

REVOKE ALL ON FUNCTION public.decide_expense_claim(text, uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_expense_claim(text, uuid, boolean, text) TO authenticated;
