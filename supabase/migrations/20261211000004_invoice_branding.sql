-- The company header printed on ordinary invoices (and sales and purchase
-- order PDFs). Tax invoices print the VAT-registered details from
-- vat_settings instead, because those are fixed by law.
CREATE TABLE IF NOT EXISTS public.invoice_branding (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  company_name text NOT NULL CHECK (btrim(company_name) <> ''),
  address text,
  phone text,
  email text,
  website text,
  -- Public URL of the logo PNG in storage; NULL means the app's built-in logo.
  logo_url text,
  -- The logo as plain black text art, for the .txt (dot-matrix) invoice.
  -- Worked out in the browser when the logo is uploaded, so printing never
  -- has to process an image.
  logo_text text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

-- Start from exactly what is printed today.
INSERT INTO public.invoice_branding (id, company_name, address, phone, email, website)
VALUES (true, 'DAG Clothing Pvt Ltd', 'Dag clothing Pvt Ltd Kandamuduna Thalalla Matara',
        '0412259525', 'order@dag-apparel.com', 'www.dag.lk')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.invoice_branding ENABLE ROW LEVEL SECURITY;

-- Everyone who prints an invoice needs to read it.
DROP POLICY IF EXISTS invoice_branding_read ON public.invoice_branding;
CREATE POLICY invoice_branding_read ON public.invoice_branding
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS invoice_branding_write ON public.invoice_branding;
CREATE POLICY invoice_branding_write ON public.invoice_branding
  FOR UPDATE TO authenticated
  USING (public.has_permission('invoice_branding.manage'))
  WITH CHECK (public.has_permission('invoice_branding.manage') AND updated_by = auth.uid());

REVOKE ALL ON public.invoice_branding FROM anon;

-- Head office has it implicitly; off for every other role until granted.
INSERT INTO public.role_permissions (role, permission, allowed)
SELECT r::public.user_role, 'invoice_branding.manage', false
  FROM (VALUES ('agent'), ('agency'), ('area_manager'), ('sales_manager')) AS roles(r)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.role_permissions rp
    WHERE rp.role = r::public.user_role AND rp.permission = 'invoice_branding.manage');
