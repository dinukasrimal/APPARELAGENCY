import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Loader2, Plus, MinusCircle, Trash2, StopCircle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import {
  PayrollDeduction,
  addDeduction,
  deleteDeduction,
  installmentOf,
  loadDeductions,
  stopDeduction,
} from '@/services/payroll.service';

interface Props {
  /** The signed-in manager; they cannot set deductions on their own pay. */
  currentUserId: string;
  people: { id: string; name: string; email: string | null; agencyName: string | null }[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (y: number, m: number) => `${MONTHS[m - 1]} ${y}`;
const idx = (y: number, m: number) => y * 12 + m;
const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Regular and special deductions from pay.
 *
 * Regular: the same amount every month, for a number of months or until
 * stopped (loan installments, welfare, uniform recovery).
 * Special: one month only (a salary advance, a damage charge).
 *
 * Payslips are worked out live, so a regular deduction is stopped by ending it,
 * which leaves the months already paid exactly as they were.
 */
const PayrollDeductions = ({ currentUserId, people }: Props) => {
  const { toast } = useToast();
  const today = new Date();
  const thisYear = today.getFullYear();
  const thisMonth = today.getMonth() + 1;

  const [list, setList] = useState<PayrollDeduction[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<{ d: PayrollDeduction; action: 'stop' | 'delete' } | null>(null);

  const [personId, setPersonId] = useState('');
  const [kind, setKind] = useState<'recurring' | 'one_off'>('recurring');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [startYear, setStartYear] = useState(thisYear);
  const [startMonth, setStartMonth] = useState(thisMonth);
  const [months, setMonths] = useState('');
  const [notes, setNotes] = useState('');
  const [showEnded, setShowEnded] = useState(false);

  const nameOf = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  const personOf = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setList(await loadDeductions());
    } catch (error) {
      toast({
        title: 'Could not load deductions',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const now = idx(thisYear, thisMonth);
  const stateOf = (d: PayrollDeduction): 'upcoming' | 'active' | 'ended' => {
    if (idx(d.startYear, d.startMonth) > now) return 'upcoming';
    if (d.endYear !== null && d.endMonth !== null && idx(d.endYear, d.endMonth) < now) return 'ended';
    return 'active';
  };

  const shown = list
    .filter((d) => showEnded || stateOf(d) !== 'ended')
    .sort(
      (a, b) =>
        (nameOf.get(a.userId) ?? '').localeCompare(nameOf.get(b.userId) ?? '') ||
        idx(a.startYear, a.startMonth) - idx(b.startYear, b.startMonth),
    );
  const endedCount = list.filter((d) => stateOf(d) === 'ended').length;

  const canAdd =
    personId !== '' && name.trim() !== '' && Number(amount) > 0 && (kind === 'one_off' || months === '' || Number(months) >= 1);

  const add = async () => {
    if (!canAdd) return;
    setSaving(true);
    try {
      await addDeduction(
        {
          userId: personId,
          name,
          amount: Number(amount),
          kind,
          startYear,
          startMonth,
          months: kind === 'recurring' && months !== '' ? Math.floor(Number(months)) : null,
          notes,
        },
        currentUserId,
      );
      toast({ title: 'Deduction added', description: `${name.trim()} for ${nameOf.get(personId)}.` });
      setName('');
      setAmount('');
      setMonths('');
      setNotes('');
      await load();
    } catch (error) {
      toast({
        title: 'Could not add the deduction',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    const { d, action } = confirm;
    setConfirm(null);
    try {
      if (action === 'stop') await stopDeduction(d, thisYear, thisMonth, currentUserId);
      else await deleteDeduction(d.id);
      await load();
    } catch (error) {
      toast({
        title: action === 'stop' ? 'Could not stop it' : 'Could not delete it',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    }
  };

  const years = [thisYear - 1, thisYear, thisYear + 1];
  const selectable = people.filter((p) => p.id !== currentUserId);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MinusCircle className="h-5 w-5 text-red-600" /> Deductions
        </CardTitle>
        <CardDescription>
          <strong>Regular</strong> deductions are taken every month: for a set number of months (a
          loan paid in installments) or until you stop them (a welfare fee). <strong>Special</strong>{' '}
          deductions are taken once, in one month (a salary advance, a damage charge). Both come off
          the payslip after EPF, and show by name on it. You cannot set deductions on your own pay.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <Label>Person</Label>
            <Select value={personId} onValueChange={setPersonId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose who" />
              </SelectTrigger>
              <SelectContent>
                {selectable.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <span className="font-medium">{p.name}</span>
                    {p.email && <span className="text-slate-500"> · {p.email}</span>}
                    {p.agencyName && p.agencyName.trim() !== p.name.trim() && (
                      <span className="text-slate-400"> · {p.agencyName}</span>
                    )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Type</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as 'recurring' | 'one_off')}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="recurring">Regular — every month</SelectItem>
                <SelectItem value="one_off">Special — one month only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Amount (LKR){kind === 'recurring' ? ' a month' : ''}</Label>
            <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="lg:col-span-2">
            <Label>What it is for</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={kind === 'recurring' ? 'e.g. Bike loan, Welfare' : 'e.g. Salary advance, Stock shortage'}
            />
          </div>
          <div>
            <Label>{kind === 'recurring' ? 'First month' : 'Month'}</Label>
            <div className="flex gap-2">
              <Select value={String(startMonth)} onValueChange={(v) => setStartMonth(Number(v))}>
                <SelectTrigger>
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
              <Select value={String(startYear)} onValueChange={(v) => setStartYear(Number(v))}>
                <SelectTrigger>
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
            </div>
          </div>
          {kind === 'recurring' && (
            <div>
              <Label>Number of months</Label>
              <Input
                type="number"
                min="1"
                value={months}
                onChange={(e) => setMonths(e.target.value)}
                placeholder="Blank = until stopped"
              />
            </div>
          )}
          <div className={kind === 'recurring' ? 'lg:col-span-3' : 'lg:col-span-4'}>
            <Label>Note (optional)</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button onClick={() => void add()} disabled={!canAdd || saving} className="w-full">
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
              Add deduction
            </Button>
          </div>
          {kind === 'recurring' && Number(amount) > 0 && Number(months) >= 1 && (
            <p className="text-xs text-slate-600 sm:col-span-2 lg:col-span-4">
              {money(Number(amount))} a month for {Math.floor(Number(months))} months ={' '}
              <strong>{money(Number(amount) * Math.floor(Number(months)))}</strong> in total, from{' '}
              {label(startYear, startMonth)}.
            </p>
          )}
        </div>

        {loading ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-slate-500">No deductions set.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase text-slate-500">
                  <th className="py-1">Person</th>
                  <th className="py-1">Deduction</th>
                  <th className="py-1 text-right">Amount</th>
                  <th className="py-1">When</th>
                  <th className="py-1">Status</th>
                  <th className="py-1" />
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => {
                  const state = stateOf(d);
                  const inst = d.kind === 'recurring' ? installmentOf(d, thisYear, thisMonth) : null;
                  return (
                    <tr key={d.id} className="border-b align-top">
                      <td className="py-2">
                        {nameOf.get(d.userId) ?? '(not on the list)'}
                        {personOf.get(d.userId)?.email && (
                          <div className="text-xs text-slate-500">{personOf.get(d.userId)?.email}</div>
                        )}
                      </td>
                      <td className="py-2">
                        {d.name}
                        <div className="text-xs text-slate-500">
                          {d.kind === 'recurring' ? 'Regular' : 'Special'}
                          {d.notes ? ` · ${d.notes}` : ''}
                        </div>
                      </td>
                      <td className="py-2 text-right">
                        {money(d.amount)}
                        {d.kind === 'recurring' && <span className="text-xs text-slate-500"> /mo</span>}
                      </td>
                      <td className="py-2 text-xs">
                        {d.kind === 'one_off'
                          ? label(d.startYear, d.startMonth)
                          : `${label(d.startYear, d.startMonth)} → ${
                              d.endYear !== null && d.endMonth !== null
                                ? label(d.endYear, d.endMonth)
                                : 'until stopped'
                            }`}
                        {state === 'active' && inst && inst.of !== null && (
                          <div className="text-slate-500">
                            this month: {inst.number} of {inst.of}
                          </div>
                        )}
                      </td>
                      <td className="py-2">
                        {state === 'active' ? (
                          <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Active</Badge>
                        ) : state === 'upcoming' ? (
                          <Badge variant="outline">Starts {label(d.startYear, d.startMonth)}</Badge>
                        ) : (
                          <Badge variant="outline" className="text-slate-500">
                            Ended
                          </Badge>
                        )}
                      </td>
                      <td className="py-2 text-right">
                        <div className="flex justify-end gap-1">
                          {d.kind === 'recurring' && state === 'active' && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setConfirm({ d, action: 'stop' })}
                              disabled={d.userId === currentUserId}
                            >
                              <StopCircle className="mr-1 h-3 w-3" /> Stop
                            </Button>
                          )}
                          {state !== 'ended' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600"
                              onClick={() => setConfirm({ d, action: 'delete' })}
                              disabled={d.userId === currentUserId}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {endedCount > 0 && (
          <button className="text-xs text-blue-700 underline" onClick={() => setShowEnded((v) => !v)}>
            {showEnded ? 'Hide' : 'Show'} {endedCount} ended {endedCount === 1 ? 'deduction' : 'deductions'}
          </button>
        )}
      </CardContent>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.action === 'stop' ? 'Stop this deduction?' : 'Delete this deduction?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.action === 'stop'
                ? `${confirm.d.name} for ${nameOf.get(confirm.d.userId)} will still be taken in ${label(thisYear, thisMonth)}, and not after. Earlier months are unchanged.`
                : confirm
                  ? `${confirm.d.name} for ${nameOf.get(confirm.d.userId)} will be removed completely, including from any month it was already taken in. Use Stop instead if it has already been deducted.`
                  : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void runConfirm()}>
              {confirm?.action === 'stop' ? 'Stop after this month' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
};

export default PayrollDeductions;
