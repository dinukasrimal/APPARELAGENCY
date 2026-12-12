import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MapPinned } from 'lucide-react';

interface Manager { id: string; name: string; email: string; role: string }
interface Agency { id: string; name: string }

/**
 * Which agencies each area manager or sales manager looks after.
 *
 * Ticking an agency here is what gives them access to its customers, stock,
 * orders and bills — the database reads this same table, so the tick is the
 * permission, not a reflection of one. The database's allocation check is
 * role-blind, so a sales manager is allocated agencies exactly as an area
 * manager is.
 */
const AreaManagerAgencies = () => {
  const { toast } = useToast();
  const [managers, setManagers] = useState<Manager[]>([]);
  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [selectedManagerId, setSelectedManagerId] = useState('');
  const [allocated, setAllocated] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadLists = useCallback(async () => {
    setLoading(true);
    const [managerResult, agencyResult] = await Promise.all([
      supabase
        .from('profiles')
        .select('id, name, email, role')
        .filter('removed_at', 'is', null)
        .filter('inactive_at', 'is', null)
        .in('role', ['area_manager', 'sales_manager'])
        .order('name'),
      supabase.from('agencies').select('id, name').order('name'),
    ]);
    setManagers(managerResult.data || []);
    setAgencies(agencyResult.data || []);
    setLoading(false);
  }, []);

  const loadAllocations = useCallback(async (managerId: string) => {
    if (!managerId) { setAllocated(new Set()); return; }
    const { data } = await supabase
      .from('area_manager_agencies')
      .select('agency_id')
      .eq('user_id', managerId);
    setAllocated(new Set((data || []).map(row => row.agency_id)));
  }, []);

  useEffect(() => { void loadLists(); }, [loadLists]);
  useEffect(() => { void loadAllocations(selectedManagerId); }, [selectedManagerId, loadAllocations]);

  const toggle = async (agency: Agency, next: boolean) => {
    if (!selectedManagerId) return;
    setSaving(agency.id);
    try {
      const { error } = next
        ? await supabase.from('area_manager_agencies').insert({ user_id: selectedManagerId, agency_id: agency.id })
        : await supabase.from('area_manager_agencies').delete()
            .eq('user_id', selectedManagerId).eq('agency_id', agency.id);

      if (error) throw error;

      setAllocated(previous => {
        const updated = new Set(previous);
        if (next) updated.add(agency.id); else updated.delete(agency.id);
        return updated;
      });
      toast({
        title: next ? `${agency.name} allocated` : `${agency.name} removed`,
        description: next
          ? 'They can now work in this agency.'
          : 'They can no longer see this agency.',
      });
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

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <MapPinned className="h-4 w-4" />
          Agencies by manager
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <p className="py-4 text-sm text-muted-foreground">Loading…</p>
        ) : managers.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">
            Nobody to allocate yet. Set someone's role to Area Manager or Sales Manager above, then come
            back to allocate agencies.
          </p>
        ) : (
          <>
            <div>
              <label className="text-sm font-medium">Area or sales manager</label>
              <Select value={selectedManagerId} onValueChange={setSelectedManagerId}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Choose a manager" /></SelectTrigger>
                <SelectContent>
                  {managers.map(manager => (
                    <SelectItem key={manager.id} value={manager.id}>
                      {manager.name} · {manager.role === 'sales_manager' ? 'Sales manager' : 'Area manager'}{' '}
                      · {manager.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedManagerId && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Agencies they look after</p>
                  <Badge variant="secondary">{allocated.size} allocated</Badge>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {agencies.map(agency => (
                    <label
                      key={agency.id}
                      className="flex cursor-pointer items-center gap-3 rounded-md border p-2 text-sm hover:bg-gray-50"
                    >
                      <Checkbox
                        checked={allocated.has(agency.id)}
                        disabled={saving === agency.id}
                        onCheckedChange={(checked) => void toggle(agency, checked === true)}
                      />
                      {agency.name}
                    </label>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  They work inside these agencies using the agencies' own customers and stock — nothing is
                  duplicated, and anything they record belongs to the agency.
                </p>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default AreaManagerAgencies;
