-- Permissions for the payroll module. Every one of these is read through
-- has_permission(), so who may do what is a settings change rather than a code
-- change - including the approve button the sales manager needs.
INSERT INTO public.role_permissions (role, permission, allowed)
SELECT r.role, p.permission, p.allowed
  FROM (VALUES
    ('agent'::public.user_role),
    ('agency'),
    ('area_manager'),
    ('sales_manager')
  ) AS r(role)
  CROSS JOIN (VALUES
    ('achievement.approve', false),
    ('invoices.void', false),
    ('payroll.manage', false),
    ('payroll.view', false),
    ('payroll.override_day', false)
  ) AS p(permission, allowed)
ON CONFLICT DO NOTHING;

-- The sales manager exists to approve achievement and void duplicates, so those
-- two start on for that role. Everything else stays off until granted.
UPDATE public.role_permissions
   SET allowed = true
 WHERE role = 'sales_manager'
   AND permission IN ('achievement.approve', 'invoices.void');

-- The new role needs a row for every permission already in the catalogue,
-- otherwise the settings screen shows gaps for it.
INSERT INTO public.role_permissions (role, permission, allowed)
SELECT 'sales_manager'::public.user_role, rp.permission, false
  FROM (SELECT DISTINCT permission FROM public.role_permissions) rp
ON CONFLICT DO NOTHING;


-- ---------------------------------------------------------------------------
-- How attendance is judged, set once by head office.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),  -- single row

  -- The divisor for a day's pay, and the yardstick for a full month.
  required_working_days numeric NOT NULL DEFAULT 26
    CHECK (required_working_days > 0),

  -- Days a person may fall short of their activity count without losing pay.
  excused_days_allowed integer NOT NULL DEFAULT 2
    CHECK (excused_days_allowed >= 0),

  -- Sri Lankan statutory rates, kept here rather than in code so a change in
  -- the law is a settings edit.
  epf_employee_rate numeric NOT NULL DEFAULT 8 CHECK (epf_employee_rate >= 0),
  epf_employer_rate numeric NOT NULL DEFAULT 12 CHECK (epf_employer_rate >= 0),
  etf_employer_rate numeric NOT NULL DEFAULT 3 CHECK (etf_employer_rate >= 0),

  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id)
);

INSERT INTO public.payroll_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE public.payroll_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payroll_settings_read ON public.payroll_settings;
CREATE POLICY payroll_settings_read ON public.payroll_settings
  FOR SELECT TO authenticated
  USING (public.has_permission('payroll.view') OR public.has_permission('payroll.manage'));

DROP POLICY IF EXISTS payroll_settings_write ON public.payroll_settings;
CREATE POLICY payroll_settings_write ON public.payroll_settings
  FOR ALL TO authenticated
  USING (public.has_permission('payroll.manage'))
  WITH CHECK (public.has_permission('payroll.manage'));


-- ---------------------------------------------------------------------------
-- What each person is paid, and what is expected of them.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_user_settings (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,

  -- Not everyone on the system is on our payroll; those people are carried in
  -- this table but excluded from every run, rather than being absent and
  -- silently forgotten.
  in_payroll boolean NOT NULL DEFAULT false,

  basic_salary numeric NOT NULL DEFAULT 0 CHECK (basic_salary >= 0),
  special_allowance numeric NOT NULL DEFAULT 0 CHECK (special_allowance >= 0),
  food_allowance numeric NOT NULL DEFAULT 0 CHECK (food_allowance >= 0),
  lodging_allowance numeric NOT NULL DEFAULT 0 CHECK (lodging_allowance >= 0),

  -- A day only counts as worked when the person logged at least this many
  -- things. Zero means attendance alone is enough for this person.
  mandatory_activity_count integer NOT NULL DEFAULT 0
    CHECK (mandatory_activity_count >= 0),

  -- Overrides the company figure for this person when set.
  excused_days_allowed integer CHECK (excused_days_allowed IS NULL OR excused_days_allowed >= 0),

  -- The figure commission is measured against, per month.
  monthly_target numeric NOT NULL DEFAULT 0 CHECK (monthly_target >= 0),

  epf_applicable boolean NOT NULL DEFAULT true,
  etf_applicable boolean NOT NULL DEFAULT true,

  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id)
);

ALTER TABLE public.payroll_user_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payroll_user_settings_read ON public.payroll_user_settings;
CREATE POLICY payroll_user_settings_read ON public.payroll_user_settings
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_permission('payroll.view')
    OR public.has_permission('payroll.manage')
  );

DROP POLICY IF EXISTS payroll_user_settings_write ON public.payroll_user_settings;
CREATE POLICY payroll_user_settings_write ON public.payroll_user_settings
  FOR ALL TO authenticated
  USING (public.has_permission('payroll.manage'))
  WITH CHECK (public.has_permission('payroll.manage'));


-- ---------------------------------------------------------------------------
-- Commission bands. A row says "from this percentage of target, earn this
-- rate". The rate applies to what was actually billed.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_commission_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Null means the company-wide band, used for anyone without their own.
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,

  min_percent numeric NOT NULL CHECK (min_percent >= 0),
  rate_percent numeric NOT NULL CHECK (rate_percent >= 0),

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id)
);

-- One band per threshold, per person. The partial indexes are needed because a
-- null user_id does not compare equal to itself in a unique constraint.
CREATE UNIQUE INDEX IF NOT EXISTS payroll_commission_tier_user
  ON public.payroll_commission_tiers (user_id, min_percent) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payroll_commission_tier_default
  ON public.payroll_commission_tiers (min_percent) WHERE user_id IS NULL;

ALTER TABLE public.payroll_commission_tiers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payroll_tiers_read ON public.payroll_commission_tiers;
CREATE POLICY payroll_tiers_read ON public.payroll_commission_tiers
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_permission('payroll.view')
    OR public.has_permission('payroll.manage')
    OR public.has_permission('achievement.approve')
  );

DROP POLICY IF EXISTS payroll_tiers_write ON public.payroll_commission_tiers;
CREATE POLICY payroll_tiers_write ON public.payroll_commission_tiers
  FOR ALL TO authenticated
  USING (public.has_permission('payroll.manage'))
  WITH CHECK (public.has_permission('payroll.manage'));
