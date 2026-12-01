// The "what to order" report.
//
// For each agency that is due one, works out every product/size whose stock
// has fallen below the minimum head office set, and posts the shortfall to
// that agency's WhatsApp group through WhAPI.
//
// The stock figures must agree with the Inventory screen, so the name and size
// normalisation below is a direct copy of the rules in
// src/services/external-inventory.service.ts. If those rules change, change
// them here too — two products that look identical to a person have to be one
// line in both places, or the report asks for stock the agency already has.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const WHAPI_TOKEN = Deno.env.get('WHAPI_TOKEN') ?? '';
const WHAPI_BASE = Deno.env.get('WHAPI_BASE_URL') ?? 'https://gate.whapi.cloud';

// ── the app's stock grouping, copied verbatim in behaviour ─────────────────
const stripPackagingSuffix = (name: string): string =>
  name.replace(/\s*\([^)]*\)\s*$/, '').replace(/[\s-]+\d*\s*PACK\s*$/i, '').trim();

const SIZE_TOKEN = String.raw`XXXL|XXL|4XL|5XL|2XL|3XL|XS|XL|S|M|L|\d{1,3}\s*[-–]\s*\d{1,3}|\d{1,3}`;

const canonicalSizeToken = (token: string): string => {
  const t = token.toUpperCase().replace(/\s+/g, '').replace(/–/g, '-');
  if (t === 'XXL') return '2XL';
  if (t === 'XXXL') return '3XL';
  return t;
};

const BASE_NAME_ALIASES: Record<string, string> = {
  'BLACK VEST LESS': 'BLACK VEST SLEEVE LESS',
};

const normalizeBaseName = (name: string | null | undefined): string => {
  if (!name) return '';
  let base = stripPackagingSuffix(name.replace(/^\[[^\]]+\]\s*/, '').trim());
  base = base.replace(new RegExp(`[\\s-]+(?:${SIZE_TOKEN})$`, 'i'), '').trim();
  base = base.replace(/[-\s]+$/, '').trim();
  base = base.replace(/[-_\s]+/g, ' ').toUpperCase();
  return BASE_NAME_ALIASES[base] ?? base;
};

const normalizeSize = (size: string | null | undefined): string => {
  if (!size) return '';
  const s = size.toUpperCase().trim();
  if (s === 'DEFAULT' || s === 'MULTI' || /FREE\s*SIZE/.test(s) || /ONE\s*SIZE/.test(s)) return '';
  return canonicalSizeToken(s);
};

const extractSizeFromName = (name: string | null | undefined): string => {
  if (!name) return '';
  const match = stripPackagingSuffix(name)
    .match(new RegExp(`(?:^|[\\s-])(XXXL|XXL|4XL|5XL|2XL|3XL|XS|XL|S|M|L|\\d{1,3}\\s*[-–]\\s*\\d{1,3}|\\d{2,3})\\s*$`, 'i'));
  return match ? canonicalSizeToken(match[1]) : '';
};

const groupKey = (productName: string, size: string): string =>
  `name:${normalizeBaseName(productName)}|size:${normalizeSize(size) || extractSizeFromName(productName) || 'NOSIZE'}`;

interface Shortfall {
  product: string;
  size: string;
  minimum: number;
  current: number;
  order: number;
}

const buildMessage = (agencyName: string, lines: Shortfall[]): string => {
  const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Colombo' });
  const header = `*${agencyName} — stock to order*\n${today}\n`;

  if (lines.length === 0) {
    return `${header}\nEverything is at or above its minimum. Nothing to order.`;
  }

  // Grouped by product so a person reads one product and its sizes together.
  const byProduct = new Map<string, Shortfall[]>();
  lines.forEach((line) => {
    const list = byProduct.get(line.product) ?? [];
    list.push(line);
    byProduct.set(line.product, list);
  });

  const body = [...byProduct.entries()]
    .map(([product, rows]) => {
      const sizes = rows
        .sort((a, b) => b.order - a.order)
        .map((row) => `   ${row.size || '—'}: order *${row.order}*  (have ${row.current}, min ${row.minimum})`)
        .join('\n');
      return `• ${product}\n${sizes}`;
    })
    .join('\n');

  const totalUnits = lines.reduce((sum, line) => sum + line.order, 0);
  return `${header}\n${body}\n\n_${lines.length} lines, ${totalUnits} units in total._`;
};

const sendToWhatsApp = async (groupId: string, message: string): Promise<void> => {
  const response = await fetch(`${WHAPI_BASE}/messages/text`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WHAPI_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ to: groupId, body: message }),
  });

  if (!response.ok) {
    throw new Error(`WhAPI ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

    // Setup helpers. Neither sends anything: one proves the token works, the
    // other lists the WhatsApp groups with their ids so they can be pasted
    // against each agency instead of hunted for by hand.
    if (body.check === true || body.list_groups === true) {
      if (!WHAPI_TOKEN) return json({ ok: false, error: 'WHAPI_TOKEN is not set' }, 400);

      const path = body.list_groups === true ? '/groups?count=100' : '/health';
      const probe = await fetch(`${WHAPI_BASE}${path}`, {
        headers: { Authorization: `Bearer ${WHAPI_TOKEN}`, Accept: 'application/json' },
      });
      const text = await probe.text();
      let parsed: unknown = text;
      try { parsed = JSON.parse(text); } catch { /* keep the raw text */ }

      if (body.list_groups === true && probe.ok) {
        const groups = (parsed as { groups?: Array<{ id: string; name?: string; subject?: string }> })?.groups ?? [];
        return json({
          ok: true,
          groups: groups.map((group) => ({ id: group.id, name: group.name ?? group.subject ?? '(no name)' })),
        });
      }
      return json({ ok: probe.ok, status: probe.status, response: parsed });
    }
    const onlyAgencyId: string | undefined = body.agency_id;
    // A preview works out the report and returns it without sending or logging.
    const dryRun: boolean = body.dry_run === true;
    const triggeredBy = onlyAgencyId ? 'manual' : 'schedule';

    const { data: settings, error: settingsError } = await admin
      .from('agency_report_settings')
      .select('*, agencies(name)');
    if (settingsError) throw settingsError;

    const candidates = (settings || []).filter((setting: Record<string, unknown>) =>
      onlyAgencyId ? setting.agency_id === onlyAgencyId : true);

    const results: Array<Record<string, unknown>> = [];

    for (const setting of candidates) {
      const agencyId = setting.agency_id as string;
      const agencyName = (setting.agencies as { name?: string } | null)?.name ?? 'Agency';

      // On a schedule run the database decides who is due; a manual run is the
      // person deciding, so it skips that check.
      if (!onlyAgencyId) {
        const { data: due } = await admin.rpc('reorder_report_due', { setting });
        if (due !== true) continue;
      }

      const [{ data: minRows, error: minError }, { data: stockRows, error: stockError }] = await Promise.all([
        admin
          .from('agency_min_stock')
          .select('size, minimum_stock, products(name)')
          .eq('agency_id', agencyId)
          .gt('minimum_stock', 0),
        admin.rpc('agency_stock_by_line', { target_agency: agencyId }),
      ]);
      if (minError) throw minError;
      if (stockError) throw stockError;

      // Current stock, keyed exactly as the Inventory screen groups it.
      const stockByKey = new Map<string, number>();
      (stockRows || []).forEach((row: { product_name: string; size: string; quantity: number }) => {
        const key = groupKey(row.product_name, row.size);
        stockByKey.set(key, (stockByKey.get(key) ?? 0) + Number(row.quantity || 0));
      });

      const shortfalls: Shortfall[] = [];
      (minRows || []).forEach((row: Record<string, unknown>) => {
        const productName = (row.products as { name?: string } | null)?.name ?? '';
        const size = (row.size as string) ?? '';
        const minimum = Number(row.minimum_stock || 0);
        const current = stockByKey.get(groupKey(productName, size)) ?? 0;
        if (current < minimum) {
          shortfalls.push({ product: productName, size, minimum, current, order: minimum - current });
        }
      });

      shortfalls.sort((a, b) => b.order - a.order);
      const message = buildMessage(agencyName, shortfalls);

      if (dryRun) {
        results.push({ agency_id: agencyId, agency: agencyName, lines: shortfalls.length, message, sent: false });
        continue;
      }

      const groupId = setting.whatsapp_group_id as string | null;
      if (!groupId) {
        await admin.from('reorder_report_log').insert({
          agency_id: agencyId, line_count: shortfalls.length, status: 'skipped',
          detail: 'No WhatsApp group set for this agency', triggered_by: triggeredBy,
        });
        results.push({ agency_id: agencyId, agency: agencyName, skipped: 'no group' });
        continue;
      }

      try {
        if (!WHAPI_TOKEN) throw new Error('WHAPI_TOKEN is not configured');
        await sendToWhatsApp(groupId, message);

        await admin.from('reorder_report_log').insert({
          agency_id: agencyId, line_count: shortfalls.length, status: 'sent', triggered_by: triggeredBy,
        });
        await admin.from('agency_report_settings')
          .update({ last_sent_at: new Date().toISOString() })
          .eq('agency_id', agencyId);

        results.push({ agency_id: agencyId, agency: agencyName, lines: shortfalls.length, sent: true });
      } catch (sendError) {
        const detail = sendError instanceof Error ? sendError.message : String(sendError);
        await admin.from('reorder_report_log').insert({
          agency_id: agencyId, line_count: shortfalls.length, status: 'failed',
          detail, triggered_by: triggeredBy,
        });
        results.push({ agency_id: agencyId, agency: agencyName, error: detail });
      }
    }

    return json({ considered: candidates.length, results });
  } catch (error) {
    console.error('send-reorder-reports failed', error);
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
