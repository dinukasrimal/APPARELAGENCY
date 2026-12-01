import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { User } from '@/types/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Download, Upload, Send, Eye, PackageSearch } from 'lucide-react';

interface Agency { id: string; name: string }

interface Settings {
  agency_id: string;
  whatsapp_group_id: string | null;
  enabled: boolean;
  frequency: 'daily' | 'weekly' | 'fortnightly' | 'monthly';
  day_of_week: number;
  day_of_month: number;
  send_hour: number;
  last_sent_at: string | null;
}

interface MinRow {
  productId: string;
  productName: string;
  size: string;
  minimum: number;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const blankSettings = (agencyId: string): Settings => ({
  agency_id: agencyId,
  whatsapp_group_id: '',
  enabled: false,
  frequency: 'weekly',
  day_of_week: 1,
  day_of_month: 1,
  send_hour: 6,
  last_sent_at: null,
});

/**
 * Minimum stock per agency, and when that agency hears about it.
 *
 * Levels are set per product and size, because that is how stock runs out —
 * so there are thousands of them, and the practical way to fill them in is
 * the same export-edit-import round trip used for prices. The weekly (or
 * daily, or monthly) report compares them against the stock the Inventory
 * screen shows and lists only what is short.
 */
const MinimumStockSettings = ({ user }: { user: User }) => {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [agencyId, setAgencyId] = useState('');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [rows, setRows] = useState<MinRow[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const { data } = await supabase.from('agencies').select('id, name').order('name');
      setAgencies(data || []);
    })();
  }, []);

  const load = useCallback(async () => {
    if (!agencyId) { setSettings(null); setRows([]); return; }
    setBusy(true);
    try {
      const [settingsResult, minResult, productResult] = await Promise.all([
        supabase.from('agency_report_settings').select('*').eq('agency_id', agencyId).maybeSingle(),
        supabase.from('agency_min_stock').select('product_id, size, minimum_stock').eq('agency_id', agencyId),
        supabase.from('products').select('id, name, sizes').eq('is_active', true).order('name'),
      ]);

      setSettings(settingsResult.data ?? blankSettings(agencyId));

      const existing = new Map<string, number>();
      (minResult.data || []).forEach(row => existing.set(`${row.product_id}|${row.size}`, row.minimum_stock));

      // One line per product and size, which is what the agency orders by.
      const lines: MinRow[] = [];
      (productResult.data || []).forEach(product => {
        const sizes: string[] = Array.isArray(product.sizes) && product.sizes.length ? product.sizes : [''];
        sizes.forEach(size => {
          lines.push({
            productId: product.id,
            productName: product.name,
            size: size || '',
            minimum: existing.get(`${product.id}|${size || ''}`) ?? 0,
          });
        });
      });
      setRows(lines);
    } finally {
      setBusy(false);
    }
  }, [agencyId]);

  useEffect(() => { void load(); }, [load]);

  const saveSettings = async (patch: Partial<Settings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    const { error } = await supabase.from('agency_report_settings').upsert({
      agency_id: next.agency_id,
      whatsapp_group_id: next.whatsapp_group_id,
      enabled: next.enabled,
      frequency: next.frequency,
      day_of_week: next.day_of_week,
      day_of_month: next.day_of_month,
      send_hour: next.send_hour,
      updated_at: new Date().toISOString(),
      updated_by: user.id,
    }, { onConflict: 'agency_id' });

    if (error) {
      toast({ title: 'Could not save the schedule', description: error.message, variant: 'destructive' });
    }
  };

  const saveMinimum = async (row: MinRow, minimum: number) => {
    setRows(previous => previous.map(r =>
      r.productId === row.productId && r.size === row.size ? { ...r, minimum } : r));

    const { error } = await supabase.from('agency_min_stock').upsert({
      agency_id: agencyId,
      product_id: row.productId,
      size: row.size,
      minimum_stock: minimum,
      updated_at: new Date().toISOString(),
      updated_by: user.id,
    }, { onConflict: 'agency_id,product_id,size' });

    if (error) {
      toast({ title: 'Could not save', description: error.message, variant: 'destructive' });
    }
  };

  const exportCsv = () => {
    const agencyName = agencies.find(a => a.id === agencyId)?.name || 'agency';
    const headers = ['Product ID', 'Product Name', 'Size', 'Minimum Stock'];
    const lines = [headers, ...rows.map(row => [row.productId, row.productName, row.size, String(row.minimum)])];
    const csv = lines.map(line => line.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `minimum-stock-${agencyName}.csv`;
    link.click();
    window.URL.revokeObjectURL(url);
  };

  const importCsv = async (file: File) => {
    setBusy(true);
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      const lines = text.split(/\r?\n/).filter(line => line.trim());
      const header = lines[0].split(',').map(cell => cell.replace(/^"|"$/g, '').trim().toLowerCase());
      const idIndex = header.indexOf('product id');
      const sizeIndex = header.indexOf('size');
      const minIndex = header.indexOf('minimum stock');
      if (idIndex < 0 || minIndex < 0) throw new Error('Needs "Product ID" and "Minimum Stock" columns.');

      const payload: Array<Record<string, unknown>> = [];
      lines.slice(1).forEach(line => {
        const cells = line.split(',').map(cell => cell.replace(/^"|"$/g, '').trim());
        const productId = cells[idIndex];
        const minimum = Number(cells[minIndex]);
        if (!productId || !Number.isFinite(minimum) || minimum < 0) return;
        payload.push({
          agency_id: agencyId,
          product_id: productId,
          size: sizeIndex >= 0 ? (cells[sizeIndex] ?? '') : '',
          minimum_stock: Math.round(minimum),
          updated_at: new Date().toISOString(),
          updated_by: user.id,
        });
      });

      if (payload.length === 0) throw new Error('No usable rows in that file.');

      const { error } = await supabase
        .from('agency_min_stock')
        .upsert(payload, { onConflict: 'agency_id,product_id,size' });
      if (error) throw error;

      toast({ title: `${payload.length} minimum levels saved` });
      await load();
    } catch (error) {
      toast({
        title: 'Import failed',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const runReport = async (dryRun: boolean) => {
    setBusy(true);
    setPreview(null);
    try {
      const { data, error } = await supabase.functions.invoke('send-reorder-reports', {
        body: { agency_id: agencyId, dry_run: dryRun },
      });
      if (error) throw error;

      const result = (data as { results?: Array<Record<string, unknown>> })?.results?.[0];
      if (!result) throw new Error('No report came back for this agency.');

      if (dryRun) {
        setPreview((result.message as string) ?? '');
      } else if (result.error) {
        toast({ title: 'Could not send', description: String(result.error), variant: 'destructive' });
      } else {
        toast({ title: 'Report sent', description: `${result.lines ?? 0} lines went to the agency's WhatsApp group.` });
      }
    } catch (error) {
      toast({
        title: 'Report failed',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const visibleRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const matching = term
      ? rows.filter(row => row.productName.toLowerCase().includes(term))
      : rows.filter(row => row.minimum > 0);
    return matching.slice(0, 300);
  }, [rows, search]);

  const withMinimum = rows.filter(row => row.minimum > 0).length;

  if (user.role !== 'superuser') return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <PackageSearch className="h-4 w-4" />
          Minimum stock & reorder reports
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <label className="text-sm font-medium">Agency</label>
          <Select value={agencyId} onValueChange={setAgencyId}>
            <SelectTrigger className="mt-1"><SelectValue placeholder="Choose an agency" /></SelectTrigger>
            <SelectContent>
              {agencies.map(agency => (
                <SelectItem key={agency.id} value={agency.id}>{agency.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {settings && (
          <>
            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Send the reorder report</p>
                  <p className="text-xs text-muted-foreground">
                    {settings.last_sent_at
                      ? `Last sent ${new Date(settings.last_sent_at).toLocaleString()}`
                      : 'Never sent yet'}
                  </p>
                </div>
                <Switch
                  checked={settings.enabled}
                  onCheckedChange={(checked) => void saveSettings({ enabled: checked })}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-xs text-muted-foreground">WhatsApp group ID</label>
                  <Input
                    placeholder="1203630000000000@g.us"
                    value={settings.whatsapp_group_id ?? ''}
                    onChange={(event) => setSettings({ ...settings, whatsapp_group_id: event.target.value })}
                    onBlur={(event) => void saveSettings({ whatsapp_group_id: event.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">How often</label>
                  <Select
                    value={settings.frequency}
                    onValueChange={(value) => void saveSettings({ frequency: value as Settings['frequency'] })}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">Every day</SelectItem>
                      <SelectItem value="weekly">Every week</SelectItem>
                      <SelectItem value="fortnightly">Every two weeks</SelectItem>
                      <SelectItem value="monthly">Every month</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {(settings.frequency === 'weekly' || settings.frequency === 'fortnightly') && (
                  <div>
                    <label className="text-xs text-muted-foreground">On</label>
                    <Select
                      value={String(settings.day_of_week)}
                      onValueChange={(value) => void saveSettings({ day_of_week: Number(value) })}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {DAYS.map((day, index) => (
                          <SelectItem key={day} value={String(index)}>{day}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {settings.frequency === 'monthly' && (
                  <div>
                    <label className="text-xs text-muted-foreground">Day of the month (1–28)</label>
                    <Input
                      type="number" min={1} max={28}
                      value={settings.day_of_month}
                      onChange={(event) => setSettings({ ...settings, day_of_month: Number(event.target.value) || 1 })}
                      onBlur={(event) => void saveSettings({ day_of_month: Math.min(28, Math.max(1, Number(event.target.value) || 1)) })}
                    />
                  </div>
                )}

                <div>
                  <label className="text-xs text-muted-foreground">At (Sri Lanka time)</label>
                  <Select
                    value={String(settings.send_hour)}
                    onValueChange={(value) => void saveSettings({ send_hour: Number(value) })}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, hour) => (
                        <SelectItem key={hour} value={String(hour)}>
                          {String(hour).padStart(2, '0')}:00
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void runReport(true)}>
                  <Eye className="mr-2 h-4 w-4" />
                  Preview
                </Button>
                <Button
                  variant="outline" size="sm"
                  disabled={busy || !settings.whatsapp_group_id}
                  onClick={() => void runReport(false)}
                >
                  <Send className="mr-2 h-4 w-4" />
                  Send now
                </Button>
              </div>

              {preview && (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-gray-50 p-3 text-xs">
                  {preview}
                </pre>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium">Minimum levels</p>
                <Badge variant="secondary">{withMinimum} set</Badge>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={exportCsv}>
                  <Download className="mr-2 h-4 w-4" />
                  Export
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                  <Upload className="mr-2 h-4 w-4" />
                  Import
                </Button>
                <input
                  ref={fileInputRef} type="file" accept=".csv,text/csv" className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void importCsv(file);
                  }}
                />
              </div>
            </div>

            <Input
              placeholder="Search a product to set its minimum…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />

            <div className="max-h-96 overflow-y-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-gray-50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="p-2 text-left">Product</th>
                    <th className="p-2 text-left">Size</th>
                    <th className="p-2 text-right">Minimum</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="p-6 text-center text-muted-foreground">
                        {search
                          ? 'No product matches that.'
                          : 'No minimums set yet. Search a product, or export the list and fill it in Excel.'}
                      </td>
                    </tr>
                  ) : visibleRows.map(row => (
                    <tr key={`${row.productId}|${row.size}`} className="border-t">
                      <td className="p-2">{row.productName}</td>
                      <td className="p-2 text-muted-foreground">{row.size || '—'}</td>
                      <td className="p-2 text-right">
                        <Input
                          type="number" min={0}
                          className="ml-auto h-8 w-24 text-right"
                          defaultValue={row.minimum}
                          onBlur={(event) => {
                            const value = Math.max(0, Number(event.target.value) || 0);
                            if (value !== row.minimum) void saveMinimum(row, value);
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              Stock is compared against the same figures the Inventory screen shows, so a product that reads 28
              there is treated as 28 here. Only lines below their minimum appear in the report.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default MinimumStockSettings;
