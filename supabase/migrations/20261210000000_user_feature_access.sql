-- Odometer capture and the fuel/expenses module move from the agency to the user.
--
-- They were switched on per agency, which meant everybody sharing an agency's
-- inventory also shared these two features. In practice only some of the people
-- in an agency run a vehicle, so the switch belongs on the person.
--
-- The new rows are seeded from whatever each user's agency currently allows, so
-- nobody loses access the moment this ships. agency_feature_access is left in
-- place, unread, rather than dropped — it is the record of what was set before.

CREATE TABLE IF NOT EXISTS public.user_feature_access (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  enable_time_tracking_odometer boolean NOT NULL DEFAULT false,
  enable_fuel_expenses boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

ALTER TABLE public.user_feature_access ENABLE ROW LEVEL SECURITY;

-- Head office decides who gets these features.
DROP POLICY IF EXISTS "superuser manages user features" ON public.user_feature_access;
CREATE POLICY "superuser manages user features"
  ON public.user_feature_access FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'superuser'::public.user_role)
  WITH CHECK (public.get_user_role(auth.uid()) = 'superuser'::public.user_role);

-- Everyone may read their own row: the app needs it to decide what to show.
DROP POLICY IF EXISTS "users read their own features" ON public.user_feature_access;
CREATE POLICY "users read their own features"
  ON public.user_feature_access FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Carry forward what each user's agency already allowed.
INSERT INTO public.user_feature_access (user_id, enable_time_tracking_odometer, enable_fuel_expenses)
SELECT p.id,
       COALESCE(a.enable_time_tracking_odometer, false),
       COALESCE(a.enable_fuel_expenses, false)
  FROM public.profiles p
  LEFT JOIN public.agency_feature_access a ON a.agency_id = p.agency_id
ON CONFLICT (user_id) DO NOTHING;
