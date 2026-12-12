-- Removing a worker.
--
-- Records belong to the agency; the worker is only who did the work. So
-- removing a worker deletes their login, but keeps their profile row, marked
-- removed, so every invoice, order, customer and log keeps its agency and
-- still shows who did it.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS removed_at timestamptz,
  ADD COLUMN IF NOT EXISTS removed_by uuid,
  ADD COLUMN IF NOT EXISTS removed_email text;

COMMENT ON COLUMN public.profiles.removed_at IS
  'Set when the worker was removed: their login is deleted, their records stay with the agency.';

-- Links that pointed at the login (auth.users) now point at the profile, so
-- deleting a login neither blocks on nor wipes the history. NOT VALID: old
-- rows are not re-checked, new rows are.
DO $$
DECLARE
  r record;
  new_def text;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS tbl, pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
     WHERE c.contype = 'f'
       AND c.confrelid = 'auth.users'::regclass
       AND c.connamespace = 'public'::regnamespace
       -- These belong to the login itself and should go with it.
       AND c.conname NOT IN ('area_manager_agencies_user_id_fkey',
                             'device_push_tokens_user_id_fkey',
                             'location_requests_target_user_id_fkey')
  LOOP
    new_def := replace(r.def, 'REFERENCES auth.users(id)', 'REFERENCES public.profiles(id)');
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s NOT VALID', r.tbl, r.conname, new_def);
  END LOOP;
END $$;

-- Marks a worker removed and clears what was live about them. Called by the
-- create-user edge function after it deletes the login; not callable by users.
-- (profiles.email is NOT NULL, so the email stays; removed_at is what hides them.)
CREATE OR REPLACE FUNCTION public.mark_user_removed(target uuid, removed_by_user uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.profiles
     SET removed_at = now(),
         removed_by = removed_by_user,
         removed_email = coalesce(removed_email, email)
   WHERE id = target AND removed_at IS NULL;

  -- Off the payroll and out of the feature grants and manager allocations.
  UPDATE public.payroll_user_settings SET in_payroll = false WHERE user_id = target;
  DELETE FROM public.user_feature_access WHERE user_id = target;
  DELETE FROM public.area_manager_agencies WHERE user_id = target;

  -- Their customers stay with the agency, free for a manager to give to the
  -- next rep. Who added each customer (created_by) is kept.
  UPDATE public.customers SET assigned_to = NULL WHERE assigned_to = target;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_user_removed(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_user_removed(uuid, uuid) TO service_role;
