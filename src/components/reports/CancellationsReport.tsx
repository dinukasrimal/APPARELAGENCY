import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { User } from '@/types/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Ban, Download, Receipt, FileText } from 'lucide-react';
import { toLocalDateString } from '@/utils/dateRange';

interface CancellationRow {
  id: string;
  kind: 'Invoice' | 'Sales order';
  reference: string;
  customerName: string;
  agencyId: string;
  agencyName: string;
  total: number;
  createdAt: Date;
  cancelledAt: Date;
  cancelledByName: string;
  reason: string;
  /** Minutes between raising it and cancelling it — a quick mistake or a late change of mind. */
  minutesAlive: number;
}

interface CancellationsReportProps {
  user: User;
}

const money = (value: number) => `LKR ${Math.round(value).toLocaleString()}`;

/**
 * Everything that was cancelled, for head office.
 *
 * Agents cancel their own mistakes without asking anyone, which is quick but
 * only safe if someone can see it afterwards. This is that view: what was
 * cancelled, by whom, how long after raising it, and the reason they gave.
 */
const CancellationsReport = ({ user }: CancellationsReportProps) => {
  const today = new Date();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

  const [startDate, setStartDate] = useState(toLocalDateString(monthStart));
  const [endDate, setEndDate] = useState(toLocalDateString(today));
  const [agencyFilter, setAgencyFilter] = useState('all');
  const [rows, setRows] = useState<CancellationRow[]>([]);
  const [agencies, setAgencies] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const from = `${startDate}T00:00:00`;
      const to = `${endDate}T23:59:59.999`;

      const [invoiceResult, orderResult, agencyResult, profileResult] = await Promise.all([
        supabase
          .from('invoices')
          .select('id, invoice_number, customer_name, agency_id, total, created_at, cancelled_at, cancelled_by, cancellation_reason')
          .not('cancelled_at', 'is', null)
          .gte('cancelled_at', from)
          .lte('cancelled_at', to),
        supabase
          .from('sales_orders')
          .select('id, order_number, customer_name, agency_id, total, created_at, cancelled_at, cancelled_by, cancellation_reason')
          .not('cancelled_at', 'is', null)
          .gte('cancelled_at', from)
          .lte('cancelled_at', to),
        supabase.from('agencies').select('id, name'),
        supabase.from('profiles').select('id, name'),
      ]);

      const agencyList = agencyResult.data || [];
      setAgencies(agencyList);
      const agencyName = (id: string) => agencyList.find(a => a.id === id)?.name || 'Unknown agency';
      const personName = (id: string | null) =>
        (profileResult.data || []).find(p => p.id === id)?.name || 'Unknown user';

      const minutesBetween = (a: string, b: string) =>
        Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000));

      const combined: CancellationRow[] = [
        ...(invoiceResult.data || []).map(row => ({
          id: row.id,
          kind: 'Invoice' as const,
          reference: row.invoice_number || row.id.slice(0, 8),
          customerName: row.customer_name || '—',
          agencyId: row.agency_id,
          agencyName: agencyName(row.agency_id),
          total: Number(row.total || 0),
          createdAt: new Date(row.created_at),
          cancelledAt: new Date(row.cancelled_at as string),
          cancelledByName: personName(row.cancelled_by),
          reason: row.cancellation_reason || '—',
          minutesAlive: minutesBetween(row.created_at, row.cancelled_at as string),
        })),
        ...(orderResult.data || []).map(row => ({
          id: row.id,
          kind: 'Sales order' as const,
          reference: row.order_number || row.id.slice(0, 8),
          customerName: row.customer_name || '—',
          agencyId: row.agency_id,
          agencyName: agencyName(row.agency_id),
          total: Number(row.total || 0),
          createdAt: new Date(row.created_at),
          cancelledAt: new Date(row.cancelled_at as string),
          cancelledByName: personName(row.cancelled_by),
          reason: row.cancellation_reason || '—',
          minutesAlive: minutesBetween(row.created_at, row.cancelled_at as string),
        })),
      ].sort((a, b) => b.cancelledAt.getTime() - a.cancelledAt.getTime());

      setRows(combined);
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate]);

  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(
    () => (agencyFilter === 'all' ? rows : rows.filter(row => row.agencyId === agencyFilter)),
    [rows, agencyFilter],
  );

  const totals = useMemo(() => ({
    invoices: visible.filter(r => r.kind === 'Invoice').length,
    invoiceValue: visible.filter(r => r.kind === 'Invoice').reduce((sum, r) => sum + r.total, 0),
    orders: visible.filter(r => r.kind === 'Sales order').length,
    orderValue: visible.filter(r => r.kind === 'Sales order').reduce((sum, r) => sum + r.total, 0),
  }), [visible]);

  const exportCsv = () => {
    const headers = ['Type', 'Reference', 'Customer', 'Agency', 'Value', 'Raised', 'Cancelled', 'Minutes alive', 'Cancelled by', 'Reason'];
    const lines = [headers, ...visible.map(row => [
      row.kind, row.reference, row.customerName, row.agencyName, String(row.total),
      row.createdAt.toLocaleString(), row.cancelledAt.toLocaleString(),
      String(row.minutesAlive), row.cancelledByName, row.reason,
    ])];
    const csv = lines.map(line => line.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cancellations-${startDate}-to-${endDate}.csv`;
    link.click();
    window.URL.revokeObjectURL(url);
  };

  if (user.role !== 'superuser') {
    return <p className="p-6 text-sm text-muted-foreground">This report is for head office.</p>;
  }

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="text-xs text-muted-foreground">From</label>
          <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="h-9 w-40" />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">To</label>
          <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="h-9 w-40" />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">Agency</label>
          <Select value={agencyFilter} onValueChange={setAgencyFilter}>
            <SelectTrigger className="h-9 w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All agencies</SelectItem>
              {agencies.map(agency => (
                <SelectItem key={agency.id} value={agency.id}>{agency.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" size="sm" className="h-9" onClick={exportCsv} disabled={!visible.length}>
          <Download className="mr-2 h-4 w-4" />
          Export
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <Receipt className="h-6 w-6 text-red-600" />
            <div>
              <p className="text-xl font-bold">{totals.invoices}</p>
              <p className="text-xs text-muted-foreground">invoices cancelled · {money(totals.invoiceValue)}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <FileText className="h-6 w-6 text-amber-600" />
            <div>
              <p className="text-xl font-bold">{totals.orders}</p>
              <p className="text-xs text-muted-foreground">sales orders cancelled · {money(totals.orderValue)}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Ban className="h-4 w-4" />
            Cancellations
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
          ) : visible.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Nothing was cancelled in this period.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                    <th className="p-2">Type</th>
                    <th className="p-2">Reference</th>
                    <th className="p-2">Customer</th>
                    <th className="p-2">Agency</th>
                    <th className="p-2 text-right">Value</th>
                    <th className="p-2">Cancelled</th>
                    <th className="p-2">By</th>
                    <th className="p-2">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(row => (
                    <tr key={`${row.kind}-${row.id}`} className="border-b last:border-0">
                      <td className="p-2">
                        <Badge variant={row.kind === 'Invoice' ? 'destructive' : 'secondary'} className="text-xs">
                          {row.kind}
                        </Badge>
                      </td>
                      <td className="p-2">{row.reference}</td>
                      <td className="p-2">{row.customerName}</td>
                      <td className="p-2 text-muted-foreground">{row.agencyName}</td>
                      <td className="p-2 text-right font-medium">{money(row.total)}</td>
                      <td className="p-2 text-muted-foreground">
                        {row.cancelledAt.toLocaleString()}
                        <span className="block text-xs">
                          {row.minutesAlive < 60
                            ? `${row.minutesAlive} min after it was raised`
                            : `${Math.round(row.minutesAlive / 60)} h after it was raised`}
                        </span>
                      </td>
                      <td className="p-2">{row.cancelledByName}</td>
                      <td className="p-2 text-muted-foreground">{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default CancellationsReport;
