import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from '@/types/auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Target, Save, RefreshCw, AlertTriangle, Trash2, Info } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import { useAgencies } from '@/hooks/useAgency';
import {
  buildTargetReference, CategoryReferenceRow, CategoryYearFigures, TargetReference,
} from '@/services/target-reference.service';
import { supabase } from '@/integrations/supabase/client';
import {
  AgencyTarget, deleteTarget, describePeriod, listAppTargets, listExternalTargets, saveTarget,
} from '@/services/agency-targets.service';

interface SetTargetsProps {
  user: User;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const QUARTERS: Record<string, number[]> = {
  Q1: [1, 2, 3], Q2: [4, 5, 6], Q3: [7, 8, 9], Q4: [10, 11, 12],
};

const blankFigures = (year: number): CategoryYearFigures => ({
  year, appQuantity: 0, appValue: 0, odooQuantity: 0, odooValue: 0,
});

const money = (value: number) =>
  value.toLocaleString('en-LK', { maximumFractionDigits: 0 });

const quantity = (value: number) =>
  value.toLocaleString('en-LK', { maximumFractionDigits: 0 });

/**
 * One period's figures for one category: this app on the left, Odoo on the
 * right. Either quantity can be clicked to copy it into the target, which is
 * the quickest way to say "the same again" or "a bit more than that".
 */
const FiguresCell = ({
  figures, onCopy,
}: {
  figures: CategoryYearFigures;
  onCopy: (copied: number) => void;
}) => {
  const side = (label: string, qty: number, value: number) => (
    <button
      type="button"
      title={qty > 0
        ? `${label}: ${quantity(qty)} units, LKR ${money(value)} — click to copy`
        : `${label}: nothing in this period`}
      onClick={() => qty > 0 && onCopy(Math.round(qty))}
      className={qty > 0 ? 'rounded px-1 hover:bg-emerald-100' : 'cursor-default text-muted-foreground'}
    >
      <span className="block">{qty > 0 ? quantity(qty) : '—'}</span>
      <span className="block text-xs text-muted-foreground">{value > 0 ? money(value) : ''}</span>
    </button>
  );

  return (
    <div className="flex items-center justify-center gap-3">
      {side('App', figures.appQuantity, figures.appValue)}
      <span className="text-muted-foreground">|</span>
      {side('Odoo', figures.odooQuantity, figures.odooValue)}
    </div>
  );
};

/**
 * Setting a target in this app.
 *
 * The point of the grid is the reference data to its left: the same months in
 * each of the last three years, from this app's invoices and from the Odoo
 * history, side by side. A target is a judgement about next year made while
 * looking at what actually happened.
 *
 * Only a quantity is typed. The value follows from the average price of the
 * active products in that category, because a category spans many prices — VEST
 * alone runs from 450 to 990 — and nobody should have to work that out. The
 * value stays editable for when the average is not the right answer.
 */
/** Select needs a non-empty value, so "the whole agency" gets its own token. */
const AGENCY_WIDE = '__agency__';

const ROLE_LABELS: Record<string, string> = {
  superuser: 'Head office',
  agency: 'Agency manager',
  agent: 'Agent',
  area_manager: 'Area manager',
  sales_manager: 'Sales manager',
};


const SetTargets = ({ user }: SetTargetsProps) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const { agencies } = useAgencies();

  const thisYear = new Date().getFullYear();
  const [agencyId, setAgencyId] = useState<string | null>(
    access.worksAcrossAgencies ? null : user.agencyId ?? null,
  );

  // A target belongs to a person. The agency is still how you find them, since
  // an agency is usually one person, but what gets stored is whose target it is.
  // AGENCY_WIDE keeps the option of one figure for the whole agency, which
  // everyone there is then measured against.
  const [agencyPeople, setAgencyPeople] = useState<Array<{ id: string; name: string; role: string }>>([]);
  const [targetUserId, setTargetUserId] = useState<string>(AGENCY_WIDE);
  const [year, setYear] = useState(thisYear);
  const [periodMode, setPeriodMode] = useState<'month' | 'quarter' | 'year'>('quarter');
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [quarter, setQuarter] = useState('Q1');

  const [reference, setReference] = useState<TargetReference | null>(null);
  const [loadingReference, setLoadingReference] = useState(false);
  const [entries, setEntries] = useState<Record<string, { quantity: string; value: string }>>({});
  const [saving, setSaving] = useState(false);

  const [existing, setExisting] = useState<AgencyTarget[]>([]);
  const [loadingExisting, setLoadingExisting] = useState(false);

  const months = useMemo(() => {
    if (periodMode === 'year') return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    if (periodMode === 'quarter') return QUARTERS[quarter] ?? QUARTERS.Q1;
    return [month];
  }, [periodMode, quarter, month]);

  const agency = useMemo(
    () => agencies.find(candidate => candidate.id === agencyId) ?? null,
    [agencies, agencyId],
  );
  const agencyName = agency?.name?.trim() ?? user.agencyName ?? '';

  const visibleAgencies = useMemo(() => {
    if (access.isSuperuser) return agencies;
    if (access.isAreaManager) return agencies.filter(a => access.agencyIds.includes(a.id));
    return agencies.filter(a => a.id === user.agencyId);
  }, [agencies, access, user.agencyId]);

  const loadReference = useCallback(async () => {
    if (!agencyId) { setReference(null); return; }
    setLoadingReference(true);
    try {
      const result = await buildTargetReference({ agencyId, agencyName, year, months });
      setReference(result);
      if (result.odooError) {
        toast({
          title: 'Odoo history unavailable',
          description: result.odooError,
          variant: 'destructive',
        });
      }
    } catch (error) {
      toast({
        title: 'Could not load past performance',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
      setReference(null);
    } finally {
      setLoadingReference(false);
    }
    // months is derived; its identity changes every render, so it is spread.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyId, agencyName, year, months.join(','), toast]);

  const loadExisting = useCallback(async () => {
    setLoadingExisting(true);
    try {
      const [app, external] = await Promise.all([
        listAppTargets(access.worksAcrossAgencies ? agencyId : user.agencyId),
        listExternalTargets(agencyName || null),
      ]);
      setExisting([...app, ...external].sort((a, b) =>
        b.year - a.year || Math.min(...b.months) - Math.min(...a.months)));
    } catch (error) {
      console.error('Could not list targets:', error);
    } finally {
      setLoadingExisting(false);
    }
  }, [agencyId, agencyName, access.worksAcrossAgencies, user.agencyId]);

  // Who works at the chosen agency. Loaded here so the person a target belongs
  // to can be picked without leaving the screen.
  useEffect(() => {
    if (!agencyId) {
      setAgencyPeople([]);
      setTargetUserId(AGENCY_WIDE);
      return;
    }

    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, role')
        .filter('removed_at', 'is', null)
        .filter('inactive_at', 'is', null)
        .eq('agency_id', agencyId)
        .order('name');

      if (cancelled) return;
      if (error) {
        console.error('Could not load the people at this agency:', error);
        setAgencyPeople([]);
        return;
      }

      const people = (data || []).map(r => ({
        id: r.id as string,
        name: ((r.name as string) || '').trim() || '(unnamed)',
        role: (r.role as string) || '',
      }));
      setAgencyPeople(people);

      // One person at the agency is the normal case, so pick them rather than
      // making it a decision. With more than one, nobody is assumed.
      setTargetUserId(people.length === 1 ? people[0].id : AGENCY_WIDE);
    })();

    return () => { cancelled = true; };
  }, [agencyId]);

  useEffect(() => { void loadReference(); }, [loadReference]);
  useEffect(() => { void loadExisting(); }, [loadExisting]);

  // Typing a quantity prices it at the category's average; the value can then
  // be overridden on its own.
  const setQuantityFor = (row: CategoryReferenceRow, raw: string) => {
    const parsed = Number(raw);
    const priced = Number.isFinite(parsed) && parsed > 0 && row.avgUnitPrice > 0
      ? String(Math.round(parsed * row.avgUnitPrice))
      : '';
    setEntries(previous => ({
      ...previous,
      [row.category]: { quantity: raw, value: priced },
    }));
  };

  const setValueFor = (category: string, raw: string) => {
    setEntries(previous => ({
      ...previous,
      [category]: { quantity: previous[category]?.quantity ?? '', value: raw },
    }));
  };

  // Oldest year on the left, so the three years read left-to-right as time
  // passes. The service hands them back newest first because it sorts the rows
  // by the most recent year.
  const displayYears = useMemo(
    () => (reference ? [...reference.years].reverse() : []),
    [reference],
  );

  const figuresFor = (row: CategoryReferenceRow, historyYear: number) =>
    row.history.find(entry => entry.year === historyYear);

  /** Column totals for each past year, for the header. */
  const historyTotals = useMemo(() => {
    const totals = new Map<number, { app: number; odoo: number }>();
    if (!reference) return totals;
    reference.years.forEach(historyYear => {
      let app = 0;
      let odoo = 0;
      reference.rows.forEach(row => {
        const figures = row.history.find(entry => entry.year === historyYear);
        app += figures?.appValue ?? 0;
        odoo += figures?.odooValue ?? 0;
      });
      totals.set(historyYear, { app, odoo });
    });
    return totals;
  }, [reference]);

  const currentTotals = useMemo(() => {
    let app = 0;
    let odoo = 0;
    (reference?.rows ?? []).forEach(row => {
      app += row.current.appValue;
      odoo += row.current.odooValue;
    });
    return { app, odoo };
  }, [reference]);

  const draftTotals = useMemo(() => {
    let totalQuantity = 0;
    let totalValue = 0;
    Object.values(entries).forEach(entry => {
      totalQuantity += Number(entry.quantity) || 0;
      totalValue += Number(entry.value) || 0;
    });
    return { totalQuantity, totalValue };
  }, [entries]);

  const filledCount = useMemo(
    () => Object.values(entries).filter(entry => Number(entry.quantity) > 0).length,
    [entries],
  );

  const handleSave = async () => {
    if (!agencyId || !reference) return;
    setSaving(true);
    try {
      await saveTarget({
        agencyId,
        agencyName,
        targetUserId: targetUserId === AGENCY_WIDE ? null : targetUserId,
        year,
        months,
        baseYear: reference.years[0] ?? null,
        userId: user.id,
        lines: reference.rows.map(row => ({
          category: row.category,
          quantity: Number(entries[row.category]?.quantity) || 0,
          value: Number(entries[row.category]?.value) || 0,
          avgUnitPrice: row.avgUnitPrice || null,
        })),
      });

      const owner =
        targetUserId === AGENCY_WIDE
          ? `${agencyName} (whole agency)`
          : (agencyPeople.find(p => p.id === targetUserId)?.name ?? agencyName);
      toast({
        title: 'Target saved',
        description: `${describePeriod(year, months)} for ${owner}.`,
      });
      setEntries({});
      await loadExisting();
    } catch (error) {
      toast({
        title: 'Could not save the target',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (target: AgencyTarget) => {
    try {
      await deleteTarget(target.id);
      toast({ title: 'Target removed', description: describePeriod(target.year, target.months) });
      await loadExisting();
    } catch (error) {
      toast({
        title: 'Could not remove the target',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    }
  };

  if (!access.can('targets.set')) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="py-10 text-center space-y-2">
            <Target className="mx-auto h-8 w-8 text-muted-foreground" />
            <p className="font-medium">You cannot set targets</p>
            <p className="text-sm text-muted-foreground">
              Head office decides which user types may set targets, under
              User Management → What each user type can do.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      <Card>
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-xl">
            <Target className="h-5 w-5" />
            Set Targets
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Pick the agency and the months, then enter a quantity per category. The columns to the
            left show what the same months did in each of the last three years, so there is something
            to judge against.
          </p>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label>Agency</Label>
              <Select
                value={agencyId ?? ''}
                onValueChange={setAgencyId}
                disabled={!access.worksAcrossAgencies}
              >
                <SelectTrigger><SelectValue placeholder="Choose an agency" /></SelectTrigger>
                <SelectContent>
                  {visibleAgencies.map(candidate => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.name?.trim()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Target for</Label>
              <Select
                value={targetUserId}
                onValueChange={setTargetUserId}
                disabled={!agencyId}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose a person" />
                </SelectTrigger>
                <SelectContent>
                  {agencyPeople.map(person => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                      {person.role ? ` · ${ROLE_LABELS[person.role] ?? person.role}` : ''}
                    </SelectItem>
                  ))}
                  <SelectItem value={AGENCY_WIDE}>The whole agency</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {!agencyId
                  ? 'Choose an agency first.'
                  : agencyPeople.length === 0
                    ? 'Nobody is attached to this agency yet.'
                    : targetUserId === AGENCY_WIDE
                      ? `One figure for all ${agencyPeople.length} here; each is measured against the whole of it.`
                      : 'Commission for this person is measured against this target.'}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label>Target year</Label>
              <Select value={String(year)} onValueChange={next => setYear(Number(next))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[thisYear + 2, thisYear + 1, thisYear, thisYear - 1].map(option => (
                    <SelectItem key={option} value={String(option)}>{option}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Period</Label>
              <Select
                value={periodMode}
                onValueChange={next => setPeriodMode(next as 'month' | 'quarter' | 'year')}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="month">A single month</SelectItem>
                  <SelectItem value="quarter">A quarter</SelectItem>
                  <SelectItem value="year">The whole year</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{periodMode === 'month' ? 'Month' : periodMode === 'quarter' ? 'Quarter' : 'Covers'}</Label>
              {periodMode === 'month' && (
                <Select value={String(month)} onValueChange={next => setMonth(Number(next))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {MONTHS.map((name, index) => (
                      <SelectItem key={name} value={String(index + 1)}>{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {periodMode === 'quarter' && (
                <Select value={quarter} onValueChange={setQuarter}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.keys(QUARTERS).map(key => (
                      <SelectItem key={key} value={key}>
                        {key} ({QUARTERS[key].map(m => MONTHS[m - 1].slice(0, 3)).join('–')})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {periodMode === 'year' && (
                <p className="text-sm text-muted-foreground pt-2">All twelve months</p>
              )}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Badge variant="secondary">{describePeriod(year, months)}</Badge>
            <Button variant="outline" size="sm" onClick={() => void loadReference()} disabled={loadingReference || !agencyId}>
              <RefreshCw className={`mr-2 h-3.5 w-3.5 ${loadingReference ? 'animate-spin' : ''}`} />
              Reload past performance
            </Button>
          </div>
        </CardContent>
      </Card>

      {!agencyId ? (
        <Card><CardContent className="py-10 text-center text-muted-foreground">
          Choose an agency to begin.
        </CardContent></Card>
      ) : (
        <Tabs defaultValue="enter">
          <TabsList>
            <TabsTrigger value="enter">Enter target</TabsTrigger>
            <TabsTrigger value="existing">
              Targets already set{existing.length > 0 ? ` (${existing.length})` : ''}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="enter" className="space-y-4">
            {reference && !reference.odooAvailable && (
              <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Odoo history could not be read, so only this app's own sales are shown.
                  {reference.odooError ? ` ${reference.odooError}` : ''}
                </span>
              </div>
            )}

            <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                This app's own sales begin in September 2025, so earlier years show only Odoo
                figures. The two are never added together: Odoo bills the agency, this app bills the
                agency's customers, and for recent months they describe the same goods twice.
                Click any quantity to copy it into the target.
                {reference && (
                  <>
                    {' '}Quantities are costed at this agency's own{' '}
                    <strong>
                      {reference.priceType === 'selling_price' ? 'selling price' : 'billing price'}
                    </strong>, as set in Agency Pricing Configuration — never at an Odoo price.
                    {' '}The <strong>{reference.currentYear} so far</strong> column is the same
                    months in the current year, as far as they have got.
                    {reference.currentYearInHistory
                      ? ` For this target year it covers the same months as the ${reference.currentYear} column, so the two agree.`
                      : ''}
                  </>
                )}
              </span>
            </div>

            <Card>
              <CardContent className="p-0">
                {loadingReference ? (
                  <p className="p-6 text-sm text-muted-foreground">Loading past performance…</p>
                ) : !reference ? (
                  <p className="p-6 text-sm text-muted-foreground">No reference data.</p>
                ) : (
                  <div className="max-h-[70vh] overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 z-20 bg-muted shadow-sm">
                        <tr className="text-left">
                          <th className="sticky left-0 z-30 bg-muted p-3 font-semibold">Category</th>
                          <th className="bg-muted p-3 font-semibold whitespace-nowrap">
                            Avg {reference.priceType === 'selling_price' ? 'selling' : 'billing'} price
                            <div className="text-xs font-normal text-muted-foreground">
                              this agency's price
                            </div>
                          </th>
                          {displayYears.map(historyYear => (
                            <th key={historyYear} className="bg-muted p-3 font-semibold text-center whitespace-nowrap">
                              {historyYear}
                              <div className="text-xs font-normal text-muted-foreground">
                                app · odoo
                              </div>
                            </th>
                          ))}
                          <th className="bg-sky-100 p-3 font-semibold text-center whitespace-nowrap">
                            {reference.currentYear} so far
                            <div className="text-xs font-normal text-muted-foreground">
                              app · odoo
                            </div>
                          </th>
                          <th className="bg-muted p-3 font-semibold whitespace-nowrap">Target qty</th>
                          <th className="bg-muted p-3 font-semibold whitespace-nowrap">Target value</th>
                        </tr>
                        <tr className="border-b text-left">
                          <th className="sticky left-0 z-30 bg-muted p-3 text-xs font-medium text-muted-foreground">
                            Total value
                          </th>
                          <th className="bg-muted p-3" />
                          {displayYears.map(historyYear => {
                            const totals = historyTotals.get(historyYear);
                            return (
                              <th
                                key={historyYear}
                                className="bg-muted p-3 text-center text-xs font-semibold whitespace-nowrap"
                              >
                                {money(totals?.app ?? 0)} | {money(totals?.odoo ?? 0)}
                              </th>
                            );
                          })}
                          <th className="bg-sky-100 p-3 text-center text-xs font-semibold whitespace-nowrap">
                            {money(currentTotals.app)} | {money(currentTotals.odoo)}
                          </th>
                          <th className="bg-muted p-3 text-xs font-semibold whitespace-nowrap">
                            {quantity(draftTotals.totalQuantity)}
                          </th>
                          <th className="bg-muted p-3 text-xs font-semibold whitespace-nowrap">
                            {money(draftTotals.totalValue)}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reference.rows.map(row => {
                          const entry = entries[row.category] ?? { quantity: '', value: '' };
                          const filled = Number(entry.quantity) > 0;
                          return (
                            <tr
                              key={row.category}
                              className={`border-b last:border-0 ${filled ? 'bg-emerald-50' : 'bg-background'}`}
                            >
                              <td className="sticky left-0 z-10 bg-inherit p-3">
                                <p className="font-medium">{row.category}</p>
                                <p className="text-xs text-muted-foreground">
                                  {row.productCount > 0
                                    ? `${row.productCount} product${row.productCount === 1 ? '' : 's'}`
                                    : 'no active products'}
                                </p>
                              </td>
                              <td className="p-3 whitespace-nowrap">
                                {row.avgUnitPrice > 0 ? (
                                  <>
                                    <p>{money(row.avgUnitPrice)}</p>
                                    {row.minPrice !== row.maxPrice && (
                                      <p className="text-xs text-muted-foreground">
                                        {money(row.minPrice)}–{money(row.maxPrice)}
                                      </p>
                                    )}
                                  </>
                                ) : <span className="text-muted-foreground">—</span>}
                              </td>

                              {displayYears.map(historyYear => (
                                <td key={historyYear} className="p-3 text-center whitespace-nowrap">
                                  <FiguresCell
                                    figures={figuresFor(row, historyYear) ?? blankFigures(historyYear)}
                                    onCopy={copied => setQuantityFor(row, String(copied))}
                                  />
                                </td>
                              ))}
                              <td className="p-3 text-center whitespace-nowrap bg-sky-50/60">
                                <FiguresCell
                                  figures={row.current}
                                  onCopy={copied => setQuantityFor(row, String(copied))}
                                />
                              </td>

                              <td className="p-3">
                                <Input
                                  type="number"
                                  min="0"
                                  inputMode="numeric"
                                  className="w-24"
                                  placeholder="0"
                                  value={entry.quantity}
                                  onChange={event => setQuantityFor(row, event.target.value)}
                                />
                              </td>
                              <td className="p-3">
                                <Input
                                  type="number"
                                  min="0"
                                  inputMode="numeric"
                                  className="w-32"
                                  placeholder="0"
                                  value={entry.value}
                                  onChange={event => setValueFor(row.category, event.target.value)}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {filledCount} categor{filledCount === 1 ? 'y' : 'ies'} filled ·{' '}
                {quantity(draftTotals.totalQuantity)} units · LKR {money(draftTotals.totalValue)}
              </p>
              <Button onClick={() => void handleSave()} disabled={saving || filledCount === 0}>
                <Save className="mr-2 h-4 w-4" />
                {saving ? 'Saving…' : `Save target for ${describePeriod(year, months)}`}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="existing">
            <Card>
              <CardContent className="p-0">
                {loadingExisting ? (
                  <p className="p-6 text-sm text-muted-foreground">Loading…</p>
                ) : existing.length === 0 ? (
                  <p className="p-6 text-sm text-muted-foreground">
                    No targets yet for this agency.
                  </p>
                ) : (
                  <div className="divide-y">
                    {existing.map(target => (
                      <div key={`${target.source}-${target.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="font-medium">{describePeriod(target.year, target.months)}</p>
                            <Badge variant={target.source === 'app' ? 'secondary' : 'outline'}>
                              {target.source === 'app' ? 'Set here' : 'From the old app'}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {target.targetUserName
                              ? `${target.targetUserName} · ${target.agencyName}`
                              : target.source === 'app'
                                ? `${target.agencyName} (whole agency)`
                                : target.agencyName}{' '}
                            · {target.lines.length} categories ·{' '}
                            {quantity(target.totalQuantity)} units · LKR {money(target.totalValue)}
                            {target.baseYear ? ` · based on ${target.baseYear}` : ''}
                          </p>
                        </div>
                        {target.source === 'app' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive"
                            onClick={() => void handleDelete(target)}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" />
                            Remove
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
};

export default SetTargets;
