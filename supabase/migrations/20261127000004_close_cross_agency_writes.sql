-- Closes a pre-existing hole, found while testing area managers.
--
-- Ten write policies across eight tables let a row through on
-- `created_by = auth.uid()` alone. Because that branch stands by itself, any
-- signed-in user could create or change a customer, order, invoice, purchase
-- order or delivery in ANY agency simply by stamping their own id on the row.
-- That was true for agents and agency managers long before area managers
-- existed; it is not introduced by the new role, but the new role's whole
-- promise is an agency boundary, so it has to hold.
--
-- Two fixes, both deliberately conservative:
--   1. The customers write policies drop the bare created_by branch. Reading
--      is left exactly as it was, so nobody loses sight of a customer they
--      created before moving agency (836 rows are in that position).
--   2. Everything else gains a RESTRICTIVE rule, which Postgres ANDs with
--      whatever else permits the write: however you got permission, the row
--      must belong to an agency you work in. Scoped to INSERT/UPDATE/DELETE
--      so that no read access changes anywhere.

DROP POLICY IF EXISTS "Users can insert customers for their agency" ON public.customers;
CREATE POLICY "Users can insert customers for their agency"
  ON public.customers FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL AND (
      agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
      OR public.is_area_manager_for(agency_id)
      OR (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid()) = 'superuser'::public.user_role
    )
  );

DROP POLICY IF EXISTS "Users can update customers from their agency" ON public.customers;
CREATE POLICY "Users can update customers from their agency"
  ON public.customers FOR UPDATE TO authenticated
  USING (
    auth.uid() IS NOT NULL AND (
      agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
      OR public.is_area_manager_for(agency_id)
      OR (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid()) = 'superuser'::public.user_role
    )
  )
  WITH CHECK (
    auth.uid() IS NOT NULL AND (
      agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
      OR public.is_area_manager_for(agency_id)
      OR (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid()) = 'superuser'::public.user_role
    )
  );

DROP POLICY IF EXISTS "Users can delete customers from their agency" ON public.customers;
CREATE POLICY "Users can delete customers from their agency"
  ON public.customers FOR DELETE TO authenticated
  USING (
    auth.uid() IS NOT NULL AND (
      agency_id = (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid())
      OR public.is_area_manager_for(agency_id)
      OR (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid()) = 'superuser'::public.user_role
    )
  );

CREATE OR REPLACE FUNCTION public.can_write_agency(target_agency uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    public.get_user_role(auth.uid()) = 'superuser'::public.user_role
    OR (target_agency IS NOT NULL AND target_agency =
          (SELECT p.agency_id FROM public.profiles p WHERE p.id = auth.uid()))
    OR public.is_area_manager_for(target_agency);
$$;
GRANT EXECUTE ON FUNCTION public.can_write_agency(uuid) TO authenticated;

DO $$
DECLARE t text; c text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_orders','invoices','purchase_orders','deliveries'] LOOP
    FOREACH c IN ARRAY ARRAY['INSERT','UPDATE','DELETE'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS "writes stay inside your agencies %s" ON public.%I', c, t);
      IF c = 'INSERT' THEN
        EXECUTE format($f$CREATE POLICY "writes stay inside your agencies %s" ON public.%I
                          AS RESTRICTIVE FOR INSERT TO authenticated
                          WITH CHECK (public.can_write_agency(agency_id))$f$, c, t);
      ELSIF c = 'UPDATE' THEN
        EXECUTE format($f$CREATE POLICY "writes stay inside your agencies %s" ON public.%I
                          AS RESTRICTIVE FOR UPDATE TO authenticated
                          USING (public.can_write_agency(agency_id))
                          WITH CHECK (public.can_write_agency(agency_id))$f$, c, t);
      ELSE
        EXECUTE format($f$CREATE POLICY "writes stay inside your agencies %s" ON public.%I
                          AS RESTRICTIVE FOR DELETE TO authenticated
                          USING (public.can_write_agency(agency_id))$f$, c, t);
      END IF;
    END LOOP;
  END LOOP;
END $$;

DO $$
DECLARE
  spec text[][] := ARRAY[
    ['invoice_items',        'invoice_id',        'invoices'],
    ['sales_order_items',    'sales_order_id',    'sales_orders'],
    ['purchase_order_items', 'purchase_order_id', 'purchase_orders'],
    ['delivery_items',       'delivery_id',       'deliveries']
  ];
  i int; c text; cond text;
BEGIN
  FOR i IN 1 .. array_length(spec,1) LOOP
    cond := format('EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I AND public.can_write_agency(p.agency_id))',
                   spec[i][3], spec[i][2]);
    FOREACH c IN ARRAY ARRAY['INSERT','UPDATE','DELETE'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS "writes stay inside your agencies %s" ON public.%I', c, spec[i][1]);
      IF c = 'INSERT' THEN
        EXECUTE format('CREATE POLICY "writes stay inside your agencies %s" ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (%s)', c, spec[i][1], cond);
      ELSIF c = 'UPDATE' THEN
        EXECUTE format('CREATE POLICY "writes stay inside your agencies %s" ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', c, spec[i][1], cond, cond);
      ELSE
        EXECUTE format('CREATE POLICY "writes stay inside your agencies %s" ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING (%s)', c, spec[i][1], cond);
      END IF;
    END LOOP;
  END LOOP;
END $$;
