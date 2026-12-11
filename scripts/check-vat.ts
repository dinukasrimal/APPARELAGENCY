/**
 * Checks the VAT arithmetic and the readiness rules.
 *
 * The project has no test runner (see AGENTS.md), so this stands in for one.
 * Every expected figure below was worked out by hand first.
 *
 *   npx tsx scripts/check-vat.ts
 */
import {
  vatBreakdown,
  missingCompanyDetails,
  missingCustomerDetails,
  previewInvoiceNumber,
  type VatSettings,
  type CustomerVatDetails,
} from '../src/services/vat.service';

let failures = 0;
const check = (label: string, got: unknown, expected: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`}`,
  );
};

const settings: VatSettings = {
  enabled: true,
  registeredName: 'DAG APPAREL (PVT) LTD',
  tradeName: null,
  address: 'Mapalagama',
  vatRegistrationNumber: '114050123-7000',
  businessRegistrationNumber: 'PV 12345',
  taxIdentificationNumber: null,
  phone: null,
  email: null,
  vatRate: 18,
  pricesIncludeVat: true,
  invoiceNumberTemplate: 'TAX/{YYYY}/{SEQ}',
  invoiceNumberPad: 6,
  restartSeriesYearly: true,
  invoiceFooterNote: null,
};

const customer: CustomerVatDetails = {
  customerId: 'c1',
  isActive: true,
  registeredName: 'SAMPLE TRADERS (PVT) LTD',
  vatRegistrationNumber: '999888777-7000',
  businessRegistrationNumber: 'PV 99887',
  billingAddress: 'Galle Road, Colombo 3',
  contactPhone: null,
  contactEmail: null,
  vatCertificateUrl: 'https://example.invalid/vat.pdf',
  vatCertificatePath: 'vat.pdf',
  brCertificateUrl: 'https://example.invalid/br.pdf',
  brCertificatePath: 'br.pdf',
  notes: null,
  registeredAt: '',
};

// ---------------------------------------------------------------------------
// The tax, worked out of a VAT-inclusive price
// ---------------------------------------------------------------------------
{
  // 11,800 at 18% inclusive: 11,800 / 1.18 = 10,000 exactly.
  const b = vatBreakdown(11800, 18, true);
  check('inclusive: taxable', b.taxable, 10000);
  check('inclusive: vat', b.vat, 1800);
  check('inclusive: the customer still pays the quoted price', b.total, 11800);
  check('inclusive: the parts add back to the total', b.taxable + b.vat, 11800);
}
{
  // A total that does not divide cleanly. 76,000 / 1.18 = 64,406.779...
  const b = vatBreakdown(76000, 18, true);
  check('inclusive: rounded taxable', b.taxable, 64406.78);
  check('inclusive: vat is the remainder, not a second rounding', b.vat, 11593.22);
  check('inclusive: still adds back exactly', b.taxable + b.vat, 76000);
}
{
  const b = vatBreakdown(10000, 18, false);
  check('exclusive: taxable is the price', b.taxable, 10000);
  check('exclusive: vat added', b.vat, 1800);
  check('exclusive: the customer pays more', b.total, 11800);
}
{
  const b = vatBreakdown(5000, 0, true);
  check('a zero rate leaves the whole amount taxable', b.taxable, 5000);
  check('and no tax', b.vat, 0);
}
{
  // 1 cent, inclusive: the tax rounds to zero but nothing may be invented.
  const b = vatBreakdown(0.01, 18, true);
  check('a one-cent bill still adds back', b.taxable + b.vat, 0.01);
}

// ---------------------------------------------------------------------------
// The serial number's shape
// ---------------------------------------------------------------------------
{
  const when = new Date(2026, 11, 10);
  check('default format', previewInvoiceNumber(settings, 1, when), 'TAX/2026/000001');
  check('a later number', previewInvoiceNumber(settings, 1430, when), 'TAX/2026/001430');
  check(
    'a month and short year',
    previewInvoiceNumber({ ...settings, invoiceNumberTemplate: 'INV-{YY}{MM}-{SEQ}', invoiceNumberPad: 4 }, 7, when),
    'INV-2612-0007',
  );
  check(
    'a number wider than the padding is not cut',
    previewInvoiceNumber({ ...settings, invoiceNumberPad: 3 }, 12345, when),
    'TAX/2026/12345',
  );
}

// ---------------------------------------------------------------------------
// What stops an invoice being issued
// ---------------------------------------------------------------------------
check('a complete company has nothing missing', missingCompanyDetails(settings), []);
check(
  'no VAT number is caught',
  missingCompanyDetails({ ...settings, vatRegistrationNumber: null }),
  ['the VAT registration number'],
);
check(
  'no registered name or address is caught',
  missingCompanyDetails({ ...settings, registeredName: null, address: null }).length,
  2,
);
check(
  'a format without {SEQ} is caught',
  missingCompanyDetails({ ...settings, invoiceNumberTemplate: 'TAX/{YYYY}' }),
  ['a number format containing {SEQ}'],
);

check('a complete customer has nothing missing', missingCustomerDetails(customer), []);
check(
  'a missing VAT certificate is caught',
  missingCustomerDetails({ ...customer, vatCertificateUrl: null }),
  ['the VAT certificate'],
);
check(
  'a missing BR certificate is caught',
  missingCustomerDetails({ ...customer, brCertificateUrl: null }),
  ['the business registration certificate'],
);
check(
  'a blank registered name is caught, not just an absent one',
  missingCustomerDetails({ ...customer, registeredName: '   ' }),
  ['the registered name'],
);
check(
  'an empty record lists everything that is needed',
  missingCustomerDetails({}).length,
  6,
);

console.log(failures === 0 ? '\nAll VAT checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
