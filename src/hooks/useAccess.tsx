import { createContext, useContext, useCallback, useEffect, useMemo, useState, ReactNode } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { User, UserRole } from '@/types/auth';

/**
 * Who can do what, and where.
 *
 * Two separate questions used to be answered by `user.role === 'superuser'`
 * scattered through the screens:
 *
 *   1. *Where* may they work? One agency, several, or all of them.
 *   2. *What* may they do? Cancel a bill, delete a log entry, and so on.
 *
 * Area managers broke that shorthand — they work across several agencies but
 * are not head office — so both questions are answered here instead.
 */

export interface AccessState {
  /** Agencies this user may work in. Empty for a superuser, who may work in all. */
  agencyIds: string[];
  /** True for head office only. */
  isSuperuser: boolean;
  isAreaManager: boolean;
  /** Works in more than one agency, so screens must ask which one. */
  worksAcrossAgencies: boolean;
  /** Whether a named permission is granted to this user's role. */
  can: (permission: string) => boolean;
  /** Can this user touch data belonging to this agency? */
  canAccessAgency: (agencyId?: string | null) => boolean;
  loading: boolean;
  refresh: () => Promise<void>;
}

const AccessContext = createContext<AccessState | null>(null);

/**
 * Roles whose agencies come from an allocation rather than from their own
 * profile. A sales manager is allocated agencies exactly as an area manager
 * is -- the database has always honoured it, since the allocation check is
 * role-blind -- so the client must load it for them too.
 */
const ALLOCATED_ROLES = ['area_manager', 'sales_manager'];

const isAllocatedRole = (role?: string | null) => !!role && ALLOCATED_ROLES.includes(role);

const loadAllocations = (user: User | null) =>
  isAllocatedRole(user?.role) && user
    ? supabase.from('area_manager_agencies').select('agency_id').eq('user_id', user.id)
    : Promise.resolve({ data: [] as Array<{ agency_id: string }>, error: null });

const buildAccess = (
  user: User | null,
  allocatedAgencyIds: string[],
  permissions: Record<string, boolean>,
  loading: boolean,
  refresh: () => Promise<void>,
): AccessState => {
  const isSuperuser = user?.role === 'superuser';
  const isAreaManager = user?.role === 'area_manager';
  const worksFromAllocation = isAllocatedRole(user?.role);

  // An allocated role falls back to their own agency when nothing has been
  // allocated yet, so a newly created sales manager is not locked out.
  const agencyIds = worksFromAllocation
    ? (allocatedAgencyIds.length > 0 ? allocatedAgencyIds : user?.agencyId ? [user.agencyId] : [])
    : user?.agencyId ? [user.agencyId] : [];

  return {
    agencyIds,
    isSuperuser,
    isAreaManager,
    worksAcrossAgencies: isSuperuser || worksFromAllocation,
    loading,
    refresh,
    // Head office is never blocked; everyone else is what the table says.
    can: (permission: string) => (isSuperuser ? true : permissions[permission] === true),
    canAccessAgency: (agencyId?: string | null) => {
      if (isSuperuser) return true;
      if (!agencyId) return false;
      return agencyIds.includes(agencyId);
    },
  };
};

export const AccessProvider = ({ user, children }: { user: User | null; children: ReactNode }) => {
  const [allocatedAgencyIds, setAllocatedAgencyIds] = useState<string[]>([]);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!user) {
      setAllocatedAgencyIds([]);
      setPermissions({});
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [allocations, rolePermissions] = await Promise.all([
        loadAllocations(user),
        supabase.from('role_permissions').select('permission, allowed').eq('role', user.role as UserRole),
      ]);

      setAllocatedAgencyIds((allocations.data || []).map(row => row.agency_id));

      const map: Record<string, boolean> = {};
      (rolePermissions.data || []).forEach(row => { map[row.permission] = row.allowed; });
      setPermissions(map);
    } catch (error) {
      console.error('Could not load access rules:', error);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  const value = useMemo(
    () => buildAccess(user, allocatedAgencyIds, permissions, loading, load),
    [user, allocatedAgencyIds, permissions, loading, load],
  );

  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
};

/**
 * Usable with or without the provider: screens reached outside it still get a
 * correct answer, they just pay for their own lookup.
 */
export const useAccess = (user?: User | null): AccessState => {
  const fromContext = useContext(AccessContext);
  const [standalone, setStandalone] = useState<{ agencies: string[]; permissions: Record<string, boolean> }>({
    agencies: [], permissions: {},
  });
  const [loading, setLoading] = useState(!fromContext && !!user);

  const loadStandalone = useCallback(async () => {
    if (fromContext || !user) return;
    const [allocations, rolePermissions] = await Promise.all([
      loadAllocations(user),
      supabase.from('role_permissions').select('permission, allowed').eq('role', user.role as UserRole),
    ]);
    const map: Record<string, boolean> = {};
    (rolePermissions.data || []).forEach(row => { map[row.permission] = row.allowed; });
    setStandalone({ agencies: (allocations.data || []).map(r => r.agency_id), permissions: map });
    setLoading(false);
  }, [fromContext, user]);

  useEffect(() => { void loadStandalone(); }, [loadStandalone]);

  const fallback = useMemo(
    () => buildAccess(user ?? null, standalone.agencies, standalone.permissions, loading, loadStandalone),
    [user, standalone, loading, loadStandalone],
  );

  return fromContext ?? fallback;
};
