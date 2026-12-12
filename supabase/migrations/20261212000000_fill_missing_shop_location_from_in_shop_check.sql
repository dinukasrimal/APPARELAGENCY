-- When a rep says "yes, I am at the shop" (the rack-photo check) for a
-- customer whose shop has no location yet, save the GPS of that check as the
-- shop's location. It never overwrites a location that is already there.
CREATE TABLE IF NOT EXISTS public.customer_location_auto_fills (
  customer_id uuid PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,
  latitude numeric NOT NULL,
  longitude numeric NOT NULL,
  shop_presence_check_id uuid,
  filled_by uuid,
  filled_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_location_auto_fills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_location_auto_fills FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.fill_missing_shop_location()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT NEW.in_shop OR NEW.customer_id IS NULL
     OR NEW.latitude IS NULL OR NEW.longitude IS NULL
     OR NOT (NEW.latitude BETWEEN 5.7 AND 10.1 AND NEW.longitude BETWEEN 79.4 AND 82.1) THEN
    RETURN NEW;
  END IF;

  UPDATE public.customers c
     SET latitude = NEW.latitude, longitude = NEW.longitude
   WHERE c.id = NEW.customer_id
     AND (c.latitude IS NULL OR c.longitude IS NULL
          OR (c.latitude = 0 AND c.longitude = 0)
          OR NOT (c.latitude BETWEEN 5.7 AND 10.1 AND c.longitude BETWEEN 79.4 AND 82.1));

  IF FOUND THEN
    INSERT INTO public.customer_location_auto_fills (customer_id, latitude, longitude, shop_presence_check_id, filled_by)
    VALUES (NEW.customer_id, NEW.latitude, NEW.longitude, NEW.id, auth.uid())
    ON CONFLICT (customer_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fill_missing_shop_location() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_fill_missing_shop_location ON public.shop_presence_checks;
CREATE TRIGGER trg_fill_missing_shop_location
  AFTER INSERT ON public.shop_presence_checks
  FOR EACH ROW EXECUTE FUNCTION public.fill_missing_shop_location();
