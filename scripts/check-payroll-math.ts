/**
 * Hand-checks the payroll arithmetic.
 *
 * Run with: npx tsx scripts/check-payroll-math.ts
 *
 * There is no test runner in this project, so this stands in for one on the
 * single piece of logic where a mistake means paying someone the wrong amount.
 * Every expected number below was worked out by hand first, then compared.
 */
import { buildPayslips, tierFor, periodRange, type PayrollInputs } from '../src/services/payroll.service';

let failures = 0;
const check = (label: string, actual: unknown, expected: unknown) => {
  const ok = Math.abs(Number(actual) - Number(expected)) < 0.005 || actual === expected;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: got ${actual}, expected ${expected}`);
  if (!ok) failures += 1;
};

// --- the period helper -----------------------------------------------------
const feb = periodRange(2026, 2);
check('Feb 2026 starts', feb.from, '2026-02-01');
check('Feb 2026 ends on the 28th', feb.to, '2026-02-28');
check('Dec 2026 ends on the 31st', periodRange(2026, 12).to, '2026-12-31');

// --- tier selection --------------------------------------------------------
const tiers = [
  { id: 't80', userId: null, minPercent: 80, ratePercent: 1 },
  { id: 't90', userId: null, minPercent: 90, ratePercent: 1.5 },
  { id: 't100', userId: null, minPercent: 100, ratePercent: 2 },
];
check('120% lands in the 100% band', tierFor(tiers, 'u1', 120)?.minPercent, 100);
check('95% lands in the 90% band', tierFor(tiers, 'u1', 95)?.minPercent, 90);
check('80% exactly lands in the 80% band', tierFor(tiers, 'u1', 80)?.minPercent, 80);
check('79% reaches no band', tierFor(tiers, 'u1', 79), null);

// A person's own bands must beat the company ones entirely, not merge with them.
const mixed = [...tiers, { id: 'own', userId: 'u1', minPercent: 100, ratePercent: 5 }];
check('own band wins at 120%', tierFor(mixed, 'u1', 120)?.ratePercent, 5);
check('own scheme ignores company bands', tierFor(mixed, 'u1', 95), null);
check('someone else still uses company bands', tierFor(mixed, 'u2', 95)?.ratePercent, 1.5);

// --- a full payslip --------------------------------------------------------
// Worked by hand:
//   package = 50,000 + 8,000 + 4,000 + 3,000 = 65,000 ; required 26 days
//   present 24 days: 20 qualified, 4 short. 1 overridden, 2 excused, 1 unpaid.
//   paid days = 20 + 1 + 2 = 23  ->  factor 23/26 = 0.884615...
//   basic   50,000 x 0.884615 = 44,230.77
//   special  8,000 x 0.884615 =  7,076.92
//   food     4,000 x 0.884615 =  3,538.46
//   lodging  3,000 x 0.884615 =  2,653.85
//   deduction = 65,000 - 57,500.00 = 7,500.00
//   achievement 120,000 on a 100,000 target = 120% -> 2% -> 2,400 commission
//   EPF/ETF on payable basic only:
//     employee  8% of 44,230.77 = 3,538.46
//     employer 12% of 44,230.77 = 5,307.69
//     ETF       3% of 44,230.77 = 1,326.92
//   gross = 57,500.00 + 2,400 = 59,900.00
//   net   = 59,900.00 - 3,538.46 = 56,361.54
//   employer cost = 59,900.00 + 5,307.69 + 1,326.92 = 66,534.61
const day = (n: number, acts: number) => ({
  userId: 'u1',
  day: `2026-11-${String(n).padStart(2, '0')}`,
  clockedIn: true,
  activityCount: acts,
});

const activity = [
  ...Array.from({ length: 20 }, (_, i) => day(i + 1, 10)), // qualified
  day(21, 1), // overridden below
  day(22, 1), // excused
  day(23, 1), // excused
  day(24, 1), // unpaid
];

const input: PayrollInputs = {
  settings: {
    requiredWorkingDays: 26,
    excusedDaysAllowed: 2,
    epfEmployeeRate: 8,
    epfEmployerRate: 12,
    etfEmployerRate: 3,
  },
  userSettings: [
    {
      userId: 'u1',
      inPayroll: true,
      basicSalary: 50000,
      specialAllowance: 8000,
      foodAllowance: 4000,
      lodgingAllowance: 3000,
      mandatoryActivityCount: 5,
      excusedDaysAllowed: null,
      epfApplicable: true,
      etfApplicable: true,
    },
    // Not on our payroll: must not produce a payslip at all.
    {
      userId: 'u2',
      inPayroll: false,
      basicSalary: 90000,
      specialAllowance: 0,
      foodAllowance: 0,
      lodgingAllowance: 0,
      mandatoryActivityCount: 0,
      excusedDaysAllowed: null,
      epfApplicable: true,
      etfApplicable: true,
    },
  ],
  people: new Map([
    ['u1', { name: 'Test Rep', role: 'agent', agencyName: 'Test Agency' }],
    ['u2', { name: 'Contractor', role: 'agent', agencyName: 'Test Agency' }],
  ]),
  activity,
  overrides: [
    {
      id: 'o1',
      userId: 'u1',
      day: '2026-11-21',
      reason: 'Stock take at the warehouse',
      approvedBy: 'boss',
      approvedAt: '2026-11-21T00:00:00Z',
    },
  ],
  approvals: [
    {
      id: 'a1',
      userId: 'u1',
      periodYear: 2026,
      periodMonth: 11,
      targetValue: 100000,
      achievementValue: 120000,
      achievementPercent: 120,
      tierMinPercent: 100,
      ratePercent: 2,
      commissionAmount: 2400,
      status: 'approved',
      notes: null,
      decidedBy: 'boss',
      decidedAt: '2026-12-01T00:00:00Z',
    },
  ],
  achievements: new Map([['u1', { invoiceCount: 40, value: 120000 }]]),
  // A quarterly target of 300,000 in the targets module: 100,000 for this month.
  targets: new Map([
    ['u1', {
      userId: 'u1',
      monthlyTarget: 100000,
      periodTarget: 300000,
      monthsCovered: 3,
      isAgencyFallback: false,
    }],
  ]),
  tiers,
  year: 2026,
  month: 11,
};

const slips = buildPayslips(input);
check('only payroll members get a payslip', slips.length, 1);

const s = slips[0];
check('days present', s.daysPresent, 24);
check('qualified days', s.qualifiedDays, 20);
check('overridden days', s.overriddenDays, 1);
check('excused days', s.excusedDays, 2);
check('unpaid short days', s.unpaidShortDays, 1);
check('paid days', s.paidDays, 23);
check('shortfall days', s.shortfallDays, 3);

check('payable basic', s.payableBasic, 44230.77);
check('payable special allowance', s.payableSpecialAllowance, 7076.92);
check('payable food allowance', s.payableFoodAllowance, 3538.46);
check('payable lodging allowance', s.payableLodgingAllowance, 2653.85);
check('attendance deduction', s.attendanceDeduction, 7500.0);

// No pay, stated as the payslip states it: one day of the whole package,
// times the days not covered. 65,000 / 26 = 2,500 a day; 3 days = 7,500.
check('full package', s.fullPackage, 65000);
check('no pay per day is the package over the standard month', s.perDayRate, 2500);
check(
  'no pay is the per-day rate times the uncovered days',
  Math.round(s.perDayRate * s.shortfallDays * 100) / 100,
  s.attendanceDeduction,
);
check(
  'and is the same as the gap between full package and payable',
  Math.round((s.fullPackage - (s.payableBasic + s.payableSpecialAllowance + s.payableFoodAllowance + s.payableLodgingAllowance)) * 100) / 100,
  s.attendanceDeduction,
);

check('achievement percent', Math.round(s.achievementPercent), 120);
check('tier rate', s.tierRate, 2);
check('indicative commission', s.indicativeCommission, 2400);
check('commission paid', s.commission, 2400);
check('no drift against the approved figure', s.commissionDrift, null);

check('EPF employee', s.epfEmployee, 3538.46);
check('EPF employer', s.epfEmployer, 5307.69);
check('ETF employer', s.etfEmployer, 1326.92);

check('gross', s.gross, 59900.0);
check('net', s.net, 56361.54);
check('employer cost', s.employerCost, 66534.61);

// --- commission must not be paid until it is approved ----------------------
const pending = buildPayslips({
  ...input,
  approvals: [{ ...input.approvals[0], status: 'pending' }],
});
check('pending commission is not paid', pending[0].commission, 0);
check('pending gross excludes commission', pending[0].gross, 57500.0);

const rejected = buildPayslips({ ...input, approvals: [{ ...input.approvals[0], status: 'rejected' }] });
check('rejected commission is not paid', rejected[0].commission, 0);

const none = buildPayslips({ ...input, approvals: [] });
check('unapproved commission is not paid', none[0].commission, 0);
check('and is still shown as indicative', none[0].indicativeCommission, 2400);
check('status reads none', none[0].commissionStatus, 'none');

// --- drift: an invoice voided after approval ------------------------------
const drifted = buildPayslips({
  ...input,
  achievements: new Map([['u1', { invoiceCount: 39, value: 110000 }]]),
});
// live commission would now be 110,000 x 2% = 2,200, against 2,400 approved
check('still pays the approved figure', drifted[0].commission, 2400);
check('drift is reported', drifted[0].commissionDrift, -200);

// --- no target set in the targets module ---------------------------------
const noTarget = buildPayslips({ ...input, targets: new Map(), approvals: [] });
check('no target means no percentage', noTarget[0].achievementPercent, 0);
check('no target reaches no band', noTarget[0].tierRate, null);
check('no target earns no commission', noTarget[0].indicativeCommission, 0);

// --- an agency-wide target standing in for a person ----------------------
const fallback = buildPayslips({
  ...input,
  targets: new Map([
    ['u1', {
      userId: 'u1',
      monthlyTarget: 100000,
      periodTarget: 100000,
      monthsCovered: 1,
      isAgencyFallback: true,
    }],
  ]),
});
check('agency fallback still gives a target', fallback[0].target, 100000);
check('and is reported as a fallback', fallback[0].targetIsAgencyFallback, true);
check('quarterly target reports its span', input.targets.get('u1')?.monthsCovered, 3);

// --- a full month must not be scaled down --------------------------------
const fullMonth = buildPayslips({
  ...input,
  activity: Array.from({ length: 28 }, (_, i) => day(i + 1, 10)),
  overrides: [],
});
check('28 days present against 26 required: factor capped', fullMonth[0].factor, 1);
check('full basic when over the required days', fullMonth[0].payableBasic, 50000);
check('no deduction', fullMonth[0].attendanceDeduction, 0);
check('and no shortfall to charge for', fullMonth[0].shortfallDays, 0);
check('the per-day rate still stands for reference', fullMonth[0].perDayRate, 2500);

// --- someone who logged work without clocking in -------------------------
const noClock = buildPayslips({
  ...input,
  activity: Array.from({ length: 26 }, (_, i) => ({ ...day(i + 1, 10), clockedIn: false })),
  overrides: [],
});
check('work without a clock record still counts', noClock[0].paidDays, 26);

// --- a threshold of zero means attendance alone is enough ----------------
const noThreshold = buildPayslips({
  ...input,
  userSettings: [{ ...input.userSettings[0], mandatoryActivityCount: 0 }],
  activity: Array.from({ length: 26 }, (_, i) => day(i + 1, 0)),
  overrides: [],
});
check('zero threshold qualifies every day present', noThreshold[0].qualifiedDays, 26);

// --- EPF turned off for a person -----------------------------------------
const noEpf = buildPayslips({
  ...input,
  userSettings: [{ ...input.userSettings[0], epfApplicable: false, etfApplicable: false }],
});
check('no EPF when not applicable', noEpf[0].epfEmployee, 0);
check('no ETF when not applicable', noEpf[0].etfEmployer, 0);
check('net equals gross with no deductions', noEpf[0].net, noEpf[0].gross);

console.log(failures === 0 ? '\nAll payroll checks passed.' : `\n${failures} CHECK(S) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
