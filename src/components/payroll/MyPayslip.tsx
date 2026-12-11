import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Wallet, CheckCircle2, AlertTriangle, Clock, Info } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Payslip, buildPayslips, loadPayrollPeriod } from '@/services/payroll.service';

interface Props {
  user: User;
}

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

/**
 * A person's own payslip.
 *
 * Built from exactly the same code as the payroll screen head office uses, so
 * the two cannot disagree. Everything here is read-only, and the row-level
 * rules mean this screen can only ever load the signed-in person's own
 * figures: there is no way to ask it for somebody else's.
 */
const MyPayslip = ({ user }: Props) => {
  const { toast } = useToast();
  const today = new Date();

  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const [slip, setSlip] = useState<Payslip | null>(null);
  const [loading, setLoading] = useState(true);
  const [notOnPayroll, setNotOnPayroll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const inputs = await loadPayrollPeriod(year, month);
      const mine = buildPayslips(inputs).find((s) => s.userId === user.id) ?? null;
      setSlip(mine);
      setNotOnPayroll(!inputs.userSettings.some((u) => u.userId === user.id && u.inPayroll));
    } catch (error) {
      console.error('Error loading payslip:', error);
      toast({
        title: 'Could not load your payslip',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [year, month, user.id, toast]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month]);

  const years = useMemo(() => {
    const y = today.getFullYear();
    return [y, y - 1, y - 2];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-4 p-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wallet className="h-5 w-5" /> My payslip
          </CardTitle>
          <CardDescription>
            Your own pay for the month, and how each figure was arrived at.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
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
          <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
            <SelectTrigger className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {years.map((y) => (
                <SelectItem key={y} value={String(y)}>
                  {y}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {loading && (
        <Card>
          <CardContent className="flex items-center gap-2 py-8 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Working out your pay…
          </CardContent>
        </Card>
      )}

      {!loading && notOnPayroll && (
        <Card className="border-slate-300 bg-slate-50">
          <CardContent className="py-8 text-sm text-slate-600">
            <p className="font-medium">You are not on the payroll in this app.</p>
            <p className="mt-1">
              Your pay is handled outside it, so there is nothing to show here. Speak to head
              office if you think that is wrong.
            </p>
          </CardContent>
        </Card>
      )}

      {!loading && !notOnPayroll && !slip && (
        <Card>
          <CardContent className="py-8 text-sm text-slate-500">
            Nothing to show for {MONTHS[month - 1]} {year}.
          </CardContent>
        </Card>
      )}

      {!loading && slip && (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Card className="border-slate-300">
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">Net pay</p>
                <p className="text-3xl font-bold text-slate-800">{money(slip.net)}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {MONTHS[month - 1]} {year}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">Days counted</p>
                <p className="text-3xl font-bold text-slate-800">
                  {slip.paidDays}
                  <span className="text-base font-normal text-slate-500"> of {slip.requiredDays}</span>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {slip.requiredDays} days is the standard month
                </p>
              </CardContent>
            </Card>
            <Card className={slip.attendanceDeduction > 0 ? 'border-red-300 bg-red-50/60' : undefined}>
              <CardContent className="pt-6">
                <p className="text-xs uppercase text-slate-500">No pay</p>
                <p
                  className={`text-3xl font-bold ${
                    slip.attendanceDeduction > 0 ? 'text-red-700' : 'text-slate-800'
                  }`}
                >
                  {money(slip.attendanceDeduction)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {slip.shortfallDays > 0
                    ? `${slip.shortfallDays} ${slip.shortfallDays === 1 ? 'day' : 'days'} not covered`
                    : 'full month worked'}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">The figures</CardTitle>
            </CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-b">
                    <td className="py-1">Basic salary</td>
                    <td className="py-1 text-right">{money(slip.payableBasic)}</td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                      of {money(slip.settings.basicSalary)}
                    </td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-1">Special allowance</td>
                    <td className="py-1 text-right">{money(slip.payableSpecialAllowance)}</td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                      of {money(slip.settings.specialAllowance)}
                    </td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-1">Food allowance</td>
                    <td className="py-1 text-right">{money(slip.payableFoodAllowance)}</td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                      of {money(slip.settings.foodAllowance)}
                    </td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-1">Lodging allowance</td>
                    <td className="py-1 text-right">{money(slip.payableLodgingAllowance)}</td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                      of {money(slip.settings.lodgingAllowance)}
                    </td>
                  </tr>
                  <tr
                    className={`border-b ${
                      slip.attendanceDeduction > 0 ? 'text-red-700' : 'text-slate-400'
                    }`}
                  >
                    <td className="py-1">
                      No pay
                      {slip.shortfallDays > 0 &&
                        ` — ${slip.shortfallDays} ${slip.shortfallDays === 1 ? 'day' : 'days'} of ${slip.requiredDays}`}
                    </td>
                    <td className="py-1 text-right">
                      {slip.attendanceDeduction > 0 ? `-${money(slip.attendanceDeduction)}` : money(0)}
                    </td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                      {slip.attendanceDeduction > 0
                        ? `${money(slip.perDayRate)} a day · already off the lines above`
                        : 'full month worked'}
                    </td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-1">Commission</td>
                    <td className="py-1 text-right">{money(slip.commission)}</td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">
                      {slip.commissionStatus === 'approved'
                        ? 'approved'
                        : slip.commissionStatus === 'rejected'
                          ? 'not approved'
                          : slip.indicativeCommission > 0
                            ? 'awaiting approval'
                            : '—'}
                    </td>
                  </tr>
                  <tr className="border-b font-medium">
                    <td className="py-1">Gross</td>
                    <td className="py-1 text-right">{money(slip.gross)}</td>
                    <td />
                  </tr>
                  <tr className="border-b text-red-700">
                    <td className="py-1">
                      EPF {slip.settings.epfApplicable ? '' : '(not applicable)'}
                    </td>
                    <td className="py-1 text-right">-{money(slip.epfEmployee)}</td>
                    <td className="py-1 pl-2 text-right text-xs text-slate-400">on basic</td>
                  </tr>
                  <tr className="border-b-2 border-slate-400 text-base font-bold">
                    <td className="py-2">Net pay</td>
                    <td className="py-2 text-right">{money(slip.net)}</td>
                    <td />
                  </tr>
                </tbody>
              </table>

              <div className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
                <p className="flex items-center gap-2 font-medium text-slate-700">
                  <Info className="h-4 w-4" /> How the no pay was worked out
                </p>
                <p className="mt-1">
                  A standard month is <strong>{slip.requiredDays} days</strong>. A day counts as
                  worked when you log at least{' '}
                  <strong>{slip.settings.mandatoryActivityCount}</strong>{' '}
                  {slip.settings.mandatoryActivityCount === 1 ? 'activity' : 'activities'} — a
                  visit, an invoice, an order or a collection. You are allowed{' '}
                  <strong>{slip.excusedAllowance}</strong> excused{' '}
                  {slip.excusedAllowance === 1 ? 'day' : 'days'} a month where a shortfall costs
                  nothing, and head office can also grant a particular day.
                </p>
                <p className="mt-2">
                  {slip.qualifiedDays} {slip.qualifiedDays === 1 ? 'day' : 'days'} counted on
                  activity
                  {slip.overriddenDays > 0 && `, ${slip.overriddenDays} granted`}
                  {slip.excusedDays > 0 && `, ${slip.excusedDays} excused`} — {slip.paidDays} of{' '}
                  {slip.requiredDays}.
                </p>
                {slip.attendanceDeduction > 0 ? (
                  <p className="mt-2">
                    That leaves <strong>{slip.shortfallDays}</strong>{' '}
                    {slip.shortfallDays === 1 ? 'day' : 'days'} not covered. Basic and every
                    allowance come to {money(slip.fullPackage)} for a full month, which is{' '}
                    {money(slip.fullPackage)} ÷ {slip.requiredDays} ={' '}
                    <strong>{money(slip.perDayRate)}</strong> a day. {slip.shortfallDays} ×{' '}
                    {money(slip.perDayRate)} = <strong>{money(slip.attendanceDeduction)}</strong> no
                    pay.
                  </p>
                ) : (
                  <p className="mt-2">
                    Nothing was withheld: the standard {slip.requiredDays} days are covered.
                  </p>
                )}
                <p className="mt-2 text-xs text-slate-500">
                  EPF is {slip.settings.epfApplicable ? 'taken' : 'not taken'} on basic salary
                  alone, on the basic actually payable after any no pay. Allowances and commission
                  are not part of it. Working more than {slip.requiredDays} days does not add to
                  the package.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Day by day</CardTitle>
              <CardDescription>
                What was recorded against you, and whether each day counted.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="mb-3 flex flex-wrap gap-2">
                <Badge variant="outline" className="border-emerald-400 text-emerald-800">
                  {slip.qualifiedDays} counted
                </Badge>
                {slip.overriddenDays > 0 && (
                  <Badge variant="outline" className="border-blue-400 text-blue-800">
                    {slip.overriddenDays} granted
                  </Badge>
                )}
                <Badge variant="outline" className="border-amber-400 text-amber-800">
                  {slip.excusedDays} excused of {slip.excusedAllowance}
                </Badge>
                {slip.unpaidShortDays > 0 && (
                  <Badge variant="outline" className="border-red-400 text-red-800">
                    {slip.unpaidShortDays} short and not covered
                  </Badge>
                )}
              </div>

              <div className="max-h-96 space-y-1 overflow-auto">
                {slip.days.length === 0 && (
                  <p className="text-sm text-slate-500">Nothing recorded for you this month.</p>
                )}
                {slip.days.map((d) => (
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
                    <span className="flex items-center gap-1 text-xs">
                      {d.qualified && (
                        <>
                          <CheckCircle2 className="h-3 w-3" /> counted
                        </>
                      )}
                      {d.overridden && (
                        <>
                          <Clock className="h-3 w-3" /> granted
                        </>
                      )}
                      {d.excused && 'excused'}
                      {d.unpaid && (
                        <>
                          <AlertTriangle className="h-3 w-3" /> no pay
                        </>
                      )}
                    </span>
                  </div>
                ))}
              </div>

              {slip.shortfallDays > slip.unpaidShortDays && (
                <p className="mt-3 text-xs text-slate-500">
                  {slip.shortfallDays - slip.unpaidShortDays} of the{' '}
                  {slip.shortfallDays} uncovered days are days with nothing recorded at all, rather
                  than days you worked but fell short on.
                </p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
};

export default MyPayslip;
