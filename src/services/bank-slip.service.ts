/**
 * The People's Bank bulk-credit slip.
 *
 * One 150-character record per payee, fixed width, no separators. The layout
 * below was read off the bank's own accepted file (MONARAGALA January 2024,
 * 374 records, LKR 13,465,653.53) rather than guessed: every column position
 * here was verified against all 374 lines of it.
 *
 *   cols   width  field
 *    0-3      4   zero filler
 *    4-7      4   payee bank code
 *    8-10     3   payee branch code
 *   11-22    12   payee account number, zero-padded
 *   23-42    20   payee name, space-padded, TRUNCATED at 20
 *   43-44     2   transaction code ("23" on the sample)
 *   45-65    21   amount in cents, zero-padded, no decimal point
 *   66-68     3   currency ("SLR")
 *   69-72     4   payer bank code
 *   73-75     3   payer branch code
 *   76-87    12   payer account number, zero-padded
 *   88-107   20   payer name, space-padded
 *  108-122   15   payer town, space-padded
 *  123-137   15   narrative, space-padded ("2024 January")
 *  138-143    6   value date, YYMMDD
 *  144-149    6   zero filler
 *
 * A wrong figure here moves real money, so nothing in this file guesses: a
 * record that cannot be built correctly is reported as a problem and the slip
 * is withheld, rather than written with a plausible-looking substitute.
 */

export const SLIP_RECORD_LENGTH = 150;
export const PAYEE_NAME_WIDTH = 20;

export interface SlipPayerSettings {
  bankCode: string | null;
  branchCode: string | null;
  accountNumber: string | null;
  name: string | null;
  town: string | null;
  transactionCode: string;
  currency: string;
}

export interface SlipBankDetails {
  bankCode: string | null;
  branchCode: string | null;
  accountNumber: string | null;
  accountName: string | null;
}

/** One person to be paid. Amount is in rupees, as the payslip states it. */
export interface SlipPayee {
  userId: string;
  userName: string;
  amount: number;
  bank: SlipBankDetails;
}

export interface SlipProblem {
  userId: string | null;
  userName: string;
  problem: string;
}

export interface SlipLine {
  userId: string;
  userName: string;
  /** The name as it will reach the bank, after truncation. */
  bankName: string;
  truncated: boolean;
  amount: number;
  record: string;
}

export interface BankSlip {
  lines: SlipLine[];
  problems: SlipProblem[];
  /** Null when anything is wrong: a partial payment file is worse than none. */
  content: string | null;
  recordCount: number;
  totalAmount: number;
  narrative: string;
  valueDate: string;
  fileName: string;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Fixed width, space-padded, cut to length. */
const text = (value: string, width: number) => value.slice(0, width).padEnd(width, ' ');

/** Fixed width, zero-padded on the left. */
const digits = (value: string, width: number) => value.padStart(width, '0');

/**
 * Rupees to the slip's cents field. Rounded, never truncated, so a half-cent
 * cannot quietly cost somebody money, and checked against the field width.
 */
export const amountToCents = (amount: number): number => Math.round(amount * 100);

/** "2024 January", as the sample slip carries it. */
export const slipNarrative = (year: number, month: number): string =>
  `${year} ${MONTHS[month - 1] ?? ''}`.trim();

/** YYMMDD. */
export const slipValueDate = (date: Date): string => {
  const yy = String(date.getFullYear() % 100).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
};

const payerProblems = (payer: SlipPayerSettings): string[] => {
  const out: string[] = [];
  if (!payer.bankCode || !/^\d{4}$/.test(payer.bankCode)) out.push('the four-digit bank code');
  if (!payer.branchCode || !/^\d{3}$/.test(payer.branchCode)) out.push('the three-digit branch code');
  if (!payer.accountNumber || !/^\d{1,12}$/.test(payer.accountNumber)) out.push('the account number');
  if (!payer.name?.trim()) out.push('the account name');
  if (!payer.town?.trim()) out.push('the town');
  if (!/^.{2}$/.test(payer.transactionCode ?? '')) out.push('the two-character transaction code');
  if (!/^.{3}$/.test(payer.currency ?? '')) out.push('the three-character currency');
  return out;
};

const payeeProblems = (payee: SlipPayee): string[] => {
  const out: string[] = [];
  const { bankCode, branchCode, accountNumber, accountName } = payee.bank;

  if (!bankCode) out.push('No bank code.');
  else if (!/^\d{4}$/.test(bankCode)) out.push('The bank code must be exactly four digits.');

  if (!branchCode) out.push('No branch code.');
  else if (!/^\d{3}$/.test(branchCode)) out.push('The branch code must be exactly three digits.');

  if (!accountNumber) out.push('No account number.');
  else if (!/^\d{1,12}$/.test(accountNumber))
    out.push('The account number must be 1 to 12 digits, nothing else.');

  if (!accountName?.trim()) out.push('No account name.');

  const cents = amountToCents(payee.amount);
  if (!Number.isFinite(cents)) out.push('The net pay is not a number.');
  else if (cents <= 0) out.push('The net pay is zero or less, so there is nothing to transfer.');
  else if (String(cents).length > 21) out.push('The net pay is too large for the amount field.');

  return out;
};

/**
 * Build the slip. Returns the problems alongside the lines; `content` is null
 * unless every payee is complete, because a bank file missing a few people is
 * harder to notice than one that was never produced.
 */
export function buildBankSlip(
  payees: SlipPayee[],
  payer: SlipPayerSettings,
  period: { year: number; month: number },
  valueDate: Date,
): BankSlip {
  const narrative = slipNarrative(period.year, period.month);
  const dateField = slipValueDate(valueDate);
  const problems: SlipProblem[] = [];

  const payerFaults = payerProblems(payer);
  for (const missing of payerFaults) {
    problems.push({
      userId: null,
      userName: 'The company account',
      problem: `Payroll Settings is missing ${missing}.`,
    });
  }

  const lines: SlipLine[] = [];
  for (const payee of payees) {
    const faults = payeeProblems(payee);
    if (faults.length > 0) {
      for (const problem of faults) {
        problems.push({ userId: payee.userId, userName: payee.userName, problem });
      }
      continue;
    }

    // Every payee problem is reported above, but a record cannot be assembled
    // at all without the company's own details, so stop short of building one
    // rather than writing a line with gaps in it.
    if (payerFaults.length > 0) continue;

    const name = (payee.bank.accountName ?? '').trim();
    const record = [
      digits('', 4),
      payee.bank.bankCode!,
      payee.bank.branchCode!,
      digits(payee.bank.accountNumber!, 12),
      text(name, PAYEE_NAME_WIDTH),
      payer.transactionCode,
      digits(String(amountToCents(payee.amount)), 21),
      payer.currency,
      payer.bankCode!,
      payer.branchCode!,
      digits(payer.accountNumber!, 12),
      text((payer.name ?? '').trim(), 20),
      text((payer.town ?? '').trim(), 15),
      text(narrative, 15),
      dateField,
      digits('', 6),
    ].join('');

    // The bank rejects the whole file on a single malformed record, so this is
    // checked here rather than discovered at the counter.
    if (record.length !== SLIP_RECORD_LENGTH) {
      problems.push({
        userId: payee.userId,
        userName: payee.userName,
        problem: `The record came to ${record.length} characters instead of ${SLIP_RECORD_LENGTH}.`,
      });
      continue;
    }

    lines.push({
      userId: payee.userId,
      userName: payee.userName,
      bankName: name.slice(0, PAYEE_NAME_WIDTH),
      truncated: name.length > PAYEE_NAME_WIDTH,
      amount: payee.amount,
      record,
    });
  }

  if (payees.length === 0) {
    problems.push({
      userId: null,
      userName: 'This payroll run',
      problem: 'Nobody on the payroll has pay to transfer for this month.',
    });
  }

  const totalCents = lines.reduce((sum, l) => sum + amountToCents(l.amount), 0);

  return {
    lines,
    problems,
    content: problems.length === 0 && lines.length > 0 ? `${lines.map((l) => l.record).join('\r\n')}\r\n` : null,
    recordCount: lines.length,
    totalAmount: totalCents / 100,
    narrative,
    valueDate: dateField,
    fileName: `bank-slip-${period.year}-${String(period.month).padStart(2, '0')}.txt`,
  };
}

/** Split a built record back into its fields, for showing a line to a human. */
export function explainRecord(record: string) {
  return {
    bankCode: record.slice(4, 8),
    branchCode: record.slice(8, 11),
    accountNumber: record.slice(11, 23),
    payeeName: record.slice(23, 43),
    transactionCode: record.slice(43, 45),
    amount: Number(record.slice(45, 66)) / 100,
    currency: record.slice(66, 69),
    payerAccount: record.slice(69, 88),
    payerName: record.slice(88, 108),
    payerTown: record.slice(108, 123),
    narrative: record.slice(123, 138),
    valueDate: record.slice(138, 144),
  };
}
