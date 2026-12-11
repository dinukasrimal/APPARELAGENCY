import { supabase } from '@/integrations/supabase/client';
import { ExternalDataService } from '@/services/external-data.service';

/**
 * Targets set in this app, and the ones that came from the old app.
 *
 * Both are listed together because head office thinks of them as one thing: a
 * target for an agency, for some months of a year, broken down by category.
 * Only the ones held here can be edited; the external ones are read-only and
 * marked as such, since this app is not their owner.
 */

export interface TargetLine {
  category: string;
  quantity: number;
  value: number;
  avgUnitPrice?: number | null;
}

export interface AgencyTarget {
  id: string;
  source: 'app' | 'external';
  agencyId: string | null;
  agencyName: string;
  /** Whose target this is. Null means the agency as a whole. */
  targetUserId: string | null;
  targetUserName: string | null;
  year: number;
  months: number[];
  baseYear: number | null;
  notes?: string | null;
  lines: TargetLine[];
  totalQuantity: number;
  totalValue: number;
  createdAt?: string | null;
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "Apr–Jun 2026", "Aug 2026", or "Jan, Mar, Jul 2026" when the months do not run on. */
export const describePeriod = (year: number, months: number[]): string => {
  const sorted = [...months].sort((a, b) => a - b);
  if (sorted.length === 0) return String(year);
  if (sorted.length === 12) return `Full year ${year}`;
  if (sorted.length === 1) return `${MONTH_NAMES[sorted[0] - 1]} ${year}`;

  const runsOn = sorted.every((month, index) => index === 0 || month === sorted[index - 1] + 1);
  if (runsOn) {
    return `${MONTH_NAMES[sorted[0] - 1]}–${MONTH_NAMES[sorted[sorted.length - 1] - 1]} ${year}`;
  }
  return `${sorted.map(month => MONTH_NAMES[month - 1]).join(', ')} ${year}`;
};

const totals = (lines: TargetLine[]) => ({
  totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
  totalValue: lines.reduce((sum, line) => sum + line.value, 0),
});

export interface SaveTargetInput {
  agencyId: string;
  agencyName: string;
  /**
   * Whose target this is. Null stores it against the agency as a whole, which
   * commission then falls back to for everyone there.
   */
  targetUserId: string | null;
  year: number;
  months: number[];
  baseYear: number | null;
  notes?: string | null;
  lines: TargetLine[];
  /** Who is doing the saving, recorded as created_by. */
  userId: string;
}

/**
 * Writes a target and its lines.
 *
 * The lines are replaced wholesale rather than merged: a category the person
 * cleared has to disappear, and working out which ones vanished is the kind of
 * thing that goes wrong quietly.
 */
export async function saveTarget(input: SaveTargetInput): Promise<string> {
  const months = [...new Set(input.months)].sort((a, b) => a - b);
  if (months.length === 0) throw new Error('Choose at least one month for this target.');

  const kept = input.lines.filter(line => line.quantity > 0 || line.value > 0);
  if (kept.length === 0) throw new Error('Enter a quantity for at least one category.');

  // One target per person per period, and one for the agency as a whole, are
  // each enforced by a *partial* unique index - a null user_id does not compare
  // equal to itself. Postgres cannot infer a partial index from an upsert's
  // column list, so the existing row is found first and then updated.
  let existing = supabase
    .from('agency_sales_targets')
    .select('id')
    .eq('agency_id', input.agencyId)
    .eq('year', input.year)
    .eq('months', `{${months.join(',')}}`);

  existing = input.targetUserId
    ? existing.eq('user_id', input.targetUserId)
    : existing.is('user_id', null);

  const { data: found, error: findError } = await existing.maybeSingle();
  if (findError) throw findError;

  const payload = {
    agency_id: input.agencyId,
    user_id: input.targetUserId,
    year: input.year,
    months,
    base_year: input.baseYear,
    notes: input.notes ?? null,
    created_by: input.userId,
    updated_at: new Date().toISOString(),
  };

  const { data: header, error: headerError } = found
    ? await supabase
        .from('agency_sales_targets')
        .update(payload)
        .eq('id', found.id)
        .select('id')
        .single()
    : await supabase
        .from('agency_sales_targets')
        .insert(payload)
        .select('id')
        .single();

  if (headerError) throw headerError;

  const { error: clearError } = await supabase
    .from('agency_sales_target_lines')
    .delete()
    .eq('target_id', header.id);
  if (clearError) throw clearError;

  const { error: linesError } = await supabase
    .from('agency_sales_target_lines')
    .insert(kept.map(line => ({
      target_id: header.id,
      product_category: line.category,
      quantity: line.quantity,
      value: line.value,
      avg_unit_price: line.avgUnitPrice ?? null,
    })));
  if (linesError) throw linesError;

  return header.id as string;
}

export async function deleteTarget(targetId: string): Promise<void> {
  const { error } = await supabase.from('agency_sales_targets').delete().eq('id', targetId);
  if (error) throw error;
}

/** Targets held in this app. RLS limits these to the agencies the caller covers. */
export async function listAppTargets(agencyId?: string | null): Promise<AgencyTarget[]> {
  let query = supabase
    .from('agency_sales_targets')
    .select('id, agency_id, user_id, year, months, base_year, notes, created_at, agencies(name), profiles!agency_sales_targets_user_id_fkey(name), agency_sales_target_lines(product_category, quantity, value, avg_unit_price)')
    .order('year', { ascending: false });

  if (agencyId) query = query.eq('agency_id', agencyId);

  const { data, error } = await query;
  if (error) throw error;

  return (data || []).map(row => {
    const lines: TargetLine[] = ((row.agency_sales_target_lines as Array<{
      product_category: string; quantity: number; value: number; avg_unit_price: number | null;
    }>) || []).map(line => ({
      category: line.product_category,
      quantity: Number(line.quantity || 0),
      value: Number(line.value || 0),
      avgUnitPrice: line.avg_unit_price,
    }));

    return {
      id: row.id as string,
      source: 'app' as const,
      agencyId: row.agency_id as string,
      agencyName: (row.agencies as { name?: string } | null)?.name?.trim() || 'Agency',
      targetUserId: (row.user_id as string | null) ?? null,
      targetUserName: (row.profiles as { name?: string } | null)?.name?.trim() ?? null,
      year: Number(row.year),
      months: ((row.months as number[]) || []).map(Number),
      baseYear: row.base_year === null ? null : Number(row.base_year),
      notes: row.notes as string | null,
      createdAt: row.created_at as string,
      lines,
      ...totals(lines),
    };
  });
}

/**
 * Targets still living in the old app. Read-only here.
 *
 * Its months arrive as zero-padded strings (["04","05","06"]) and its lines as
 * a JSON array, so both are normalised into the same shape as ours.
 */
export async function listExternalTargets(agencyName: string | null): Promise<AgencyTarget[]> {
  if (!agencyName) return [];

  const service = new ExternalDataService();
  if (!service.isAvailable()) return [];

  const { data, error } = await service.getSalesTargets({ agencyName });
  if (error) {
    console.error('Could not read the old app\'s targets:', error);
    return [];
  }

  return (data || []).map(target => {
    const rawMonths = target.target_months as unknown;
    const months = (Array.isArray(rawMonths) ? rawMonths : [rawMonths])
      .map(month => Number(String(month).trim()))
      .filter(month => month >= 1 && month <= 12);

    const rawLines = Array.isArray(target.target_data) ? target.target_data : [];
    const lines: TargetLine[] = rawLines
      .map((line: Record<string, unknown>) => ({
        category: String(line.product_category ?? '').toUpperCase().trim(),
        quantity: Number(line.quantity ?? line.initial_quantity ?? 0),
        value: Number(line.value ?? line.initial_value ?? 0),
      }))
      .filter((line: TargetLine) => !!line.category);

    return {
      id: String(target.id),
      source: 'external' as const,
      agencyId: null,
      targetUserId: null,
      targetUserName: null,
      agencyName: target.customer_name,
      year: Number(target.target_year),
      months,
      baseYear: target.base_year === null || target.base_year === undefined
        ? null : Number(target.base_year),
      createdAt: target.created_at ?? null,
      lines,
      // The old app stores its own totals; they are authoritative for it,
      // since a rounding rule there is not one we can reproduce.
      totalQuantity: Number(target.adjusted_total_qty ?? target.initial_total_qty ?? 0)
        || totals(lines).totalQuantity,
      totalValue: Number(target.adjusted_total_value ?? target.initial_total_value ?? 0)
        || totals(lines).totalValue,
    };
  });
}
