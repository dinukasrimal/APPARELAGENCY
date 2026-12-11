-- VAT invoicing.
--
-- Sri Lanka's VAT Act requires a tax invoice to carry the supplier's name,
-- address and VAT registration number, the customer's name, address and VAT
-- number, a date, a serial number, the value of the supply exclusive of tax,
-- the rate, the tax, and the total. All of those are captured here: the
-- supplier's once in settings, the customer's once per registered customer.

-- ---------------------------------------------------------------------------
-- Our own details, as they must appear on the invoice.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vat_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),

  -- Switched off until the details are filled in, so a half-configured
  -- company cannot issue a defective tax invoice.
  vat_invoicing_enabled boolean NOT NULL DEFAULT false,

  registered_name text,
  trade_name text,
  address text,
  vat_registration_number text,
  business_registration_number text,
  tax_identification_number text,
  phone text,
  email text,

  vat_rate numeric NOT NULL DEFAULT 18 CHECK (vat_rate >= 0 AND vat_rate < 100),

  -- Prices in this business already include VAT, so the tax is backed out of
  -- the total rather than added to it. Kept as a setting because getting this
  -- wrong silently changes what every customer owes.
  prices_include_vat boolean NOT NULL DEFAULT true,

  -- The serial number's shape. {SEQ} is required; {YYYY}, {YY} and {MM} are
  -- replaced from the issue date.
  invoice_number_template text NOT NULL DEFAULT 'TAX/{YYYY}/{SEQ}',
  invoice_number_pad integer NOT NULL DEFAULT 6 CHECK (invoice_number_pad BETWEEN 1 AND 12),
  -- Whether the run starts again at 1 each year.
  restart_series_yearly boolean NOT NULL DEFAULT true,

  invoice_footer_note text,

  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id)
);

ALTER TABLE public.vat_settings
  DROP CONSTRAINT IF EXISTS vat_settings_template_has_seq;
ALTER TABLE public.vat_settings
  ADD CONSTRAINT vat_settings_template_has_seq
    CHECK (invoice_number_template LIKE '%{SEQ}%');

INSERT INTO public.vat_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.vat_settings ENABLE ROW LEVEL SECURITY;

-- Anyone signed in may read them: they are printed on invoices that reps hand
-- to customers, so they are not confidential. Only head office may change
-- them, since they are what makes an invoice legally valid.
DROP POLICY IF EXISTS vat_settings_read ON public.vat_settings;
CREATE POLICY vat_settings_read ON public.vat_settings
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS vat_settings_write ON public.vat_settings;
CREATE POLICY vat_settings_write ON public.vat_settings
  FOR ALL TO authenticated
  USING (public.has_permission('vat.manage'))
  WITH CHECK (public.has_permission('vat.manage'));

-- ---------------------------------------------------------------------------
-- A customer registered for VAT.
--
-- Separate from `customers` because this is a different kind of fact: the
-- legal identity a tax invoice is addressed to, which is often not the shop
-- name the rep knows them by.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customer_vat_details (
  customer_id uuid PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,

  -- Active means tax invoices are issued to them. Kept switchable so a
  -- de-registered customer stops receiving them without losing the record.
  is_active boolean NOT NULL DEFAULT true,

  registered_name text NOT NULL,
  vat_registration_number text NOT NULL,
  business_registration_number text NOT NULL,
  billing_address text NOT NULL,
  contact_phone text,
  contact_email text,

  -- The certificates themselves.
  vat_certificate_url text,
  vat_certificate_path text,
  br_certificate_url text,
  br_certificate_path text,

  notes text,
  registered_at timestamptz NOT NULL DEFAULT now(),
  registered_by uuid REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id)
);

-- The registered details are the ones that go on a tax document, so a blank
-- is refused rather than printed as an empty line.
ALTER TABLE public.customer_vat_details
  DROP CONSTRAINT IF EXISTS customer_vat_details_not_blank;
ALTER TABLE public.customer_vat_details
  ADD CONSTRAINT customer_vat_details_not_blank CHECK (
    btrim(registered_name) <> ''
    AND btrim(vat_registration_number) <> ''
    AND btrim(business_registration_number) <> ''
    AND btrim(billing_address) <> ''
  );

CREATE INDEX IF NOT EXISTS idx_customer_vat_active
  ON public.customer_vat_details (customer_id) WHERE is_active;

ALTER TABLE public.customer_vat_details ENABLE ROW LEVEL SECURITY;

-- Scoped the same way the customer is: a rep sees the VAT details of the
-- customers they may act for, and nobody else's.
DROP POLICY IF EXISTS customer_vat_read ON public.customer_vat_details;
CREATE POLICY customer_vat_read ON public.customer_vat_details
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.customers c
     WHERE c.id = customer_id AND public.can_write_agency(c.agency_id)
  ));

DROP POLICY IF EXISTS customer_vat_write ON public.customer_vat_details;
CREATE POLICY customer_vat_write ON public.customer_vat_details
  FOR ALL TO authenticated
  USING (
    public.has_permission('vat.register_customer')
    AND EXISTS (
      SELECT 1 FROM public.customers c
       WHERE c.id = customer_id AND public.can_write_agency(c.agency_id)
    )
  )
  WITH CHECK (
    public.has_permission('vat.register_customer')
    AND EXISTS (
      SELECT 1 FROM public.customers c
       WHERE c.id = customer_id AND public.can_write_agency(c.agency_id)
    )
  );

-- ---------------------------------------------------------------------------
-- Permissions, so who may do this is a setting rather than a role in code.
-- ---------------------------------------------------------------------------
INSERT INTO public.role_permissions (role, permission, allowed)
SELECT roles.r::public.user_role, perms.p, false
  FROM (VALUES ('agent'), ('agency'), ('area_manager'), ('sales_manager')) AS roles(r),
       (VALUES ('vat.manage'), ('vat.register_customer')) AS perms(p)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.role_permissions rp
    WHERE rp.role = roles.r::public.user_role AND rp.permission = perms.p
 );

-- Registering a customer is day-to-day work an agency does; changing the
-- company's own VAT identity is not.
UPDATE public.role_permissions SET allowed = true
 WHERE permission = 'vat.register_customer'
   AND role IN ('agency'::public.user_role, 'area_manager'::public.user_role);
