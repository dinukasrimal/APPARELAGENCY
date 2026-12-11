-- A dropped connection can leave the same invoice recorded twice, and the
-- duplicate inflates both the achievement figure and the rep's activity count.
-- Someone has to be able to strike it out after the fact.
--
-- The existing window only lets the person who raised a document cancel it, on
-- the same day, before clocking out. That rule stays exactly as it is for
-- everyone it was written for. What is added is a second doorway: a holder of
-- invoices.void may void an invoice at any time. The trigger has to know about
-- it, because otherwise it refuses the write before any of this is reached.
CREATE OR REPLACE FUNCTION public.enforce_cancellation_window()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.cancelled_at IS NOT NULL AND OLD.cancelled_at IS NULL THEN
    IF NOT public.can_cancel_document(OLD.created_at, OLD.created_by)
       AND NOT public.has_permission('invoices.void') THEN
      RAISE EXCEPTION 'This can no longer be cancelled: it is not from today, or you have already clocked out.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Un-cancelling is head office's call alone.
  IF NEW.cancelled_at IS NULL AND OLD.cancelled_at IS NOT NULL
     AND public.get_user_role(auth.uid()) <> 'superuser'::public.user_role THEN
    RAISE EXCEPTION 'Only head office can reinstate a cancelled document.' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$;


-- Voiding goes through one function rather than a bare update, so that the
-- reason is never optional and the void is always attributed. Stock return and
-- the sales order total are handled by the existing cancellation triggers.
CREATE OR REPLACE FUNCTION public.void_invoice(
  invoice_id uuid,
  reason text
) RETURNS TABLE (
  id uuid,
  invoice_number text,
  total numeric,
  cancelled_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'Not signed in.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT public.has_permission('invoices.void') THEN
    RAISE EXCEPTION 'You do not have permission to void an invoice.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF reason IS NULL OR length(trim(reason)) = 0 THEN
    RAISE EXCEPTION 'A reason is required to void an invoice.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- The void has to be confined to an agency the caller may act for, or a
  -- sales manager at one agency could strike out another's sales.
  IF NOT EXISTS (
    SELECT 1 FROM public.invoices i
     WHERE i.id = invoice_id AND public.can_write_agency(i.agency_id)
  ) THEN
    RAISE EXCEPTION 'That invoice is not one you can act on.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Voiding an already void invoice would re-run the stock return and credit
  -- the goods back twice.
  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id AND i.cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'That invoice is already void.' USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY
  UPDATE public.invoices i
     SET cancelled_at = now(),
         cancelled_by = caller,
         cancellation_reason = trim(reason)
   WHERE i.id = invoice_id
  RETURNING i.id, i.invoice_number, i.total, i.cancelled_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.void_invoice(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.void_invoice(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.void_invoice(uuid, text) TO authenticated;
