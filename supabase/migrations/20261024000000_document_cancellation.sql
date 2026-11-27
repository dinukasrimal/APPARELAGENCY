-- Cancelling a bill or an order, rather than deleting it.
--
-- An agent can undo their own mistake on the day they made it, with no one's
-- approval, right up until they clock out. Clocking out closes the day: the
-- figures they acknowledged on the way out are the figures that stand.

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

ALTER TABLE public.sales_orders
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

CREATE INDEX IF NOT EXISTS idx_invoices_cancelled ON public.invoices (cancelled_at) WHERE cancelled_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sales_orders_cancelled ON public.sales_orders (cancelled_at) WHERE cancelled_at IS NOT NULL;

-- The day's closing summary, acknowledged at clock-out and kept as the record
-- of what the agent was shown.
ALTER TABLE public.time_tracking
  ADD COLUMN IF NOT EXISTS summary_acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS summary_sales_order_value numeric,
  ADD COLUMN IF NOT EXISTS summary_invoice_value numeric,
  ADD COLUMN IF NOT EXISTS summary_sales_order_count integer,
  ADD COLUMN IF NOT EXISTS summary_invoice_count integer,
  ADD COLUMN IF NOT EXISTS summary_visit_count integer,
  ADD COLUMN IF NOT EXISTS summary_cancelled_count integer;

-- Sri Lanka's calendar day, not the server's UTC one: a bill raised at 7pm
-- local is still "today" to the person who raised it.
CREATE OR REPLACE FUNCTION public.local_today()
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Colombo')::date;
$$;

-- Whether this user may still cancel something they raised at `created`.
CREATE OR REPLACE FUNCTION public.can_cancel_document(created timestamptz, owner uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  clocked_out boolean;
BEGIN
  IF public.get_user_role(auth.uid()) = 'superuser'::public.user_role THEN
    RETURN true;
  END IF;

  IF owner IS DISTINCT FROM auth.uid() THEN RETURN false; END IF;
  IF (created AT TIME ZONE 'Asia/Colombo')::date <> public.local_today() THEN RETURN false; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.time_tracking t
    WHERE t.user_id = auth.uid()
      AND t.date = public.local_today()
      AND t.clock_out_time IS NOT NULL
  ) INTO clocked_out;

  RETURN NOT clocked_out;
END;
$$;

-- Enforced here rather than only in the app, so the rule holds however the
-- row is reached.
CREATE OR REPLACE FUNCTION public.enforce_cancellation_window()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cancelled_at IS NOT NULL AND OLD.cancelled_at IS NULL THEN
    IF NOT public.can_cancel_document(OLD.created_at, OLD.created_by) THEN
      RAISE EXCEPTION 'This can no longer be cancelled: it is not from today, or you have already clocked out.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.cancelled_at IS NULL AND OLD.cancelled_at IS NOT NULL
     AND public.get_user_role(auth.uid()) <> 'superuser'::public.user_role THEN
    RAISE EXCEPTION 'Only head office can reinstate a cancelled document.' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_enforce_invoice_cancellation ON public.invoices;
CREATE TRIGGER trigger_enforce_invoice_cancellation
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.enforce_cancellation_window();

DROP TRIGGER IF EXISTS trigger_enforce_sales_order_cancellation ON public.sales_orders;
CREATE TRIGGER trigger_enforce_sales_order_cancellation
  BEFORE UPDATE ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_cancellation_window();
