-- Which sales rep a customer belongs to.
--
-- created_by records who typed the customer in. When an area or sales
-- manager adds a customer for one of their agencies, that is the manager,
-- not the rep who will sell to the shop -- and an agent's customer list is
-- built from their own customers, so the shop never reached the rep.
-- assigned_to is the rep; created_by stays as the honest record of who
-- entered it (activity logs and payroll activity counts read created_by, and
-- must not credit a rep with work a manager did).
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Existing customers: a rep who added their own customer owns it.
UPDATE public.customers c
   SET assigned_to = c.created_by
  FROM public.profiles p
 WHERE p.id = c.created_by
   AND p.role IN ('agent', 'agency')
   AND c.assigned_to IS NULL;

CREATE INDEX IF NOT EXISTS idx_customers_assigned_to ON public.customers (assigned_to);

-- An agent sees the customers assigned to them as well as those they added.
DROP POLICY IF EXISTS "Users can view customers from their agency" ON public.customers;
CREATE POLICY "Users can view customers from their agency" ON public.customers
  FOR SELECT USING (
    auth.uid() IS NOT NULL AND (
      created_by = auth.uid()
      OR assigned_to = auth.uid()
      OR agency_id = (SELECT profiles.agency_id FROM public.profiles WHERE profiles.id = auth.uid())
      OR (SELECT profiles.role FROM public.profiles WHERE profiles.id = auth.uid()) = 'superuser'::public.user_role
    )
  );
