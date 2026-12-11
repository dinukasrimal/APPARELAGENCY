import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, Fuel, ShieldAlert, Utensils, Gauge, Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAgencies } from '@/hooks/useAgency';
import { useAccess } from '@/hooks/useAccess';
import {
  ExpenseAuditDay,
  ExpenseFlag,
  FLAG_LABELS,
  fetchExpenseAudit,
  summarise,
} from '@/services/expense-audit.service';

interface Props {
  user: User;
}

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const dec = (n: number, places = 2) =>
  n.toLocaleString(undefined, { minimumFractionDigits: places, maximumFractionDigits: places });

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const ExpenseAuditReport = ({ user }: Props) => {
  const { toast } = useToast();
  const { agencies } = useAgencies(user);
  const access = useAccess(user);
  const canView = access.can('reports.expense_audit');

  // Default to the month so far, which is what a manager checking claims
  // before payroll actually wants.
  const today = new Date();
  const [fromDate, setFromDate] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [toDate, setToDate] = useState(isoDay(today));
  const [agencyId, setAgencyId] = useState<string>('all');
  const [onlyFlagged, setOnlyFlagged] = useState(true);

  const [rows, setRows] = useState<ExpenseAuditDay[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchExpenseAudit({
        fromDate,
        toDate,
        agencyId: agencyId === 'all' ? null : agencyId,
      });
      setRows(data);
      setLoaded(true);
    } catch (error) {
      console.error('Error loading expense audit:', error);
      toast({
        title: 'Could not load the report',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, agencyId, toast]);

  useEffect(() => {
    if (canView) void load();
    // Loading once on open; afterwards the Refresh button is explicit, because
    // this query is heavy and nobody wants it re-running on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canView]);

  const summaries = useMemo(() => summarise(rows), [rows]);

  const flaggedDays = useMemo(() => rows.filter((r) => r.flags.length > 0), [rows]);
  const visibleDays = useMemo(() => {
    const list = onlyFlagged ? flaggedDays : rows;
    return [...list].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.userName.localeCompare(b.userName)));
  }, [onlyFlagged, flaggedDays, rows]);

  const totals = useMemo(() => {
    const claimed = rows.reduce((a, r) => a + r.claimedTotal, 0);
    const food = rows.reduce((a, r) => a + r.foodAmount, 0);
    const fuel = rows.reduce((a, r) => a + r.fuelAmount, 0);
    const noActivity = rows.filter((r) => r.flags.includes('claimed_no_activity'));
    const litres = rows.reduce((a, r) => a + r.fuelLitres, 0);
    const distance = rows.reduce((a, r) => a + (r.odometerGoesBackwards ? 0 : r.distanceKm ?? 0), 0);
    return {
      claimed,
      food,
      fuel,
      noActivityDays: noActivity.length,
      noActivityAmount: noActivity.reduce((a, r) => a + r.claimedTotal, 0),
      kmPerLitre: litres > 0 && distance > 0 ? distance / litres : null,
      distance,
      litres,
    };
  }, [rows]);

  if (!canView) {
    return (
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-amber-600" />
            Not available to you
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-slate-600">
          <p>
            This report shows every colleague's expense claims and sales, so it is limited to
            people granted the <strong>Review expense claims</strong> permission.
          </p>
          <p>Ask head office to grant it under Settings → Role Permissions.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">Expense vs Activity</h1>
        <p className="text-sm text-slate-600">
          What each rep claimed, next to what they recorded doing that day. Days that do not add up
          are marked. The report shows the pattern; the judgement is yours.
        </p>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div>
            <Label>From</Label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-40" />
          </div>
          <div>
            <Label>To</Label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-40" />
          </div>
          <div>
            <Label>Agency</Label>
            <Select value={agencyId} onValueChange={setAgencyId}>
              <SelectTrigger className="w-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All agencies I can see</SelectItem>
                {agencies.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {loading ? 'Loading...' : 'Refresh'}
          </Button>
          <Button variant={onlyFlagged ? 'default' : 'outline'} onClick={() => setOnlyFlagged((v) => !v)}>
            {onlyFlagged ? `Showing flagged only (${flaggedDays.length})` : `Showing all days (${rows.length})`}
          </Button>
        </CardContent>
      </Card>

      {loaded && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase text-slate-500">Claimed in period</p>
              <p className="text-2xl font-bold text-slate-800">LKR {money(totals.claimed)}</p>
              <p className="mt-1 text-xs text-slate-500">
                Food {money(totals.food)} · Fuel {money(totals.fuel)}
              </p>
            </CardContent>
          </Card>
          <Card className={totals.noActivityDays > 0 ? 'border-red-300 bg-red-50/60' : undefined}>
            <CardContent className="pt-6">
              <p className="text-xs uppercase text-slate-500">Claimed with nothing logged</p>
              <p className="text-2xl font-bold text-red-700">
                {totals.noActivityDays} {totals.noActivityDays === 1 ? 'day' : 'days'}
              </p>
              <p className="mt-1 text-xs text-red-700">
                {totals.noActivityAmount > 0
                  ? `LKR ${money(totals.noActivityAmount)} claimed`
                  : 'fuel logged without an amount'}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase text-slate-500">Km per litre</p>
              <p className="text-2xl font-bold text-slate-800">
                {totals.kmPerLitre === null ? '—' : dec(totals.kmPerLitre)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {totals.litres > 0
                  ? `${money(totals.distance)} km on ${dec(totals.litres, 1)} L`
                  : 'No litres recorded yet'}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <p className="text-xs uppercase text-slate-500">Food per claimed day</p>
              <p className="text-2xl font-bold text-slate-800">
                {(() => {
                  const days = rows.filter((r) => r.foodAmount > 0).length;
                  return days > 0 ? `LKR ${money(totals.food / days)}` : '—';
                })()}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {rows.filter((r) => r.foodAmount > 0).length} days with a food claim
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      {loaded && summaries.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Per rep</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  <th className="p-2">Rep</th>
                  <th className="p-2 text-right">Food</th>
                  <th className="p-2 text-right">Food / day</th>
                  <th className="p-2 text-right">Fuel</th>
                  <th className="p-2 text-right">Other</th>
                  <th className="p-2 text-right">Total claimed</th>
                  <th className="p-2 text-right">Km</th>
                  <th className="p-2 text-right">Km / L</th>
                  <th className="p-2 text-right">Cost / km</th>
                  <th className="p-2 text-right">Sales</th>
                  <th className="p-2 text-right">Claimed per 100 sales</th>
                  <th className="p-2 text-right">Unexplained</th>
                </tr>
              </thead>
              <tbody>
                {summaries.map((s) => (
                  <tr
                    key={s.userId}
                    className={s.daysClaimedNoActivity > 0 ? 'border-t bg-red-50/70' : 'border-t'}
                  >
                    <td className="p-2">
                      <p className="font-medium text-slate-800">{s.userName}</p>
                      <p className="text-xs text-slate-500">{s.agencyName}</p>
                    </td>
                    <td className="p-2 text-right">{money(s.foodTotal)}</td>
                    <td className="p-2 text-right">
                      {s.foodDays > 0 ? money(s.foodPerClaimedDay) : '—'}
                      {s.foodDays > 0 && (
                        <span className="block text-xs text-slate-400">{s.foodDays} d</span>
                      )}
                    </td>
                    <td className="p-2 text-right">{money(s.fuelTotal)}</td>
                    <td className="p-2 text-right">{money(s.otherTotal)}</td>
                    <td className="p-2 text-right font-medium">{money(s.claimedTotal)}</td>
                    <td className="p-2 text-right">{s.distanceTotal > 0 ? money(s.distanceTotal) : '—'}</td>
                    <td className="p-2 text-right">
                      {s.kmPerLitre === null ? (
                        <span
                          className="text-slate-400"
                          title={
                            s.kmPerLitreUnreliable
                              ? 'An odometer reading in this period goes backwards, so this cannot be worked out.'
                              : 'Needs both litres and two odometer readings.'
                          }
                        >
                          —
                        </span>
                      ) : (
                        dec(s.kmPerLitre)
                      )}
                    </td>
                    <td className="p-2 text-right">{s.costPerKm === null ? '—' : dec(s.costPerKm)}</td>
                    <td className="p-2 text-right">{money(s.salesValue)}</td>
                    <td className="p-2 text-right">
                      {s.claimedPer100Sales === null ? '—' : dec(s.claimedPer100Sales)}
                    </td>
                    <td className="p-2 text-right">
                      {s.daysClaimedNoActivity > 0 ? (
                        <span className="font-semibold text-red-700">
                          {s.daysClaimedNoActivity} {s.daysClaimedNoActivity === 1 ? 'day' : 'days'}
                          <span className="block text-xs font-normal">
                            {s.amountClaimedNoActivity > 0
                              ? `LKR ${money(s.amountClaimedNoActivity)}`
                              : 'no amount recorded'}
                          </span>
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {loaded && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">
              {onlyFlagged ? 'Days worth a look' : 'Every day'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {visibleDays.length === 0 ? (
              <p className="text-sm text-slate-500">
                {onlyFlagged
                  ? 'Nothing flagged in this period. Every claim has activity recorded against it.'
                  : 'No claims or activity in this period.'}
              </p>
            ) : (
              visibleDays.map((r) => {
                const severe = r.flags.some((f) => FLAG_LABELS[f].severe);
                return (
                  <div
                    key={`${r.userId}-${r.agencyId}-${r.day}`}
                    className={`rounded-xl border p-3 ${
                      severe ? 'border-red-300 bg-red-50/60' : r.flags.length > 0 ? 'border-amber-300 bg-amber-50/50' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-medium text-slate-800">
                          {r.userName}
                          <span className="ml-2 text-xs font-normal text-slate-500">{r.agencyName}</span>
                        </p>
                        <p className="text-xs text-slate-500">
                          {new Date(`${r.day}T00:00:00`).toLocaleDateString(undefined, {
                            weekday: 'short',
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                          {r.isNoPayDay && <span className="ml-2 text-red-700">no-pay day</span>}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {r.flags.map((f) => (
                          <Badge
                            key={f}
                            variant="outline"
                            title={FLAG_LABELS[f].explain}
                            className={
                              FLAG_LABELS[f].severe
                                ? 'border-red-400 bg-red-100 text-red-800'
                                : 'border-amber-400 bg-amber-100 text-amber-800'
                            }
                          >
                            <AlertTriangle className="mr-1 h-3 w-3" />
                            {FLAG_LABELS[f].label}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                      <div>
                        <p className="flex items-center gap-1 text-xs uppercase text-slate-500">
                          <Utensils className="h-3 w-3" /> Food
                        </p>
                        <p className="font-medium">{r.foodAmount > 0 ? money(r.foodAmount) : '—'}</p>
                      </div>
                      <div>
                        <p className="flex items-center gap-1 text-xs uppercase text-slate-500">
                          <Fuel className="h-3 w-3" /> Fuel
                        </p>
                        <p className="font-medium">
                          {r.fuelFills > 0
                            ? `${r.fuelAmount > 0 ? money(r.fuelAmount) : 'no amount'}${
                                r.fuelLitres > 0 ? ` · ${dec(r.fuelLitres, 1)} L` : ' · no litres'
                              }`
                            : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="flex items-center gap-1 text-xs uppercase text-slate-500">
                          <Gauge className="h-3 w-3" /> Distance
                        </p>
                        <p className="font-medium">
                          {r.distanceKm === null
                            ? r.odometerReadings === 1
                              ? 'one reading only'
                              : '—'
                            : `${money(r.distanceKm)} km`}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs uppercase text-slate-500">Hours</p>
                        <p className="font-medium">
                          {r.clockedIn ? dec(r.hoursWorked, 1) : <span className="text-red-700">not clocked in</span>}
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 rounded-lg bg-white/70 p-2 text-sm">
                      <p className="text-xs uppercase text-slate-500">Activity log that day</p>
                      {r.activityCount === 0 ? (
                        <p className="font-medium text-red-700">Nothing recorded</p>
                      ) : (
                        <p className="text-slate-700">
                          {[
                            r.invoiceCount > 0 && `${r.invoiceCount} invoices (${money(r.invoiceValue)})`,
                            r.salesOrderCount > 0 && `${r.salesOrderCount} orders (${money(r.salesOrderValue)})`,
                            r.collectionCount > 0 && `${r.collectionCount} collections (${money(r.collectionValue)})`,
                            r.visitCount > 0 && `${r.visitCount} visits`,
                            r.customerCount > 0 && `${r.customerCount} new customers`,
                            r.rackPhotoCount > 0 && `${r.rackPhotoCount} rack photos`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
};

export default ExpenseAuditReport;
