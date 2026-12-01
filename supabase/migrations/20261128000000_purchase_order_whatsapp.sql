-- Purchase orders go to head office over WhatsApp instead of SMS.
--
-- The SMS route (text.lk) sent a short message with a link to a PDF. Head
-- office cannot work from a PDF — they re-type it to order. So the order now
-- goes out as a spreadsheet attached to a WhatsApp group, which they can open
-- and use directly.
--
-- The group is chosen in Settings and stored in app_settings, so there is no
-- new table for it. This migration only adds the delivery log, so a failed
-- send is visible instead of silent.

CREATE TABLE IF NOT EXISTS public.po_whatsapp_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  agency_id uuid REFERENCES public.agencies(id) ON DELETE SET NULL,
  agency_name text,
  group_id text,
  event text NOT NULL DEFAULT 'created' CHECK (event IN ('created', 'updated', 'test')),
  status text NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  detail text,
  file_url text,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_po_whatsapp_log_order
  ON public.po_whatsapp_log (purchase_order_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_po_whatsapp_log_sent
  ON public.po_whatsapp_log (sent_at DESC);

ALTER TABLE public.po_whatsapp_log ENABLE ROW LEVEL SECURITY;

-- Only head office reads it. Nothing writes through the API: the edge function
-- writes with the service role, which bypasses these policies.
DROP POLICY IF EXISTS "superuser reads po whatsapp log" ON public.po_whatsapp_log;
CREATE POLICY "superuser reads po whatsapp log"
  ON public.po_whatsapp_log FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

-- Describe the two settings this feature reads, so an administrator opening
-- app_settings directly can see what they are for.
INSERT INTO public.app_settings (key, value, description, updated_at)
VALUES
  ('po_whatsapp_group_id', '', 'WhatsApp group that receives the purchase order spreadsheet (WhAPI chat id, ends in @g.us)', now()),
  ('po_sms_enabled', 'false', 'Also send the old text.lk SMS notification for purchase orders', now())
ON CONFLICT (key) DO NOTHING;
