import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { User } from '@/types/auth';

/**
 * Cancelling a bill or an order.
 *
 * The window is the working day: an agent can undo their own mistake, without
 * anyone's approval, until they clock out. The database enforces this too —
 * this hook decides what to *show*, the trigger decides what is *allowed*, and
 * the trigger is the one that counts.
 */
export const useDocumentCancellation = (user: User) => {
  const { toast } = useToast();
  const [clockedOut, setClockedOut] = useState(false);
  const [checking, setChecking] = useState(true);

  const localToday = () => {
    // Sri Lanka's calendar day, matching public.local_today() in the database.
    const now = new Date();
    const colombo = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Colombo' }));
    const month = String(colombo.getMonth() + 1).padStart(2, '0');
    const day = String(colombo.getDate()).padStart(2, '0');
    return `${colombo.getFullYear()}-${month}-${day}`;
  };

  const refreshClockState = useCallback(async () => {
    if (user.role === 'superuser') { setClockedOut(false); setChecking(false); return; }

    const { data, error } = await supabase
      .from('time_tracking')
      .select('clock_out_time')
      .eq('user_id', user.id)
      .eq('date', localToday())
      .maybeSingle();

    if (error) console.warn('Could not read today\'s clock record:', error.message);
    setClockedOut(!!data?.clock_out_time);
    setChecking(false);
  }, [user.id, user.role]);

  useEffect(() => { void refreshClockState(); }, [refreshClockState]);

  /** Whether the Cancel button should appear on this document at all. */
  const canCancel = useCallback((document: { createdAt: Date; createdBy?: string; cancelledAt?: Date }) => {
    if (document.cancelledAt) return false;
    if (user.role === 'superuser') return true;
    if (document.createdBy && document.createdBy !== user.id) return false;
    if (clockedOut) return false;

    const raised = new Date(document.createdAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
    return raised === localToday();
  }, [user.id, user.role, clockedOut]);

  /** Why the button is missing, so the agent isn't left guessing. */
  const cancelBlockedReason = useCallback((document: { createdAt: Date; createdBy?: string }) => {
    if (user.role === 'superuser') return null;
    if (document.createdBy && document.createdBy !== user.id) return 'Only the person who raised it can cancel it.';
    const raised = new Date(document.createdAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
    if (raised !== localToday()) return 'It can only be cancelled on the day it was raised.';
    if (clockedOut) return 'You have clocked out for today, so the day is closed.';
    return null;
  }, [user.id, user.role, clockedOut]);

  const cancel = useCallback(async (
    table: 'invoices' | 'sales_orders',
    id: string,
    reason: string,
  ): Promise<boolean> => {
    const patch: Record<string, unknown> = {
      cancelled_at: new Date().toISOString(),
      cancelled_by: user.id,
      cancellation_reason: reason,
    };
    // An order carries a status of its own; a bill has no status column.
    if (table === 'sales_orders') patch.status = 'cancelled';

    const { error } = await supabase.from(table).update(patch).eq('id', id);

    if (error) {
      toast({
        title: 'Could not cancel',
        description: error.message.includes('no longer be cancelled')
          ? 'This is no longer cancellable — it is not from today, or you have clocked out.'
          : error.message,
        variant: 'destructive',
      });
      return false;
    }

    toast({
      title: table === 'invoices' ? 'Invoice cancelled' : 'Sales order cancelled',
      description: table === 'invoices'
        ? 'It no longer counts towards sales or what the customer owes, and the stock has gone back.'
        : 'It no longer counts towards sales.',
    });
    return true;
  }, [user.id, toast]);

  return { cancel, canCancel, cancelBlockedReason, clockedOut, checking, refreshClockState };
};
