import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { CalendarX, Undo2 } from 'lucide-react';
import { User } from '@/types/auth';
import { useAccess } from '@/hooks/useAccess';

interface NoPayDayControlProps {
  user: User;
  /** The agent whose day is in view; nothing is shown without one. */
  targetUserId: string;
  targetUserName: string;
  agencyId: string;
  /** YYYY-MM-DD, the day currently shown in the log. */
  date: string;
  /** How much the agent actually did that day, shown in the confirmation. */
  activityCount: number;
}

/**
 * Marking a day as not worked.
 *
 * The activity log is the evidence; the decision is still a person's, taken in
 * a meeting. So this records a judgement against a named agent and date, with
 * who made it — it is never inferred from the log automatically.
 */
const NoPayDayControl = ({
  user, targetUserId, targetUserName, agencyId, date, activityCount,
}: NoPayDayControlProps) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const [marked, setMarked] = useState<{ id: string; reason: string | null } | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!targetUserId || !date) { setMarked(null); return; }
    const { data } = await supabase
      .from('no_pay_days')
      .select('id, reason')
      .eq('user_id', targetUserId)
      .eq('date', date)
      .maybeSingle();
    setMarked(data ?? null);
  }, [targetUserId, date]);

  useEffect(() => { void load(); }, [load]);

  const mark = async () => {
    setBusy(true);
    try {
      const { error } = await supabase.from('no_pay_days').insert({
        user_id: targetUserId,
        agency_id: agencyId || null,
        date,
        reason: reason.trim() || null,
        marked_by: user.id,
      });
      if (error) throw error;

      toast({
        title: 'Marked as a no-pay day',
        description: `${date} will not count as a worked day for ${targetUserName}.`,
      });
      setReason('');
      setOpen(false);
      await load();
    } catch (error) {
      toast({
        title: 'Could not mark the day',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!marked) return;
    setBusy(true);
    try {
      const { error } = await supabase.from('no_pay_days').delete().eq('id', marked.id);
      if (error) throw error;
      toast({ title: 'No-pay day removed', description: `${date} counts as worked again.` });
      await load();
    } catch (error) {
      toast({
        title: 'Could not undo',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  // Only head office and area managers decide this, and only when the screen
  // is showing one named agent's day rather than everybody at once.
  if (!access.can('no_pay_day.mark') || !targetUserId || targetUserId === 'all') return null;

  if (marked) {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="destructive" className="gap-1">
          <CalendarX className="h-3 w-3" />
          No-pay day
        </Badge>
        {marked.reason && <span className="text-xs text-muted-foreground">{marked.reason}</span>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void undo()}>
          <Undo2 className="mr-1 h-3.5 w-3.5" />
          Undo
        </Button>
      </div>
    );
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <CalendarX className="mr-2 h-4 w-4" />
        Mark as no-pay day
      </Button>

      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Treat {date} as a no-pay day?</DialogTitle>
            <DialogDescription>
              For <strong>{targetUserName}</strong>. The log shows{' '}
              <strong>{activityCount} {activityCount === 1 ? 'activity' : 'activities'}</strong> on this day.
              <br />
              Nothing in the log is deleted — the day is simply recorded as not worked, and it can be undone.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <label className="text-sm font-medium">Reason (optional)</label>
            <Input
              placeholder="e.g. agreed in the Monday review"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>

          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={busy} onClick={() => void mark()}>
              {busy ? 'Saving…' : 'Mark as no-pay day'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default NoPayDayControl;
