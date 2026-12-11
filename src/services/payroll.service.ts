import { supabase } from '@/integrations/supabase/client';
import {
  buildBankSlip,
  type BankSlip,
  type SlipPayee,
} from './bank-slip.service';

/**
 * Payroll.
 *
 * Every figure on a payslip is derived here, in one place, from data the rest
 * of the app already records. Nothing is typed in twice, so a payslip cannot
 * disagree with the activity log it was built from.
 *
 * The three rules that decide money, all settled with the owner rather than
 * assumed:
 *
 *   1. Commission is the tier rate applied to *what was actually billed*, not
 *      to the target and not to the excess over it.
 *   2. A day that does not earn its keep costs basic *and* every allowance,
 *      pro-rata. One factor is therefore applied to the whole package.
 *   3. EPF and ETF are percentages of basic alone, and of the basic actually
 *      payable after that factor - which is what was earned.
 */

export interface PayrollSettings {
  requiredWorkingDays: number;
  excusedDaysAllowed: number;
  epfEmployeeRate: number;
  epfEmployerRate: number;
  etfEmployerRate: number;
  /** The company account the bank slip debits, and the slip's fixed columns. */
  slipPayerBankCode: string | null;
  slipPayerBranchCode: string | null;
  slipPayerAccountNumber: string | null;
  slipPayerName: string | null;
  slipPayerTown: string | null;
  slipTransactionCode: string;
  slipCurrency: string;
}

export interface PayrollUserSettings {
  userId: string;
  inPayroll: boolean;
  basicSalary: number;
  specialAllowance: number;
  foodAllowance: number;
  lodgingAllowance: number;
  mandatoryActivityCount: number;
  /** Null means fall back to the company figure. */
  excusedDaysAllowed: number | null;
  epfApplicable: boolean;
  etfApplicable: boolean;
  /** Where this person's salary is paid. Null until it has been entered. */
  bankCode: string | null;
  bankBranchCode: string | null;
  bankAccountNumber: string | null;
  bankAccountName: string | null;
}

export interface CommissionTier {
  id: string;
  userId: string | null;
  minPercent: number;
  ratePercent: number;
}

export interface DayActivity {
  userId: string;
  day: string;
  clockedIn: boolean;
  activityCount: number;
}

export interface DayOverride {
  id: string;
  userId: string;
  day: string;
  reason: string;
  approvedBy: string;
  approvedAt: string;
}

export interface CommissionApproval {
  id: string;
  userId: string;
  periodYear: number;
  periodMonth: number;
  targetValue: number;
  achievementValue: number;
  achievementPercent: number;
  tierMinPercent: number | null;
  ratePercent: number;
  commissionAmount: number;
  status: 'pending' | 'approved' | 'rejected';
  notes: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}

/** One day of someone's month, and whether it earned them a working day. */
export interface AttendanceDay {
  day: string;
  clockedIn: boolean;
  activityCount: number;
  required: number;
  /** Met the activity count under their own steam. */
  qualified: boolean;
  /** Fell short, and was rescued by a named decision. */
  overridden: boolean;
  overrideReason?: string;
  /** Fell short, and was covered by the allowance of excused days. */
  excused: boolean;
  /** Fell short with nothing left to cover it; this is the day that costs pay. */
  unpaid: boolean;
}

export interface Payslip {
  userId: string;
  userName: string;
  agencyName: string | null;
  role: string;

  settings: PayrollUserSettings;

  days: AttendanceDay[];
  daysPresent: number;
  qualifiedDays: number;
  overriddenDays: number;
  excusedDays: number;
  excusedAllowance: number;
  unpaidShortDays: number;
  /** Days that count towards pay. */
  paidDays: number;
  requiredDays: number;
  /** Required days not covered; absence and unrescued short days together. */
  shortfallDays: number;
  /** The proportion of the package actually earned, never above 1. */
  factor: number;

  fullPackage: number;
  /** One day's worth of the whole package: the no-pay rate for this person. */
  perDayRate: number;
  payableBasic: number;
  payableSpecialAllowance: number;
  payableFoodAllowance: number;
  payableLodgingAllowance: number;
  /**
   * No pay: the package withheld for days not covered. Equal to
   * perDayRate x shortfallDays, and the same thing as the gap between the full
   * package and what is payable.
   */
  attendanceDeduction: number;

  /** Live figures, shown whether or not commission has been approved. */
  target: number;
  /** True when no target names this person and their agency's was used. */
  targetIsAgencyFallback: boolean;
  /** Null when the targets module holds nothing covering this month. */
  targetPeriodValue: number | null;
  targetMonthsCovered: number | null;
  achievement: number;
  achievementPercent: number;
  tierRate: number | null;
  tierMinPercent: number | null;
  indicativeCommission: number;

  /** What the approval actually allows onto this payslip. */
  commissionStatus: 'none' | 'pending' | 'approved' | 'rejected';
  commissionApproval: CommissionApproval | null;
  commission: number;
  /** Set when the approved figure no longer matches the live one. */
  commissionDrift: number | null;

  epfEmployee: number;
  epfEmployer: number;
  etfEmployer: number;

  gross: number;
  deductions: number;
  net: number;
  employerCost: number;
}

const num = (v: unknown, fallback = 0): number => {
  const n = Number(v ?? fallback);
  return Number.isFinite(n) ? n : fallback;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A text column that is blank in the database counts as not set. */
const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
};

/** First and last day of a month, as the database wants them. */
export function periodRange(year: number, month: number): { from: string; to: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = new Date(year, month, 0).getDate();
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(lastDay)}` };
}

/**
 * The band a given achievement falls into: the highest threshold at or below
 * the percentage reached. Returns null when nothing has been set up, or when
 * the person has not reached even the lowest band - in which case there is no
 * commission rather than a commission of zero percent, and the screen says so.
 */
export function tierFor(
  tiers: CommissionTier[],
  userId: string,
  achievementPercent: number,
): CommissionTier | null {
  const own = tiers.filter((t) => t.userId === userId);
  const scheme = own.length > 0 ? own : tiers.filter((t) => t.userId === null);

  const reached = scheme
    .filter((t) => achievementPercent >= t.minPercent)
    .sort((a, b) => b.minPercent - a.minPercent);

  return reached[0] ?? null;
}

export interface PayrollInputs {
  settings: PayrollSettings;
  userSettings: PayrollUserSettings[];
  people: Map<string, { name: string; role: string; agencyName: string | null }>;
  activity: DayActivity[];
  overrides: DayOverride[];
  approvals: CommissionApproval[];
  achievements: Map<string, { invoiceCount: number; value: number }>;
  /** Targets as set in the targets module, keyed by person. */
  targets: Map<string, MonthlyTarget>;
  tiers: CommissionTier[];
  year: number;
  month: number;
}

/**
 * Build everyone's payslip for the period. Pure: the same inputs always give
 * the same figures, which is what makes it checkable against a hand
 * calculation.
 */
export function buildPayslips(input: PayrollInputs): Payslip[] {
  const byUser = new Map<string, DayActivity[]>();
  input.activity.forEach((a) => {
    const list = byUser.get(a.userId) ?? [];
    list.push(a);
    byUser.set(a.userId, list);
  });

  const overrideFor = new Map<string, DayOverride>();
  input.overrides.forEach((o) => overrideFor.set(`${o.userId}|${o.day}`, o));

  const approvalFor = new Map<string, CommissionApproval>();
  input.approvals.forEach((a) => approvalFor.set(a.userId, a));

  const slips: Payslip[] = [];

  input.userSettings
    .filter((u) => u.inPayroll)
    .forEach((us) => {
      const person = input.people.get(us.userId);
      const rawDays = (byUser.get(us.userId) ?? []).slice().sort((a, b) => a.day.localeCompare(b.day));

      // Present means they were at work: clocked in, or logged something even
      // though they did not clock in. Ignoring the second case would strip pay
      // from someone who plainly worked but forgot the clock.
      const present = rawDays.filter((d) => d.clockedIn || d.activityCount > 0);

      const excusedAllowance = us.excusedDaysAllowed ?? input.settings.excusedDaysAllowed;

      // First pass: qualified, or short. Overrides are a named decision and so
      // are applied before the blanket allowance of excused days, which stops
      // an override wasting one of those days.
      let excusedLeft = excusedAllowance;
      const days: AttendanceDay[] = present.map((d) => {
        const qualified = d.activityCount >= us.mandatoryActivityCount;
        const override = overrideFor.get(`${us.userId}|${d.day}`);

        if (qualified) {
          return {
            day: d.day,
            clockedIn: d.clockedIn,
            activityCount: d.activityCount,
            required: us.mandatoryActivityCount,
            qualified: true,
            overridden: false,
            excused: false,
            unpaid: false,
          };
        }

        if (override) {
          return {
            day: d.day,
            clockedIn: d.clockedIn,
            activityCount: d.activityCount,
            required: us.mandatoryActivityCount,
            qualified: false,
            overridden: true,
            overrideReason: override.reason,
            excused: false,
            unpaid: false,
          };
        }

        if (excusedLeft > 0) {
          excusedLeft -= 1;
          return {
            day: d.day,
            clockedIn: d.clockedIn,
            activityCount: d.activityCount,
            required: us.mandatoryActivityCount,
            qualified: false,
            overridden: false,
            excused: true,
            unpaid: false,
          };
        }

        return {
          day: d.day,
          clockedIn: d.clockedIn,
          activityCount: d.activityCount,
          required: us.mandatoryActivityCount,
          qualified: false,
          overridden: false,
          excused: false,
          unpaid: true,
        };
      });

      const qualifiedDays = days.filter((d) => d.qualified).length;
      const overriddenDays = days.filter((d) => d.overridden).length;
      const excusedDays = days.filter((d) => d.excused).length;
      const unpaidShortDays = days.filter((d) => d.unpaid).length;

      const paidDays = qualifiedDays + overriddenDays + excusedDays;
      const requiredDays = input.settings.requiredWorkingDays;

      // Absence and unrescued short days both land here: a day that does not
      // count towards paidDays is a day not covered, whatever the reason.
      const shortfallDays = Math.max(0, requiredDays - paidDays);

      // Never above 1: working extra days does not earn extra package.
      const factor = requiredDays > 0 ? Math.min(1, paidDays / requiredDays) : 0;

      const fullPackage =
        us.basicSalary + us.specialAllowance + us.foodAllowance + us.lodgingAllowance;

      // The standard month, not the calendar month: 26 days by default, set
      // by head office. Working more days than that earns no more package,
      // which is why the factor is capped at 1 above.
      const perDayRate = requiredDays > 0 ? round2(fullPackage / requiredDays) : 0;

      const payableBasic = round2(us.basicSalary * factor);
      const payableSpecialAllowance = round2(us.specialAllowance * factor);
      const payableFoodAllowance = round2(us.foodAllowance * factor);
      const payableLodgingAllowance = round2(us.lodgingAllowance * factor);
      const attendanceDeduction = round2(fullPackage - (
        payableBasic + payableSpecialAllowance + payableFoodAllowance + payableLodgingAllowance
      ));

      const achieved = input.achievements.get(us.userId);
      const achievement = achieved?.value ?? 0;

      // The target comes from the targets module, never from the payroll
      // record. No target means no percentage and therefore no band reached,
      // rather than a division by zero dressed up as success.
      const targetEntry = input.targets.get(us.userId);
      const target = targetEntry?.monthlyTarget ?? 0;
      const achievementPercent = target > 0 ? (achievement / target) * 100 : 0;

      const tier = tierFor(input.tiers, us.userId, achievementPercent);
      const indicativeCommission = tier ? round2(achievement * (tier.ratePercent / 100)) : 0;

      const approval = approvalFor.get(us.userId) ?? null;
      const commissionStatus: Payslip['commissionStatus'] = approval ? approval.status : 'none';

      // Only an approved figure is paid, and the approved figure is the one
      // signed off - not whatever the live number happens to be now.
      const commission = approval && approval.status === 'approved' ? approval.commissionAmount : 0;

      const commissionDrift =
        approval && approval.status === 'approved' &&
        round2(approval.commissionAmount) !== round2(indicativeCommission)
          ? round2(indicativeCommission - approval.commissionAmount)
          : null;

      // Statutory contributions follow basic alone, on what was actually
      // earned rather than on the full-month figure.
      const epfEmployee = us.epfApplicable
        ? round2(payableBasic * (input.settings.epfEmployeeRate / 100))
        : 0;
      const epfEmployer = us.epfApplicable
        ? round2(payableBasic * (input.settings.epfEmployerRate / 100))
        : 0;
      const etfEmployer = us.etfApplicable
        ? round2(payableBasic * (input.settings.etfEmployerRate / 100))
        : 0;

      const gross = round2(
        payableBasic + payableSpecialAllowance + payableFoodAllowance +
        payableLodgingAllowance + commission,
      );
      const deductions = round2(epfEmployee);
      const net = round2(gross - deductions);

      slips.push({
        userId: us.userId,
        userName: person?.name ?? '(unknown user)',
        agencyName: person?.agencyName ?? null,
        role: person?.role ?? '',
        settings: us,

        days,
        daysPresent: present.length,
        qualifiedDays,
        overriddenDays,
        excusedDays,
        excusedAllowance,
        unpaidShortDays,
        paidDays,
        requiredDays,
        shortfallDays,
        factor,

        fullPackage,
        payableBasic,
        payableSpecialAllowance,
        payableFoodAllowance,
        payableLodgingAllowance,
        perDayRate,
        attendanceDeduction,

        target,
        targetIsAgencyFallback: targetEntry?.isAgencyFallback ?? false,
        targetPeriodValue: targetEntry?.periodTarget ?? null,
        targetMonthsCovered: targetEntry?.monthsCovered ?? null,
        achievement,
        achievementPercent,
        tierRate: tier?.ratePercent ?? null,
        tierMinPercent: tier?.minPercent ?? null,
        indicativeCommission,

        commissionStatus,
        commissionApproval: approval,
        commission,
        commissionDrift,

        epfEmployee,
        epfEmployer,
        etfEmployer,

        gross,
        deductions,
        net,
        employerCost: round2(gross + epfEmployer + etfEmployer),
      });
    });

  return slips.sort((a, b) => a.userName.localeCompare(b.userName));
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export async function loadPayrollSettings(): Promise<PayrollSettings> {
  const { data, error } = await supabase
    .from('payroll_settings')
    .select('*')
    .maybeSingle();

  if (error) throw error;

  return {
    requiredWorkingDays: num(data?.required_working_days, 26),
    excusedDaysAllowed: num(data?.excused_days_allowed, 2),
    epfEmployeeRate: num(data?.epf_employee_rate, 8),
    epfEmployerRate: num(data?.epf_employer_rate, 12),
    etfEmployerRate: num(data?.etf_employer_rate, 3),
    slipPayerBankCode: str(data?.slip_payer_bank_code),
    slipPayerBranchCode: str(data?.slip_payer_branch_code),
    slipPayerAccountNumber: str(data?.slip_payer_account_number),
    slipPayerName: str(data?.slip_payer_name),
    slipPayerTown: str(data?.slip_payer_town),
    slipTransactionCode: str(data?.slip_transaction_code) ?? '23',
    slipCurrency: str(data?.slip_currency) ?? 'SLR',
  };
}

const mapUserSettings = (r: Record<string, unknown>): PayrollUserSettings => ({
  userId: String(r.user_id),
  inPayroll: Boolean(r.in_payroll),
  basicSalary: num(r.basic_salary),
  specialAllowance: num(r.special_allowance),
  foodAllowance: num(r.food_allowance),
  lodgingAllowance: num(r.lodging_allowance),
  mandatoryActivityCount: num(r.mandatory_activity_count),
  excusedDaysAllowed:
    r.excused_days_allowed === null || r.excused_days_allowed === undefined
      ? null
      : num(r.excused_days_allowed),
  epfApplicable: Boolean(r.epf_applicable),
  etfApplicable: Boolean(r.etf_applicable),
  bankCode: str(r.bank_code),
  bankBranchCode: str(r.bank_branch_code),
  bankAccountNumber: str(r.bank_account_number),
  bankAccountName: str(r.bank_account_name),
});

export async function loadUserSettings(): Promise<PayrollUserSettings[]> {
  const { data, error } = await supabase.from('payroll_user_settings').select('*');
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map(mapUserSettings);
}

export interface MonthlyTarget {
  userId: string;
  /** This month's share of whatever period the target covers. */
  monthlyTarget: number;
  /** The figure as it was actually set, before being divided. */
  periodTarget: number;
  monthsCovered: number;
  /** True when no target names this person and the agency's was used. */
  isAgencyFallback: boolean;
}

/**
 * Each person's target for a month, read from the targets module.
 *
 * Targets are set there against a person (or, where an agency is one person and
 * nobody was named, against the agency). A quarterly or yearly target is
 * divided by the months it covers, since that is the only honest way to measure
 * it against one month's billing.
 *
 * Someone with no target gets no entry rather than a zero, because a zero
 * target makes any sale at all look like infinite achievement.
 */
export async function loadMonthlyTargets(
  year: number,
  month: number,
): Promise<Map<string, MonthlyTarget>> {
  const { data, error } = await supabase.rpc('user_monthly_target', {
    in_year: year,
    in_month: month,
    target_user: null,
  });
  if (error) throw error;

  const out = new Map<string, MonthlyTarget>();
  ((data ?? []) as Record<string, unknown>[]).forEach((r) => {
    out.set(String(r.user_id), {
      userId: String(r.user_id),
      monthlyTarget: num(r.monthly_target),
      periodTarget: num(r.period_target),
      monthsCovered: num(r.months_covered, 1),
      isAgencyFallback: Boolean(r.is_agency_fallback),
    });
  });
  return out;
}

export interface LastActive {
  userId: string;
  lastActive: string;
  lastSource: string;
}

/**
 * When each person was last doing something. Used when deciding who belongs on
 * the payroll: a name that has not appeared for months is usually someone who
 * has left, and paying them is the expensive kind of mistake.
 */
export async function loadLastActive(): Promise<Map<string, LastActive>> {
  const { data, error } = await supabase.rpc('user_last_active');
  if (error) throw error;

  const out = new Map<string, LastActive>();
  ((data ?? []) as Record<string, unknown>[]).forEach((r) => {
    out.set(String(r.user_id), {
      userId: String(r.user_id),
      lastActive: String(r.last_active),
      lastSource: String(r.last_source ?? ''),
    });
  });
  return out;
}

export async function loadTiers(): Promise<CommissionTier[]> {
  const { data, error } = await supabase
    .from('payroll_commission_tiers')
    .select('*')
    .order('min_percent');
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    minPercent: num(r.min_percent),
    ratePercent: num(r.rate_percent),
  }));
}

const mapApproval = (r: Record<string, unknown>): CommissionApproval => ({
  id: String(r.id),
  userId: String(r.user_id),
  periodYear: num(r.period_year),
  periodMonth: num(r.period_month),
  targetValue: num(r.target_value),
  achievementValue: num(r.achievement_value),
  achievementPercent: num(r.achievement_percent),
  tierMinPercent:
    r.tier_min_percent === null || r.tier_min_percent === undefined ? null : num(r.tier_min_percent),
  ratePercent: num(r.rate_percent),
  commissionAmount: num(r.commission_amount),
  status: (String(r.status) as CommissionApproval['status']) ?? 'pending',
  notes: r.notes ? String(r.notes) : null,
  decidedBy: r.decided_by ? String(r.decided_by) : null,
  decidedAt: r.decided_at ? String(r.decided_at) : null,
});

export async function loadApprovals(year: number, month: number): Promise<CommissionApproval[]> {
  const { data, error } = await supabase
    .from('payroll_commission_approvals')
    .select('*')
    .eq('period_year', year)
    .eq('period_month', month);
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map(mapApproval);
}

export async function loadPayrollPeriod(year: number, month: number): Promise<PayrollInputs> {
  const { from, to } = periodRange(year, month);

  const [settings, userSettings, tiers, approvals, targets] = await Promise.all([
    loadPayrollSettings(),
    loadUserSettings(),
    loadTiers(),
    loadApprovals(year, month),
    loadMonthlyTargets(year, month),
  ]);

  const [activityRes, achievementRes, overridesRes, peopleRes] = await Promise.all([
    supabase.rpc('payroll_day_activity', { from_date: from, to_date: to, target_user: null }),
    supabase.rpc('payroll_achievement', { from_date: from, to_date: to, target_user: null }),
    supabase
      .from('payroll_day_overrides')
      .select('*')
      .gte('day', from)
      .lte('day', to),
    supabase.from('profiles').select('id, name, role, agencies(name)'),
  ]);

  if (activityRes.error) throw activityRes.error;
  if (achievementRes.error) throw achievementRes.error;
  if (overridesRes.error) throw overridesRes.error;
  if (peopleRes.error) throw peopleRes.error;

  const people = new Map<string, { name: string; role: string; agencyName: string | null }>();
  ((peopleRes.data ?? []) as Record<string, unknown>[]).forEach((r) => {
    const agency = r.agencies as { name?: string } | null;
    people.set(String(r.id), {
      name: String(r.name ?? '(unnamed)'),
      role: String(r.role ?? ''),
      agencyName: agency?.name ?? null,
    });
  });

  const achievements = new Map<string, { invoiceCount: number; value: number }>();
  ((achievementRes.data ?? []) as Record<string, unknown>[]).forEach((r) => {
    achievements.set(String(r.user_id), {
      invoiceCount: num(r.invoice_count),
      value: num(r.achievement_value),
    });
  });

  return {
    settings,
    userSettings,
    people,
    activity: ((activityRes.data ?? []) as Record<string, unknown>[]).map((r) => ({
      userId: String(r.user_id),
      day: String(r.day),
      clockedIn: Boolean(r.clocked_in),
      activityCount: num(r.activity_count),
    })),
    overrides: ((overridesRes.data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      day: String(r.day),
      reason: String(r.reason),
      approvedBy: String(r.approved_by),
      approvedAt: String(r.approved_at),
    })),
    approvals,
    achievements,
    targets,
    tiers,
    year,
    month,
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export async function grantWorkingDay(params: {
  userId: string;
  day: string;
  reason: string;
  approvedBy: string;
}): Promise<void> {
  const { error } = await supabase.from('payroll_day_overrides').insert([
    {
      user_id: params.userId,
      day: params.day,
      reason: params.reason.trim(),
      approved_by: params.approvedBy,
    },
  ]);
  if (error) throw error;
}

export async function revokeWorkingDay(overrideId: string): Promise<void> {
  const { error } = await supabase.from('payroll_day_overrides').delete().eq('id', overrideId);
  if (error) throw error;
}

/**
 * Record a decision on a month's commission. The figures are written in at the
 * moment of the decision, so what was approved stays what was approved even if
 * an invoice is raised or voided afterwards.
 */
export async function decideCommission(params: {
  userId: string;
  year: number;
  month: number;
  target: number;
  achievement: number;
  achievementPercent: number;
  tierMinPercent: number | null;
  ratePercent: number;
  commissionAmount: number;
  status: 'approved' | 'rejected';
  notes?: string;
  decidedBy: string;
}): Promise<void> {
  const { error } = await supabase.from('payroll_commission_approvals').upsert(
    [
      {
        user_id: params.userId,
        period_year: params.year,
        period_month: params.month,
        target_value: params.target,
        achievement_value: params.achievement,
        achievement_percent: params.achievementPercent,
        tier_min_percent: params.tierMinPercent,
        rate_percent: params.ratePercent,
        commission_amount: params.commissionAmount,
        status: params.status,
        notes: params.notes ?? null,
        decided_by: params.decidedBy,
        decided_at: new Date().toISOString(),
      },
    ],
    { onConflict: 'user_id,period_year,period_month' },
  );
  if (error) throw error;
}

export async function voidInvoice(invoiceId: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('void_invoice', {
    invoice_id: invoiceId,
    reason,
  });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// The bank slip
// ---------------------------------------------------------------------------

/**
 * Turn a finished payroll run into the bank's bulk-credit file.
 *
 * Only people whose payslip has money on it are included: a zero net pay is
 * not a transfer. The slip itself refuses to produce a file if anybody's bank
 * details are incomplete, rather than paying the rest and leaving them out.
 */
export function bankSlipFor(
  payslips: Payslip[],
  settings: PayrollSettings,
  period: { year: number; month: number },
  valueDate: Date,
): BankSlip {
  const payees: SlipPayee[] = payslips
    .filter((s) => s.net > 0)
    .map((s) => ({
      userId: s.userId,
      userName: s.userName,
      amount: s.net,
      bank: {
        bankCode: s.settings.bankCode,
        branchCode: s.settings.bankBranchCode,
        accountNumber: s.settings.bankAccountNumber,
        // Fall back to the person's own name only when no bank name is held,
        // so the problem is visible as a truncation rather than a blank.
        accountName: s.settings.bankAccountName ?? s.userName,
      },
    }));

  return buildBankSlip(payees, {
    bankCode: settings.slipPayerBankCode,
    branchCode: settings.slipPayerBranchCode,
    accountNumber: settings.slipPayerAccountNumber,
    name: settings.slipPayerName,
    town: settings.slipPayerTown,
    transactionCode: settings.slipTransactionCode,
    currency: settings.slipCurrency,
  }, period, valueDate);
}

/** Records that a payment file was produced, by whom, for how much. */
export async function logBankSlip(params: {
  year: number;
  month: number;
  valueDate: string;
  recordCount: number;
  totalAmount: number;
  fileName: string;
  narrative: string;
  generatedBy: string;
}): Promise<void> {
  const { error } = await supabase.from('payroll_bank_slips').insert([
    {
      period_year: params.year,
      period_month: params.month,
      // The slip carries YYMMDD; store it as a real date.
      value_date: `20${params.valueDate.slice(0, 2)}-${params.valueDate.slice(2, 4)}-${params.valueDate.slice(4, 6)}`,
      record_count: params.recordCount,
      total_amount: params.totalAmount,
      file_name: params.fileName,
      narrative: params.narrative,
      generated_by: params.generatedBy,
    },
  ]);
  if (error) throw error;
}

export interface BankSlipRecord {
  id: string;
  periodYear: number;
  periodMonth: number;
  valueDate: string;
  recordCount: number;
  totalAmount: number;
  fileName: string;
  generatedAt: string;
  generatedByName: string | null;
}

export async function loadBankSlipHistory(year: number, month: number): Promise<BankSlipRecord[]> {
  const { data, error } = await supabase
    .from('payroll_bank_slips')
    .select('id, period_year, period_month, value_date, record_count, total_amount, file_name, generated_at, profiles(name)')
    .eq('period_year', year)
    .eq('period_month', month)
    .order('generated_at', { ascending: false });

  if (error) throw error;

  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    periodYear: num(r.period_year),
    periodMonth: num(r.period_month),
    valueDate: String(r.value_date),
    recordCount: num(r.record_count),
    totalAmount: num(r.total_amount),
    fileName: String(r.file_name),
    generatedAt: String(r.generated_at),
    generatedByName: (r.profiles as { name?: string } | null)?.name ?? null,
  }));
}

/**
 * Is the signed-in person on the payroll?
 *
 * Used to decide whether to offer them their own payslip. Answered by the
 * database rather than from a row they may not be able to read.
 */
export async function amIOnPayroll(): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_on_payroll');
  if (error) {
    console.error('Error checking payroll membership:', error);
    return false;
  }
  return Boolean(data);
}
