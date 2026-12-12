import { supabase } from '@/integrations/supabase/client';
import { fetchAllSupabaseRows } from '@/utils/supabasePagination';

/**
 * Fuel and food claims, and their reimbursement.
 *
 * A claim is reimbursed only once someone with the 'expenses.approve'
 * permission has approved it (head office always; the sales manager by
 * default). The decision is made in the database by decide_expense_claim(),
 * which also refuses anyone approving their own claim.
 *
 * Reimbursement is money the company owes back, not pay: it is shown apart
 * from the payslip and never touches gross, EPF or ETF.
 */

export type ClaimKind = 'fuel' | 'expense';
export type ClaimStatus = 'pending' | 'approved' | 'rejected';

export interface ExpenseClaim {
  kind: ClaimKind;
  id: string;
  userId: string;
  agencyId: string | null;
  occurredAt: string;
  /** Null for a fuel fill logged without an amount: nothing to reimburse. */
  amount: number | null;
  /** 'Fuel' for fuel fills, otherwise the expense category (e.g. Food). */
  category: string;
  litres: number | null;
  odometerKm: number | null;
  billPhotoUrl: string | null;
  odometerPhotoUrl: string | null;
  notes: string | null;
  status: ClaimStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface Reimbursement {
  userId: string;
  fuel: number;
  food: number;
  other: number;
  /** Approved, and so payable. */
  total: number;
  approvedCount: number;
  pendingAmount: number;
  pendingCount: number;
  rejectedCount: number;
}

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const toStatus = (v: unknown): ClaimStatus =>
  v === 'approved' || v === 'rejected' ? v : 'pending';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A month's bounds in Sri Lanka time, as timestamps the database compares. */
export function monthBounds(year: number, month: number): { from: string; to: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    from: `${year}-${pad(month)}-01T00:00:00+05:30`,
    to: `${nextYear}-${pad(nextMonth)}-01T00:00:00+05:30`,
  };
}

interface LoadOptions {
  year: number;
  month: number;
  userId?: string | null;
  status?: ClaimStatus | null;
}

export async function loadClaims(opts: LoadOptions): Promise<ExpenseClaim[]> {
  const { from, to } = monthBounds(opts.year, opts.month);

  // Both tables share every column used here. The generated database types
  // predate the approval columns, so filters go through the untyped filter().
  const scoped = (table: 'fuel_recharges' | 'agency_expenses') => () => {
    let q = supabase
      .from(table as 'fuel_recharges')
      .select('*')
      .gte('occurred_at', from)
      .lt('occurred_at', to);
    if (opts.userId) q = q.filter('user_id', 'eq', opts.userId);
    if (opts.status) q = q.filter('approval_status', 'eq', opts.status);
    return q.order('occurred_at', { ascending: true }).order('id', { ascending: true });
  };

  const [fuel, expenses] = await Promise.all([
    fetchAllSupabaseRows<Record<string, unknown>>(scoped('fuel_recharges')),
    fetchAllSupabaseRows<Record<string, unknown>>(scoped('agency_expenses')),
  ]);

  const common = (r: Record<string, unknown>) => ({
    id: String(r.id),
    userId: String(r.user_id),
    agencyId: r.agency_id ? String(r.agency_id) : null,
    occurredAt: String(r.occurred_at),
    billPhotoUrl: (r.bill_photo_url as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    status: toStatus(r.approval_status),
    decidedBy: (r.decided_by as string | null) ?? null,
    decidedAt: (r.decided_at as string | null) ?? null,
    decisionNote: (r.decision_note as string | null) ?? null,
  });

  const claims: ExpenseClaim[] = [
    ...fuel.map((r) => ({
      ...common(r),
      kind: 'fuel' as const,
      amount: toNum(r.amount),
      category: 'Fuel',
      litres: toNum(r.litres),
      odometerKm: toNum(r.odometer_km),
      odometerPhotoUrl: (r.odometer_photo_url as string | null) ?? null,
    })),
    ...expenses.map((r) => ({
      ...common(r),
      kind: 'expense' as const,
      amount: toNum(r.amount),
      category: String(r.category ?? 'Expense'),
      litres: null,
      odometerKm: null,
      odometerPhotoUrl: null,
    })),
  ];

  return claims.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

/** Approve or reject one claim. Rejection needs a reason. */
export async function decideClaim(
  kind: ClaimKind,
  id: string,
  approve: boolean,
  note?: string,
): Promise<void> {
  const { error } = await supabase.rpc('decide_expense_claim' as never, {
    claim_kind: kind,
    claim_id: id,
    approve,
    note: note ?? null,
  } as never);
  if (error) throw error;
}

/** Per person: what is payable (approved) and what is still waiting. */
export function summariseReimbursements(claims: ExpenseClaim[]): Map<string, Reimbursement> {
  const out = new Map<string, Reimbursement>();
  for (const c of claims) {
    const r = out.get(c.userId) ?? {
      userId: c.userId,
      fuel: 0,
      food: 0,
      other: 0,
      total: 0,
      approvedCount: 0,
      pendingAmount: 0,
      pendingCount: 0,
      rejectedCount: 0,
    };
    const amount = c.amount ?? 0;
    if (c.status === 'approved') {
      if (c.kind === 'fuel') r.fuel += amount;
      else if (c.category.trim().toLowerCase() === 'food') r.food += amount;
      else r.other += amount;
      r.total += amount;
      r.approvedCount += 1;
    } else if (c.status === 'pending') {
      r.pendingAmount += amount;
      r.pendingCount += 1;
    } else {
      r.rejectedCount += 1;
    }
    out.set(c.userId, r);
  }
  for (const r of out.values()) {
    r.fuel = round2(r.fuel);
    r.food = round2(r.food);
    r.other = round2(r.other);
    r.total = round2(r.total);
    r.pendingAmount = round2(r.pendingAmount);
  }
  return out;
}
