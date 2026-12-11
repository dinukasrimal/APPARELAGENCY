-- Ordinary invoice numbers: a fixed prefix per agency and a locked counter.
--
-- Two faults, both live:
--
-- 1. The prefix was recomputed from agency names on every invoice. Agencies
--    sharing three letters are told apart by alphabetical rank, so renaming
--    one re-ranks the rest. Renaming "dulan sales" to "INTHARA - KURUNEGALA"
--    moved INTHARA JAFFNA from IN1 to IN2, whose next number, IN2001, already
--    belongs to INTHARA KURUNEGALA -- so every Jaffna invoice failed.
--
-- 2. The next number was MAX(existing) + 1 with no lock, so two invoices saved
--    at the same moment for one agency got the same number and one failed.
--
-- The prefix is now stored on the agency and never changes after it is set,
-- and the number comes from a counter row taken under a row lock, inside the
-- same transaction as the invoice, so a failed save does not use up a number.
-- Whatever number the client sends is replaced by the server's.

ALTER TABLE public.agencies ADD COLUMN IF NOT EXISTS invoice_prefix text;

-- Agencies that have invoiced keep the prefix on their most recent invoice.
WITH used AS (
  SELECT DISTINCT ON (i.agency_id)
         i.agency_id, substring(i.invoice_number FROM 1 FOR 3) AS prefix
    FROM public.invoices i
   WHERE i.invoice_number ~ '^[A-Z0-9]{3}[0-9]+$'
   ORDER BY i.agency_id, i.created_at DESC
)
UPDATE public.agencies a SET invoice_prefix = u.prefix
  FROM used u WHERE u.agency_id = a.id AND a.invoice_prefix IS NULL;

-- A free three-character prefix: the first three letters of the name, or if
-- taken, the first two plus 1-9 then A-Z.
CREATE OR REPLACE FUNCTION public.pick_invoice_prefix(agency_name text, agency_id uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  base text := rpad(coalesce(nullif(upper(left(regexp_replace(coalesce(agency_name, ''), '[^a-zA-Z0-9]', '', 'g'), 3)), ''), 'INV'), 3, 'X');
  markers text := '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  candidate text;
  i int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM agencies WHERE invoice_prefix = base AND id <> agency_id)
     AND NOT EXISTS (SELECT 1 FROM invoices WHERE invoice_number ~ ('^' || base || '[0-9]+$') AND invoices.agency_id <> pick_invoice_prefix.agency_id) THEN
    RETURN base;
  END IF;
  FOR i IN 1..length(markers) LOOP
    candidate := left(base, 2) || substr(markers, i, 1);
    IF NOT EXISTS (SELECT 1 FROM agencies WHERE invoice_prefix = candidate AND id <> agency_id)
       AND NOT EXISTS (SELECT 1 FROM invoices WHERE invoice_number ~ ('^' || candidate || '[0-9]+$') AND invoices.agency_id <> pick_invoice_prefix.agency_id) THEN
      RETURN candidate;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'No free invoice prefix for agency %', agency_name;
END;
$$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, name FROM public.agencies WHERE invoice_prefix IS NULL ORDER BY name, id LOOP
    UPDATE public.agencies SET invoice_prefix = public.pick_invoice_prefix(r.name, r.id) WHERE id = r.id;
  END LOOP;
END $$;

ALTER TABLE public.agencies ALTER COLUMN invoice_prefix SET NOT NULL;
ALTER TABLE public.agencies ADD CONSTRAINT agencies_invoice_prefix_key UNIQUE (invoice_prefix);
ALTER TABLE public.agencies ADD CONSTRAINT agencies_invoice_prefix_format
  CHECK (invoice_prefix ~ '^[A-Z0-9]{3}$');

-- New agencies get a prefix on creation; nobody changes it afterwards.
CREATE OR REPLACE FUNCTION public.assign_agency_invoice_prefix()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_prefix IS NULL THEN
      NEW.invoice_prefix := public.pick_invoice_prefix(NEW.name, NEW.id);
    END IF;
  ELSIF NEW.invoice_prefix IS DISTINCT FROM OLD.invoice_prefix THEN
    RAISE EXCEPTION 'An agency''s invoice prefix cannot be changed once set (%)', OLD.invoice_prefix;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_assign_agency_invoice_prefix ON public.agencies;
CREATE TRIGGER trg_assign_agency_invoice_prefix
  BEFORE INSERT OR UPDATE OF invoice_prefix ON public.agencies
  FOR EACH ROW EXECUTE FUNCTION public.assign_agency_invoice_prefix();

-- One row per agency holding the last number issued.
CREATE TABLE IF NOT EXISTS public.invoice_number_counters (
  agency_id   uuid PRIMARY KEY REFERENCES public.agencies(id) ON DELETE CASCADE,
  last_number integer NOT NULL CHECK (last_number >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.invoice_number_counters ENABLE ROW LEVEL SECURITY;
-- No policies: only the numbering function (security definer) touches it.

-- Seeded from the highest number ever issued under each prefix, by anyone.
INSERT INTO public.invoice_number_counters (agency_id, last_number)
SELECT a.id,
       coalesce((SELECT max(substring(i.invoice_number FROM 4)::int)
                   FROM public.invoices i
                  WHERE i.invoice_number ~ ('^' || a.invoice_prefix || '[0-9]+$')), 0)
  FROM public.agencies a
ON CONFLICT (agency_id) DO UPDATE SET last_number = greatest(public.invoice_number_counters.last_number, excluded.last_number);

CREATE OR REPLACE FUNCTION public.generate_invoice_number(agency_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  target uuid := $1;
  pfx text;
  n integer;
  candidate text;
BEGIN
  SELECT a.invoice_prefix INTO pfx FROM agencies a WHERE a.id = target;
  IF pfx IS NULL THEN
    RAISE EXCEPTION 'Unknown agency % for invoice numbering', target;
  END IF;

  LOOP
    -- ON CONFLICT ... DO UPDATE takes the row lock: a second invoice for the
    -- same agency waits here until the first commits or rolls back.
    INSERT INTO invoice_number_counters AS c (agency_id, last_number, updated_at)
         VALUES (target, 1, now())
    ON CONFLICT (agency_id) DO UPDATE
            SET last_number = c.last_number + 1, updated_at = now()
      RETURNING c.last_number INTO n;

    candidate := pfx || CASE WHEN n < 1000 THEN lpad(n::text, 3, '0') ELSE n::text END;
    -- Skip a number that somehow already exists (e.g. typed in by hand)
    -- rather than fail the save.
    EXIT WHEN NOT EXISTS (SELECT 1 FROM invoices i WHERE i.invoice_number = candidate);
  END LOOP;

  RETURN candidate;
END;
$$;
REVOKE ALL ON FUNCTION public.generate_invoice_number(uuid) FROM PUBLIC, anon, authenticated;

-- The number is always the server's; whatever the client sends is replaced.
-- Runs with the owner's rights because the saving user may not call the
-- generator directly.
CREATE OR REPLACE FUNCTION public.set_invoice_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.invoice_number := public.generate_invoice_number(NEW.agency_id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.set_invoice_number() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.get_agency_invoice_prefix(uuid) IS
  'Superseded by agencies.invoice_prefix; kept only for old references.';
