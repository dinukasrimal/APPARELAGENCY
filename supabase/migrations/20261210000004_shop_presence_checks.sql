-- "Are you at the shop?" asked when work is recorded, and the rack photo that
-- has to back a yes.
--
-- Asked on a sales order, a non-productive visit, a collection and a delivery.
-- The answer is kept whichever way it goes: a no is itself worth seeing in the
-- activity log, so the record is evidence either way rather than only when a
-- photo exists.

CREATE TABLE IF NOT EXISTS public.shop_presence_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  document_type text NOT NULL CHECK (
    document_type IN ('sales_order', 'non_productive_visit', 'collection', 'delivery')
  ),
  -- The order, visit, collection or delivery this was asked for. Nullable only
  -- so a check is never lost if the document id cannot be read back.
  document_id uuid,
  customer_id uuid,
  customer_name text,
  in_shop boolean NOT NULL,
  rack_photo text,
  latitude double precision,
  longitude double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A yes without a photo is exactly what this feature exists to prevent, so
  -- the database refuses it rather than trusting the screen to.
  CONSTRAINT rack_photo_required_when_in_shop
    CHECK (in_shop = false OR rack_photo IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_shop_presence_agency_day
  ON public.shop_presence_checks (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_presence_document
  ON public.shop_presence_checks (document_type, document_id);
CREATE INDEX IF NOT EXISTS idx_shop_presence_user_day
  ON public.shop_presence_checks (user_id, created_at DESC);

ALTER TABLE public.shop_presence_checks ENABLE ROW LEVEL SECURITY;

-- Readable by whoever may see that agency's work: the agency itself, its area
-- manager, head office.
DROP POLICY IF EXISTS "read shop presence for your agencies" ON public.shop_presence_checks;
CREATE POLICY "read shop presence for your agencies"
  ON public.shop_presence_checks FOR SELECT TO authenticated
  USING (public.can_write_agency(agency_id));

-- Written only in your own name, and only for an agency you work in, so one
-- person cannot file a shop visit as somebody else.
DROP POLICY IF EXISTS "record your own shop presence" ON public.shop_presence_checks;
CREATE POLICY "record your own shop presence"
  ON public.shop_presence_checks FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.can_write_agency(agency_id));
