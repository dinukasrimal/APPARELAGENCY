-- Changing someone's role failed every time: two overloads of
-- update_user_role (new_role as text and as user_role) made the API refuse to
-- choose one (PGRST203). Replace both with a single version.
--
--  * agent / agency user: works in the agency chosen in the form.
--  * area / sales manager: keeps their current agency as home agency, and if
--    they have no allocations yet, that agency is allocated.
--  * anyone leaving a manager role loses their allocations (they grant access
--    to other agencies' data and must not outlive the role).
--  * superuser: no agency.
DROP FUNCTION IF EXISTS public.update_user_role(uuid, text, uuid, text);
DROP FUNCTION IF EXISTS public.update_user_role(uuid, public.user_role, uuid, text);

CREATE FUNCTION public.update_user_role(
  target_user_id uuid,
  new_role text,
  new_agency_id uuid DEFAULT NULL,
  new_agency_name text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.user_role;
  cur public.profiles%ROWTYPE;
  agency_label text;
BEGIN
  IF public.get_user_role(auth.uid()) IS DISTINCT FROM 'superuser' THEN
    RAISE EXCEPTION 'Only head office can change user roles';
  END IF;

  BEGIN
    r := new_role::public.user_role;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Unknown role: %', new_role;
  END;

  SELECT * INTO cur FROM public.profiles WHERE id = target_user_id;
  IF NOT FOUND OR cur.removed_at IS NOT NULL THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  IF r IN ('agent', 'agency') THEN
    IF new_agency_id IS NULL THEN
      RAISE EXCEPTION 'Choose an agency for an agent or agency user';
    END IF;
    SELECT name INTO agency_label FROM public.agencies WHERE id = new_agency_id;
    IF agency_label IS NULL THEN
      RAISE EXCEPTION 'Agency not found';
    END IF;
    UPDATE public.profiles
       SET role = r, agency_id = new_agency_id, agency_name = agency_label, updated_at = now()
     WHERE id = target_user_id;

  ELSIF r IN ('area_manager', 'sales_manager') THEN
    UPDATE public.profiles SET role = r, updated_at = now() WHERE id = target_user_id;
    IF cur.agency_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.area_manager_agencies WHERE user_id = target_user_id) THEN
      INSERT INTO public.area_manager_agencies (user_id, agency_id, created_by)
      VALUES (target_user_id, cur.agency_id, auth.uid());
    END IF;

  ELSE -- superuser
    UPDATE public.profiles
       SET role = r, agency_id = NULL, agency_name = NULL, updated_at = now()
     WHERE id = target_user_id;
  END IF;

  IF r NOT IN ('area_manager', 'sales_manager') THEN
    DELETE FROM public.area_manager_agencies WHERE user_id = target_user_id;
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.update_user_role(uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_role(uuid, text, uuid, text) TO authenticated;
