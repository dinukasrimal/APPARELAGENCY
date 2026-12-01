CREATE TABLE IF NOT EXISTS public.area_manager_agencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  UNIQUE (user_id, agency_id)
);

CREATE INDEX IF NOT EXISTS idx_area_manager_agencies_user ON public.area_manager_agencies (user_id);

ALTER TABLE public.area_manager_agencies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "superuser manages area allocations" ON public.area_manager_agencies;
CREATE POLICY "superuser manages area allocations"
  ON public.area_manager_agencies FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role)
  WITH CHECK (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

DROP POLICY IF EXISTS "area manager reads own allocations" ON public.area_manager_agencies;
CREATE POLICY "area manager reads own allocations"
  ON public.area_manager_agencies FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- The one question every policy needs to ask. SECURITY DEFINER so it can read
-- the allocation table without the caller needing rights on it, and STABLE so
-- the planner calls it once per statement rather than once per row.
CREATE OR REPLACE FUNCTION public.is_area_manager_for(target_agency uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT target_agency IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.area_manager_agencies a
       WHERE a.user_id = auth.uid() AND a.agency_id = target_agency
     );
$$;

CREATE OR REPLACE FUNCTION public.user_agency_ids()
RETURNS TABLE (agency_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.agency_id FROM public.profiles p
   WHERE p.id = auth.uid() AND p.agency_id IS NOT NULL
  UNION
  SELECT a.agency_id FROM public.area_manager_agencies a
   WHERE a.user_id = auth.uid();
$$;

GRANT EXECUTE ON FUNCTION public.is_area_manager_for(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.user_agency_ids() TO authenticated;
