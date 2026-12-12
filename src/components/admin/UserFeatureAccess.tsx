import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from '@/types/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Settings2, UserCog } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

interface UserFeatureAccessProps {
  user: User;
}

interface Row {
  userId: string;
  name: string;
  email: string | null;
  role: string;
  agencyName: string;
  odometer: boolean;
  fuel: boolean;
}

const ROLE_LABELS: Record<string, string> = {
  agent: 'Agent',
  agency: 'Agency Manager',
  area_manager: 'Area Manager',
  superuser: 'Head Office',
};

/**
 * Who gets odometer capture and the fuel/expenses module.
 *
 * These used to be switched on for a whole agency, which handed them to
 * everyone sharing that agency's inventory. Only some of those people run a
 * vehicle, so each person is listed here on their own.
 *
 * Head office is shown but has no switches: a superuser already bypasses both
 * checks, so a switch there would be a lie.
 */
const UserFeatureAccess = ({ user }: UserFeatureAccessProps) => {
  const [rows, setRows] = useState<Row[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const { toast } = useToast();

  const load = useCallback(async () => {
    try {
      setLoading(true);

      const [{ data: profiles, error: profilesError }, { data: access, error: accessError }] =
        await Promise.all([
          supabase
            .from('profiles')
            .select('id, name, email, role, agency_id, agencies(name)')
            .filter('removed_at', 'is', null)
            .order('name'),
          supabase
            .from('user_feature_access')
            .select('user_id, enable_time_tracking_odometer, enable_fuel_expenses'),
        ]);

      if (profilesError) throw profilesError;
      if (accessError) throw accessError;

      const granted = new Map(
        (access || []).map(row => [row.user_id, row]),
      );

      setRows((profiles || []).map(profile => {
        const row = granted.get(profile.id);
        return {
          userId: profile.id,
          name: profile.name ?? '(no name)',
          email: profile.email ?? null,
          role: String(profile.role),
          agencyName: (profile.agencies as { name?: string } | null)?.name?.trim() || 'No agency',
          odometer: row?.enable_time_tracking_odometer ?? false,
          fuel: row?.enable_fuel_expenses ?? false,
        };
      }));
    } catch (error) {
      console.error('Could not load user feature access:', error);
      toast({
        title: 'Error',
        description: 'Failed to load user feature access settings.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);

  const update = async (row: Row, next: { odometer?: boolean; fuel?: boolean }) => {
    setSaving(row.userId);
    try {
      const { error } = await supabase
        .from('user_feature_access')
        .upsert(
          {
            user_id: row.userId,
            enable_time_tracking_odometer: next.odometer ?? row.odometer,
            enable_fuel_expenses: next.fuel ?? row.fuel,
            updated_at: new Date().toISOString(),
            updated_by: user.id,
          },
          { onConflict: 'user_id' },
        );
      if (error) throw error;

      setRows(previous => previous.map(candidate =>
        candidate.userId === row.userId ? { ...candidate, ...next } : candidate));
    } catch (error) {
      console.error('Could not update user feature access:', error);
      toast({
        title: 'Error',
        description: 'Failed to update access for this user.',
        variant: 'destructive',
      });
    } finally {
      setSaving(null);
    }
  };

  // Grouped by agency, because that is how head office thinks about people.
  const grouped = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const matching = needle
      ? rows.filter(row =>
          row.name.toLowerCase().includes(needle) ||
          (row.email ?? '').toLowerCase().includes(needle) ||
          row.agencyName.toLowerCase().includes(needle))
      : rows;

    const byAgency = new Map<string, Row[]>();
    matching.forEach(row => {
      const list = byAgency.get(row.agencyName) ?? [];
      list.push(row);
      byAgency.set(row.agencyName, list);
    });
    return [...byAgency.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [rows, search]);

  const grantedCount = rows.filter(row => row.odometer || row.fuel).length;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
        <span className="ml-3 text-gray-600">Loading settings...</span>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      <Card className="bg-white/90 border border-white/20 shadow-lg rounded-2xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-3 text-xl font-bold text-slate-800">
            <div className="bg-blue-100 rounded-full w-12 h-12 flex items-center justify-center">
              <Settings2 className="h-6 w-6 text-blue-600" />
            </div>
            User Feature Access
          </CardTitle>
          <p className="text-sm text-slate-600">
            Turn on odometer capture and the fuel &amp; expenses module for the people who need them.
            Several people can share one agency, so these are set per person, not per agency.
          </p>
          <p className="text-xs text-slate-500">
            {grantedCount} of {rows.length} users have at least one of the two.
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          <Input
            placeholder="Search by name, email or agency…"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="max-w-sm"
          />

          {grouped.length === 0 ? (
            <div className="text-slate-600 text-center py-8">No users match that search.</div>
          ) : (
            grouped.map(([agencyName, members]) => (
              <div key={agencyName} className="space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {agencyName}
                </p>

                {members.map(row => {
                  const isHeadOffice = row.role === 'superuser';
                  return (
                    <div
                      key={row.userId}
                      className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 p-4 rounded-2xl border border-slate-200 bg-white/80"
                    >
                      <div className="flex items-center gap-3">
                        <div className="bg-slate-100 rounded-full w-10 h-10 flex items-center justify-center">
                          <UserCog className="h-5 w-5 text-slate-600" />
                        </div>
                        <div>
                          <p className="font-semibold text-slate-800">{row.name}</p>
                          <p className="text-xs text-slate-500">{row.email ?? 'No email'}</p>
                          <div className="flex flex-wrap gap-2 mt-1">
                            <Badge variant="outline">{ROLE_LABELS[row.role] ?? row.role}</Badge>
                            {row.odometer && <Badge variant="secondary">Odometer</Badge>}
                            {row.fuel && <Badge variant="secondary">Fuel &amp; Expenses</Badge>}
                          </div>
                        </div>
                      </div>

                      {isHeadOffice ? (
                        <p className="text-xs text-slate-500 lg:text-right max-w-xs">
                          Head office always has both. There is nothing to switch.
                        </p>
                      ) : (
                        <div className="flex flex-col sm:flex-row gap-4">
                          <label className="flex items-center gap-3 text-sm text-slate-700">
                            <Switch
                              checked={row.odometer}
                              disabled={saving === row.userId}
                              onCheckedChange={checked => void update(row, { odometer: checked })}
                            />
                            Odometer on Clock In
                          </label>
                          <label className="flex items-center gap-3 text-sm text-slate-700">
                            <Switch
                              checked={row.fuel}
                              disabled={saving === row.userId}
                              onCheckedChange={checked => void update(row, { fuel: checked })}
                            />
                            Fuel &amp; Expenses Module
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default UserFeatureAccess;
