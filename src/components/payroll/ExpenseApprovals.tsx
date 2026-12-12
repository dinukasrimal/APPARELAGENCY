import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { CheckCircle2, XCircle, Loader2, ShieldAlert, Image as ImageIcon, Camera, Fuel, Utensils } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import {
  ClaimStatus,
  ExpenseClaim,
  decideClaim,
  loadClaims,
  summariseReimbursements,
} from '@/services/expense-claims.service';

interface Props {
  user: User;
}

interface Person {
  name: string;
  agencyName: string | null;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const statusBadge = (s: ClaimStatus) =>
  s === 'approved' ? (
    <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">Approved</Badge>
  ) : s === 'rejected' ? (
    <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Rejected</Badge>
  ) : (
    <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">Pending</Badge>
  );

/**
 * Approving fuel and food claims, so they can be reimbursed.
 *
 * Who may approve is the 'expenses.approve' permission (Settings → Role
 * Permissions), never a role written into code. Nobody can approve their own
 * claim; the database refuses it.
 */
const ExpenseApprovals = ({ user }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canApprove = access.can('expenses.approve');

  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [statusFilter, setStatusFilter] = useState<'all' | ClaimStatus>('pending');
  const [personFilter, setPersonFilter] = useState<string>('all');

  const [claims, setClaims] = useState<ExpenseClaim[]>([]);
  const [people, setPeople] = useState<Map<string, Person>>(new Map());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [rejecting, setRejecting] = useState<ExpenseClaim | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [photo, setPhoto] = useState<{ url: string; title: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [c, p] = await Promise.all([
        loadClaims({ year, month }),
        supabase.from('profiles').select('id, name, agencies(name)'),
      ]);
      if (p.error) throw p.error;
      setClaims(c);
      setPeople(
        new Map(
          ((p.data ?? []) as Record<string, unknown>[]).map((r) => [
            String(r.id),
            {
              name: String(r.name ?? '(unnamed)'),
              agencyName: (r.agencies as { name?: string } | null)?.name ?? null,
            },
          ]),
        ),
      );
    } catch (error) {
      toast({
        title: 'Could not load claims',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [year, month, toast]);

  useEffect(() => {
    if (canApprove) void load();
    else setLoading(false);
  }, [canApprove, load]);

  const nameOf = (id: string | null) => (id ? people.get(id)?.name ?? '(unknown)' : '');

  const claimants = useMemo(() => {
    const ids = Array.from(new Set(claims.map((c) => c.userId)));
    return ids.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claims, people]);

  const shown = useMemo(
    () =>
      claims.filter(
        (c) =>
          (statusFilter === 'all' || c.status === statusFilter) &&
          (personFilter === 'all' || c.userId === personFilter),
      ),
    [claims, statusFilter, personFilter],
  );

  const summary = useMemo(() => summariseReimbursements(claims), [claims]);

  // Own claims are listed but cannot be decided here.
  const decidable = (c: ExpenseClaim) => c.userId !== user.id;
  const pendingShown = shown.filter((c) => c.status === 'pending' && decidable(c));

  const decide = async (c: ExpenseClaim, approve: boolean, note?: string) => {
    setBusy(c.id);
    try {
      await decideClaim(c.kind, c.id, approve, note);
      setClaims((prev) =>
        prev.map((x) =>
          x.id === c.id
            ? {
                ...x,
                status: approve ? 'approved' : 'rejected',
                decidedBy: user.id,
                decidedAt: new Date().toISOString(),
                decisionNote: note?.trim() || null,
              }
            : x,
        ),
      );
      return true;
    } catch (error) {
      toast({
        title: approve ? 'Could not approve' : 'Could not reject',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const approveAllShown = async () => {
    setBusy('all');
    let ok = 0;
    for (const c of pendingShown) {
      try {
        await decideClaim(c.kind, c.id, true);
        ok += 1;
      } catch {
        // Reported in the summary toast below.
      }
    }
    setBusy(null);
    toast({
      title: `Approved ${ok} of ${pendingShown.length}`,
      description: ok === pendingShown.length ? undefined : 'Some claims could not be approved.',
      variant: ok === pendingShown.length ? undefined : 'destructive',
    });
    await load();
  };

  if (!canApprove && !access.loading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-3 pt-6 text-slate-600">
          <ShieldAlert className="h-5 w-5 text-amber-600" />
          You are not allowed to approve expense claims. Head office can grant this under Role
          Permissions.
        </CardContent>
      </Card>
    );
  }

  const years = [now.getFullYear() - 1, now.getFullYear()];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Expense Approvals</CardTitle>
          <CardDescription>
            Fuel and food claims are reimbursed only once approved here. The approved total for each
            person appears on payroll as a reimbursement, separate from their salary. You cannot
            approve your own claims.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <Label>Month</Label>
            <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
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
          </div>
          <div>
            <Label>Year</Label>
            <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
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
          <div>
            <Label>Status</Label>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as 'all' | ClaimStatus)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="rejected">Rejected</SelectItem>
                <SelectItem value="all">All</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Person</Label>
            <Select value={personFilter} onValueChange={setPersonFilter}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Everyone</SelectItem>
                {claimants.map((id) => (
                  <SelectItem key={id} value={id}>
                    {nameOf(id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {summary.size > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              {MONTHS[month - 1]} {year} — reimbursement by person
            </CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase text-slate-500">
                  <th className="py-1">Person</th>
                  <th className="py-1 text-right">Fuel</th>
                  <th className="py-1 text-right">Food</th>
                  <th className="py-1 text-right">Other</th>
                  <th className="py-1 text-right">Approved</th>
                  <th className="py-1 text-right">Waiting</th>
                </tr>
              </thead>
              <tbody>
                {Array.from(summary.values())
                  .sort((a, b) => nameOf(a.userId).localeCompare(nameOf(b.userId)))
                  .map((r) => (
                    <tr key={r.userId} className="border-b">
                      <td className="py-1">
                        {nameOf(r.userId)}
                        <span className="ml-1 text-xs text-slate-400">
                          {people.get(r.userId)?.agencyName ?? ''}
                        </span>
                      </td>
                      <td className="py-1 text-right">{money(r.fuel)}</td>
                      <td className="py-1 text-right">{money(r.food)}</td>
                      <td className="py-1 text-right">{money(r.other)}</td>
                      <td className="py-1 text-right font-semibold text-emerald-700">{money(r.total)}</td>
                      <td className="py-1 text-right text-amber-700">
                        {r.pendingCount > 0 ? `${money(r.pendingAmount)} (${r.pendingCount})` : '—'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-base">
            {shown.length} {shown.length === 1 ? 'claim' : 'claims'}
          </CardTitle>
          {pendingShown.length > 1 && (
            <Button size="sm" onClick={() => void approveAllShown()} disabled={busy !== null}>
              {busy === 'all' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}
              Approve all {pendingShown.length} shown
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-slate-500">Loading…</p>
          ) : shown.length === 0 ? (
            <p className="text-slate-500">No claims match.</p>
          ) : (
            <div className="space-y-2">
              {shown.map((c) => (
                <div
                  key={`${c.kind}-${c.id}`}
                  className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {c.kind === 'fuel' ? (
                        <Fuel className="h-4 w-4 text-blue-600" />
                      ) : (
                        <Utensils className="h-4 w-4 text-orange-600" />
                      )}
                      <span className="font-medium">{nameOf(c.userId)}</span>
                      <span className="text-sm text-slate-500">{c.category}</span>
                      {statusBadge(c.status)}
                    </div>
                    <p className="mt-1 text-sm">
                      {c.amount === null ? (
                        <span className="text-red-600">No amount entered</span>
                      ) : (
                        <strong>LKR {money(c.amount)}</strong>
                      )}
                      {c.litres !== null && <span className="text-slate-600"> · {c.litres} L</span>}
                      {c.odometerKm !== null && (
                        <span className="text-slate-600"> · {c.odometerKm.toLocaleString()} km</span>
                      )}
                      <span className="text-slate-500"> · {new Date(c.occurredAt).toLocaleString()}</span>
                    </p>
                    {c.notes && <p className="text-xs text-slate-500">Note: {c.notes}</p>}
                    {c.status !== 'pending' && (
                      <p className="text-xs text-slate-500">
                        {c.status === 'approved' ? 'Approved' : 'Rejected'} by {nameOf(c.decidedBy)}
                        {c.decidedAt && ` on ${new Date(c.decidedAt).toLocaleDateString()}`}
                        {c.decisionNote && ` — ${c.decisionNote}`}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {c.odometerPhotoUrl && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setPhoto({ url: c.odometerPhotoUrl as string, title: 'Odometer' })}
                      >
                        <Camera className="mr-1 h-4 w-4" />
                        Odometer
                      </Button>
                    )}
                    {c.billPhotoUrl && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setPhoto({ url: c.billPhotoUrl as string, title: `${c.category} bill` })}
                      >
                        <ImageIcon className="mr-1 h-4 w-4" />
                        Bill
                      </Button>
                    )}
                    {decidable(c) ? (
                      <>
                        {c.status !== 'approved' && (
                          <Button
                            size="sm"
                            className="bg-emerald-600 hover:bg-emerald-700"
                            disabled={busy !== null}
                            onClick={() => void decide(c, true)}
                          >
                            {busy === c.id ? (
                              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                            ) : (
                              <CheckCircle2 className="mr-1 h-4 w-4" />
                            )}
                            Approve
                          </Button>
                        )}
                        {c.status !== 'rejected' && (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={busy !== null}
                            onClick={() => {
                              setRejecting(c);
                              setRejectReason('');
                            }}
                          >
                            <XCircle className="mr-1 h-4 w-4" />
                            Reject
                          </Button>
                        )}
                      </>
                    ) : (
                      <span className="self-center text-xs text-slate-400">Your own claim</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this claim?</DialogTitle>
            <DialogDescription>
              {rejecting &&
                `${nameOf(rejecting.userId)} · ${rejecting.category} · LKR ${money(rejecting.amount ?? 0)}. The reason is shown to them.`}
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label>Reason</Label>
            <Input
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. No sales activity logged that day"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!rejectReason.trim() || busy !== null}
              onClick={async () => {
                if (!rejecting) return;
                const ok = await decide(rejecting, false, rejectReason);
                if (ok) setRejecting(null);
              }}
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!photo} onOpenChange={(o) => !o && setPhoto(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{photo?.title}</DialogTitle>
          </DialogHeader>
          {photo && <img src={photo.url} alt={photo.title} className="max-h-[70vh] w-full object-contain" />}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ExpenseApprovals;
