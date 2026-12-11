import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { ShieldCheck } from 'lucide-react';
import { PERMISSION_REGISTRY } from '@/utils/permissions';
import { User } from '@/types/auth';

const ROLES: Array<{ key: 'agent' | 'agency' | 'area_manager' | 'sales_manager'; label: string }> = [
  { key: 'agent', label: 'Agent' },
  { key: 'agency', label: 'Agency Manager' },
  { key: 'area_manager', label: 'Area Manager' },
  { key: 'sales_manager', label: 'Sales Manager' },
];

/**
 * What each kind of user is allowed to do.
 *
 * Head office is deliberately absent from the grid: it can always do
 * everything, so there is no switch that could lock the administrator out of
 * their own system.
 */
const RolePermissions = ({ user }: { user: User }) => {
  const { toast } = useToast();
  const [grid, setGrid] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);

  const cellKey = (role: string, permission: string) => `${role}:${permission}`;

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase.from('role_permissions').select('role, permission, allowed');
    if (error) {
      toast({ title: 'Could not load permissions', description: error.message, variant: 'destructive' });
    }
    const next: Record<string, boolean> = {};
    (data || []).forEach(row => { next[cellKey(row.role, row.permission)] = row.allowed; });
    setGrid(next);
    setLoading(false);
  }, [toast]);

  useEffect(() => { void load(); }, [load]);

  const toggle = async (role: string, permission: string, allowed: boolean) => {
    const key = cellKey(role, permission);
    setSaving(key);
    try {
      const { error } = await supabase
        .from('role_permissions')
        .upsert(
          { role: role as 'agent' | 'agency' | 'area_manager' | 'sales_manager', permission, allowed, updated_at: new Date().toISOString(), updated_by: user.id },
          { onConflict: 'role,permission' },
        );
      if (error) throw error;
      setGrid(previous => ({ ...previous, [key]: allowed }));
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

  if (user.role !== 'superuser') return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="h-4 w-4" />
          What each user type can do
        </CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <p className="py-4 text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                  <th className="p-2">Permission</th>
                  {ROLES.map(role => <th key={role.key} className="p-2 text-center">{role.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {PERMISSION_REGISTRY.map(permission => (
                  <tr key={permission.key} className="border-b last:border-0">
                    <td className="p-2">
                      <p className="font-medium">{permission.label}</p>
                      <p className="text-xs text-muted-foreground">{permission.description}</p>
                    </td>
                    {ROLES.map(role => {
                      const key = cellKey(role.key, permission.key);
                      return (
                        <td key={role.key} className="p-2 text-center">
                          <Switch
                            checked={grid[key] === true}
                            disabled={saving === key}
                            onCheckedChange={(checked) => void toggle(role.key, permission.key, checked)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-xs text-muted-foreground">
              Head office is not listed: a superuser can always do everything, so there is no switch here that
              could lock you out of your own system.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default RolePermissions;
