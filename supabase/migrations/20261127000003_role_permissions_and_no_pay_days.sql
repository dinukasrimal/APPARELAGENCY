-- What each kind of user is allowed to do.
--
-- Until now "can they?" was answered by scattered role checks in the UI. This
-- puts the answer in one table head office can edit, so a decision like "only
-- head office deletes an invoice" is a setting rather than a code change.
CREATE TABLE IF NOT EXISTS public.role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role public.user_role NOT NULL,
  permission text NOT NULL,
  allowed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  UNIQUE (role, permission)
);

ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anyone signed in reads permissions" ON public.role_permissions;
CREATE POLICY "anyone signed in reads permissions"
  ON public.role_permissions FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "superuser edits permissions" ON public.role_permissions;
CREATE POLICY "superuser edits permissions"
  ON public.role_permissions FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role)
  WITH CHECK (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

-- Head office is never locked out of anything, so it is not stored per-row.
CREATE OR REPLACE FUNCTION public.has_permission(perm text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN public.get_user_role(auth.uid()) = 'superuser'::public.user_role THEN true
    ELSE COALESCE((
      SELECT rp.allowed FROM public.role_permissions rp
      WHERE rp.permission = perm
        AND rp.role = public.get_user_role(auth.uid())
    ), false)
  END;
$$;
GRANT EXECUTE ON FUNCTION public.has_permission(text) TO authenticated;

-- Starting point: the operational work is open to everyone who does it, and
-- anything destructive stays with head office until it is granted.
INSERT INTO public.role_permissions (role, permission, allowed) VALUES
  ('agency','customers.create',true),   ('agent','customers.create',true),   ('area_manager','customers.create',true),
  ('agency','customers.edit',true),     ('agent','customers.edit',true),     ('area_manager','customers.edit',true),
  ('agency','sales_orders.create',true),('agent','sales_orders.create',true),('area_manager','sales_orders.create',true),
  ('agency','invoices.create',true),    ('agent','invoices.create',true),    ('area_manager','invoices.create',true),
  ('agency','collections.create',true), ('agent','collections.create',true), ('area_manager','collections.create',true),
  ('agency','returns.create',true),     ('agent','returns.create',true),     ('area_manager','returns.create',true),
  ('agency','invoices.cancel',true),    ('agent','invoices.cancel',true),    ('area_manager','invoices.cancel',true),
  ('agency','sales_orders.cancel',true),('agent','sales_orders.cancel',true),('area_manager','sales_orders.cancel',true),
  ('agency','stock.adjust',true),       ('agent','stock.adjust',false),      ('area_manager','stock.adjust',true),
  ('agency','activity_log.delete_entry',false),('agent','activity_log.delete_entry',false),('area_manager','activity_log.delete_entry',false),
  ('agency','no_pay_day.mark',false),   ('agent','no_pay_day.mark',false),   ('area_manager','no_pay_day.mark',true),
  ('agency','customers.delete',false),  ('agent','customers.delete',false),  ('area_manager','customers.delete',false)
ON CONFLICT (role, permission) DO NOTHING;

-- A day decided in a meeting to be a no-pay day.
--
-- Not derived from the activity log: the log is the evidence, the decision is
-- a person's. It is recorded against the agent and the date, with who decided.
CREATE TABLE IF NOT EXISTS public.no_pay_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agency_id uuid REFERENCES public.agencies(id) ON DELETE SET NULL,
  date date NOT NULL,
  reason text,
  marked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, date)
);

CREATE INDEX IF NOT EXISTS idx_no_pay_days_date ON public.no_pay_days (date DESC);

ALTER TABLE public.no_pay_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "superuser manages no pay days" ON public.no_pay_days;
CREATE POLICY "superuser manages no pay days"
  ON public.no_pay_days FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role)
  WITH CHECK (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

-- An area manager may mark a day for someone in an agency they look after,
-- and only if the permission is switched on for their role.
DROP POLICY IF EXISTS "area manager marks no pay days" ON public.no_pay_days;
CREATE POLICY "area manager marks no pay days"
  ON public.no_pay_days FOR ALL TO authenticated
  USING (public.is_area_manager_for(agency_id) AND public.has_permission('no_pay_day.mark'))
  WITH CHECK (public.is_area_manager_for(agency_id) AND public.has_permission('no_pay_day.mark'));

-- A person can see their own, so it is never a surprise.
DROP POLICY IF EXISTS "own no pay days visible" ON public.no_pay_days;
CREATE POLICY "own no pay days visible"
  ON public.no_pay_days FOR SELECT TO authenticated
  USING (user_id = auth.uid());
