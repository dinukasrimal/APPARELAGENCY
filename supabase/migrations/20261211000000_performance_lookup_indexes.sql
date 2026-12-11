-- Lookup indexes for the columns the app actually joins and filters on.
--
-- Every line-item table was missing the index on its parent id, so loading
-- the items for a page of orders, invoices or returns read the whole table.
-- At today's volume (41k order lines) that still finishes in ~10 ms, but it
-- grows linearly with every order ever taken; these keep it flat.
CREATE INDEX IF NOT EXISTS idx_sales_order_items_order   ON public.sales_order_items (sales_order_id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice     ON public.invoice_items (invoice_id);
CREATE INDEX IF NOT EXISTS idx_return_items_return       ON public.return_items (return_id);
CREATE INDEX IF NOT EXISTS idx_return_items_invoice_item ON public.return_items (invoice_item_id);

-- Parent tables: the filters the list screens use.
CREATE INDEX IF NOT EXISTS idx_returns_agency_created    ON public.returns (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_returns_invoice           ON public.returns (invoice_id);
CREATE INDEX IF NOT EXISTS idx_returns_customer          ON public.returns (customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_agency_created   ON public.invoices (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_created          ON public.invoices (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_customer         ON public.invoices (customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_sales_order      ON public.invoices (sales_order_id);
CREATE INDEX IF NOT EXISTS idx_invoices_created_by       ON public.invoices (created_by);
CREATE INDEX IF NOT EXISTS idx_sales_orders_created      ON public.sales_orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_orders_created_by   ON public.sales_orders (created_by);
CREATE INDEX IF NOT EXISTS idx_customers_created_by      ON public.customers (created_by);
CREATE INDEX IF NOT EXISTS idx_collections_created_by    ON public.collections (created_by);
