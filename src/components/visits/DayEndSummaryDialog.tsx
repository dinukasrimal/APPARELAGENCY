import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { User } from '@/types/auth';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FileText, Receipt, MapPin, Ban } from 'lucide-react';

export interface DaySummary {
  salesOrderCount: number;
  salesOrderValue: number;
  invoiceCount: number;
  invoiceValue: number;
  visitCount: number;
  cancelledCount: number;
}

interface DayEndSummaryDialogProps {
  open: boolean;
  user: User;
  onAcknowledge: (summary: DaySummary) => Promise<void> | void;
  onClose: () => void;
}

const money = (value: number) => `LKR ${Math.round(value).toLocaleString()}`;

/**
 * The day's figures, shown on the way out.
 *
 * Clocking out closes the day — after this, nothing from today can be
 * cancelled any more. So the agent is shown what they are signing off and has
 * to tick to confirm it, rather than discovering a wrong bill tomorrow.
 */
const DayEndSummaryDialog = ({ open, user, onAcknowledge, onClose }: DayEndSummaryDialogProps) => {
  const [summary, setSummary] = useState<DaySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);

    // The working day in local terms, which is how the agent thinks of it.
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const from = start.toISOString();
    const to = end.toISOString();

    const [orders, invoices, visits, cancelledOrders, cancelledInvoices] = await Promise.all([
      supabase.from('sales_orders').select('total').eq('created_by', user.id)
        .is('cancelled_at', null).gte('created_at', from).lte('created_at', to),
      supabase.from('invoices').select('total').eq('created_by', user.id)
        .is('cancelled_at', null).gte('created_at', from).lte('created_at', to),
      supabase.from('non_productive_visits').select('id', { count: 'exact', head: true })
        .eq('user_id', user.id).gte('created_at', from).lte('created_at', to),
      supabase.from('sales_orders').select('id', { count: 'exact', head: true })
        .eq('created_by', user.id).not('cancelled_at', 'is', null).gte('created_at', from).lte('created_at', to),
      supabase.from('invoices').select('id', { count: 'exact', head: true })
        .eq('created_by', user.id).not('cancelled_at', 'is', null).gte('created_at', from).lte('created_at', to),
    ]);

    const sum = (rows: Array<{ total: number | null }> | null) =>
      (rows || []).reduce((total, row) => total + Number(row.total || 0), 0);

    setSummary({
      salesOrderCount: orders.data?.length ?? 0,
      salesOrderValue: sum(orders.data),
      invoiceCount: invoices.data?.length ?? 0,
      invoiceValue: sum(invoices.data),
      visitCount: visits.count ?? 0,
      cancelledCount: (cancelledOrders.count ?? 0) + (cancelledInvoices.count ?? 0),
    });
    setLoading(false);
  }, [user.id]);

  useEffect(() => {
    if (!open) return;
    setAcknowledged(false);
    void load();
  }, [open, load]);

  const rows = summary ? [
    { icon: FileText, label: 'Sales orders', count: summary.salesOrderCount, value: money(summary.salesOrderValue) },
    { icon: Receipt, label: 'Invoices', count: summary.invoiceCount, value: money(summary.invoiceValue) },
    { icon: MapPin, label: 'Non-productive visits', count: summary.visitCount, value: null },
    ...(summary.cancelledCount > 0
      ? [{ icon: Ban, label: 'Cancelled today', count: summary.cancelledCount, value: null }]
      : []),
  ] : [];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Your day</DialogTitle>
          <DialogDescription>
            Check these figures before you clock out. Once you do, today's bills and orders can no longer be
            cancelled.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Adding up your day…</p>
        ) : (
          <div className="space-y-2">
            {rows.map(row => (
              <div key={row.label} className="flex items-center gap-3 rounded-lg border p-3">
                <row.icon className="h-5 w-5 shrink-0 text-muted-foreground" />
                <span className="flex-1 text-sm">{row.label}</span>
                <span className="text-sm font-semibold">{row.count}</span>
                {row.value && <span className="w-32 text-right text-sm font-bold">{row.value}</span>}
              </div>
            ))}

            <label className="flex cursor-pointer items-start gap-3 rounded-lg bg-amber-50 p-3">
              <Checkbox
                checked={acknowledged}
                onCheckedChange={(checked) => setAcknowledged(checked === true)}
                className="mt-0.5"
              />
              <span className="text-sm text-amber-900">
                I have checked these figures and they are correct.
              </span>
            </label>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={onClose}>Not yet</Button>
          <Button
            disabled={loading || !acknowledged || saving || !summary}
            onClick={async () => {
              if (!summary) return;
              setSaving(true);
              try {
                await onAcknowledge(summary);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? 'Clocking out…' : 'Confirm and clock out'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default DayEndSummaryDialog;
