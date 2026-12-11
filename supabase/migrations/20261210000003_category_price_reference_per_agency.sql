-- The price used to cost a target must be the price that agency actually sells
-- at, which Agency Pricing Configuration decides: selling_price or
-- billing_price. Only one agency is set to selling_price; everyone else has no
-- row and falls back to billing_price, exactly as the sales screens do.
--
-- Averaging selling_price for all of them overstated target values by roughly a
-- third, so the agency-blind version is dropped rather than left to be called
-- by mistake.
CREATE OR REPLACE FUNCTION public.category_price_reference_for_agency(target_agency uuid)
RETURNS TABLE (
  product_category text,
  product_count bigint,
  avg_unit_price numeric,
  min_unit_price numeric,
  max_unit_price numeric,
  price_type text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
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
$$;

GRANT EXECUTE ON FUNCTION public.category_price_reference_for_agency(uuid) TO authenticated;

DROP FUNCTION IF EXISTS public.category_price_reference();
