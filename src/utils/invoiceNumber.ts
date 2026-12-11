const COMPACT_INVOICE_NUMBER_PATTERN = /^[A-Z0-9]{3}\d{3,}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const getBaseAgencyInvoicePrefix = (agencyName?: string | null, agencyId?: string | null) => {
  const source = agencyName || agencyId || 'INV';
  const prefix = source.replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase();
  return prefix.padEnd(3, 'X');
};

export const getAgencyInvoicePrefix = (agencyName?: string | null, agencyId?: string | null) =>
  getBaseAgencyInvoicePrefix(agencyName, agencyId);

export const isCompactInvoiceNumber = (invoiceNumber?: string | null) =>
  Boolean(invoiceNumber?.match(COMPACT_INVOICE_NUMBER_PATTERN));

export const isUuid = (value?: string | null) => Boolean(value?.match(UUID_PATTERN));

export const formatInvoiceSequence = (prefix: string, sequence: number) =>
  `${prefix}${sequence < 1000 ? String(sequence).padStart(3, '0') : sequence}`;

export const getDisplayInvoiceNumber = (
  invoiceNumber: string | null | undefined,
  fallbackSequence: number,
  agencyName?: string | null,
  agencyId?: string | null
) => {
  if (isCompactInvoiceNumber(invoiceNumber)) return invoiceNumber;
  if (invoiceNumber && !isUuid(invoiceNumber)) return invoiceNumber;

  return formatInvoiceSequence(getAgencyInvoicePrefix(agencyName, agencyId), fallbackSequence);
};

// Invoice numbers are issued by the database (generate_invoice_number), from
// a fixed per-agency prefix and a locked counter. There is deliberately no
// client-side generator: working the number out on the phone is what let two
// reps saving at once collide, and what broke when an agency was renamed.
