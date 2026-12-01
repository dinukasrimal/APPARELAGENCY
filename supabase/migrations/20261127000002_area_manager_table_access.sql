-- Area manager access, added as extra permissive policies rather than by
-- editing the existing ones. Postgres ORs permissive policies together, so
-- every existing role keeps exactly the access it had and the new role is
-- simply added alongside — no regression risk for agencies or head office.

-- Tables that carry agency_id themselves.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'agency_discount_limits','agency_product_exclusions','collections','customers',
    'deliveries','external_inventory_management','external_invoices','external_stock_adjustments',
    'grns','inventory_items','inventory_transactions','invoices','non_productive_visits',
    'odoo_invoices','purchase_orders','quarterly_targets','returns','sales_orders',
    'stock_adjustments','time_tracking'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "area manager works in allocated agencies" ON public.%I', t);
    EXECUTE format($f$
      CREATE POLICY "area manager works in allocated agencies"
        ON public.%I FOR ALL TO authenticated
        USING (public.is_area_manager_for(agency_id))
        WITH CHECK (public.is_area_manager_for(agency_id))
    $f$, t);
  END LOOP;
END $$;

-- Child tables reached through their parent.
DO $$
DECLARE
  spec text[][] := ARRAY[
    ['invoice_items',           'invoice_id',       'invoices'],
    ['sales_order_items',       'sales_order_id',   'sales_orders'],
    ['return_items',            'return_id',        'returns'],
    ['collection_cheques',      'collection_id',    'collections'],
    ['purchase_order_items',    'purchase_order_id','purchase_orders'],
    ['odoo_invoice_items',      'odoo_invoice_id',  'odoo_invoices']
  ];
  i int;
BEGIN
  FOR i IN 1 .. array_length(spec, 1) LOOP
    EXECUTE format('DROP POLICY IF EXISTS "area manager works in allocated agencies" ON public.%I', spec[i][1]);
    EXECUTE format($f$
      CREATE POLICY "area manager works in allocated agencies"
        ON public.%I FOR ALL TO authenticated
        USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I AND public.is_area_manager_for(p.agency_id)))
        WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I AND public.is_area_manager_for(p.agency_id)))
    $f$, spec[i][1], spec[i][3], spec[i][2], spec[i][3], spec[i][2]);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "area manager works in allocated agencies" ON public.customer_assets;
CREATE POLICY "area manager works in allocated agencies"
  ON public.customer_assets FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.customers c WHERE c.id = customer_id AND public.is_area_manager_for(c.agency_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.customers c WHERE c.id = customer_id AND public.is_area_manager_for(c.agency_id)));

DROP POLICY IF EXISTS "area manager works in allocated agencies" ON public.collection_allocations;
CREATE POLICY "area manager works in allocated agencies"
  ON public.collection_allocations FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.collections c WHERE c.id = collection_id AND public.is_area_manager_for(c.agency_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.collections c WHERE c.id = collection_id AND public.is_area_manager_for(c.agency_id)));

DROP POLICY IF EXISTS "area manager works in allocated agencies" ON public.delivery_items;
CREATE POLICY "area manager works in allocated agencies"
  ON public.delivery_items FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.deliveries d WHERE d.id = delivery_id AND public.is_area_manager_for(d.agency_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.deliveries d WHERE d.id = delivery_id AND public.is_area_manager_for(d.agency_id)));

DROP POLICY IF EXISTS "area manager works in allocated agencies" ON public.return_credit_allocations;
CREATE POLICY "area manager works in allocated agencies"
  ON public.return_credit_allocations FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.returns r WHERE r.id = return_id AND public.is_area_manager_for(r.agency_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.returns r WHERE r.id = return_id AND public.is_area_manager_for(r.agency_id)));

DROP POLICY IF EXISTS "area manager sees allocated agencies" ON public.agencies;
CREATE POLICY "area manager sees allocated agencies"
  ON public.agencies FOR SELECT TO authenticated
  USING (public.is_area_manager_for(id));

DROP POLICY IF EXISTS "area manager sees staff of allocated agencies" ON public.profiles;
CREATE POLICY "area manager sees staff of allocated agencies"
  ON public.profiles FOR SELECT TO authenticated
  USING (public.is_area_manager_for(agency_id));
