-- Deductions from a worker's pay, besides no pay and EPF.
--
--   recurring - every month from the start month until the end month, or
--               until stopped when there is no end month (loan installments,
--               welfare fees, uniform recovery).
--   one_off   - one month only (a salary advance, a damage charge).
--
-- Payslips are worked out live, so a deduction is stopped by setting its end
-- month rather than deleted: past months keep showing what was taken.

CREATE TABLE IF NOT EXISTS public.payroll_deductions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> ''),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  kind text NOT NULL CHECK (kind IN ('recurring', 'one_off')),
  start_year integer NOT NULL CHECK (start_year BETWEEN 2020 AND 2100),
  start_month integer NOT NULL CHECK (start_month BETWEEN 1 AND 12),
  end_year integer CHECK (end_year BETWEEN 2020 AND 2100),
  end_month integer CHECK (end_month BETWEEN 1 AND 12),
  notes text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((end_year IS NULL) = (end_month IS NULL)),
  CHECK (end_year IS NULL OR end_year * 12 + end_month >= start_year * 12 + start_month),
  -- A special deduction is exactly one month.
  CHECK (kind <> 'one_off' OR (end_year = start_year AND end_month = start_month))
);

CREATE INDEX IF NOT EXISTS payroll_deductions_user_idx ON public.payroll_deductions (user_id);

ALTER TABLE public.payroll_deductions ENABLE ROW LEVEL SECURITY;

-- Read: your own, or anyone who can see or run payroll.
DROP POLICY IF EXISTS payroll_deductions_select ON public.payroll_deductions;
CREATE POLICY payroll_deductions_select ON public.payroll_deductions
  FOR SELECT TO authenticated
  USING (user_id = auth.uid()
         OR public.has_permission('payroll.view')
         OR public.has_permission('payroll.manage'));

-- Write: payroll managers only, and never on their own pay.
DROP POLICY IF EXISTS payroll_deductions_write ON public.payroll_deductions;
CREATE POLICY payroll_deductions_write ON public.payroll_deductions
  FOR ALL TO authenticated
  USING (public.has_permission('payroll.manage') AND user_id <> auth.uid())
  WITH CHECK (public.has_permission('payroll.manage') AND user_id <> auth.uid());

REVOKE ALL ON public.payroll_deductions FROM anon;
