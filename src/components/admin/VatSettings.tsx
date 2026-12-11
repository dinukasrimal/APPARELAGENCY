import { useCallback, useEffect, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ShieldAlert, Save, Loader2, Receipt, AlertTriangle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import {
  VatSettings as Settings,
  loadVatSettings,
  saveVatSettings,
  missingCompanyDetails,
  previewInvoiceNumber,
  loadSeriesPosition,
  setNextInvoiceNumber,
  vatBreakdown,
} from '@/services/vat.service';

interface Props {
  user: User;
}

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const VatSettingsScreen = ({ user }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canManage = access.can('vat.manage');

  const [settings, setSettings] = useState<Settings | null>(null);
  const [series, setSeries] = useState<{ seriesKey: string; lastNumber: number }[]>([]);
  const [nextNumberInput, setNextNumberInput] = useState('');
  const [settingNext, setSettingNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = await loadVatSettings();
      setSettings(s);
      try {
        setSeries(await loadSeriesPosition());
      } catch {
        // Only head office may read the counter; not being able to is not an error here.
        setSeries([]);
      }
    } catch (error) {
      toast({
        title: 'Could not load VAT settings',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (canManage) void load();
    else setLoading(false);
  }, [canManage, load]);

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      await saveVatSettings(settings, user.id);
      setSeries(await loadSeriesPosition().catch(() => []));
      toast({ title: 'Saved', description: 'VAT details updated.' });
    } catch (error) {
      toast({
        title: 'Could not save',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  if (!canManage) {
    return (
      <div className="p-4">
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="flex items-start gap-3 py-8 text-sm text-amber-900">
            <ShieldAlert className="mt-0.5 h-5 w-5" />
            <div>
              <p className="font-medium">You cannot change the company&rsquo;s VAT details.</p>
              <p className="mt-1">
                These are what make a tax invoice legally valid, so they are kept to head office.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loading || !settings) {
    return (
      <div className="flex items-center gap-2 p-8 text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  // The number the next tax invoice will take, in the series currently running.
  const currentSeriesKey = settings.restartSeriesYearly ? String(new Date().getFullYear()) : 'ALL';
  const nextSeq = (series.find((s) => s.seriesKey === currentSeriesKey)?.lastNumber ?? 0) + 1;

  const missing = missingCompanyDetails(settings);
  const example = vatBreakdown(11800, settings.vatRate, settings.pricesIncludeVat);

  const set = (patch: Partial<Settings>) => setSettings({ ...settings, ...patch });
  const text = (v: string) => (v.trim() === '' ? null : v);

  return (
    <div className="space-y-4 p-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Receipt className="h-5 w-5" /> VAT invoicing
          </CardTitle>
          <CardDescription>
            Your own details, as they must appear on a tax invoice, and the shape of the serial
            number.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div>
              <Label className="text-base">Issue tax invoices</Label>
              <p className="mt-1 text-sm text-slate-500">
                While this is off, no tax invoice can be issued at all — the database refuses to
                hand out a number. Turn it on only once the details below are right.
              </p>
            </div>
            <Switch
              checked={settings.enabled}
              disabled={missing.length > 0}
              onCheckedChange={(v) => set({ enabled: v })}
            />
          </div>

          {missing.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4" />
                Not ready to issue tax invoices
              </p>
              <ul className="mt-1 list-inside list-disc">
                {missing.map((m) => (
                  <li key={m}>Missing {m}</li>
                ))}
              </ul>
              <p className="mt-1 text-xs">
                Fill these in and save; the switch above unlocks once they are there.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who the invoice is from</CardTitle>
          <CardDescription>
            Printed on every tax invoice. The registered name, address and VAT number are required
            by law.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label>Registered name *</Label>
            <Input
              value={settings.registeredName ?? ''}
              onChange={(e) => set({ registeredName: text(e.target.value) })}
              placeholder="DAG APPAREL (PVT) LTD"
            />
          </div>
          <div>
            <Label>Trading as</Label>
            <Input
              value={settings.tradeName ?? ''}
              onChange={(e) => set({ tradeName: text(e.target.value) })}
              placeholder="if different from the registered name"
            />
          </div>
          <div className="sm:col-span-2">
            <Label>Registered address *</Label>
            <Textarea
              rows={2}
              value={settings.address ?? ''}
              onChange={(e) => set({ address: text(e.target.value) })}
            />
          </div>
          <div>
            <Label>VAT registration number *</Label>
            <Input
              value={settings.vatRegistrationNumber ?? ''}
              onChange={(e) => set({ vatRegistrationNumber: text(e.target.value) })}
            />
          </div>
          <div>
            <Label>Business registration (BR) number *</Label>
            <Input
              value={settings.businessRegistrationNumber ?? ''}
              onChange={(e) => set({ businessRegistrationNumber: text(e.target.value) })}
            />
          </div>
          <div>
            <Label>Taxpayer identification number (TIN)</Label>
            <Input
              value={settings.taxIdentificationNumber ?? ''}
              onChange={(e) => set({ taxIdentificationNumber: text(e.target.value) })}
            />
          </div>
          <div>
            <Label>Phone</Label>
            <Input
              value={settings.phone ?? ''}
              onChange={(e) => set({ phone: text(e.target.value) })}
            />
          </div>
          <div>
            <Label>Email</Label>
            <Input
              value={settings.email ?? ''}
              onChange={(e) => set({ email: text(e.target.value) })}
            />
          </div>
          <div className="sm:col-span-2">
            <Label>Footer note</Label>
            <Textarea
              rows={2}
              value={settings.invoiceFooterNote ?? ''}
              onChange={(e) => set({ invoiceFooterNote: text(e.target.value) })}
              placeholder="Anything that should appear at the foot of every tax invoice"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">The tax</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label>VAT rate %</Label>
            <Input
              type="number"
              min="0"
              step="0.1"
              value={settings.vatRate}
              onChange={(e) => set({ vatRate: Number(e.target.value) })}
            />
          </div>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div>
              <Label>Prices already include VAT</Label>
              <p className="mt-1 text-xs text-slate-500">
                On, the tax is taken out of the price the customer was quoted. Off, it is added on
                top and the customer pays more.
              </p>
            </div>
            <Switch
              checked={settings.pricesIncludeVat}
              onCheckedChange={(v) => set({ pricesIncludeVat: v })}
            />
          </div>
          <div className="sm:col-span-2 rounded-lg bg-slate-50 p-3 text-sm">
            <p className="text-xs uppercase text-slate-500">On a bill of {money(11800)}</p>
            <p className="mt-1">
              Taxable {money(example.taxable)} · VAT at {settings.vatRate}%{' '}
              {money(example.vat)} · <strong>customer pays {money(example.total)}</strong>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {settings.pricesIncludeVat
                ? 'The customer pays the same as today; the tax is shown separately.'
                : 'The customer pays more than today, because the tax is added on.'}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">The serial number</CardTitle>
          <CardDescription>
            One unbroken run for the whole company. Numbers are taken by the server as each invoice
            is saved, so two reps saving at the same moment cannot land on the same number.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label>Format</Label>
            <Input
              value={settings.invoiceNumberTemplate}
              onChange={(e) => set({ invoiceNumberTemplate: e.target.value })}
            />
            <p className="mt-1 text-xs text-slate-500">
              {'{SEQ}'} is required. From the issue date: {'{YYYY}'} = 2026, {'{YY}'} = 26,{' '}
              {'{MM}'} = 12, {'{MON}'} = DEC. Example: {'{YY}{MON}_DAGM_{SEQ}'} gives
              26DEC_DAGM_001417.
            </p>
          </div>
          <div>
            <Label>Digits in the number</Label>
            <Input
              type="number"
              min="1"
              max="12"
              value={settings.invoiceNumberPad}
              onChange={(e) => set({ invoiceNumberPad: Number(e.target.value) })}
            />
          </div>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3 sm:col-span-2">
            <div>
              <Label>Start again at 1 each year</Label>
              <p className="mt-1 text-xs text-slate-500">
                Off, the run continues for ever. Changing this mid-year starts a separate run, so
                set it once and leave it.
              </p>
            </div>
            <Switch
              checked={settings.restartSeriesYearly}
              onCheckedChange={(v) => set({ restartSeriesYearly: v })}
            />
          </div>
          <div className="sm:col-span-2 rounded-lg bg-slate-50 p-3 text-sm">
            <p className="text-xs uppercase text-slate-500">Next invoices will read</p>
            <p className="mt-1 font-mono">
              {previewInvoiceNumber(settings, nextSeq)} ·{' '}
              {previewInvoiceNumber(settings, nextSeq + 1)} ·{' '}
              {previewInvoiceNumber(settings, nextSeq + 2)}
            </p>
            {series.length > 0 ? (
              <p className="mt-2 text-xs text-slate-600">
                Issued so far:{' '}
                {series.map((s) => `${s.seriesKey} → ${s.lastNumber}`).join(' · ')}
              </p>
            ) : (
              <p className="mt-2 text-xs text-slate-500">No tax invoice has been issued yet.</p>
            )}
          </div>
          <div className="sm:col-span-2 rounded-lg border p-3">
            <Label>Continue an existing series</Label>
            <p className="mt-1 text-xs text-slate-500">
              If you already issue tax invoices from another system, enter the number the next one
              here should carry (e.g. 1418 after 26DEC_DAGM_001417). The run can only move forward,
              so a number already issued can never be handed out again.
            </p>
            <div className="mt-2 flex gap-2">
              <Input
                type="number"
                min={nextSeq}
                placeholder={String(nextSeq)}
                value={nextNumberInput}
                onChange={(e) => setNextNumberInput(e.target.value)}
                className="max-w-[160px]"
              />
              <Button
                type="button"
                variant="outline"
                disabled={settingNext || !nextNumberInput}
                onClick={async () => {
                  const n = Number(nextNumberInput);
                  if (!Number.isInteger(n) || n < 1) {
                    toast({ title: 'Enter a whole number', variant: 'destructive' });
                    return;
                  }
                  setSettingNext(true);
                  try {
                    await setNextInvoiceNumber(n);
                    setSeries(await loadSeriesPosition().catch(() => []));
                    setNextNumberInput('');
                    toast({
                      title: 'Series updated',
                      description: `The next tax invoice will be ${previewInvoiceNumber(settings, n)}.`,
                    });
                  } catch (e) {
                    toast({
                      title: 'Could not change the number',
                      description: (e as { message?: string })?.message || 'Please try again.',
                      variant: 'destructive',
                    });
                  } finally {
                    setSettingNext(false);
                  }
                }}
              >
                {settingNext ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Set next number'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Button onClick={() => void save()} disabled={saving}>
        {saving ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <Save className="mr-2 h-4 w-4" />
        )}
        Save VAT details
      </Button>
    </div>
  );
};

export default VatSettingsScreen;
