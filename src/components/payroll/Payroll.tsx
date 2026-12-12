import { useCallback, useEffect, useMemo, useState } from 'react';
import { Reimbursement, loadClaims, summariseReimbursements } from '@/services/expense-claims.service';
import { User } from '@/types/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  ShieldAlert,
  Loader2,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Landmark,
  Download,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import {
  AttendanceDay,
  Payslip,
  PayrollSettings,
  BankSlipRecord,
  bankSlipFor,
  buildPayslips,
  grantWorkingDay,
  loadBankSlipHistory,
  loadPayrollPeriod,
  logBankSlip,
  periodRange,
} from '@/services/payroll.service';
import type { BankSlip } from '@/services/bank-slip.service';

interface Props {
  user: User;
}

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money0 = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

const Payroll = ({ user }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canView = access.can('payroll.view') || access.can('payroll.manage');
  const canOverride = access.can('payroll.override_day') || access.can('payroll.manage');

  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);

  const [slips, setSlips] = useState<Payslip[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const [settings, setSettings] = useState<PayrollSettings | null>(null);
  const [slipDate, setSlipDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slip, setSlip] = useState<BankSlip | null>(null);
  const [slipHistory, setSlipHistory] = useState<BankSlipRecord[]>([]);
  const [slipBusy, setSlipBusy] = useState(false);
  const [grantFor, setGrantFor] = useState<{ slip: Payslip; day: AttendanceDay } | null>(null);
  const [grantReason, setGrantReason] = useState('');
  const [granting, setGranting] = useState(false);
  const [reimbursements, setReimbursements] = useState<Reimbursement[]>([]);
  const [claimNames, setClaimNames] = useState<Map<string, string>>(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const inputs = await loadPayrollPeriod(year, month);
      setSlips(buildPayslips(inputs));
      setSettings(inputs.settings);
      // A slip belongs to the month it was built for, so drop any previous one.
      setSlip(null);
      setSlipHistory(await loadBankSlipHistory(year, month));
      // Reimbursement is shown apart from pay; a failure here must not hide payroll.
      try {
        const [claims, names] = await Promise.all([
          loadClaims({ year, month }),
          supabase.from('profiles').select('id, name'),
        ]);
        setReimbursements(Array.from(summariseReimbursements(claims).values()));
        setClaimNames(
          new Map(
            ((names.data ?? []) as { id: string; name: string | null }[]).map((r) => [
              r.id,
              r.name ?? '(unnamed)',
            ]),
          ),
        );
      } catch (claimError) {
        console.warn('Could not load reimbursements:', claimError);
        setReimbursements([]);
      }
      setLoaded(true);
    } catch (error) {
      console.error('Error loading payroll:', error);
      toast({
        title: 'Could not load payroll',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [year, month, toast]);

  useEffect(() => {
    if (canView) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canView, year, month]);

  const canManage = access.can('payroll.manage');

  /**
   * Build the slip but do not send it anywhere. Nothing is downloaded or
   * recorded until the figures have been shown and the download asked for.
   */
  const prepareSlip = () => {
    if (!settings) return;
    const [y, m, d] = slipDate.split('-').map(Number);
    setSlip(bankSlipFor(slips, settings, { year, month }, new Date(y, (m ?? 1) - 1, d ?? 1)));
  };

  const downloadSlip = async () => {
    if (!slip?.content) return;
    setSlipBusy(true);
    try {
      await logBankSlip({
        year,
        month,
        valueDate: slip.valueDate,
        recordCount: slip.recordCount,
        totalAmount: slip.totalAmount,
        fileName: slip.fileName,
        narrative: slip.narrative,
        generatedBy: user.id,
      });

      // The bank reads a plain fixed-width file; no BOM, no re-encoding.
      const blob = new Blob([slip.content], { type: 'text/plain;charset=us-ascii' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = slip.fileName;
      a.click();
      URL.revokeObjectURL(url);

      setSlipHistory(await loadBankSlipHistory(year, month));
      toast({
        title: 'Bank slip downloaded',
        description: `${slip.recordCount} payments, ${money(slip.totalAmount)}. Recorded in the payroll log.`,
      });
    } catch (error) {
      toast({
        title: 'Could not produce the slip',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSlipBusy(false);
    }
  };

  const totals = useMemo(() => {
    const sum = (pick: (s: Payslip) => number) => slips.reduce((a, s) => a + pick(s), 0);
    return {
      people: slips.length,
      gross: sum((s) => s.gross),
      net: sum((s) => s.net),
      commission: sum((s) => s.commission),
      epfEmployee: sum((s) => s.epfEmployee),
      epfEmployer: sum((s) => s.epfEmployer),
      etfEmployer: sum((s) => s.etfEmployer),
      employerCost: sum((s) => s.employerCost),
      deduction: sum((s) => s.attendanceDeduction + s.attendanceAllowanceCut),
      unpaidDays: sum((s) => s.unpaidShortDays),
      awaiting: slips.filter((s) => s.commissionStatus === 'pending' || s.commissionStatus === 'none')
        .filter((s) => s.indicativeCommission > 0).length,
    };
  }, [slips]);

  const submitGrant = async () => {
    if (!grantFor || !grantReason.trim()) return;
    setGranting(true);
    try {
      await grantWorkingDay({
        userId: grantFor.slip.userId,
        day: grantFor.day.day,
        reason: grantReason.trim(),
        approvedBy: user.id,
      });
      toast({
        title: 'Counted as a working day',
        description: `${dayLabel(grantFor.day.day)} now counts for ${grantFor.slip.userName}.`,
      });
      setGrantFor(null);
      setGrantReason('');
      await load();
    } catch (error) {
      toast({
        title: 'Could not grant the day',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setGranting(false);
    }
  };

  if (!canView) {
    return (
      <div className="p-6">
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-600" />
              Not available to you
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-slate-600">
            <p>
              Payslips show what every colleague earns, so this screen needs the{' '}
              <strong>View payroll</strong> permission. Head office can grant it under Settings →
              Role Permissions.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { from, to } = periodRange(year, month);

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">Payroll</h1>
        <p className="text-sm text-slate-600">
          Built from the activity log, not typed in. Commission only appears once the achievement
          behind it has been approved.
        </p>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div>
            <Label>Month</Label>
            <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MONTHS.map((m, i) => (
                  <SelectItem key={m} value={String(i + 1)}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Year</Label>
            <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
              <SelectTrigger className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[today.getFullYear() + 1, today.getFullYear(), today.getFullYear() - 1].map((y) => (
                  <SelectItem key={y} value={String(y)}>
                    {y}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={() => void load()} disabled={loading}>
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {loading ? 'Loading...' : 'Refresh'}
          </Button>
          <p className="pb-2 text-xs text-slate-500">
            {from} to {to}
          </p>
        </CardContent>
      </Card>

      {loaded && slips.length === 0 && (
        <Card className="border-amber-300 bg-amber-50/70">
          <CardContent className="pt-6 text-sm text-amber-900">
            <p className="font-medium">Nobody is on the payroll yet.</p>
            <p className="mt-1">
              Turn people on under Payroll Settings → People, and give each a basic salary and a
              mandatory activity count. Until then there is nothing to work out.
            </p>
          </CardContent>
        </Card>
      )}

      {loaded && slips.length > 0 && (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">Net pay</p>
                <p className="text-2xl font-bold text-slate-800">{money0(totals.net)}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {totals.people} {totals.people === 1 ? 'person' : 'people'} · gross{' '}
                  {money0(totals.gross)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">Commission paid</p>
                <p className="text-2xl font-bold text-emerald-700">{money0(totals.commission)}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {totals.awaiting > 0
                    ? `${totals.awaiting} awaiting approval`
                    : 'nothing awaiting approval'}
                </p>
              </CardContent>
            </Card>
            <Card className={totals.unpaidDays > 0 ? 'border-red-300 bg-red-50/60' : undefined}>
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">Attendance deduction</p>
                <p className="text-2xl font-bold text-red-700">{money0(totals.deduction)}</p>
                <p className="mt-1 text-xs text-red-700">
                  {totals.unpaidDays} short {totals.unpaidDays === 1 ? 'day' : 'days'} not covered
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">Cost to the company</p>
                <p className="text-2xl font-bold text-slate-800">{money0(totals.employerCost)}</p>
                <p className="mt-1 text-xs text-slate-500">
                  incl. EPF {money0(totals.epfEmployer)} + ETF {money0(totals.etfEmployer)}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card className="border-blue-200">
            <CardHeader>
              <CardTitle className="text-lg">Reimbursements — fuel and food</CardTitle>
              <CardDescription>
                Approved fuel and food claims for this month, owed back to each person. This is not
                pay: it is kept off the payslip, out of gross, and out of EPF and ETF. Only claims
                approved in Expense Approvals are counted.
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {reimbursements.length === 0 ? (
                <p className="text-sm text-slate-500">No fuel or food claims this month.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase text-slate-500">
                      <th className="py-1">Person</th>
                      <th className="py-1 text-right">Fuel</th>
                      <th className="py-1 text-right">Food</th>
                      <th className="py-1 text-right">Other</th>
                      <th className="py-1 text-right">To reimburse</th>
                      <th className="py-1 text-right">Not yet approved</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...reimbursements]
                      .sort((a, b) =>
                        (claimNames.get(a.userId) ?? '').localeCompare(claimNames.get(b.userId) ?? ''),
                      )
                      .map((r) => (
                        <tr key={r.userId} className="border-b">
                          <td className="py-1">{claimNames.get(r.userId) ?? '(unknown)'}</td>
                          <td className="py-1 text-right">{money(r.fuel)}</td>
                          <td className="py-1 text-right">{money(r.food)}</td>
                          <td className="py-1 text-right">{money(r.other)}</td>
                          <td className="py-1 text-right font-semibold text-blue-700">{money(r.total)}</td>
                          <td className="py-1 text-right text-amber-700">
                            {r.pendingCount > 0
                              ? `${money(r.pendingAmount)} · ${r.pendingCount} waiting`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    <tr className="font-semibold">
                      <td className="py-1">Total</td>
                      <td className="py-1 text-right">{money(reimbursements.reduce((a, r) => a + r.fuel, 0))}</td>
                      <td className="py-1 text-right">{money(reimbursements.reduce((a, r) => a + r.food, 0))}</td>
                      <td className="py-1 text-right">{money(reimbursements.reduce((a, r) => a + r.other, 0))}</td>
                      <td className="py-1 text-right text-blue-700">
                        {money(reimbursements.reduce((a, r) => a + r.total, 0))}
                      </td>
                      <td className="py-1 text-right text-amber-700">
                        {money(reimbursements.reduce((a, r) => a + r.pendingAmount, 0))}
                      </td>
                    </tr>
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          {canManage && (
            <Card className="border-slate-300">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Landmark className="h-5 w-5" /> Bank slip for People's Bank
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <Label className="text-xs">Value date</Label>
                    <Input
                      type="date"
                      className="w-44"
                      value={slipDate}
                      onChange={(e) => setSlipDate(e.target.value)}
                    />
                  </div>
                  <Button variant="outline" onClick={prepareSlip}>
                    Check and build
                  </Button>
                  {slip?.content && (
                    <Button onClick={() => void downloadSlip()} disabled={slipBusy}>
                      {slipBusy ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="mr-2 h-4 w-4" />
                      )}
                      Download {slip.fileName}
                    </Button>
                  )}
                </div>

                <p className="text-xs text-slate-500">
                  One 150-character record per person, carrying their net pay. Built from the
                  payslips above, so it cannot disagree with them.
                </p>

                {slip && slip.problems.length > 0 && (
                  <div className="rounded-lg border border-red-300 bg-red-50 p-3">
                    <p className="flex items-center gap-2 text-sm font-medium text-red-800">
                      <AlertTriangle className="h-4 w-4" />
                      No file produced — {slip.problems.length}{' '}
                      {slip.problems.length === 1 ? 'thing' : 'things'} to put right first
                    </p>
                    <p className="mt-1 text-xs text-red-700">
                      The whole slip is withheld rather than paying everyone else and leaving
                      someone out. Fix these under Payroll Settings, then build again.
                    </p>
                    <ul className="mt-2 space-y-1 text-sm text-red-800">
                      {slip.problems.map((pr, i) => (
                        <li key={`${pr.userId ?? 'company'}-${i}`}>
                          <span className="font-medium">{pr.userName}</span> — {pr.problem}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {slip && slip.content && (
                  <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3">
                    <p className="flex items-center gap-2 text-sm font-medium text-emerald-800">
                      <CheckCircle2 className="h-4 w-4" />
                      {slip.recordCount} {slip.recordCount === 1 ? 'payment' : 'payments'},{' '}
                      {money(slip.totalAmount)} — {slip.narrative}, value date {slip.valueDate}
                    </p>
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs uppercase text-slate-500">
                            <th className="pb-1">Person</th>
                            <th className="pb-1">Name at the bank</th>
                            <th className="pb-1">Account</th>
                            <th className="pb-1 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {slip.lines.map((l) => (
                            <tr key={l.userId} className="border-t border-emerald-200">
                              <td className="py-1">{l.userName}</td>
                              <td className="py-1 font-mono text-xs">
                                {l.bankName}
                                {l.truncated && (
                                  <span className="ml-1 text-amber-700">(cut to 20)</span>
                                )}
                              </td>
                              <td className="py-1 font-mono text-xs">
                                {l.record.slice(4, 8)}-{l.record.slice(8, 11)}-
                                {l.record.slice(11, 23)}
                              </td>
                              <td className="py-1 text-right">{money(l.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-2 text-xs text-slate-600">
                      Check a line against the account it pays before uploading. Downloading
                      records the slip in the payroll log.
                    </p>
                  </div>
                )}

                {slipHistory.length > 0 && (
                  <div className="text-xs text-slate-600">
                    <p className="uppercase text-slate-500">Already produced for this month</p>
                    <ul className="mt-1 space-y-1">
                      {slipHistory.map((h) => (
                        <li key={h.id}>
                          {new Date(h.generatedAt).toLocaleString()} — {h.recordCount} payments,{' '}
                          {money(h.totalAmount)}, value date {h.valueDate}
                          {h.generatedByName ? ` · by ${h.generatedByName}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">
                Payslips — {MONTHS[month - 1]} {year}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {slips.map((s) => {
                const open = expanded === s.userId;
                return (
                  <div key={s.userId} className="rounded-xl border border-slate-200">
                    <button
                      type="button"
                      className="flex w-full flex-wrap items-center justify-between gap-3 p-3 text-left hover:bg-slate-50"
                      onClick={() => setExpanded(open ? null : s.userId)}
                    >
                      <div className="flex items-center gap-2">
                        {open ? (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        )}
                        <div>
                          <p className="font-medium text-slate-800">{s.userName}</p>
                          <p className="text-xs text-slate-500">
                            {s.agencyName ?? 'no agency'} · {s.paidDays} of {s.requiredDays} days
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {s.unpaidShortDays > 0 && (
                          <Badge variant="outline" className="border-red-400 bg-red-100 text-red-800">
                            <AlertTriangle className="mr-1 h-3 w-3" />
                            {s.unpaidShortDays} short {s.unpaidShortDays === 1 ? 'day' : 'days'}
                          </Badge>
                        )}
                        {s.commissionStatus === 'approved' && s.commission > 0 && (
                          <Badge
                            variant="outline"
                            className="border-emerald-400 bg-emerald-100 text-emerald-800"
                          >
                            <CheckCircle2 className="mr-1 h-3 w-3" />
                            commission {money0(s.commission)}
                          </Badge>
                        )}
                        {(s.commissionStatus === 'pending' || s.commissionStatus === 'none') &&
                          s.indicativeCommission > 0 && (
                            <Badge
                              variant="outline"
                              className="border-amber-400 bg-amber-100 text-amber-800"
                            >
                              <Clock className="mr-1 h-3 w-3" />
                              {money0(s.indicativeCommission)} awaiting approval
                            </Badge>
                          )}
                        {s.commissionStatus === 'rejected' && (
                          <Badge variant="outline" className="border-slate-400 text-slate-600">
                            commission rejected
                          </Badge>
                        )}
                        <div className="text-right">
                          <p className="text-xs uppercase text-slate-500">Net</p>
                          <p className={`text-lg font-bold ${s.net < 0 ? 'text-red-700' : 'text-slate-800'}`}>{money(s.net)}</p>
                          {s.net < 0 && (
                            <p className="text-xs text-red-700">deductions exceed pay · left off bank slip</p>
                          )}
                        </div>
                      </div>
                    </button>

                    {open && (
                      <div className="border-t border-slate-200 p-3">
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          <div>
                            <p className="mb-2 text-xs font-semibold uppercase text-slate-500">
                              Payslip
                            </p>
                            <table className="w-full text-sm">
                              <tbody>
                                <tr className="border-b">
                                  <td className="py-1">Basic</td>
                                  <td className="py-1 text-right">{money(s.payableBasic)}</td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    of {money0(s.settings.basicSalary)}
                                  </td>
                                </tr>
                                <tr className="border-b">
                                  <td className="py-1">Special allowance</td>
                                  <td className="py-1 text-right">
                                    {money(s.payableSpecialAllowance)}
                                  </td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    of {money0(s.settings.specialAllowance)}
                                  </td>
                                </tr>
                                <tr className="border-b">
                                  <td className="py-1">Food</td>
                                  <td className="py-1 text-right">{money(s.payableFoodAllowance)}</td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    of {money0(s.settings.foodAllowance)}
                                  </td>
                                </tr>
                                <tr className="border-b">
                                  <td className="py-1">Lodging</td>
                                  <td className="py-1 text-right">
                                    {money(s.payableLodgingAllowance)}
                                  </td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    of {money0(s.settings.lodgingAllowance)}
                                  </td>
                                </tr>
                                <tr className="border-b">
                                  <td className="py-1">Attendance</td>
                                  <td className="py-1 text-right">{money(s.payableAttendanceAllowance)}</td>
                                  <td className={`py-1 pl-2 text-right text-xs ${s.attendanceAllowanceCut > 0 ? 'text-red-600' : 'text-slate-400'}`}>
                                    {s.attendanceAllowanceCut > 0
                                      ? `-${money(s.attendanceAllowanceCut)} for ${s.attendanceChargedDays} no-pay ${s.attendanceChargedDays === 1 ? 'day' : 'days'} · of ${money0(s.settings.attendanceAllowance)}`
                                      : `of ${money0(s.settings.attendanceAllowance)}`}
                                  </td>
                                </tr>
                                <tr className={`border-b ${s.attendanceDeduction > 0 ? 'text-red-700' : 'text-slate-400'}`}>
                                  <td className="py-1">
                                    No pay
                                    {s.shortfallDays > 0 &&
                                      ` — ${s.shortfallDays} ${s.shortfallDays === 1 ? 'day' : 'days'} of ${s.requiredDays}`}
                                  </td>
                                  <td className="py-1 text-right">
                                    {s.attendanceDeduction > 0 ? `-${money(s.attendanceDeduction)}` : money(0)}
                                  </td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    {s.attendanceDeduction > 0
                                      ? `${money(s.perDayRate)} a day · already off the lines above`
                                      : 'full month worked'}
                                  </td>
                                </tr>
                                <tr className="border-b">
                                  <td className="py-1">Commission</td>
                                  <td className="py-1 text-right">{money(s.commission)}</td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    {s.commissionStatus === 'approved'
                                      ? 'approved'
                                      : s.commissionStatus === 'rejected'
                                        ? 'rejected'
                                        : s.indicativeCommission > 0
                                          ? 'not approved yet'
                                          : '—'}
                                  </td>
                                </tr>
                                <tr className="border-b font-medium">
                                  <td className="py-1">Gross</td>
                                  <td className="py-1 text-right">{money(s.gross)}</td>
                                  <td />
                                </tr>
                                <tr className="border-b text-red-700">
                                  <td className="py-1">
                                    EPF employee {s.settings.epfApplicable ? '' : '(not applicable)'}
                                  </td>
                                  <td className="py-1 text-right">-{money(s.epfEmployee)}</td>
                                  <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                    on basic
                                  </td>
                                </tr>
                                {s.deductionItems.map((d) => (
                                  <tr key={d.id} className="border-b text-red-700">
                                    <td className="py-1">{d.name}</td>
                                    <td className="py-1 text-right">-{money(d.amount)}</td>
                                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                                      {d.kind === 'one_off' ? 'special, this month' : d.installment ? `regular, ${d.installment}` : 'regular'}
                                    </td>
                                  </tr>
                                ))}
                                <tr className="border-b-2 border-slate-400 text-base font-bold">
                                  <td className="py-2">Net pay</td>
                                  <td className="py-2 text-right">{money(s.net)}</td>
                                  <td />
                                </tr>
                                <tr className="text-xs text-slate-500">
                                  <td className="py-1">EPF employer</td>
                                  <td className="py-1 text-right">{money(s.epfEmployer)}</td>
                                  <td className="py-1 pl-2 text-right">company cost</td>
                                </tr>
                                <tr className="text-xs text-slate-500">
                                  <td className="py-1">ETF employer</td>
                                  <td className="py-1 text-right">{money(s.etfEmployer)}</td>
                                  <td className="py-1 pl-2 text-right">company cost</td>
                                </tr>
                                <tr className="text-xs font-medium text-slate-600">
                                  <td className="py-1">Total cost</td>
                                  <td className="py-1 text-right">{money(s.employerCost)}</td>
                                  <td />
                                </tr>
                              </tbody>
                            </table>

                            {s.commissionDrift !== null && (
                              <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
                                The approved commission was {money(s.commissionApproval?.commissionAmount ?? 0)},
                                but the live figure is now{' '}
                                {money(s.indicativeCommission)} — a difference of{' '}
                                {money(s.commissionDrift)}. Invoices changed after approval. The
                                approved figure is what is being paid.
                              </p>
                            )}
                          </div>

                          <div>
                            <p className="mb-2 text-xs font-semibold uppercase text-slate-500">
                              Attendance — needs {s.settings.mandatoryActivityCount} activities a day
                            </p>
                            <div className="mb-2 flex flex-wrap gap-2 text-xs">
                              <Badge variant="outline">{s.qualifiedDays} qualified</Badge>
                              {s.overriddenDays > 0 && (
                                <Badge variant="outline" className="border-blue-400 text-blue-800">
                                  {s.overriddenDays} granted
                                </Badge>
                              )}
                              <Badge variant="outline" className="border-amber-400 text-amber-800">
                                {s.excusedDays} excused of {s.excusedAllowance}
                              </Badge>
                              {s.unpaidShortDays > 0 && (
                                <Badge variant="outline" className="border-red-400 text-red-800">
                                  {s.unpaidShortDays} unpaid
                                </Badge>
                              )}
                              {s.shortfallDays > 0 && (
                                <Badge variant="outline" className="border-slate-400">
                                  no pay for {s.shortfallDays} of {s.requiredDays} standard days
                                </Badge>
                              )}
                            </div>

                            <div className="max-h-80 space-y-1 overflow-auto">
                              {s.days.length === 0 && (
                                <p className="text-sm text-slate-500">
                                  Nothing recorded for this person in this month.
                                </p>
                              )}
                              {s.days.map((d) => (
                                <div
                                  key={d.day}
                                  className={`flex items-center justify-between gap-2 rounded px-2 py-1 text-sm ${
                                    d.unpaid
                                      ? 'bg-red-50 text-red-900'
                                      : d.excused
                                        ? 'bg-amber-50 text-amber-900'
                                        : d.overridden
                                          ? 'bg-blue-50 text-blue-900'
                                          : 'bg-slate-50'
                                  }`}
                                >
                                  <span>{dayLabel(d.day)}</span>
                                  <span className="text-xs">
                                    {d.activityCount} / {d.required}
                                    {!d.clockedIn && ' · no clock-in'}
                                  </span>
                                  <span className="flex items-center gap-2 text-xs">
                                    {d.qualified && 'counts'}
                                    {d.overridden && (
                                      <span title={d.overrideReason}>granted</span>
                                    )}
                                    {d.excused && 'excused'}
                                    {d.unpaid && (
                                      <>
                                        unpaid
                                        {canOverride && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-6 px-2 text-xs"
                                            onClick={() => {
                                              setGrantFor({ slip: s, day: d });
                                              setGrantReason('');
                                            }}
                                          >
                                            Count it
                                          </Button>
                                        )}
                                      </>
                                    )}
                                  </span>
                                </div>
                              ))}
                            </div>

                            <div className="mt-3 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
                              <p>
                                {s.target > 0 ? (
                                  <>
                                    Target {money0(s.target)}
                                    {s.targetMonthsCovered && s.targetMonthsCovered > 1 && (
                                      <> (share of {money0(s.targetPeriodValue ?? 0)} over{' '}
                                        {s.targetMonthsCovered} months)</>
                                    )}
                                    {s.targetIsAgencyFallback && ' — the agency target'} · billed{' '}
                                    {money0(s.achievement)} · {s.achievementPercent.toFixed(1)}%
                                  </>
                                ) : (
                                  <>
                                    No target for this month in the Targets module · billed{' '}
                                    {money0(s.achievement)}
                                  </>
                                )}
                              </p>
                              <p className="mt-1">
                                {s.tierRate === null
                                  ? 'No commission band reached.'
                                  : `Band from ${s.tierMinPercent}% pays ${s.tierRate}% of billings = ${money(s.indicativeCommission)}.`}
                              </p>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog open={!!grantFor} onOpenChange={(o) => !o && setGrantFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Count this day as worked</DialogTitle>
            <DialogDescription>
              {grantFor && (
                <>
                  {grantFor.slip.userName} logged {grantFor.day.activityCount} of the{' '}
                  {grantFor.day.required} activities required on{' '}
                  {dayLabel(grantFor.day.day)}. Granting it pays the day in full. The reason is kept
                  against your name.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label>Reason</Label>
            <Input
              value={grantReason}
              onChange={(e) => setGrantReason(e.target.value)}
              placeholder="e.g. at the warehouse for a stock take"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGrantFor(null)}>
              Cancel
            </Button>
            <Button onClick={() => void submitGrant()} disabled={!grantReason.trim() || granting}>
              {granting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Count as a working day
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Payroll;
