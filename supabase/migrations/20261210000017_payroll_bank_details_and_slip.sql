-- Bank details for the people on the payroll, and the company's own payer
-- details, so a People's Bank bulk-credit slip can be generated from a
-- finished payroll run.
--
-- The slip is a 150-character fixed-width record per payee. Every field below
-- is one of those columns, so the widths here are the bank's, not ours. The
-- layout was read off a slip the bank accepted (374 records) and is verified
-- byte for byte by scripts/check-bank-slip.ts.

ALTER TABLE public.payroll_user_settings
  ADD COLUMN IF NOT EXISTS bank_code text,
  ADD COLUMN IF NOT EXISTS bank_branch_code text,
  ADD COLUMN IF NOT EXISTS bank_account_number text,
  ADD COLUMN IF NOT EXISTS bank_account_name text;

COMMENT ON COLUMN public.payroll_user_settings.bank_code IS 'Four-digit bank code as the bank''s bulk-credit file expects it.';
COMMENT ON COLUMN public.payroll_user_settings.bank_branch_code IS 'Three-digit branch code.';
COMMENT ON COLUMN public.payroll_user_settings.bank_account_number IS 'Account number, digits only; zero-padded to 12 on export.';
COMMENT ON COLUMN public.payroll_user_settings.bank_account_name IS 'Name as the bank holds it. Truncated to 20 characters on export, so a longer name is allowed here but will be cut.';

-- Digits only, and only as wide as the slip's columns. A blank is stored as
-- NULL rather than an empty string so "not set yet" is one state, not two.
ALTER TABLE public.payroll_user_settings
  DROP CONSTRAINT IF EXISTS payroll_user_bank_code_format,
  DROP CONSTRAINT IF EXISTS payroll_user_bank_branch_format,
  DROP CONSTRAINT IF EXISTS payroll_user_bank_account_format,
  DROP CONSTRAINT IF EXISTS payroll_user_bank_name_blank;

ALTER TABLE public.payroll_user_settings
  ADD CONSTRAINT payroll_user_bank_code_format
    CHECK (bank_code IS NULL OR bank_code ~ '^[0-9]{4}$'),
  ADD CONSTRAINT payroll_user_bank_branch_format
    CHECK (bank_branch_code IS NULL OR bank_branch_code ~ '^[0-9]{3}$'),
  ADD CONSTRAINT payroll_user_bank_account_format
    CHECK (bank_account_number IS NULL OR bank_account_number ~ '^[0-9]{1,12}$'),
  ADD CONSTRAINT payroll_user_bank_name_blank
    CHECK (bank_account_name IS NULL OR btrim(bank_account_name) <> '');

-- ---------------------------------------------------------------------------
-- The company side of the slip: the account the salaries are debited from,
-- and the constant columns the bank's format carries on every line.
-- ---------------------------------------------------------------------------
ALTER TABLE public.payroll_settings
  ADD COLUMN IF NOT EXISTS slip_payer_bank_code text,
  ADD COLUMN IF NOT EXISTS slip_payer_branch_code text,
  ADD COLUMN IF NOT EXISTS slip_payer_account_number text,
  ADD COLUMN IF NOT EXISTS slip_payer_name text,
  ADD COLUMN IF NOT EXISTS slip_payer_town text,
  ADD COLUMN IF NOT EXISTS slip_transaction_code text NOT NULL DEFAULT '23',
  ADD COLUMN IF NOT EXISTS slip_currency text NOT NULL DEFAULT 'SLR';

COMMENT ON COLUMN public.payroll_settings.slip_payer_account_number IS 'The account salaries are debited from. Checked against the bank statement before any upload: a wrong value here debits the wrong account.';
COMMENT ON COLUMN public.payroll_settings.slip_transaction_code IS 'Two-character transaction code the bank''s format carries on every line; 23 on the sample slip.';

ALTER TABLE public.payroll_settings
  DROP CONSTRAINT IF EXISTS payroll_slip_payer_bank_format,
  DROP CONSTRAINT IF EXISTS payroll_slip_payer_branch_format,
  DROP CONSTRAINT IF EXISTS payroll_slip_payer_account_format,
  DROP CONSTRAINT IF EXISTS payroll_slip_txn_format,
  DROP CONSTRAINT IF EXISTS payroll_slip_currency_format;

ALTER TABLE public.payroll_settings
  ADD CONSTRAINT payroll_slip_payer_bank_format
    CHECK (slip_payer_bank_code IS NULL OR slip_payer_bank_code ~ '^[0-9]{4}$'),
  ADD CONSTRAINT payroll_slip_payer_branch_format
    CHECK (slip_payer_branch_code IS NULL OR slip_payer_branch_code ~ '^[0-9]{3}$'),
  ADD CONSTRAINT payroll_slip_payer_account_format
    CHECK (slip_payer_account_number IS NULL OR slip_payer_account_number ~ '^[0-9]{1,12}$'),
  ADD CONSTRAINT payroll_slip_txn_format
    CHECK (slip_transaction_code ~ '^.{2}$'),
  ADD CONSTRAINT payroll_slip_currency_format
    CHECK (slip_currency ~ '^.{3}$');

-- ---------------------------------------------------------------------------
-- A record of every slip generated: what was paid, to how many people, by
-- whom. A salary payment file leaving the building should leave a trace.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_bank_slips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_year integer NOT NULL,
  period_month integer NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  value_date date NOT NULL,
  record_count integer NOT NULL CHECK (record_count > 0),
  total_amount numeric NOT NULL CHECK (total_amount > 0),
  file_name text NOT NULL,
  narrative text,
  generated_by uuid REFERENCES public.profiles(id),
  generated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payroll_bank_slips_period
  ON public.payroll_bank_slips (period_year, period_month, generated_at DESC);

ALTER TABLE public.payroll_bank_slips ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payroll_bank_slips_read ON public.payroll_bank_slips;
CREATE POLICY payroll_bank_slips_read ON public.payroll_bank_slips
  FOR SELECT TO authenticated
  USING (public.has_permission('payroll.view') OR public.has_permission('payroll.manage'));

DROP POLICY IF EXISTS payroll_bank_slips_write ON public.payroll_bank_slips;
CREATE POLICY payroll_bank_slips_write ON public.payroll_bank_slips
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('payroll.manage') AND generated_by = auth.uid());

-- No UPDATE or DELETE policy: the record of a payment file that was produced
-- is evidence, and must not be editable by the person who produced it.

-- The company account from the slip supplied by the business. Seeded rather
-- than left blank so the first run has something to check, and written only
-- where nothing has been entered yet.
UPDATE public.payroll_settings
   SET slip_payer_bank_code = COALESCE(slip_payer_bank_code, '7010'),
       slip_payer_branch_code = COALESCE(slip_payer_branch_code, '596'),
       slip_payer_account_number = COALESCE(slip_payer_account_number, '000085150385'),
       slip_payer_name = COALESCE(slip_payer_name, 'DAGAPPAREL (PVT)LTD'),
       slip_payer_town = COALESCE(slip_payer_town, 'MAPALAGAMA')
 WHERE id;
