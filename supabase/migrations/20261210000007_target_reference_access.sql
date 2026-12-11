-- The three helpers added for the target screen are SECURITY DEFINER, so they
-- see past row-level security. Two gaps followed from that:
--
--   * Supabase's default privileges grant EXECUTE to anon explicitly, so
--     REVOKE ... FROM PUBLIC left an unauthenticated request able to read any
--     agency's sales history and price list.
--   * Any signed-in user could read any agency's figures simply by passing its
--     id, because nothing tied the argument to the caller.
--
-- Access is revoked from anon, and the guard is put inside each body rather
-- than left to the screen to apply, so the rule holds for any future caller.
REVOKE ALL ON FUNCTION public.agency_category_achievement(uuid, date, date) FROM anon;
REVOKE ALL ON FUNCTION public.agency_category_achievement_months(uuid, integer, smallint[]) FROM anon;
REVOKE ALL ON FUNCTION public.category_price_reference_for_agency(uuid) FROM anon;

CREATE OR REPLACE FUNCTION public.agency_category_achievement(
  target_agency uuid, from_date date, to_date date
) RETURNS TABLE (product_category text, quantity numeric, value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT COALESCE(NULLIF(TRIM(p.sub_category), ''), 'OTHER')::text,
         SUM(COALESCE(ii.quantity, 0))::numeric,
         SUM(COALESCE(ii.total, ii.quantity * ii.unit_price, 0))::numeric
    FROM public.invoices i
    JOIN public.invoice_items ii ON ii.invoice_id = i.id
    LEFT JOIN public.products p ON p.id = ii.product_id
   WHERE i.agency_id = target_agency
     AND i.cancelled_at IS NULL
     AND (i.created_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN from_date AND to_date
     AND public.can_write_agency(target_agency)
   GROUP BY 1;
$function$;

CREATE OR REPLACE FUNCTION public.agency_category_achievement_months(
  target_agency uuid, in_year integer, in_months smallint[]
) RETURNS TABLE (product_category text, quantity numeric, value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT COALESCE(NULLIF(TRIM(p.sub_category), ''), 'OTHER')::text,
         SUM(COALESCE(ii.quantity, 0))::numeric,
         SUM(COALESCE(ii.total, ii.quantity * ii.unit_price, 0))::numeric
    FROM public.invoices i
    JOIN public.invoice_items ii ON ii.invoice_id = i.id
    LEFT JOIN public.products p ON p.id = ii.product_id
   WHERE i.agency_id = target_agency
     AND i.cancelled_at IS NULL
     AND EXTRACT(YEAR FROM (i.created_at AT TIME ZONE 'Asia/Colombo'))::int = in_year
     AND EXTRACT(MONTH FROM (i.created_at AT TIME ZONE 'Asia/Colombo'))::smallint = ANY (in_months)
     AND public.can_write_agency(target_agency)
   GROUP BY 1;
$function$;

CREATE OR REPLACE FUNCTION public.category_price_reference_for_agency(target_agency uuid)
RETURNS TABLE (
  product_category text,
  product_count bigint,
  avg_unit_price numeric,
  min_unit_price numeric,
  max_unit_price numeric,
  price_type text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  WITH chosen AS (
    SELECT COALESCE(
             (SELECT s.price_type FROM public.agency_pricing_settings s
               WHERE s.agency_id = target_agency),
             'billing_price'
           ) AS price_type
  ),
  priced AS (
    SELECT pr.sub_category,
           CASE WHEN (SELECT price_type FROM chosen) = 'selling_price'
                THEN pr.selling_price
                ELSE pr.billing_price
           END AS unit_price
      FROM public.products pr
     WHERE pr.is_active
       AND pr.sub_category IS NOT NULL
       -- A product this agency may not sell has no business setting its average.
       AND NOT EXISTS (
         SELECT 1 FROM public.agency_product_exclusions x
          WHERE x.agency_id = target_agency AND x.product_id = pr.id
       )
       AND public.can_write_agency(target_agency)
  )
  SELECT sub_category::text,
         COUNT(*)::bigint,
         ROUND(AVG(unit_price)::numeric, 2),
         MIN(unit_price)::numeric,
         MAX(unit_price)::numeric,
         (SELECT price_type FROM chosen)
    FROM priced
   -- An unpriced product would drag the average towards zero.
   WHERE unit_price IS NOT NULL AND unit_price > 0
   GROUP BY sub_category
   ORDER BY sub_category;
$function$;
