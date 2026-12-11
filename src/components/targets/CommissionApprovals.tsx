import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CheckCircle2, XCircle, Loader2, Clock, Award } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import {
  CommissionApproval,
  CommissionTier,
  MonthlyTarget,
  PayrollUserSettings,
  decideCommission,
  loadApprovals,
  loadMonthlyTargets,
  loadTiers,
  loadUserSettings,
  periodRange,
  tierFor,
} from '@/services/payroll.service';

interface Props {
  user: User;
  year: number;
  month: number;
  monthLabel: string;
}

interface Candidate {
  userId: string;
  userName: string;
  agencyName: string | null;
  target: number;
  targetEntry: MonthlyTarget | undefined;
  achievement: number;
  invoiceCount: number;
  achievementPercent: number;
  tier: CommissionTier | null;
  commission: number;
  approval: CommissionApproval | null;
}

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });

/**
 * Signing off a month's achievement so its commission can reach payroll.
 *
 * Lives on the target-versus-achievement screen because that is where the
 * figure can actually be judged: the invoices behind it are one click away,
 * and a duplicate can be voided on the spot before anything is approved.
 */
const CommissionApprovals = ({ user, year, month, monthLabel }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canApprove = access.can('achievement.approve');

  const [rows, setRows] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [rejectFor, setRejectFor] = useState<Candidate | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { from, to } = periodRange(year, month);

      const [userSettings, tiers, approvals, targets, achievementRes, peopleRes] =
        await Promise.all([
          loadUserSettings(),
          loadTiers(),
          loadApprovals(year, month),
          loadMonthlyTargets(year, month),
          supabase.rpc('payroll_achievement', { from_date: from, to_date: to, target_user: null }),
          supabase.from('profiles').select('id, name, agencies(name)'),
        ]);

      if (achievementRes.error) throw achievementRes.error;
      if (peopleRes.error) throw peopleRes.error;

      const people = new Map<string, { name: string; agencyName: string | null }>();
      ((peopleRes.data ?? []) as Record<string, unknown>[]).forEach((r) => {
        const agency = r.agencies as { name?: string } | null;
        people.set(String(r.id), {
          name: String(r.name ?? '(unnamed)'),
          agencyName: agency?.name ?? null,
        });
      });

      const achievements = new Map<string, { invoiceCount: number; value: number }>();
      ((achievementRes.data ?? []) as Record<string, unknown>[]).forEach((r) => {
        achievements.set(String(r.user_id), {
          invoiceCount: Number(r.invoice_count ?? 0),
          value: Number(r.achievement_value ?? 0),
        });
      });

      const approvalBy = new Map<string, CommissionApproval>();
      approvals.forEach((a) => approvalBy.set(a.userId, a));

      const candidates: Candidate[] = (userSettings as PayrollUserSettings[])
        .filter((us) => us.inPayroll)
        .map((us) => {
          const got = achievements.get(us.userId);
          const achievement = got?.value ?? 0;

          // The target is whatever the targets module holds for this person
          // and month; payroll does not keep one of its own.
          const targetEntry = targets.get(us.userId);
          const target = targetEntry?.monthlyTarget ?? 0;
          const achievementPercent = target > 0 ? (achievement / target) * 100 : 0;
          const tier = tierFor(tiers, us.userId, achievementPercent);
          const person = people.get(us.userId);

          return {
            userId: us.userId,
            userName: person?.name ?? '(unknown user)',
            agencyName: person?.agencyName ?? null,
            target,
            targetEntry,
            achievement,
            invoiceCount: got?.invoiceCount ?? 0,
            achievementPercent,
            tier,
            commission: tier ? Math.round(achievement * (tier.ratePercent / 100) * 100) / 100 : 0,
            approval: approvalBy.get(us.userId) ?? null,
          };
        });

      // Anything still waiting on a decision comes first; that is the work.
      setRows(
        candidates.sort((a, b) => {
          const aPending = a.approval === null || a.approval.status === 'pending' ? 0 : 1;
          const bPending = b.approval === null || b.approval.status === 'pending' ? 0 : 1;
          return aPending - bPending || b.commission - a.commission;
        }),
      );
    } catch (error) {
      console.error('Error loading commission approvals:', error);
      toast({
        title: 'Could not load commission',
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

  const decide = async (row: Candidate, status: 'approved' | 'rejected', notes?: string) => {
    setDeciding(row.userId);
    try {
      await decideCommission({
        userId: row.userId,
        year,
        month,
        target: row.target,
        achievement: row.achievement,
        achievementPercent: row.achievementPercent,
        tierMinPercent: row.tier?.minPercent ?? null,
        ratePercent: row.tier?.ratePercent ?? 0,
        commissionAmount: status === 'approved' ? row.commission : 0,
        status,
        notes,
        decidedBy: user.id,
      });
      toast({
        title: status === 'approved' ? 'Commission approved' : 'Commission rejected',
        description:
          status === 'approved'
            ? `${row.userName} will be paid ${money(row.commission)} in ${monthLabel} payroll.`
            : `${row.userName} will be paid no commission for ${monthLabel}.`,
      });
      setRejectFor(null);
      setRejectNote('');
      await load();
    } catch (error) {
      toast({
        title: 'Could not record the decision',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setDeciding(null);
    }
  };

  const pendingCount = useMemo(
    () => rows.filter((r) => r.approval === null || r.approval.status === 'pending').length,
    [rows],
  );

  // Hidden entirely from anyone without the permission, rather than shown
  // disabled: who may approve is a settings decision, not a code one.
  if (!canApprove) return null;

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Award className="h-5 w-5 text-emerald-600" />
          Commission — {monthLabel} {year}
          {pendingCount > 0 && (
            <Badge variant="outline" className="border-amber-400 bg-amber-100 text-amber-800">
              {pendingCount} awaiting a decision
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Check the invoices behind each figure against stock before approving. Nothing reaches a
          payslip until it is approved here, and the figure approved is the figure paid even if
          invoices change afterwards.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-600">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading...
          </div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">
            Nobody is on the payroll yet, so there is no commission to approve. People are added
            under Payroll Settings.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  <th className="p-2">Rep</th>
                  <th className="p-2 text-right">Target</th>
                  <th className="p-2 text-right">Billed</th>
                  <th className="p-2 text-right">%</th>
                  <th className="p-2 text-right">Band</th>
                  <th className="p-2 text-right">Commission</th>
                  <th className="p-2">Status</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const status = r.approval?.status ?? 'none';
                  const settled = status === 'approved' || status === 'rejected';
                  return (
                    <tr key={r.userId} className="border-t">
                      <td className="p-2">
                        <p className="font-medium text-slate-800">{r.userName}</p>
                        <p className="text-xs text-slate-500">
                          {r.agencyName ?? 'no agency'} · {r.invoiceCount} invoices
                        </p>
                      </td>
                      <td className="p-2 text-right">
                        {r.target > 0 ? (
                          <>
                            {money(r.target)}
                            {r.targetEntry && r.targetEntry.monthsCovered > 1 && (
                              <span className="block text-xs text-slate-400">
                                {money(r.targetEntry.periodTarget)} over{' '}
                                {r.targetEntry.monthsCovered} months
                              </span>
                            )}
                            {r.targetEntry?.isAgencyFallback && (
                              <span className="block text-xs text-amber-700">agency target</span>
                            )}
                          </>
                        ) : (
                          <span className="text-amber-700">none set</span>
                        )}
                      </td>
                      <td className="p-2 text-right">{money(r.achievement)}</td>
                      <td className="p-2 text-right">
                        {r.target > 0 ? `${r.achievementPercent.toFixed(1)}%` : '—'}
                      </td>
                      <td className="p-2 text-right text-xs">
                        {r.tier ? `${r.tier.minPercent}% → ${r.tier.ratePercent}%` : 'none reached'}
                      </td>
                      <td className="p-2 text-right font-medium">
                        {r.commission > 0 ? money(r.commission) : '—'}
                      </td>
                      <td className="p-2">
                        {status === 'approved' && (
                          <Badge variant="outline" className="border-emerald-400 bg-emerald-100 text-emerald-800">
                            <CheckCircle2 className="mr-1 h-3 w-3" />
                            approved {money(r.approval?.commissionAmount ?? 0)}
                          </Badge>
                        )}
                        {status === 'rejected' && (
                          <Badge variant="outline" className="border-slate-400 text-slate-600">
                            <XCircle className="mr-1 h-3 w-3" /> rejected
                          </Badge>
                        )}
                        {(status === 'none' || status === 'pending') && (
                          <Badge variant="outline" className="border-amber-400 bg-amber-100 text-amber-800">
                            <Clock className="mr-1 h-3 w-3" /> not approved
                          </Badge>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="flex justify-end gap-2">
                          {r.commission > 0 && (
                            <Button
                              size="sm"
                              onClick={() => void decide(r, 'approved')}
                              disabled={deciding === r.userId}
                            >
                              {deciding === r.userId && (
                                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                              )}
                              {settled ? 'Re-approve' : 'Approve'}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRejectFor(r);
                              setRejectNote('');
                            }}
                            disabled={deciding === r.userId}
                          >
                            Reject
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {rows.some((r) => r.target === 0) && (
              <p className="mt-3 text-xs text-amber-700">
                A rep with no target for this month reaches no band and so earns no commission.
                Targets are set in the Targets module under Set Targets, against the person. A
                target covering a quarter or a year is divided by the months it spans to give the
                figure for this one.
              </p>
            )}
          </div>
        )}
      </CardContent>

      <Dialog open={!!rejectFor} onOpenChange={(o) => !o && setRejectFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this commission</DialogTitle>
            <DialogDescription>
              {rejectFor && (
                <>
                  {rejectFor.userName} will be paid no commission for {monthLabel} {year}. The reason
                  is kept against your name, and you can approve it later if that changes.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label>Reason (optional)</Label>
            <Input
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="e.g. duplicate invoices still to be voided"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectFor(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => rejectFor && void decide(rejectFor, 'rejected', rejectNote || undefined)}
            >
              Reject commission
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
};

export default CommissionApprovals;
