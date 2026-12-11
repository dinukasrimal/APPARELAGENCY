-- ---------------------------------------------------------------------------
-- Head office deciding that a particular short day counts as worked anyway.
-- This is the "special permission" that rescues a day below the activity
-- count. It is recorded per day with a reason and a name against it, because
-- it is a decision to pay someone for a day the rules would not have paid.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_day_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  day date NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  approved_by uuid NOT NULL REFERENCES public.profiles(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_day_override_once UNIQUE (user_id, day)
);

CREATE INDEX IF NOT EXISTS payroll_day_overrides_user_day
  ON public.payroll_day_overrides (user_id, day);

ALTER TABLE public.payroll_day_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payroll_day_overrides_read ON public.payroll_day_overrides;
CREATE POLICY payroll_day_overrides_read ON public.payroll_day_overrides
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_permission('payroll.view')
    OR public.has_permission('payroll.manage')
  );

-- Granting a paid day is a separate permission from running payroll, so it can
-- be held without the power to change salaries.
DROP POLICY IF EXISTS payroll_day_overrides_write ON public.payroll_day_overrides;
CREATE POLICY payroll_day_overrides_write ON public.payroll_day_overrides
  FOR INSERT TO authenticated
  WITH CHECK (
    approved_by = auth.uid()
    AND (public.has_permission('payroll.override_day') OR public.has_permission('payroll.manage'))
  );

DROP POLICY IF EXISTS payroll_day_overrides_undo ON public.payroll_day_overrides;
CREATE POLICY payroll_day_overrides_undo ON public.payroll_day_overrides
  FOR DELETE TO authenticated
  USING (public.has_permission('payroll.override_day') OR public.has_permission('payroll.manage'));


-- ---------------------------------------------------------------------------
-- Commission only reaches a payslip once someone has signed off the
-- achievement behind it. The figures are copied in at the moment of approval,
-- so a later invoice or a later void cannot quietly change what was agreed -
-- it shows up as a difference against the live figure instead.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_commission_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  period_year integer NOT NULL CHECK (period_year BETWEEN 2020 AND 2100),
  period_month integer NOT NULL CHECK (period_month BETWEEN 1 AND 12),

  target_value numeric NOT NULL CHECK (target_value >= 0),
  achievement_value numeric NOT NULL CHECK (achievement_value >= 0),
  achievement_percent numeric NOT NULL,
  tier_min_percent numeric,
  rate_percent numeric NOT NULL CHECK (rate_percent >= 0),
  commission_amount numeric NOT NULL CHECK (commission_amount >= 0),

  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  notes text,

  submitted_by uuid REFERENCES public.profiles(id),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES public.profiles(id),
  decided_at timestamptz,

  CONSTRAINT payroll_commission_once UNIQUE (user_id, period_year, period_month),

  -- A decision has to carry the name of whoever made it.
  CONSTRAINT payroll_commission_decided_properly CHECK (
    status = 'pending' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS payroll_commission_period
  ON public.payroll_commission_approvals (period_year, period_month, status);

ALTER TABLE public.payroll_commission_approvals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payroll_commission_read ON public.payroll_commission_approvals;
CREATE POLICY payroll_commission_read ON public.payroll_commission_approvals
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_permission('achievement.approve')
    OR public.has_permission('payroll.view')
    OR public.has_permission('payroll.manage')
  );

DROP POLICY IF EXISTS payroll_commission_write ON public.payroll_commission_approvals;
CREATE POLICY payroll_commission_write ON public.payroll_commission_approvals
  FOR ALL TO authenticated
  USING (public.has_permission('achievement.approve') OR public.has_permission('payroll.manage'))
  WITH CHECK (public.has_permission('achievement.approve') OR public.has_permission('payroll.manage'));
