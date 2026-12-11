-- What a person needs in front of them while setting a target.

-- This app's own achievement for a date range, by category.
--
-- Cancelled invoices are excluded: a cancelled bill is not an achievement.
-- Dates are read in Sri Lanka time, so a sale made late on the last day of a
-- month lands in that month and not the next one.
CREATE OR REPLACE FUNCTION public.agency_category_achievement(
  target_agency uuid,
  from_date date,
  to_date date
) RETURNS TABLE (product_category text, quantity numeric, value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT pr.sub_category::text,
         SUM(ii.quantity)::numeric,
         SUM(ii.total)::numeric
    FROM public.invoices i
    JOIN public.invoice_items ii ON ii.invoice_id = i.id
    JOIN public.products pr ON pr.id = ii.product_id
   WHERE i.agency_id = target_agency
     AND i.cancelled_at IS NULL
     AND (i.created_at AT TIME ZONE 'Asia/Colombo')::date >= from_date
     AND (i.created_at AT TIME ZONE 'Asia/Colombo')::date <= to_date
     AND pr.sub_category IS NOT NULL
   GROUP BY pr.sub_category;
$$;

-- The same figures for a set of months in a year. A target covers a month, a
-- quarter or a year, and the reference panel wants the same months in each
-- earlier year, so asking by months avoids one round trip per month.
CREATE OR REPLACE FUNCTION public.agency_category_achievement_months(
  target_agency uuid,
  in_year integer,
  in_months smallint[]
) RETURNS TABLE (product_category text, quantity numeric, value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT pr.sub_category::text,
         SUM(ii.quantity)::numeric,
         SUM(ii.total)::numeric
    FROM public.invoices i
    JOIN public.invoice_items ii ON ii.invoice_id = i.id
    JOIN public.products pr ON pr.id = ii.product_id
   WHERE i.agency_id = target_agency
     AND i.cancelled_at IS NULL
     AND pr.sub_category IS NOT NULL
     AND EXTRACT(YEAR FROM (i.created_at AT TIME ZONE 'Asia/Colombo'))::int = in_year
     AND EXTRACT(MONTH FROM (i.created_at AT TIME ZONE 'Asia/Colombo'))::smallint = ANY (in_months)
   GROUP BY pr.sub_category;
$$;

-- Every category, with today's average price.
--
-- A category holds many products at different prices (VEST alone has 57, from
-- 450 to 990), so a target entered as a quantity is costed at the average of
-- the active products in that category. Categories with no sales history still
-- appear, because a target may be set for something not sold yet.
CREATE OR REPLACE FUNCTION public.category_price_reference()
RETURNS TABLE (
  product_category text,
  product_count bigint,
  avg_selling_price numeric,
  min_selling_price numeric,
  max_selling_price numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT pr.sub_category::text,
         COUNT(*)::bigint,
         ROUND(AVG(pr.selling_price)::numeric, 2),
         MIN(pr.selling_price)::numeric,
         MAX(pr.selling_price)::numeric
    FROM public.products pr
   WHERE pr.is_active AND pr.sub_category IS NOT NULL
   GROUP BY pr.sub_category
   ORDER BY pr.sub_category;
$$;

GRANT EXECUTE ON FUNCTION public.agency_category_achievement(uuid, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.agency_category_achievement_months(uuid, integer, smallint[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.category_price_reference() TO authenticated;
