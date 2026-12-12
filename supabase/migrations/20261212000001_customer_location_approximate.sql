-- A shop placed at its town centre (from the address) rather than at the
-- shop itself. Good enough for district reports, but replaced as soon as a
-- real location is known.
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS location_approximate boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.customers.location_approximate IS
  'true when latitude/longitude is the town centre, not the shop. Cleared when the location is set again.';

-- Anyone setting the location again (the customer form, or the in-shop fill)
-- replaces the guess with a real position, so the flag goes.
CREATE OR REPLACE FUNCTION public.clear_approximate_location()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.location_approximate AND NEW.location_approximate
     AND (NEW.latitude IS DISTINCT FROM OLD.latitude OR NEW.longitude IS DISTINCT FROM OLD.longitude) THEN
    NEW.location_approximate := false;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_clear_approximate_location ON public.customers;
CREATE TRIGGER trg_clear_approximate_location
  BEFORE UPDATE OF latitude, longitude ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.clear_approximate_location();

-- The in-shop check now also replaces an approximate location.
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
     SET latitude = NEW.latitude, longitude = NEW.longitude, location_approximate = false
   WHERE c.id = NEW.customer_id
     AND (c.location_approximate
          OR c.latitude IS NULL OR c.longitude IS NULL
          OR (c.latitude = 0 AND c.longitude = 0)
          OR NOT (c.latitude BETWEEN 5.7 AND 10.1 AND c.longitude BETWEEN 79.4 AND 82.1));

  IF FOUND THEN
    INSERT INTO public.customer_location_auto_fills (customer_id, latitude, longitude, shop_presence_check_id, filled_by)
    VALUES (NEW.customer_id, NEW.latitude, NEW.longitude, NEW.id, auth.uid())
    ON CONFLICT (customer_id) DO UPDATE
      SET latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
          shop_presence_check_id = EXCLUDED.shop_presence_check_id,
          filled_by = EXCLUDED.filled_by, filled_at = now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fill_missing_shop_location() FROM PUBLIC, anon, authenticated;
