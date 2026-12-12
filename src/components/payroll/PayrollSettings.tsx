import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { ShieldAlert, Plus, Trash2, Save, Loader2, Percent, Landmark } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAccess } from '@/hooks/useAccess';
import {
  CommissionTier,
  PayrollSettings as Settings,
  PayrollUserSettings,
  LastActive,
  loadLastActive,
  loadPayrollSettings,
  loadTiers,
  loadUserSettings,
} from '@/services/payroll.service';
import { PAYEE_NAME_WIDTH } from '@/services/bank-slip.service';

interface Props {
  user: User;
}

interface Person {
  id: string;
  name: string;
  role: string;
  agencyName: string | null;
}

const ROLE_LABELS: Record<string, string> = {
  superuser: 'Head office',
  agency: 'Agency manager',
  agent: 'Agent',
  area_manager: 'Area manager',
  sales_manager: 'Sales manager',
};

/**
 * How long ago, in words. The point of showing this is to make a long gap
 * obvious at a glance, so the wording leans on the gap rather than the date.
 */
const describeLastActive = (entry?: LastActive) => {
  if (!entry) {
    return { text: 'Never active', days: null as number | null, tone: 'stale' as const };
  }

  const then = new Date(`${entry.lastActive}T00:00:00`);
  const days = Math.max(
    0,
    Math.round((Date.now() - then.getTime()) / (1000 * 60 * 60 * 24)),
  );

  const when =
    days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;

  return {
    text: `Last active ${when} — ${then.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })} (${entry.lastSource})`,
    days,
    // A month of silence is the point at which someone is worth a second look.
    tone: days > 30 ? ('stale' as const) : ('fresh' as const),
  };
};

/** Bank code fields are digits only; anything else is simply not typed. */
const digitsOnly = (value: string, max: number): string | null => {
  const kept = value.replace(/\D/g, '').slice(0, max);
  return kept === '' ? null : kept;
};

const blankRow = (userId: string): PayrollUserSettings => ({
  userId,
  inPayroll: false,
  basicSalary: 0,
  specialAllowance: 0,
  foodAllowance: 0,
  lodgingAllowance: 0,
  mandatoryActivityCount: 0,
  excusedDaysAllowed: null,
  epfApplicable: true,
  etfApplicable: true,
  bankCode: null,
  bankBranchCode: null,
  bankAccountNumber: null,
  bankAccountName: null,
});

const PayrollSettings = ({ user }: Props) => {
  const { toast } = useToast();
  const access = useAccess(user);
  const canManage = access.can('payroll.manage');

  const [settings, setSettings] = useState<Settings | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [rows, setRows] = useState<Map<string, PayrollUserSettings>>(new Map());
  const [tiers, setTiers] = useState<CommissionTier[]>([]);
  const [lastActive, setLastActive] = useState<Map<string, LastActive>>(new Map());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, us, t, la, p] = await Promise.all([
        loadPayrollSettings(),
        loadUserSettings(),
        loadTiers(),
        loadLastActive(),
        supabase.from('profiles').select('id, name, role, agencies(name)').filter('removed_at', 'is', null).order('name'),
      ]);

      if (p.error) throw p.error;

      setSettings(s);
      setTiers(t);
      setLastActive(la);
      setRows(new Map(us.map((r) => [r.userId, r])));
      setPeople(
        ((p.data ?? []) as Record<string, unknown>[]).map((r) => {
          const agency = r.agencies as { name?: string } | null;
          return {
            id: String(r.id),
            name: String(r.name ?? '(unnamed)'),
            role: String(r.role ?? ''),
            agencyName: agency?.name ?? null,
          };
        }),
      );
    } catch (error) {
      console.error('Error loading payroll settings:', error);
      toast({
        title: 'Could not load payroll settings',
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

  const saveSettings = async () => {
    if (!settings) return;
    setSaving('company');
    try {
      const { error } = await supabase
        .from('payroll_settings')
        .update({
          required_working_days: settings.requiredWorkingDays,
          excused_days_allowed: settings.excusedDaysAllowed,
          epf_employee_rate: settings.epfEmployeeRate,
          epf_employer_rate: settings.epfEmployerRate,
          etf_employer_rate: settings.etfEmployerRate,
          slip_payer_bank_code: settings.slipPayerBankCode,
          slip_payer_branch_code: settings.slipPayerBranchCode,
          slip_payer_account_number: settings.slipPayerAccountNumber,
          slip_payer_name: settings.slipPayerName,
          slip_payer_town: settings.slipPayerTown,
          slip_transaction_code: settings.slipTransactionCode,
          slip_currency: settings.slipCurrency,
          updated_at: new Date().toISOString(),
          updated_by: user.id,
        })
        .eq('id', true);
      if (error) throw error;
      toast({ title: 'Saved', description: 'Attendance criteria and statutory rates updated.' });
    } catch (error) {
      toast({
        title: 'Could not save',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(null);
    }
  };

  const rowFor = useCallback(
    (id: string) => rows.get(id) ?? blankRow(id),
    [rows],
  );

  const setRow = (id: string, patch: Partial<PayrollUserSettings>) => {
    setRows((prev) => {
      const next = new Map(prev);
      next.set(id, { ...(prev.get(id) ?? blankRow(id)), ...patch });
      return next;
    });
  };

  const savePerson = async (row: PayrollUserSettings) => {
    setSaving(row.userId);
    try {
      const { error } = await supabase.from('payroll_user_settings').upsert(
        [
          {
            user_id: row.userId,
            in_payroll: row.inPayroll,
            basic_salary: row.basicSalary,
            special_allowance: row.specialAllowance,
            food_allowance: row.foodAllowance,
            lodging_allowance: row.lodgingAllowance,
            mandatory_activity_count: row.mandatoryActivityCount,
            excused_days_allowed: row.excusedDaysAllowed,
            epf_applicable: row.epfApplicable,
            etf_applicable: row.etfApplicable,
            bank_code: row.bankCode,
            bank_branch_code: row.bankBranchCode,
            bank_account_number: row.bankAccountNumber,
            bank_account_name: row.bankAccountName,
            updated_at: new Date().toISOString(),
            updated_by: user.id,
          },
        ],
        { onConflict: 'user_id' },
      );
      if (error) throw error;
      toast({ title: 'Saved' });
    } catch (error) {
      toast({
        title: 'Could not save',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(null);
    }
  };

  const addTier = async (userId: string | null) => {
    try {
      const { error } = await supabase
        .from('payroll_commission_tiers')
        .insert([{ user_id: userId, min_percent: 0, rate_percent: 0, updated_by: user.id }]);
      if (error) throw error;
      setTiers(await loadTiers());
    } catch (error) {
      toast({
        title: 'Could not add a band',
        description:
          error instanceof Error ? error.message : 'A band at that percentage may already exist.',
        variant: 'destructive',
      });
    }
  };

  const saveTier = async (tier: CommissionTier) => {
    try {
      const { error } = await supabase
        .from('payroll_commission_tiers')
        .update({
          min_percent: tier.minPercent,
          rate_percent: tier.ratePercent,
          updated_by: user.id,
        })
        .eq('id', tier.id);
      if (error) throw error;
      setTiers(await loadTiers());
      toast({ title: 'Band saved' });
    } catch (error) {
      toast({
        title: 'Could not save the band',
        description:
          error instanceof Error ? error.message : 'Two bands cannot start at the same percentage.',
        variant: 'destructive',
      });
    }
  };

  const removeTier = async (id: string) => {
    try {
      const { error } = await supabase.from('payroll_commission_tiers').delete().eq('id', id);
      if (error) throw error;
      setTiers(await loadTiers());
    } catch (error) {
      toast({
        title: 'Could not remove the band',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    }
  };

  const visiblePeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return people;
    return people.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.agencyName ?? '').toLowerCase().includes(q) ||
        (ROLE_LABELS[p.role] ?? p.role).toLowerCase().includes(q),
    );
  }, [people, search]);

  const companyTiers = tiers
    .filter((t) => t.userId === null)
    .sort((a, b) => a.minPercent - b.minPercent);

  if (!canManage) {
    return (
      <div className="p-6">
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-600" />
              Not available to you
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-slate-600">
            <p>
              Payroll settings decide what people are paid, so they are limited to holders of the{' '}
              <strong>Manage payroll</strong> permission. Head office can grant it under Settings →
              Role Permissions.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loading || !settings) {
    return (
      <div className="flex items-center gap-2 p-6 text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading payroll settings...
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">Payroll Settings</h1>
        <p className="text-sm text-slate-600">
          The criteria attendance is judged by, what each person is paid, and the commission bands.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Attendance criteria</CardTitle>
          <CardDescription>
            A day counts as worked when the person was at work and logged at least their mandatory
            number of activities. Days that fall short are covered first by a named decision, then by
            the allowance below. Anything left over reduces pay for that day, pro-rata across basic
            and every allowance.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <Label>Required working days</Label>
            <Input
              type="number"
              min="1"
              step="0.5"
              value={settings.requiredWorkingDays}
              onChange={(e) =>
                setSettings({ ...settings, requiredWorkingDays: Number(e.target.value) })
              }
            />
            <p className="mt-1 text-xs text-slate-500">
              A full month, and the divisor for a day's pay.
            </p>
          </div>
          <div>
            <Label>Excused days allowed</Label>
            <Input
              type="number"
              min="0"
              value={settings.excusedDaysAllowed}
              onChange={(e) =>
                setSettings({ ...settings, excusedDaysAllowed: Number(e.target.value) })
              }
            />
            <p className="mt-1 text-xs text-slate-500">
              Short days that cost nothing. Can be overridden per person below.
            </p>
          </div>
          <div>
            <Label>EPF employee %</Label>
            <Input
              type="number"
              min="0"
              step="0.1"
              value={settings.epfEmployeeRate}
              onChange={(e) => setSettings({ ...settings, epfEmployeeRate: Number(e.target.value) })}
            />
            <p className="mt-1 text-xs text-slate-500">Deducted from pay.</p>
          </div>
          <div>
            <Label>EPF employer %</Label>
            <Input
              type="number"
              min="0"
              step="0.1"
              value={settings.epfEmployerRate}
              onChange={(e) => setSettings({ ...settings, epfEmployerRate: Number(e.target.value) })}
            />
            <p className="mt-1 text-xs text-slate-500">Company cost, not a deduction.</p>
          </div>
          <div>
            <Label>ETF employer %</Label>
            <Input
              type="number"
              min="0"
              step="0.1"
              value={settings.etfEmployerRate}
              onChange={(e) => setSettings({ ...settings, etfEmployerRate: Number(e.target.value) })}
            />
            <p className="mt-1 text-xs text-slate-500">Company cost, not a deduction.</p>
          </div>
          <div className="sm:col-span-2 lg:col-span-5">
            <p className="mb-2 text-xs text-slate-500">
              EPF and ETF are calculated on basic salary alone, and on the basic actually payable
              after any attendance reduction.
            </p>
            <Button onClick={() => void saveSettings()} disabled={saving === 'company'}>
              {saving === 'company' ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Save criteria
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Landmark className="h-4 w-4" /> Bank slip — the company account
          </CardTitle>
          <CardDescription>
            The account salaries are debited from, and the fixed columns the bank&rsquo;s file
            carries on every line. These values were read from the slip you supplied; check them
            against your bank statement before the first upload, because a wrong account number
            here debits the wrong account.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label>Bank code</Label>
            <Input
              inputMode="numeric"
              maxLength={4}
              value={settings.slipPayerBankCode ?? ''}
              onChange={(e) =>
                setSettings({ ...settings, slipPayerBankCode: digitsOnly(e.target.value, 4) })
              }
            />
          </div>
          <div>
            <Label>Branch code</Label>
            <Input
              inputMode="numeric"
              maxLength={3}
              value={settings.slipPayerBranchCode ?? ''}
              onChange={(e) =>
                setSettings({ ...settings, slipPayerBranchCode: digitsOnly(e.target.value, 3) })
              }
            />
          </div>
          <div>
            <Label>Account number</Label>
            <Input
              inputMode="numeric"
              maxLength={12}
              value={settings.slipPayerAccountNumber ?? ''}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  slipPayerAccountNumber: digitsOnly(e.target.value, 12),
                })
              }
            />
          </div>
          <div>
            <Label>Account name</Label>
            <Input
              maxLength={20}
              value={settings.slipPayerName ?? ''}
              onChange={(e) =>
                setSettings({ ...settings, slipPayerName: e.target.value || null })
              }
            />
            <p className="mt-1 text-xs text-slate-500">20 characters on the slip.</p>
          </div>
          <div>
            <Label>Town</Label>
            <Input
              maxLength={15}
              value={settings.slipPayerTown ?? ''}
              onChange={(e) =>
                setSettings({ ...settings, slipPayerTown: e.target.value || null })
              }
            />
            <p className="mt-1 text-xs text-slate-500">15 characters on the slip.</p>
          </div>
          <div>
            <Label>Transaction code</Label>
            <Input
              maxLength={2}
              value={settings.slipTransactionCode}
              onChange={(e) => setSettings({ ...settings, slipTransactionCode: e.target.value })}
            />
            <p className="mt-1 text-xs text-slate-500">
              Exactly two characters; 23 on the slip you supplied.
            </p>
          </div>
          <div>
            <Label>Currency</Label>
            <Input
              maxLength={3}
              value={settings.slipCurrency}
              onChange={(e) => setSettings({ ...settings, slipCurrency: e.target.value })}
            />
            <p className="mt-1 text-xs text-slate-500">Exactly three characters; SLR.</p>
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <Button onClick={() => void saveSettings()} disabled={saving === 'company'}>
              {saving === 'company' ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Save bank details
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Percent className="h-5 w-5 text-emerald-600" />
            Company commission bands
          </CardTitle>
          <CardDescription>
            From a given percentage of target, earn that rate. The rate is applied to what the person
            actually billed. Someone who reaches none of the bands earns no commission. A person with
            their own bands, set further down, ignores these entirely.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {companyTiers.length === 0 && (
            <p className="text-sm text-amber-700">
              No bands set, so no commission can be worked out for anyone yet.
            </p>
          )}
          {companyTiers.map((tier) => (
            <div key={tier.id} className="flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-xs">From % of target</Label>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  className="w-32"
                  value={tier.minPercent}
                  onChange={(e) =>
                    setTiers((prev) =>
                      prev.map((t) =>
                        t.id === tier.id ? { ...t, minPercent: Number(e.target.value) } : t,
                      ),
                    )
                  }
                />
              </div>
              <div>
                <Label className="text-xs">Rate % of billings</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.1"
                  className="w-32"
                  value={tier.ratePercent}
                  onChange={(e) =>
                    setTiers((prev) =>
                      prev.map((t) =>
                        t.id === tier.id ? { ...t, ratePercent: Number(e.target.value) } : t,
                      ),
                    )
                  }
                />
              </div>
              <Button variant="outline" size="sm" onClick={() => void saveTier(tier)}>
                <Save className="mr-1 h-3 w-3" /> Save
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void removeTier(tier.id)}>
                <Trash2 className="h-4 w-4 text-red-600" />
              </Button>
              <span className="pb-2 text-xs text-slate-500">
                billing 120,000 at this rate pays{' '}
                {(120000 * (tier.ratePercent / 100)).toLocaleString(undefined, {
                  maximumFractionDigits: 0,
                })}
              </span>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={() => void addTier(null)}>
            <Plus className="mr-1 h-3 w-3" /> Add a band
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">People</CardTitle>
          <CardDescription>
            Anyone left off the payroll is kept here and excluded from every run, rather than being
            absent and quietly forgotten.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            placeholder="Search by name, agency or role"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="mb-4 max-w-md"
          />

          <div className="space-y-3">
            {visiblePeople.map((p) => {
              const row = rowFor(p.id);
              const ownTiers = tiers
                .filter((t) => t.userId === p.id)
                .sort((a, b) => a.minPercent - b.minPercent);

              return (
                <div
                  key={p.id}
                  className={`rounded-xl border p-3 ${
                    row.inPayroll ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-medium text-slate-800">{p.name}</p>
                      <p className="text-xs text-slate-500">
                        {ROLE_LABELS[p.role] ?? p.role}
                        {p.agencyName ? ` · ${p.agencyName}` : ''}
                      </p>
                      {(() => {
                        const seen = describeLastActive(lastActive.get(p.id));
                        return (
                          <p
                            className={`text-xs ${
                              seen.tone === 'stale'
                                ? 'font-medium text-amber-700'
                                : 'text-slate-400'
                            }`}
                          >
                            {seen.text}
                          </p>
                        );
                      })()}
                    </div>
                    <div className="flex items-center gap-2">
                      <Label className="text-sm">On our payroll</Label>
                      <Switch
                        checked={row.inPayroll}
                        onCheckedChange={(v) => setRow(p.id, { inPayroll: v })}
                      />
                    </div>
                  </div>

                  {row.inPayroll && (
                    <>
                      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <div>
                          <Label className="text-xs">Basic</Label>
                          <Input
                            type="number"
                            min="0"
                            value={row.basicSalary}
                            onChange={(e) => setRow(p.id, { basicSalary: Number(e.target.value) })}
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Special allowance</Label>
                          <Input
                            type="number"
                            min="0"
                            value={row.specialAllowance}
                            onChange={(e) =>
                              setRow(p.id, { specialAllowance: Number(e.target.value) })
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Food</Label>
                          <Input
                            type="number"
                            min="0"
                            value={row.foodAllowance}
                            onChange={(e) => setRow(p.id, { foodAllowance: Number(e.target.value) })}
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Lodging</Label>
                          <Input
                            type="number"
                            min="0"
                            value={row.lodgingAllowance}
                            onChange={(e) =>
                              setRow(p.id, { lodgingAllowance: Number(e.target.value) })
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Mandatory activities a day</Label>
                          <Input
                            type="number"
                            min="0"
                            value={row.mandatoryActivityCount}
                            onChange={(e) =>
                              setRow(p.id, { mandatoryActivityCount: Number(e.target.value) })
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Excused days</Label>
                          <Input
                            type="number"
                            min="0"
                            placeholder={`company: ${settings.excusedDaysAllowed}`}
                            value={row.excusedDaysAllowed ?? ''}
                            onChange={(e) =>
                              setRow(p.id, {
                                excusedDaysAllowed:
                                  e.target.value === '' ? null : Number(e.target.value),
                              })
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Monthly target</Label>
                          <p className="mt-2 text-xs text-slate-500">
                            Set in the Targets module, against this person. Not a payroll setting.
                          </p>
                        </div>
                        <div className="flex items-end gap-4">
                          <div className="flex items-center gap-2">
                            <Label className="text-xs">EPF</Label>
                            <Switch
                              checked={row.epfApplicable}
                              onCheckedChange={(v) => setRow(p.id, { epfApplicable: v })}
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <Label className="text-xs">ETF</Label>
                            <Switch
                              checked={row.etfApplicable}
                              onCheckedChange={(v) => setRow(p.id, { etfApplicable: v })}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 rounded-lg bg-white/70 p-2">
                        <p className="text-xs uppercase text-slate-500">
                          Bank account — where this salary is paid
                        </p>
                        <div className="mt-2 grid gap-2 md:grid-cols-4">
                          <div>
                            <Label className="text-xs">Bank code</Label>
                            <Input
                              inputMode="numeric"
                              maxLength={4}
                              placeholder="4 digits"
                              value={row.bankCode ?? ''}
                              onChange={(e) =>
                                setRow(p.id, { bankCode: digitsOnly(e.target.value, 4) })
                              }
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Branch code</Label>
                            <Input
                              inputMode="numeric"
                              maxLength={3}
                              placeholder="3 digits"
                              value={row.bankBranchCode ?? ''}
                              onChange={(e) =>
                                setRow(p.id, { bankBranchCode: digitsOnly(e.target.value, 3) })
                              }
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Account number</Label>
                            <Input
                              inputMode="numeric"
                              maxLength={12}
                              placeholder="digits only"
                              value={row.bankAccountNumber ?? ''}
                              onChange={(e) =>
                                setRow(p.id, { bankAccountNumber: digitsOnly(e.target.value, 12) })
                              }
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Name at the bank</Label>
                            <Input
                              placeholder="as the bank holds it"
                              value={row.bankAccountName ?? ''}
                              onChange={(e) =>
                                setRow(p.id, { bankAccountName: e.target.value || null })
                              }
                            />
                            {(row.bankAccountName ?? '').trim().length > PAYEE_NAME_WIDTH && (
                              <p className="mt-1 text-xs text-amber-700">
                                The bank takes {PAYEE_NAME_WIDTH} characters, so this reaches it as
                                &ldquo;{(row.bankAccountName ?? '').trim().slice(0, PAYEE_NAME_WIDTH)}&rdquo;.
                              </p>
                            )}
                          </div>
                        </div>
                        <p className="mt-2 text-xs text-slate-500">
                          Needed before a bank slip can be produced. A slip is withheld entirely if
                          anyone being paid is missing these, rather than paying everyone else and
                          leaving that person out.
                        </p>
                      </div>

                      <div className="mt-3 rounded-lg bg-white/70 p-2">
                        <p className="text-xs uppercase text-slate-500">
                          Own commission bands
                          {ownTiers.length === 0 && ' — none, so the company bands apply'}
                        </p>
                        {ownTiers.map((tier) => (
                          <div key={tier.id} className="mt-2 flex flex-wrap items-end gap-2">
                            <Input
                              type="number"
                              className="w-28"
                              value={tier.minPercent}
                              onChange={(e) =>
                                setTiers((prev) =>
                                  prev.map((t) =>
                                    t.id === tier.id
                                      ? { ...t, minPercent: Number(e.target.value) }
                                      : t,
                                  ),
                                )
                              }
                            />
                            <span className="pb-2 text-xs text-slate-500">% of target →</span>
                            <Input
                              type="number"
                              step="0.1"
                              className="w-28"
                              value={tier.ratePercent}
                              onChange={(e) =>
                                setTiers((prev) =>
                                  prev.map((t) =>
                                    t.id === tier.id
                                      ? { ...t, ratePercent: Number(e.target.value) }
                                      : t,
                                  ),
                                )
                              }
                            />
                            <span className="pb-2 text-xs text-slate-500">% rate</span>
                            <Button variant="outline" size="sm" onClick={() => void saveTier(tier)}>
                              <Save className="h-3 w-3" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void removeTier(tier.id)}
                            >
                              <Trash2 className="h-4 w-4 text-red-600" />
                            </Button>
                          </div>
                        ))}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-2"
                          onClick={() => void addTier(p.id)}
                        >
                          <Plus className="mr-1 h-3 w-3" /> Add a band for {p.name}
                        </Button>
                      </div>
                    </>
                  )}

                  <div className="mt-3 flex items-center gap-2">
                    <Button size="sm" onClick={() => void savePerson(row)} disabled={saving === p.id}>
                      {saving === p.id ? (
                        <Loader2 className="mr-2 h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="mr-2 h-3 w-3" />
                      )}
                      Save
                    </Button>
                    {row.inPayroll && (
                      <Badge variant="outline" className="border-emerald-400 text-emerald-800">
                        Package{' '}
                        {(
                          row.basicSalary +
                          row.specialAllowance +
                          row.foodAllowance +
                          row.lodgingAllowance
                        ).toLocaleString()}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default PayrollSettings;
