-- VAT serial numbers in the company's existing style, e.g. 26DEC_DAGM_001417.
--
-- {MON} is the issue month as three upper-case English letters (JAN..DEC).
-- to_char's MON pattern (without the TM prefix) is always English, so the
-- server's locale cannot turn it into another language.
CREATE OR REPLACE FUNCTION public.format_vat_invoice_number(template text, pad integer, seq bigint, issued date)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT replace(
           replace(
             replace(
               replace(
                 replace(template, '{MON}', to_char(issued, 'MON')),
                 '{YYYY}', to_char(issued, 'YYYY')),
               '{YY}', to_char(issued, 'YY')),
             '{MM}', to_char(issued, 'MM')),
           '{SEQ}', lpad(seq::text, GREATEST(pad, 1), '0'));
$function$;

-- Continuing a series already in use elsewhere: head office says which
-- number the next tax invoice should carry. It can only move the counter
-- forward, never back, so it cannot be used to hand out a number twice.
CREATE OR REPLACE FUNCTION public.set_vat_next_invoice_number(next_number bigint)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  yearly boolean;
  key text;
  current_last bigint;
BEGIN
  IF NOT public.has_permission('vat.manage') THEN
    RAISE EXCEPTION 'Not allowed to change the VAT serial number';
  END IF;

  IF next_number IS NULL OR next_number < 1 THEN
    RAISE EXCEPTION 'The next number must be 1 or more';
  END IF;

  SELECT restart_series_yearly INTO yearly FROM public.vat_settings WHERE id;
  key := CASE WHEN coalesce(yearly, true) THEN to_char(now() AT TIME ZONE 'Asia/Colombo', 'YYYY') ELSE 'ALL' END;

  INSERT INTO public.vat_invoice_counters (series_key, last_number, updated_at)
       VALUES (key, 0, now())
  ON CONFLICT (series_key) DO NOTHING;

  SELECT last_number INTO current_last
    FROM public.vat_invoice_counters
   WHERE series_key = key
     FOR UPDATE;

  IF next_number - 1 < current_last THEN
    RAISE EXCEPTION 'Number % has already been issued in this series (last issued: %). The run can only move forward.',
      next_number, current_last;
  END IF;

  UPDATE public.vat_invoice_counters
     SET last_number = next_number - 1, updated_at = now()
   WHERE series_key = key;

  RETURN next_number;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_vat_next_invoice_number(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_vat_next_invoice_number(bigint) TO authenticated;
