import { supabase } from '@/integrations/supabase/client';
import { generateAndUploadPurchaseOrderPdf } from '@/services/invoice-pdf.service';
import { sendSMS, SmsTemplates } from '@/services/sms.service';

/**
 * Getting a purchase order to head office.
 *
 * It travels as a spreadsheet attached to the WhatsApp group chosen in
 * Settings — head office re-keys these orders, and they could not do that from
 * the SMS link to a PDF that this used to send.
 *
 * The spreadsheet itself is built and sent server-side from the order id, so a
 * phone that loses signal straight after saving cannot swallow the order.
 *
 * The old text.lk SMS is still here, switched off unless `po_sms_enabled` is
 * set to 'true' in Settings. Its PDF is only generated when it is on, since
 * nothing else in the app reads that file.
 */

export interface PurchaseOrderLine {
  productName: string;
  color: string;
  size: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface PurchaseOrderDeliveryInput {
  purchaseOrderId: string;
  event: 'created' | 'updated';
  agencyName: string;
  total: number;
  items: PurchaseOrderLine[];
  gpsLat?: number;
  gpsLng?: number;
}

export interface PurchaseOrderDeliveryResult {
  whatsapp: 'sent' | 'skipped' | 'failed';
  detail?: string;
}

const readSetting = async (key: string): Promise<string> => {
  const { data } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle();
  return (data?.value ?? '').trim();
};

/** The old SMS route. Fire-and-forget: WhatsApp is what has to arrive. */
const sendLegacySms = async (input: PurchaseOrderDeliveryInput): Promise<void> => {
  const phones = (await readSetting('po_notification_phones'))
    .split(',').map(phone => phone.trim()).filter(Boolean);
  if (phones.length === 0) return;

  const pdfUrl = await generateAndUploadPurchaseOrderPdf({
    purchaseOrderId: input.purchaseOrderId,
    agencyName: input.agencyName,
    date: new Date().toLocaleDateString('en-LK', { timeZone: 'Asia/Colombo' }),
    items: input.items,
    subtotal: input.total,
    discountAmount: 0,
    total: input.total,
    gpsLat: input.gpsLat,
    gpsLng: input.gpsLng,
  });

  const reference = input.purchaseOrderId.slice(0, 8).toUpperCase();
  const message = input.event === 'updated'
    ? SmsTemplates.purchaseOrderUpdated(input.agencyName, reference, input.total, pdfUrl ?? undefined)
    : SmsTemplates.purchaseOrderCreated(input.agencyName, reference, input.total, pdfUrl ?? undefined);

  await Promise.all(phones.map(phone => sendSMS(phone, message)));
};

export async function deliverPurchaseOrder(
  input: PurchaseOrderDeliveryInput,
): Promise<PurchaseOrderDeliveryResult> {
  // Started first so the SMS, when it is on, is not waiting behind it.
  const whatsapp = supabase.functions.invoke('send-purchase-order-whatsapp', {
    body: { purchase_order_id: input.purchaseOrderId, event: input.event },
  });

  readSetting('po_sms_enabled')
    .then(enabled => (enabled === 'true' ? sendLegacySms(input) : undefined))
    .catch(error => console.error('[PO] Legacy SMS failed', error));

  try {
    const { data, error } = await whatsapp;
    if (error) throw error;

    const result = data as { sent?: boolean; error?: string } | null;
    if (result?.sent) return { whatsapp: 'sent' };
    return { whatsapp: result?.error ? 'failed' : 'skipped', detail: result?.error };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('[PO] WhatsApp delivery failed', detail);
    return { whatsapp: 'failed', detail };
  }
}
