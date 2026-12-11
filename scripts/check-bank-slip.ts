/**
 * Checks the bank-slip builder against the bank's own accepted file.
 *
 * The project has no test runner (see AGENTS.md), so this stands in for one.
 * It reads a real People's Bank slip that the bank accepted, rebuilds every
 * record from its own parsed fields, and requires the output to match byte for
 * byte. If the builder's column positions are wrong by even one character,
 * this fails.
 *
 *   npx tsx scripts/check-bank-slip.ts [path-to-slip.txt]
 *
 * With no path it runs the hand-written cases only, so it still works on a
 * machine that does not have the sample file.
 */
import { readFileSync, existsSync } from 'node:fs';
import {
  buildBankSlip,
  explainRecord,
  slipNarrative,
  slipValueDate,
  amountToCents,
  SLIP_RECORD_LENGTH,
  type SlipPayee,
  type SlipPayerSettings,
} from '../src/services/bank-slip.service';

let failures = 0;
const check = (label: string, got: unknown, expected: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`}`);
};

const payer: SlipPayerSettings = {
  bankCode: '7010',
  branchCode: '596',
  accountNumber: '000085150385',
  name: 'DAGAPPAREL (PVT)LTD',
  town: 'MAPALAGAMA',
  transactionCode: '23',
  currency: 'SLR',
};

const payee = (over: Partial<SlipPayee> = {}): SlipPayee => ({
  userId: 'u1',
  userName: 'Test Person',
  amount: 50719.74,
  bank: {
    bankCode: '7010',
    branchCode: '082',
    accountNumber: '000087193196',
    accountName: 'W A N PRIYADARSHANI',
  },
  ...over,
});

// ---------------------------------------------------------------------------
// Field helpers
// ---------------------------------------------------------------------------
check('narrative reads as the bank file does', slipNarrative(2024, 1), '2024 January');
check('narrative for December', slipNarrative(2026, 12), '2026 December');
check('value date is YYMMDD', slipValueDate(new Date(2024, 1, 12)), '240212');
check('value date pads single digits', slipValueDate(new Date(2026, 0, 5)), '260105');
check('rupees become cents', amountToCents(50719.74), 5071974);
check('a half cent rounds rather than vanishing', amountToCents(1234.565), 123457);

// ---------------------------------------------------------------------------
// One good record, field by field
// ---------------------------------------------------------------------------
{
  const slip = buildBankSlip([payee()], payer, { year: 2024, month: 1 }, new Date(2024, 1, 12));
  check('no problems on a complete payee', slip.problems, []);
  check('one record', slip.recordCount, 1);
  check('record is the bank width', slip.lines[0].record.length, SLIP_RECORD_LENGTH);
  check(
    'the record matches the bank file exactly',
    slip.lines[0].record,
    '00007010082000087193196W A N PRIYADARSHANI 23000000000000005071974SLR7010596000085150385DAGAPPAREL (PVT)LTD MAPALAGAMA     2024 January   240212000000',
  );
  check('total is the net pay', slip.totalAmount, 50719.74);
  check('file is named for the period', slip.fileName, 'bank-slip-2024-01.txt');
  check('records end CRLF as the bank file does', slip.content?.endsWith('\r\n'), true);

  const f = explainRecord(slip.lines[0].record);
  check('parsed amount round-trips', f.amount, 50719.74);
  check('parsed payee name', f.payeeName, 'W A N PRIYADARSHANI ');
  check('parsed currency', f.currency, 'SLR');
  check('parsed value date', f.valueDate, '240212');
}

// ---------------------------------------------------------------------------
// Padding, truncation, case
// ---------------------------------------------------------------------------
{
  const slip = buildBankSlip(
    [payee({ bank: { ...payee().bank, accountNumber: '12345', accountName: 'UPEKSHA HANSANI WIJEKOON' } })],
    payer,
    { year: 2024, month: 1 },
    new Date(2024, 1, 12),
  );
  check('a short account number is zero-padded to 12', slip.lines[0].record.slice(11, 23), '000000012345');
  check('a long name is cut at 20', slip.lines[0].bankName, 'UPEKSHA HANSANI WIJE');
  check('and the cut is reported', slip.lines[0].truncated, true);
  check('the cut name sits in its 20 columns', slip.lines[0].record.slice(23, 43), 'UPEKSHA HANSANI WIJE');
}
{
  const slip = buildBankSlip(
    [payee({ bank: { ...payee().bank, accountName: 'D M B Dissanayaka' } })],
    payer,
    { year: 2024, month: 1 },
    new Date(2024, 1, 12),
  );
  // The bank's own file carries mixed case, so we must not "tidy" it.
  check('mixed case is left alone', slip.lines[0].record.slice(23, 43), 'D M B Dissanayaka   ');
}

// ---------------------------------------------------------------------------
// Everything that must stop a file being produced
// ---------------------------------------------------------------------------
const refuses = (label: string, p: SlipPayee) => {
  const slip = buildBankSlip([p], payer, { year: 2024, month: 1 }, new Date(2024, 1, 12));
  check(label, { content: slip.content, records: slip.recordCount, problems: slip.problems.length > 0 }, {
    content: null, records: 0, problems: true,
  });
};

refuses('no bank code withholds the file', payee({ bank: { ...payee().bank, bankCode: null } }));
refuses('a three-digit bank code is refused', payee({ bank: { ...payee().bank, bankCode: '701' } }));
refuses('a four-digit branch code is refused', payee({ bank: { ...payee().bank, branchCode: '0821' } }));
refuses('no account number withholds the file', payee({ bank: { ...payee().bank, accountNumber: null } }));
refuses('a non-numeric account number is refused', payee({ bank: { ...payee().bank, accountNumber: '0008-7193' } }));
refuses('a 13-digit account number is refused', payee({ bank: { ...payee().bank, accountNumber: '1234567890123' } }));
refuses('no account name withholds the file', payee({ bank: { ...payee().bank, accountName: '   ' } }));
refuses('zero net pay is refused', payee({ amount: 0 }));
refuses('negative net pay is refused', payee({ amount: -100 }));

{
  const slip = buildBankSlip([], payer, { year: 2024, month: 1 }, new Date(2024, 1, 12));
  check('an empty run produces no file', { content: slip.content, problems: slip.problems.length }, { content: null, problems: 1 });
}
{
  const slip = buildBankSlip([payee()], { ...payer, accountNumber: null }, { year: 2024, month: 1 }, new Date(2024, 1, 12));
  check('a missing company account withholds the file', slip.content, null);
  check('and says so', slip.problems.some((p) => p.userName === 'The company account'), true);
}
{
  // One bad payee among good ones must stop the whole file, not quietly drop
  // that person from the payment run.
  const slip = buildBankSlip(
    [payee({ userId: 'a' }), payee({ userId: 'b', bank: { ...payee().bank, accountNumber: null } }), payee({ userId: 'c' })],
    payer,
    { year: 2024, month: 1 },
    new Date(2024, 1, 12),
  );
  check('one incomplete payee withholds the whole file', slip.content, null);
  check('the good records are still listed for review', slip.recordCount, 2);
  check('the problem names the person', slip.problems[0].userId, 'b');
}

// ---------------------------------------------------------------------------
// The real thing: rebuild the bank's own accepted file, byte for byte
// ---------------------------------------------------------------------------
const samplePath = process.argv[2];
if (samplePath && existsSync(samplePath)) {
  const raw = readFileSync(samplePath, 'latin1');
  const original = raw.split(/\r?\n/).filter((l) => l.length > 0);
  console.log(`\nrebuilding ${original.length} records from ${samplePath}`);

  let widthFaults = 0;
  let mismatches = 0;
  let sourceCents = 0;

  const payees: SlipPayee[] = [];
  for (const [i, line] of original.entries()) {
    if (line.length !== SLIP_RECORD_LENGTH) widthFaults += 1;
    const f = explainRecord(line);
    sourceCents += Number(line.slice(45, 66));
    payees.push({
      userId: `row-${i}`,
      userName: f.payeeName.trim(),
      amount: f.amount,
      bank: {
        bankCode: f.bankCode,
        branchCode: f.branchCode,
        accountNumber: f.accountNumber,
        accountName: f.payeeName.trimEnd(),
      },
    });
  }

  check('every source line is the expected width', widthFaults, 0);

  const slip = buildBankSlip(payees, payer, { year: 2024, month: 1 }, new Date(2024, 1, 12));
  check('every source record rebuilt', slip.recordCount, original.length);
  check('no problems found in the bank-accepted file', slip.problems, []);

  for (const [i, line] of original.entries()) {
    if (slip.lines[i]?.record !== line) {
      mismatches += 1;
      if (mismatches <= 3) {
        console.log(`  line ${i + 1} differs:\n    bank: ${line}\n    ours: ${slip.lines[i]?.record}`);
      }
    }
  }
  check('rebuilt records are byte-identical to the bank file', mismatches, 0);
  check('total matches the source to the cent', amountToCents(slip.totalAmount), sourceCents);
  console.log(`  total: LKR ${slip.totalAmount.toLocaleString('en-LK', { minimumFractionDigits: 2 })}`);
} else {
  console.log('\n(no sample slip given; skipped the byte-for-byte rebuild)');
}

console.log(failures === 0 ? '\nAll bank slip checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
