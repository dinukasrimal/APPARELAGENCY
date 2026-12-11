import { supabase } from '@/integrations/supabase/client';
import type { VatPrintInfo } from '@/services/invoice-pdf.service';

/**
 * VAT invoicing.
 *
 * Two sets of details make a valid Sri Lankan tax invoice: ours, held once in
 * settings, and the customer's, held once per registered customer. Both are
 * copied onto the invoice when it is issued, because a tax document has to go
 * on saying what it said at the time.
 *
 * The serial number is never worked out here. It is taken by the database, in
 * the same transaction that writes the invoice, so two reps saving at once
 * cannot land on the same number and an abandoned save cannot leave a gap.
 * That is also why a tax invoice cannot be raised offline: see
 * `checkReadyToIssue` below.
 */

export interface VatSettings {
  enabled: boolean;
  registeredName: string | null;
  tradeName: string | null;
  address: string | null;
  vatRegistrationNumber: string | null;
  businessRegistrationNumber: string | null;
  taxIdentificationNumber: string | null;
  phone: string | null;
  email: string | null;
  vatRate: number;
  pricesIncludeVat: boolean;
  invoiceNumberTemplate: string;
  invoiceNumberPad: number;
  restartSeriesYearly: boolean;
  invoiceFooterNote: string | null;
}

export interface CustomerVatDetails {
  customerId: string;
  isActive: boolean;
  registeredName: string;
  vatRegistrationNumber: string;
  businessRegistrationNumber: string;
  billingAddress: string;
  contactPhone: string | null;
  contactEmail: string | null;
  vatCertificateUrl: string | null;
  vatCertificatePath: string | null;
  brCertificateUrl: string | null;
  brCertificatePath: string | null;
  notes: string | null;
  registeredAt: string;
}

const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
};

const num = (v: unknown, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

// ---------------------------------------------------------------------------
// Our own details
// ---------------------------------------------------------------------------

export async function loadVatSettings(): Promise<VatSettings> {
  const { data, error } = await supabase.from('vat_settings').select('*').maybeSingle();
  if (error) throw error;

  return {
    enabled: Boolean(data?.vat_invoicing_enabled),
    registeredName: str(data?.registered_name),
    tradeName: str(data?.trade_name),
    address: str(data?.address),
    vatRegistrationNumber: str(data?.vat_registration_number),
    businessRegistrationNumber: str(data?.business_registration_number),
    taxIdentificationNumber: str(data?.tax_identification_number),
    phone: str(data?.phone),
    email: str(data?.email),
    vatRate: num(data?.vat_rate, 18),
    pricesIncludeVat: data?.prices_include_vat !== false,
    invoiceNumberTemplate: str(data?.invoice_number_template) ?? 'TAX/{YYYY}/{SEQ}',
    invoiceNumberPad: num(data?.invoice_number_pad, 6),
    restartSeriesYearly: data?.restart_series_yearly !== false,
    invoiceFooterNote: str(data?.invoice_footer_note),
  };
}

export async function saveVatSettings(s: VatSettings, userId: string): Promise<void> {
  const { error } = await supabase
    .from('vat_settings')
    .update({
      vat_invoicing_enabled: s.enabled,
      registered_name: s.registeredName,
      trade_name: s.tradeName,
      address: s.address,
      vat_registration_number: s.vatRegistrationNumber,
      business_registration_number: s.businessRegistrationNumber,
      tax_identification_number: s.taxIdentificationNumber,
      phone: s.phone,
      email: s.email,
      vat_rate: s.vatRate,
      prices_include_vat: s.pricesIncludeVat,
      invoice_number_template: s.invoiceNumberTemplate,
      invoice_number_pad: s.invoiceNumberPad,
      restart_series_yearly: s.restartSeriesYearly,
      invoice_footer_note: s.invoiceFooterNote,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    })
    .eq('id', true);
  if (error) throw error;
}

/**
 * What is still missing before a valid tax invoice can be issued.
 *
 * The same rules the database enforces, stated here so the screen can say so
 * before somebody tries, rather than after.
 */
export function missingCompanyDetails(s: VatSettings): string[] {
  const out: string[] = [];
  if (!s.registeredName) out.push('the registered name of the company');
  if (!s.vatRegistrationNumber) out.push('the VAT registration number');
  if (!s.address) out.push('the registered address');
  if (!s.businessRegistrationNumber) out.push('the business registration number');
  if (!s.invoiceNumberTemplate.includes('{SEQ}'))
    out.push('a number format containing {SEQ}');
  return out;
}

/** What the serial will look like, for showing next to the format field. */
export function previewInvoiceNumber(s: VatSettings, seq = 1, when = new Date()): string {
  const yyyy = String(when.getFullYear());
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return s.invoiceNumberTemplate
    .replace('{MON}', MONTHS[when.getMonth()])
    .replace('{YYYY}', yyyy)
    .replace('{YY}', yyyy.slice(2))
    .replace('{MM}', String(when.getMonth() + 1).padStart(2, '0'))
    .replace('{SEQ}', String(seq).padStart(Math.max(s.invoiceNumberPad, 1), '0'));
}

/**
 * Make the next tax invoice carry this number, e.g. to continue a series
 * already used before this app. The server only lets the run move forward.
 */
export async function setNextInvoiceNumber(nextNumber: number): Promise<void> {
  const { error } = await supabase.rpc('set_vat_next_invoice_number', { next_number: nextNumber });
  if (error) throw error;
}

/** Where the run currently stands, for head office. */
export async function loadSeriesPosition(): Promise<{ seriesKey: string; lastNumber: number }[]> {
  const { data, error } = await supabase
    .from('vat_invoice_counters')
    .select('series_key, last_number')
    .order('series_key', { ascending: false });
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    seriesKey: String(r.series_key),
    lastNumber: num(r.last_number, 0),
  }));
}

// ---------------------------------------------------------------------------
// The customer's details
// ---------------------------------------------------------------------------

const mapCustomer = (r: Record<string, unknown>): CustomerVatDetails => ({
  customerId: String(r.customer_id),
  isActive: Boolean(r.is_active),
  registeredName: String(r.registered_name ?? ''),
  vatRegistrationNumber: String(r.vat_registration_number ?? ''),
  businessRegistrationNumber: String(r.business_registration_number ?? ''),
  billingAddress: String(r.billing_address ?? ''),
  contactPhone: str(r.contact_phone),
  contactEmail: str(r.contact_email),
  vatCertificateUrl: str(r.vat_certificate_url),
  vatCertificatePath: str(r.vat_certificate_path),
  brCertificateUrl: str(r.br_certificate_url),
  brCertificatePath: str(r.br_certificate_path),
  notes: str(r.notes),
  registeredAt: String(r.registered_at ?? ''),
});

export async function loadCustomerVat(customerId: string): Promise<CustomerVatDetails | null> {
  const { data, error } = await supabase
    .from('customer_vat_details')
    .select('*')
    .eq('customer_id', customerId)
    .maybeSingle();
  if (error) throw error;
  return data ? mapCustomer(data as Record<string, unknown>) : null;
}

/** Every registered customer, so the list can show who is registered. */
export async function loadRegisteredCustomerIds(): Promise<Map<string, boolean>> {
  const { data, error } = await supabase
    .from('customer_vat_details')
    .select('customer_id, is_active');
  if (error) throw error;
  return new Map(
    ((data ?? []) as Record<string, unknown>[]).map((r) => [
      String(r.customer_id),
      Boolean(r.is_active),
    ]),
  );
}

export async function saveCustomerVat(
  details: CustomerVatDetails,
  userId: string,
): Promise<void> {
  const { error } = await supabase.from('customer_vat_details').upsert(
    [
      {
        customer_id: details.customerId,
        is_active: details.isActive,
        registered_name: details.registeredName.trim(),
        vat_registration_number: details.vatRegistrationNumber.trim(),
        business_registration_number: details.businessRegistrationNumber.trim(),
        billing_address: details.billingAddress.trim(),
        contact_phone: details.contactPhone,
        contact_email: details.contactEmail,
        vat_certificate_url: details.vatCertificateUrl,
        vat_certificate_path: details.vatCertificatePath,
        br_certificate_url: details.brCertificateUrl,
        br_certificate_path: details.brCertificatePath,
        notes: details.notes,
        registered_by: userId,
        updated_at: new Date().toISOString(),
        updated_by: userId,
      },
    ],
    { onConflict: 'customer_id' },
  );
  if (error) throw error;
}

/** What is still missing on the customer's side. */
export function missingCustomerDetails(d: Partial<CustomerVatDetails>): string[] {
  const out: string[] = [];
  if (!d.registeredName?.trim()) out.push('the registered name');
  if (!d.vatRegistrationNumber?.trim()) out.push('the VAT registration number');
  if (!d.businessRegistrationNumber?.trim()) out.push('the business registration number');
  if (!d.billingAddress?.trim()) out.push('the billing address');
  if (!d.vatCertificateUrl) out.push('the VAT certificate');
  if (!d.brCertificateUrl) out.push('the business registration certificate');
  return out;
}

// ---------------------------------------------------------------------------
// VAT on a total
// ---------------------------------------------------------------------------

export interface VatBreakdown {
  taxable: number;
  vat: number;
  total: number;
}

/**
 * Split a total into its taxable amount and its tax.
 *
 * Mirrors what the database trigger does, so the screen can show the customer
 * the same figures before the invoice is saved. The database remains the
 * authority: these are for display.
 */
export function vatBreakdown(total: number, rate: number, inclusive: boolean): VatBreakdown {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  if (inclusive) {
    const taxable = round2(total / (1 + rate / 100));
    return { taxable, vat: round2(total - taxable), total: round2(total) };
  }
  const vat = round2((total * rate) / 100);
  return { taxable: round2(total), vat, total: round2(total + vat) };
}

// ---------------------------------------------------------------------------
// The mandatory sync
// ---------------------------------------------------------------------------

export interface IssueReadiness {
  ready: boolean;
  /** Shown to the rep when it is not ready. */
  reasons: string[];
  settings: VatSettings | null;
  customer: CustomerVatDetails | null;
}

/**
 * Check, against the server, that a tax invoice can be issued right now.
 *
 * Deliberately re-reads both sets of details rather than trusting anything
 * cached on the device: the point is to prove the server is reachable at the
 * moment of issuing, because that is where the serial number comes from. If
 * this fails the invoice must not be saved as a tax invoice at all, since an
 * unnumbered tax invoice is not a tax invoice.
 */
export async function checkReadyToIssue(customerId: string): Promise<IssueReadiness> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ready: false,
      reasons: ['This device is offline. A tax invoice needs its number from the server.'],
      settings: null,
      customer: null,
    };
  }

  let settings: VatSettings;
  let customer: CustomerVatDetails | null;
  try {
    [settings, customer] = await Promise.all([loadVatSettings(), loadCustomerVat(customerId)]);
  } catch (error) {
    return {
      ready: false,
      reasons: [
        `Could not reach the server to take an invoice number: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
      settings: null,
      customer: null,
    };
  }

  const reasons: string[] = [];

  if (!settings.enabled) reasons.push('VAT invoicing is switched off in Settings.');
  for (const missing of missingCompanyDetails(settings)) {
    reasons.push(`Settings is missing ${missing}.`);
  }

  if (!customer) {
    reasons.push('This customer is not registered for VAT.');
  } else if (!customer.isActive) {
    reasons.push('This customer’s VAT registration is switched off.');
  } else {
    for (const missing of missingCustomerDetails(customer)) {
      reasons.push(`The customer record is missing ${missing}.`);
    }
  }

  return { ready: reasons.length === 0, reasons, settings, customer };
}

/**
 * The snapshot written onto the invoice. Both sides of the document, frozen at
 * the moment of issue.
 */
export function vatSnapshotFor(settings: VatSettings, customer: CustomerVatDetails) {
  return {
    supplier: {
      registered_name: settings.registeredName,
      trade_name: settings.tradeName,
      address: settings.address,
      vat_registration_number: settings.vatRegistrationNumber,
      business_registration_number: settings.businessRegistrationNumber,
      tax_identification_number: settings.taxIdentificationNumber,
      phone: settings.phone,
      email: settings.email,
    },
    customer: {
      registered_name: customer.registeredName,
      vat_registration_number: customer.vatRegistrationNumber,
      business_registration_number: customer.businessRegistrationNumber,
      billing_address: customer.billingAddress,
      contact_phone: customer.contactPhone,
      contact_email: customer.contactEmail,
    },
    prices_include_vat: settings.pricesIncludeVat,
    footer_note: settings.invoiceFooterNote,
    issued_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Issuing
// ---------------------------------------------------------------------------

export type VatResolution =
  /** Not a VAT customer: an ordinary invoice, exactly as before. */
  | { mode: 'none' }
  /** Issue a tax invoice; these columns go on the insert. */
  | { mode: 'issue'; fields: { is_vat_invoice: true; vat_snapshot: unknown }; rate: number; pricesIncludeVat: boolean }
  /** A tax invoice is due but cannot be issued right now. Do not save. */
  | { mode: 'blocked'; reasons: string[] };

/**
 * Decide what kind of invoice this is, immediately before saving.
 *
 * `knownVatCustomer` is what the screen learnt when it loaded. It matters
 * because the decision has to be safe in both directions: an ordinary invoice
 * must still be possible on a poor connection, but a customer we already know
 * is VAT-registered must never quietly receive a non-tax invoice because a
 * check could not be made.
 */
export async function resolveVatForInvoice(
  customerId: string | null | undefined,
  knownVatCustomer: boolean,
): Promise<VatResolution> {
  if (!customerId) return { mode: 'none' };

  const readiness = await checkReadyToIssue(customerId);

  // The server answered and says this customer is not registered.
  if (readiness.settings !== null && readiness.customer === null) return { mode: 'none' };

  // The server could not be reached. Only a hold-up if we already know they
  // are a VAT customer.
  if (readiness.settings === null) {
    return knownVatCustomer
      ? { mode: 'blocked', reasons: readiness.reasons }
      : { mode: 'none' };
  }

  // Registered, but switched off and VAT invoicing is otherwise fine: treat as
  // an ordinary customer rather than refusing to bill them at all.
  if (readiness.customer && !readiness.customer.isActive) return { mode: 'none' };

  if (!readiness.ready || !readiness.customer) {
    return { mode: 'blocked', reasons: readiness.reasons };
  }

  return {
    mode: 'issue',
    fields: {
      is_vat_invoice: true,
      vat_snapshot: vatSnapshotFor(readiness.settings, readiness.customer),
    },
    rate: readiness.settings.vatRate,
    pricesIncludeVat: readiness.settings.pricesIncludeVat,
  };
}

/** Is this customer registered, as far as the server will say right now? */
export async function isVatCustomer(customerId: string): Promise<boolean> {
  try {
    const found = await loadCustomerVat(customerId);
    return found !== null && found.isActive;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

type Snap = Record<string, unknown>;
const optStr = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  return t ? t : undefined;
};

/**
 * The tax-invoice details to print, from a saved invoice row. Returns
 * undefined for an ordinary invoice, so callers can pass it straight through.
 * Everything comes from what was stored at issue, never from current settings.
 */
export function vatPrintInfoFromRow(row: Record<string, unknown> | null | undefined): VatPrintInfo | undefined {
  if (!row || row.is_vat_invoice !== true || !row.vat_invoice_number) return undefined;
  const snap = (row.vat_snapshot ?? {}) as Snap;
  const sup = (snap.supplier ?? {}) as Snap;
  const cus = (snap.customer ?? {}) as Snap;
  return {
    number: String(row.vat_invoice_number),
    rate: num(row.vat_rate, 0),
    taxable: num(row.vat_taxable_amount, 0),
    vatAmount: num(row.vat_amount, 0),
    pricesIncludeVat: snap.prices_include_vat !== false,
    supplier: {
      name: optStr(sup.registered_name) ?? '',
      tradeName: optStr(sup.trade_name),
      address: optStr(sup.address),
      vatNo: optStr(sup.vat_registration_number) ?? '',
      tin: optStr(sup.tax_identification_number),
      brn: optStr(sup.business_registration_number),
      phone: optStr(sup.phone),
      email: optStr(sup.email),
    },
    customer: {
      name: optStr(cus.registered_name) ?? '',
      address: optStr(cus.billing_address),
      vatNo: optStr(cus.vat_registration_number) ?? '',
      brn: optStr(cus.business_registration_number),
      phone: optStr(cus.contact_phone),
    },
    footerNote: optStr(snap.footer_note),
  };
}

/** Load the tax-invoice details for one invoice; undefined if it is not one. */
export async function loadVatPrintInfo(invoiceId: string): Promise<VatPrintInfo | undefined> {
  const { data, error } = await supabase
    .from('invoices')
    .select('is_vat_invoice, vat_invoice_number, vat_rate, vat_taxable_amount, vat_amount, vat_snapshot')
    .eq('id', invoiceId)
    .maybeSingle();
  if (error) throw error;
  return vatPrintInfoFromRow(data as unknown as Record<string, unknown> | null);
}
