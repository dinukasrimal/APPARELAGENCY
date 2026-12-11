-- The VAT invoice serial number.
--
-- A tax invoice must carry a serial number, and the run has to be
-- consecutive: no duplicates, and no gaps to explain to the Inland Revenue.
-- Two reps saving at the same moment is exactly what breaks a naive
-- "MAX(number) + 1", which is how the ordinary invoice numbers are still
-- worked out.
--
-- Two decisions make this safe:
--
--   1. One counter row, taken with FOR UPDATE. A second transaction asking
--      for a number waits for the first to finish, so they are handed out one
--      at a time rather than both reading the same maximum.
--
--   2. The number is allocated by a trigger, in the same transaction that
--      writes the invoice. So a number cannot be burnt without an invoice
--      (the counter rolls back with it), and an invoice cannot exist without
--      a number. Gapless in both directions.
--
-- It follows that a VAT invoice can only be raised against the server. There
-- is no offline path, by design.

CREATE TABLE IF NOT EXISTS public.vat_invoice_counters (
  -- The year when the series restarts yearly, otherwise the fixed key 'ALL'.
  -- One company-wide run either way: the registered person is the company,
  -- not the agency.
  series_key text PRIMARY KEY,
  last_number bigint NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vat_invoice_counters ENABLE ROW LEVEL SECURITY;

-- Readable so head office can see where the run stands. Never writable from
-- the client: the only thing that may move it is the trigger below, which
-- runs as the table owner.
DROP POLICY IF EXISTS vat_counters_read ON public.vat_invoice_counters;
CREATE POLICY vat_counters_read ON public.vat_invoice_counters
  FOR SELECT TO authenticated
  USING (public.has_permission('vat.manage'));

-- ---------------------------------------------------------------------------
-- Invoice columns. The customer's and supplier's details are snapshotted onto
-- the invoice rather than joined at print time: a tax document must say what
-- it said when it was issued, even if the customer later changes address.
-- ---------------------------------------------------------------------------
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS is_vat_invoice boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS vat_invoice_number text,
  ADD COLUMN IF NOT EXISTS vat_rate numeric,
  ADD COLUMN IF NOT EXISTS vat_taxable_amount numeric,
  ADD COLUMN IF NOT EXISTS vat_amount numeric,
  ADD COLUMN IF NOT EXISTS vat_snapshot jsonb;

-- The serial is unique across the whole company, which is what makes the run
-- meaningful.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_vat_invoice_number
  ON public.invoices (vat_invoice_number) WHERE vat_invoice_number IS NOT NULL;

ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_vat_number_present;
ALTER TABLE public.invoices
  ADD CONSTRAINT invoices_vat_number_present
    CHECK (NOT is_vat_invoice OR vat_invoice_number IS NOT NULL);

-- ---------------------------------------------------------------------------
-- Formatting the serial from the template in settings.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.format_vat_invoice_number(
  template text,
  pad integer,
  seq bigint,
  issued date
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT replace(
           replace(
             replace(
               replace(template, '{YYYY}', to_char(issued, 'YYYY')),
               '{YY}', to_char(issued, 'YY')),
             '{MM}', to_char(issued, 'MM')),
           '{SEQ}', lpad(seq::text, GREATEST(pad, 1), '0'));
$$;

-- ---------------------------------------------------------------------------
-- Take the next number. Called only by the trigger.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.next_vat_invoice_number(issued date)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s record;
  key text;
  seq bigint;
BEGIN
  SELECT vat_invoicing_enabled, invoice_number_template, invoice_number_pad,
         restart_series_yearly, registered_name, vat_registration_number
    INTO s
    FROM public.vat_settings
   WHERE id;

  IF s IS NULL THEN
    RAISE EXCEPTION 'VAT invoicing has not been set up';
  END IF;

  IF NOT s.vat_invoicing_enabled THEN
    RAISE EXCEPTION 'VAT invoicing is switched off in settings';
  END IF;

  -- A tax invoice without the supplier's own VAT number is not a valid tax
  -- invoice, so it is refused here rather than printed incomplete.
  IF coalesce(btrim(s.vat_registration_number), '') = ''
     OR coalesce(btrim(s.registered_name), '') = '' THEN
    RAISE EXCEPTION 'The company VAT registration number and registered name must be set before a tax invoice can be issued';
  END IF;

  key := CASE WHEN s.restart_series_yearly THEN to_char(issued, 'YYYY') ELSE 'ALL' END;

  -- Create the counter if this is the first of the series, then take the row
  -- lock. ON CONFLICT ... DO UPDATE locks the existing row, which is what
  -- serialises two callers arriving together.
  INSERT INTO public.vat_invoice_counters (series_key, last_number, updated_at)
       VALUES (key, 1, now())
  ON CONFLICT (series_key) DO UPDATE
          SET last_number = public.vat_invoice_counters.last_number + 1,
              updated_at = now()
    RETURNING last_number INTO seq;

  RETURN public.format_vat_invoice_number(
    s.invoice_number_template, s.invoice_number_pad, seq, issued);
END;
$$;

REVOKE ALL ON FUNCTION public.next_vat_invoice_number(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.next_vat_invoice_number(date) FROM anon;
REVOKE ALL ON FUNCTION public.next_vat_invoice_number(date) FROM authenticated;

-- ---------------------------------------------------------------------------
-- Allocate on insert, and work out the tax from the total.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_vat_invoice_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rate numeric;
  inclusive boolean;
  issued date;
BEGIN
  IF NOT NEW.is_vat_invoice THEN
    -- Not a tax invoice: make sure none of the tax fields are set, so a
    -- client cannot fabricate a serial by sending one.
    NEW.vat_invoice_number := NULL;
    NEW.vat_rate := NULL;
    NEW.vat_taxable_amount := NULL;
    NEW.vat_amount := NULL;
    RETURN NEW;
  END IF;

  SELECT vat_rate, prices_include_vat INTO rate, inclusive
    FROM public.vat_settings WHERE id;

  issued := (COALESCE(NEW.created_at, now()) AT TIME ZONE 'Asia/Colombo')::date;

  -- The serial is always taken here, never accepted from the client.
  NEW.vat_invoice_number := public.next_vat_invoice_number(issued);
  NEW.vat_rate := rate;

  IF inclusive THEN
    -- Prices already include the tax: back it out so the customer pays the
    -- price they were quoted.
    NEW.vat_taxable_amount := round(NEW.total / (1 + rate / 100), 2);
    NEW.vat_amount := round(NEW.total - NEW.vat_taxable_amount, 2);
  ELSE
    NEW.vat_taxable_amount := round(NEW.total, 2);
    NEW.vat_amount := round(NEW.total * rate / 100, 2);
    NEW.total := round(NEW.total + NEW.vat_amount, 2);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_vat_invoice_fields ON public.invoices;
CREATE TRIGGER trg_set_vat_invoice_fields
  BEFORE INSERT ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.set_vat_invoice_fields();

-- A serial, once issued, is permanent. A cancelled tax invoice keeps its
-- number -- that is what makes the run explainable -- and nobody may rewrite
-- or reuse it.
CREATE OR REPLACE FUNCTION public.protect_vat_invoice_number()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.vat_invoice_number IS NOT NULL
     AND NEW.vat_invoice_number IS DISTINCT FROM OLD.vat_invoice_number THEN
    RAISE EXCEPTION 'A VAT invoice number cannot be changed once issued (%)', OLD.vat_invoice_number;
  END IF;
  IF OLD.is_vat_invoice AND NOT NEW.is_vat_invoice THEN
    RAISE EXCEPTION 'A tax invoice cannot be turned back into an ordinary invoice';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_vat_invoice_number ON public.invoices;
CREATE TRIGGER trg_protect_vat_invoice_number
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.protect_vat_invoice_number();
