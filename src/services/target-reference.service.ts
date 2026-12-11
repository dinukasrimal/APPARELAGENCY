import { supabase } from '@/integrations/supabase/client';
import { ExternalDataService } from '@/services/external-data.service';

/**
 * The figures a person needs in front of them while setting a target.
 *
 * Two sources, deliberately kept apart rather than added together:
 *
 *   - this app's own invoices, which only begin in September 2025;
 *   - the Odoo sales history in the external project, which goes back to 2023.
 *
 * They overlap for recent months and measure different things (Odoo bills the
 * agency, this app bills the agency's customers), so summing them would
 * double-count. They are shown side by side and the person decides.
 *
 * "Category" means products.sub_category — VEST, BOXER, SOLACE — because that
 * is the level both the Odoo invoice lines and the old targets use.
 *
 * Prices come from this system, never from Odoo, and from the price the agency
 * itself sells at: Agency Pricing Configuration decides whether that is the
 * selling price or the billing price, and most agencies are on billing.
 */

export interface CategoryYearFigures {
  year: number;
  appQuantity: number;
  appValue: number;
  odooQuantity: number;
  odooValue: number;
}

export interface CategoryReferenceRow {
  category: string;
  /** Active products in this category, and what they cost today. */
  productCount: number;
  avgUnitPrice: number;
  minPrice: number;
  maxPrice: number;
  /** Most recent year first. */
  history: CategoryYearFigures[];
  /** The same months in the current calendar year, as far as they have got. */
  current: CategoryYearFigures;
}

export interface TargetReference {
  /** The years looked back over, most recent first. */
  years: number[];
  /**
   * Which price the agency sells at, per Agency Pricing Configuration. Targets
   * are costed with this, not with a global list price.
   */
  priceType: 'selling_price' | 'billing_price';
  /** The calendar year the `current` figures belong to. */
  currentYear: number;
  /**
   * True when the current year is also one of the history years, which happens
   * when setting a target for next year. The figures then repeat, so the screen
   * can say so rather than look like it is counting twice.
   */
  currentYearInHistory: boolean;
  rows: CategoryReferenceRow[];
  odooAvailable: boolean;
  odooError?: string;
}

interface Figures { quantity: number; value: number }

const emptyFigures = (): Figures => ({ quantity: 0, value: 0 });

const add = (into: Map<string, Figures>, key: string, quantity: number, value: number) => {
  const current = into.get(key) ?? emptyFigures();
  current.quantity += quantity;
  current.value += value;
  into.set(key, current);
};

/** Odoo lines carry the figure under one of several names depending on vintage. */
const lineFigures = (line: Record<string, unknown>): { category: string; quantity: number; value: number } | null => {
  const category = String(line.product_category ?? '').toUpperCase().trim();
  if (!category) return null;

  const quantity = Number(line.qty_delivered ?? line.product_uom_qty ?? line.quantity ?? 0);
  const unitPrice = Number(line.price_unit ?? 0);
  const value = Number(
    line.price_subtotal ?? line.price_total ?? line.subtotal ?? line.total_amount ?? quantity * unitPrice,
  );

  if (!quantity && !value) return null;
  return { category, quantity, value };
};

const parseLines = (orderLines: unknown): Array<Record<string, unknown>> => {
  let lines = orderLines;
  if (typeof lines === 'string') {
    try { lines = JSON.parse(lines); } catch { return []; }
  }
  if (Array.isArray(lines)) return lines as Array<Record<string, unknown>>;
  if (lines && typeof lines === 'object') return [lines as Record<string, unknown>];
  return [];
};

export interface TargetReferenceRequest {
  agencyId: string;
  /** Used to find this agency in the external project, which keys on name. */
  agencyName: string;
  /** The year the target is for; history is the years before it. */
  year: number;
  /** The months the target covers, 1–12. The same months are read in each past year. */
  months: number[];
  yearsBack?: number;
}

export async function buildTargetReference(
  request: TargetReferenceRequest,
): Promise<TargetReference> {
  const { agencyId, agencyName, year, months, yearsBack = 3 } = request;
  const years = Array.from({ length: yearsBack }, (_, index) => year - index - 1);
  const monthSet = new Set(months);
  const currentYear = new Date().getFullYear();
  // Every year that has to be read: the history, plus the current one for the
  // "so far" column, which may or may not already be among them.
  const yearsToRead = [...new Set([...years, currentYear])];

  // Prices and this app's own history: both come from our own database.
  const [priceResult, ...appResults] = await Promise.all([
    supabase.rpc('category_price_reference_for_agency', { target_agency: agencyId }),
    ...yearsToRead.map(historyYear =>
      supabase.rpc('agency_category_achievement_months', {
        target_agency: agencyId,
        in_year: historyYear,
        in_months: months,
      })),
  ]);

  if (priceResult.error) throw priceResult.error;

  const appByYear = new Map<number, Map<string, Figures>>();
  yearsToRead.forEach((historyYear, index) => {
    const result = appResults[index];
    const byCategory = new Map<string, Figures>();
    if (result.error) {
      console.error(`Could not read ${historyYear} achievement:`, result.error);
    } else {
      (result.data || []).forEach((row: { product_category: string; quantity: number; value: number }) => {
        add(byCategory, String(row.product_category).toUpperCase().trim(),
            Number(row.quantity || 0), Number(row.value || 0));
      });
    }
    appByYear.set(historyYear, byCategory);
  });

  // The Odoo history. One fetch covers every year asked for; the lines are then
  // bucketed locally, because the external invoices are stored with their lines
  // as JSON and cannot be grouped by the database.
  const odooByYear = new Map<number, Map<string, Figures>>();
  yearsToRead.forEach(historyYear => odooByYear.set(historyYear, new Map()));

  let odooAvailable = false;
  let odooError: string | undefined;

  const externalService = new ExternalDataService();
  if (externalService.isAvailable()) {
    const oldest = Math.min(...yearsToRead);
    const newest = Math.max(...yearsToRead);
    const { data: invoices, error } = await externalService.getInvoices({
      agencyName,
      startDate: `${oldest}-01-01`,
      endDate: `${newest}-12-31`,
    });

    if (error) {
      odooError = error;
    } else {
      odooAvailable = true;
      (invoices || []).forEach(invoice => {
        const dateOrder = String((invoice as { date_order?: string }).date_order ?? '');
        const invoiceYear = Number(dateOrder.slice(0, 4));
        const invoiceMonth = Number(dateOrder.slice(5, 7));
        const bucket = odooByYear.get(invoiceYear);
        if (!bucket || !monthSet.has(invoiceMonth)) return;

        parseLines((invoice as { order_lines?: unknown }).order_lines).forEach(rawLine => {
          const line = lineFigures(rawLine);
          if (line) add(bucket, line.category, line.quantity, line.value);
        });
      });
    }
  } else {
    odooError = 'The external project is not configured, so Odoo history is unavailable.';
  }

  // Every category appears, whether or not it sold in these months before: a
  // target may well be set for something the agency has not sold yet. Anything
  // that shows up only in history is kept too, so a retired category's past is
  // not hidden.
  const prices = new Map<string, { count: number; avg: number; min: number; max: number }>();
  let priceType: 'selling_price' | 'billing_price' = 'billing_price';
  (priceResult.data || []).forEach((row: {
    product_category: string; product_count: number;
    avg_unit_price: number; min_unit_price: number; max_unit_price: number;
    price_type: string;
  }) => {
    if (row.price_type === 'selling_price' || row.price_type === 'billing_price') {
      priceType = row.price_type;
    }
    prices.set(String(row.product_category).toUpperCase().trim(), {
      count: Number(row.product_count || 0),
      avg: Number(row.avg_unit_price || 0),
      min: Number(row.min_unit_price || 0),
      max: Number(row.max_unit_price || 0),
    });
  });

  const figuresOf = (historyYear: number, category: string): CategoryYearFigures => {
    const app = appByYear.get(historyYear)?.get(category) ?? emptyFigures();
    const odoo = odooByYear.get(historyYear)?.get(category) ?? emptyFigures();
    return {
      year: historyYear,
      appQuantity: app.quantity,
      appValue: app.value,
      odooQuantity: odoo.quantity,
      odooValue: odoo.value,
    };
  };

  const categories = new Set<string>(prices.keys());
  [...appByYear.values(), ...odooByYear.values()].forEach(byCategory => {
    byCategory.forEach((_, category) => categories.add(category));
  });

  const rows: CategoryReferenceRow[] = [...categories].map(category => {
    const price = prices.get(category);
    return {
      category,
      productCount: price?.count ?? 0,
      avgUnitPrice: price?.avg ?? 0,
      minPrice: price?.min ?? 0,
      maxPrice: price?.max ?? 0,
      history: years.map(historyYear => figuresOf(historyYear, category)),
      current: figuresOf(currentYear, category),
    };
  });

  // Busiest last year first, so the categories that matter are not buried
  // under the ones that never sell.
  rows.sort((a, b) => {
    const weight = (row: CategoryReferenceRow) => {
      const last = row.history[0];
      return last ? Math.max(last.appValue, last.odooValue) : 0;
    };
    const difference = weight(b) - weight(a);
    return difference !== 0 ? difference : a.category.localeCompare(b.category);
  });

  return {
    years,
    priceType,
    currentYear,
    currentYearInHistory: years.includes(currentYear),
    rows,
    odooAvailable,
    odooError,
  };
}
