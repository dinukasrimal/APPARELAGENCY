-- What a cancelled invoice undoes.
--
-- Cancelling is not deleting, so the invoice stays and the stock movement that
-- took the goods out stays too. Instead a matching movement puts them back, and
-- the history shows both — what happened, then what undid it.
CREATE OR REPLACE FUNCTION public.reverse_cancelled_invoice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.cancelled_at IS NULL OR OLD.cancelled_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.external_inventory_management (
    product_name, product_code, color, size, category, sub_category, unit_price,
    transaction_type, quantity, reference_name, agency_id, user_id, user_name,
    transaction_date, notes, external_source, transaction_id,
    matched_product_id, approval_status
  )
  SELECT
    e.product_name, e.product_code, e.color, e.size, e.category, e.sub_category, e.unit_price,
    'customer_return', -e.quantity,
    'Cancelled invoice ' || COALESCE(NEW.invoice_number, NEW.id::text),
    e.agency_id, e.user_id, e.user_name,
    now(), 'Stock returned because the invoice was cancelled', 'invoice_cancellation', NEW.id::text,
    e.matched_product_id, 'approved'
  FROM public.external_inventory_management e
  WHERE e.transaction_id = NEW.id::text
    AND e.transaction_type = 'sale'
    AND e.external_source = 'manual';

  IF NEW.sales_order_id IS NOT NULL THEN
    UPDATE public.sales_orders so
    SET total_invoiced = (
          SELECT COALESCE(SUM(i.total), 0) FROM public.invoices i
          WHERE i.sales_order_id = NEW.sales_order_id AND i.cancelled_at IS NULL
        )
    WHERE so.id = NEW.sales_order_id;

    UPDATE public.sales_orders so
    SET status = CASE
          WHEN so.status = 'cancelled' THEN so.status
          WHEN so.total_invoiced >= so.total THEN 'invoiced'
          WHEN so.total_invoiced > 0 THEN 'partially_invoiced'
          ELSE 'approved'
        END
    WHERE so.id = NEW.sales_order_id;
  END IF;

  UPDATE public.deliveries d
  SET status = 'cancelled'
  WHERE d.invoice_id = NEW.id AND d.status = 'pending';

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_reverse_cancelled_invoice ON public.invoices;
CREATE TRIGGER trigger_reverse_cancelled_invoice
  AFTER UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.reverse_cancelled_invoice();

-- A cancelled invoice must stop counting towards its order, however it was
-- cancelled, so the existing sync now ignores cancelled invoices.
CREATE OR REPLACE FUNCTION public.update_sales_order_invoiced_amount()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sales_order_id IS NOT NULL THEN
    UPDATE sales_orders
    SET total_invoiced = (
      SELECT COALESCE(SUM(total), 0)
      FROM invoices
      WHERE sales_order_id = NEW.sales_order_id
        AND cancelled_at IS NULL
    )
    WHERE id = NEW.sales_order_id;

    UPDATE sales_orders
    SET status = CASE
      WHEN status = 'cancelled' THEN status
      WHEN total_invoiced >= total THEN 'invoiced'
      WHEN total_invoiced > 0 THEN 'partially_invoiced'
      ELSE status
    END
    WHERE id = NEW.sales_order_id;
  END IF;

  RETURN NEW;
END;
$$;
