-- Deactivating a worker: they cannot sign in, but nothing else changes, so
-- reactivating puts them straight back as they were. The alternative to
-- removing someone who may come back.
--
-- The sign-in block itself is a Supabase auth ban, set by the create-user
-- edge function; this records it on the profile and ends live sessions.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS inactive_at timestamptz,
  ADD COLUMN IF NOT EXISTS inactive_by uuid;

COMMENT ON COLUMN public.profiles.inactive_at IS
  'Set while the worker is deactivated: sign-in is blocked, all their data and settings are untouched.';

CREATE OR REPLACE FUNCTION public.set_user_active(target uuid, make_active boolean, changed_by uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
BEGIN
  IF make_active THEN
    UPDATE public.profiles SET inactive_at = NULL, inactive_by = NULL WHERE id = target;
  ELSE
    UPDATE public.profiles
       SET inactive_at = coalesce(inactive_at, now()), inactive_by = changed_by
     WHERE id = target;
    DELETE FROM auth.refresh_tokens WHERE user_id = target::text;
    DELETE FROM auth.sessions WHERE user_id = target;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_user_active(uuid, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_user_active(uuid, boolean, uuid) TO service_role;
