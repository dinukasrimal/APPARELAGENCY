// Sends a purchase order to head office's WhatsApp group as a spreadsheet.
//
// Replaces the text.lk SMS, which only carried a link to a PDF. Head office
// re-keys these orders, so they get an .xlsx they can open and work from.
//
// Everything happens here rather than in the app: an agent on a phone may lose
// signal the moment the order is saved, and the order still has to go out.
// The caller sends an id and nothing else.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as XLSX from 'https://esm.sh/xlsx@0.18.5';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const WHAPI_TOKEN = Deno.env.get('WHAPI_TOKEN') ?? '';
const WHAPI_BASE = Deno.env.get('WHAPI_BASE_URL') ?? 'https://gate.whapi.cloud';
const BUCKET = 'invoice-pdfs';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface Item {
  product_name: string | null;
  color: string | null;
  size: string | null;
  quantity: number | null;
  unit_price: number | null;
  total: number | null;
}

const colomboDate = (iso?: string | null): string =>
  new Date(iso ?? Date.now()).toLocaleString('en-GB', {
    timeZone: 'Asia/Colombo',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });

const poReference = (id: string): string => id.slice(0, 8).toUpperCase();

/**
 * One sheet laid out the way head office reads an order: who sent it and when
 * at the top, then the lines, then the total. Column widths are set because an
 * unformatted sheet of truncated product names is no better than the PDF was.
 */
const buildWorkbook = (
  reference: string,
  agencyName: string,
  createdAt: string | null,
  notes: string | null,
  items: Item[],
): Uint8Array => {
  const rows: Array<Array<string | number | null>> = [
    ['PURCHASE ORDER'],
    ['Agency', agencyName],
    ['Order reference', reference],
    ['Raised', colomboDate(createdAt)],
  ];
  if (notes && notes.trim()) rows.push(['Notes', notes.trim()]);
  rows.push([]);
  rows.push(['#', 'Product', 'Colour', 'Size', 'Quantity', 'Unit price', 'Line total']);

  let units = 0;
  let value = 0;
  items.forEach((item, index) => {
    const quantity = Number(item.quantity ?? 0);
    const unitPrice = Number(item.unit_price ?? 0);
    const lineTotal = Number(item.total ?? quantity * unitPrice);
    units += quantity;
    value += lineTotal;
    rows.push([
      index + 1,
      item.product_name ?? '',
      item.color ?? '',
      item.size ?? '',
      quantity,
      unitPrice,
      lineTotal,
    ]);
  });

  rows.push([]);
  rows.push(['', 'TOTAL', '', '', units, '', value]);

  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [
    { wch: 5 }, { wch: 46 }, { wch: 16 }, { wch: 10 },
    { wch: 10 }, { wch: 12 }, { wch: 14 },
  ];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Purchase Order');
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
};

const caption = (
  reference: string, agencyName: string, event: string,
  lineCount: number, units: number, total: number,
): string => {
  const headline = event === 'updated'
    ? `*Purchase order revised — ${agencyName}*`
    : `*New purchase order — ${agencyName}*`;
  return [
    headline,
    `Reference: ${reference}`,
    `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}, ${units} units`,
    `Total: LKR ${total.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    '',
    'The spreadsheet is attached.',
  ].join('\n');
};

const sendDocument = async (
  groupId: string, fileUrl: string, filename: string, text: string,
): Promise<void> => {
  const response = await fetch(`${WHAPI_BASE}/messages/document`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WHAPI_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: groupId,
      media: fileUrl,
      filename,
      mime_type: XLSX_MIME,
      caption: text,
    }),
  });

  if (!response.ok) {
    throw new Error(`WhAPI ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
};

/**
 * Who is asking.
 *
 * The service role below can read and send anything, so the caller's own token
 * decides what they are allowed to ask for: an agent may send their own
 * agency's order and nothing else, and only head office may list the groups.
 */
const callerOf = async (
  admin: ReturnType<typeof createClient>,
  req: Request,
): Promise<{ id: string; role: string; agencyId: string | null } | null> => {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return null;

  const { data: auth } = await admin.auth.getUser(token);
  if (!auth?.user) return null;

  const { data: profile } = await admin
    .from('profiles').select('role, agency_id').eq('id', auth.user.id).maybeSingle();
  if (!profile) return null;

  return { id: auth.user.id, role: String(profile.role), agencyId: profile.agency_id ?? null };
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

    const caller = await callerOf(admin, req);
    if (!caller) return json({ error: 'Not signed in' }, 401);

    // Setup helper for the settings screen: lists the WhatsApp groups with
    // their ids so one can be picked instead of typed. Sends nothing.
    if (body.list_groups === true) {
      if (caller.role !== 'superuser') return json({ ok: false, error: 'Head office only' }, 403);
      if (!WHAPI_TOKEN) return json({ ok: false, error: 'WHAPI_TOKEN is not set' }, 400);
      const probe = await fetch(`${WHAPI_BASE}/groups?count=100`, {
        headers: { Authorization: `Bearer ${WHAPI_TOKEN}`, Accept: 'application/json' },
      });
      const text = await probe.text();
      if (!probe.ok) return json({ ok: false, status: probe.status, response: text.slice(0, 300) }, 400);
      let parsed: { groups?: Array<{ id: string; name?: string; subject?: string }> } = {};
      try { parsed = JSON.parse(text); } catch { /* fall through to an empty list */ }
      return json({
        ok: true,
        groups: (parsed.groups ?? []).map((group) => ({
          id: group.id,
          name: group.name ?? group.subject ?? '(no name)',
        })),
      });
    }

    const purchaseOrderId: string | undefined = body.purchase_order_id;
    const event: string = body.event === 'updated' ? 'updated' : 'created';
    // A preview builds and uploads the spreadsheet but sends no message, so the
    // file can be checked before a real group ever sees one.
    const dryRun: boolean = body.dry_run === true;

    if (!purchaseOrderId) return json({ error: 'purchase_order_id is required' }, 400);

    const [{ data: order, error: orderError }, { data: items, error: itemsError }, { data: setting }] =
      await Promise.all([
        admin.from('purchase_orders')
          .select('id, agency_id, agency_name, total, notes, created_at')
          .eq('id', purchaseOrderId).maybeSingle(),
        admin.from('purchase_order_items')
          .select('product_name, color, size, quantity, unit_price, total')
          .eq('purchase_order_id', purchaseOrderId)
          .order('product_name'),
        admin.from('app_settings').select('value').eq('key', 'po_whatsapp_group_id').maybeSingle(),
      ]);

    if (orderError) throw orderError;
    if (itemsError) throw itemsError;
    if (!order) return json({ error: 'That purchase order does not exist' }, 404);

    // An agent may only send out their own agency's order. An area manager may
    // send one for any agency allocated to them. Head office may send any.
    if (caller.role !== 'superuser') {
      let allowed = order.agency_id === caller.agencyId;
      if (!allowed && caller.role === 'area_manager') {
        const { data: allocation } = await admin
          .from('area_manager_agencies')
          .select('agency_id')
          .eq('user_id', caller.id)
          .eq('agency_id', order.agency_id)
          .maybeSingle();
        allowed = !!allocation;
      }
      if (!allowed) return json({ error: 'That purchase order belongs to another agency' }, 403);
    }

    const reference = poReference(order.id);
    const agencyName = order.agency_name ?? 'Agency';
    const lines = (items ?? []) as Item[];

    const file = buildWorkbook(reference, agencyName, order.created_at, order.notes, lines);
    const path = `purchase-orders/${order.id}.xlsx`;

    const { error: uploadError } = await admin.storage
      .from(BUCKET)
      .upload(path, file, { contentType: XLSX_MIME, upsert: true });
    if (uploadError) throw new Error(`Could not store the spreadsheet: ${uploadError.message}`);

    // Cache-busted, because the file is overwritten in place when an order is
    // revised and WhAPI would otherwise fetch the version it saw before.
    const { data: published } = admin.storage.from(BUCKET).getPublicUrl(path);
    const fileUrl = `${published.publicUrl}?v=${Date.now()}`;

    const units = lines.reduce((sum, line) => sum + Number(line.quantity ?? 0), 0);
    const text = caption(reference, agencyName, event, lines.length, units, Number(order.total ?? 0));
    const filename = `PO-${reference}-${agencyName.replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-')}.xlsx`;

    const log = (status: string, detail?: string, groupId?: string | null) =>
      admin.from('po_whatsapp_log').insert({
        purchase_order_id: order.id,
        agency_id: order.agency_id,
        agency_name: agencyName,
        group_id: groupId ?? null,
        event,
        status,
        detail: detail ?? null,
        file_url: fileUrl,
      });

    if (dryRun) {
      return json({ ok: true, sent: false, dry_run: true, file_url: fileUrl, filename, caption: text });
    }

    const groupId = (setting?.value ?? '').trim();
    if (!groupId) {
      await log('skipped', 'No WhatsApp group has been chosen in Settings');
      return json({ ok: false, sent: false, error: 'No WhatsApp group has been chosen in Settings', file_url: fileUrl });
    }
    if (!WHAPI_TOKEN) {
      await log('failed', 'WHAPI_TOKEN is not configured', groupId);
      return json({ ok: false, sent: false, error: 'WHAPI_TOKEN is not configured', file_url: fileUrl });
    }

    try {
      await sendDocument(groupId, fileUrl, filename, text);
      await log('sent', null, groupId);
      return json({ ok: true, sent: true, group_id: groupId, file_url: fileUrl, filename });
    } catch (sendError) {
      const detail = sendError instanceof Error ? sendError.message : String(sendError);
      await log('failed', detail, groupId);
      // Deliberately 200: the caller needs to read why it did not go, and
      // supabase-js hides the body of a non-2xx reply behind a generic error.
      return json({ ok: false, sent: false, error: detail, file_url: fileUrl });
    }
  } catch (error) {
    console.error('send-purchase-order-whatsapp failed', error);
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
