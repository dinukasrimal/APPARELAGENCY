import { supabase } from '@/integrations/supabase/client';

/**
 * Expense claims measured against the work done on the same day.
 *
 * The question behind this report is a specific one: a rep takes a private
 * trip, claims the food and the fuel for it, and does no company selling. The
 * report cannot prove intent, so it does not try. It lays the claims beside the
 * day's activity and marks the days that do not add up, leaving the judgement
 * to whoever reads it.
 */
export interface ExpenseAuditDay {
  userId: string;
  userName: string;
  agencyId: string;
  agencyName: string;
  day: string;

  foodAmount: number;
  otherExpenseAmount: number;
  expenseCount: number;
  fuelAmount: number;
  fuelLitres: number;
  fuelFills: number;

  distanceKm: number | null;
  odometerReadings: number;
  odometerGoesBackwards: boolean;

  clockedIn: boolean;
  hoursWorked: number;

  invoiceCount: number;
  invoiceValue: number;
  salesOrderCount: number;
  salesOrderValue: number;
  collectionCount: number;
  collectionValue: number;
  visitCount: number;
  customerCount: number;
  activityCount: number;
  rackPhotoCount: number;

  isNoPayDay: boolean;

  /** Derived, see `flagsFor`. */
  claimedTotal: number;
  salesValue: number;
  flags: ExpenseFlag[];
}

export type ExpenseFlag =
  | 'claimed_no_activity'
  | 'claimed_not_clocked_in'
  | 'claimed_on_no_pay_day'
  | 'travelled_no_activity'
  | 'odometer_unreliable'
  | 'no_litres_recorded';

export const FLAG_LABELS: Record<ExpenseFlag, { label: string; explain: string; severe: boolean }> = {
  claimed_no_activity: {
    label: 'Claimed, nothing logged',
    explain:
      'Money was claimed on a day with no invoice, order, collection, visit or new customer recorded. This is the pattern a private trip leaves behind.',
    severe: true,
  },
  claimed_not_clocked_in: {
    label: 'Claimed without clocking in',
    explain: 'Money was claimed for a day the rep never started on the app.',
    severe: true,
  },
  claimed_on_no_pay_day: {
    label: 'Claimed on a no-pay day',
    explain: 'The day was marked as not worked, yet expenses were claimed against it.',
    severe: true,
  },
  travelled_no_activity: {
    label: 'Distance but no work',
    explain:
      'The odometer moved more than 10 km but nothing was logged. Either the work went unrecorded or the trip was not for work.',
    severe: false,
  },
  odometer_unreliable: {
    label: 'Odometer reading suspect',
    explain:
      'A reading is lower than one taken earlier, so the distance for this day cannot be trusted. Usually a typo; sometimes a reading bent to hide a trip.',
    severe: false,
  },
  no_litres_recorded: {
    label: 'Fuel without litres',
    explain:
      'A fill was logged without litres, so it cannot count towards kilometres per litre. Older entries predate the litres field.',
    severe: false,
  },
};

/**
 * A day is only interesting if money was claimed for it. Flags are therefore
 * only ever raised against a claim — a quiet day with no claim is not a
 * finding, it is a day off, a sick day, or a stock day.
 */
function flagsFor(row: ExpenseAuditDay): ExpenseFlag[] {
  const flags: ExpenseFlag[] = [];
  const claimed = row.claimedTotal > 0 || row.fuelFills > 0;

  if (claimed && row.activityCount === 0) flags.push('claimed_no_activity');
  if (claimed && !row.clockedIn) flags.push('claimed_not_clocked_in');
  if (claimed && row.isNoPayDay) flags.push('claimed_on_no_pay_day');

  // Travel with nothing to show for it. The 10 km floor keeps a drive to the
  // office or a mis-keyed digit from being treated as a finding.
  if ((row.distanceKm ?? 0) > 10 && row.activityCount === 0 && !row.odometerGoesBackwards) {
    flags.push('travelled_no_activity');
  }

  if (row.odometerGoesBackwards) flags.push('odometer_unreliable');
  if (row.fuelFills > 0 && row.fuelLitres <= 0) flags.push('no_litres_recorded');

  return flags;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export async function fetchExpenseAudit(params: {
  fromDate: string;
  toDate: string;
  agencyId?: string | null;
}): Promise<ExpenseAuditDay[]> {
  const { data, error } = await supabase.rpc('expense_activity_report', {
    from_date: params.fromDate,
    to_date: params.toDate,
    target_agency: params.agencyId ?? null,
  });

  if (error) throw error;

  return ((data ?? []) as Record<string, unknown>[]).map((r) => {
    const row: ExpenseAuditDay = {
      userId: String(r.user_id ?? ''),
      userName: String(r.user_name ?? ''),
      agencyId: String(r.agency_id ?? ''),
      agencyName: String(r.agency_name ?? ''),
      day: String(r.day ?? ''),

      foodAmount: num(r.food_amount),
      otherExpenseAmount: num(r.other_expense_amount),
      expenseCount: num(r.expense_count),
      fuelAmount: num(r.fuel_amount),
      fuelLitres: num(r.fuel_litres),
      fuelFills: num(r.fuel_fills),

      distanceKm: r.distance_km === null || r.distance_km === undefined ? null : num(r.distance_km),
      odometerReadings: num(r.odometer_readings),
      odometerGoesBackwards: Boolean(r.odometer_goes_backwards),

      clockedIn: Boolean(r.clocked_in),
      hoursWorked: num(r.hours_worked),

      invoiceCount: num(r.invoice_count),
      invoiceValue: num(r.invoice_value),
      salesOrderCount: num(r.sales_order_count),
      salesOrderValue: num(r.sales_order_value),
      collectionCount: num(r.collection_count),
      collectionValue: num(r.collection_value),
      visitCount: num(r.visit_count),
      customerCount: num(r.customer_count),
      activityCount: num(r.activity_count),
      rackPhotoCount: num(r.rack_photo_count),

      isNoPayDay: Boolean(r.is_no_pay_day),

      claimedTotal: 0,
      salesValue: 0,
      flags: [],
    };

    row.claimedTotal = row.foodAmount + row.otherExpenseAmount + row.fuelAmount;
    row.salesValue = row.invoiceValue + row.salesOrderValue;
    row.flags = flagsFor(row);
    return row;
  });
}

export interface ExpenseAuditSummary {
  userId: string;
  userName: string;
  agencyName: string;

  daysWithClaims: number;
  foodTotal: number;
  fuelTotal: number;
  otherTotal: number;
  claimedTotal: number;

  /** Food spend divided by the days food was actually claimed for. */
  foodPerClaimedDay: number;
  foodDays: number;

  distanceTotal: number;
  litresTotal: number;
  /**
   * Kilometres per litre across the period, not an average of daily figures.
   * A fill on one day powers travel on the next, so only the period totals
   * give an honest number. Null when either side is missing, and null when any
   * odometer reading in the period is unreliable, because a bad reading would
   * otherwise produce a confident but wrong figure.
   */
  kmPerLitre: number | null;
  kmPerLitreUnreliable: boolean;

  costPerKm: number | null;
  salesValue: number;
  /** Claimed rupees per 100 rupees of sales. */
  claimedPer100Sales: number | null;

  daysClaimedNoActivity: number;
  amountClaimedNoActivity: number;
  flagCount: number;
}

/**
 * One line per person. The aggregation is done here rather than in SQL because
 * the flags are defined here, and because a second query would have to repeat
 * every join to reach the same rows.
 */
export function summarise(rows: ExpenseAuditDay[]): ExpenseAuditSummary[] {
  const byUser = new Map<string, ExpenseAuditDay[]>();
  rows.forEach((r) => {
    const list = byUser.get(r.userId) ?? [];
    list.push(r);
    byUser.set(r.userId, list);
  });

  const out: ExpenseAuditSummary[] = [];

  byUser.forEach((list, userId) => {
    const sum = (pick: (r: ExpenseAuditDay) => number) => list.reduce((a, r) => a + pick(r), 0);

    const foodTotal = sum((r) => r.foodAmount);
    const fuelTotal = sum((r) => r.fuelAmount);
    const otherTotal = sum((r) => r.otherExpenseAmount);
    const claimedTotal = foodTotal + fuelTotal + otherTotal;

    const foodDays = list.filter((r) => r.foodAmount > 0).length;
    const distanceTotal = sum((r) => (r.odometerGoesBackwards ? 0 : r.distanceKm ?? 0));
    const litresTotal = sum((r) => r.fuelLitres);
    const unreliable = list.some((r) => r.odometerGoesBackwards);
    const salesValue = sum((r) => r.invoiceValue + r.salesOrderValue);

    const noActivity = list.filter((r) => r.flags.includes('claimed_no_activity'));

    out.push({
      userId,
      userName: list[0].userName,
      agencyName: list[0].agencyName,

      daysWithClaims: list.filter((r) => r.claimedTotal > 0 || r.fuelFills > 0).length,
      foodTotal,
      fuelTotal,
      otherTotal,
      claimedTotal,

      foodPerClaimedDay: foodDays > 0 ? foodTotal / foodDays : 0,
      foodDays,

      distanceTotal,
      litresTotal,
      kmPerLitre:
        litresTotal > 0 && distanceTotal > 0 && !unreliable ? distanceTotal / litresTotal : null,
      kmPerLitreUnreliable: unreliable,

      costPerKm: distanceTotal > 0 && !unreliable ? claimedTotal / distanceTotal : null,
      salesValue,
      claimedPer100Sales: salesValue > 0 ? (claimedTotal / salesValue) * 100 : null,

      daysClaimedNoActivity: noActivity.length,
      amountClaimedNoActivity: noActivity.reduce((a, r) => a + r.claimedTotal, 0),
      flagCount: sum((r) => r.flags.length),
    });
  });

  // Worst first: the people with the most unexplained claims are the reason
  // anyone opens this report.
  return out.sort(
    (a, b) =>
      b.daysClaimedNoActivity - a.daysClaimedNoActivity ||
      b.amountClaimedNoActivity - a.amountClaimedNoActivity ||
      b.claimedTotal - a.claimedTotal,
  );
}
