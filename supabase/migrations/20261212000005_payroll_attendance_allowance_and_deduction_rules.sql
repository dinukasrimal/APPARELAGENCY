-- Attendance allowance, and head office choosing how a short month is deducted.
--
-- 1. Each person can carry an attendance allowance.
-- 2. Company-wide, head office picks which pay components a no-pay day cuts
--    (basic, special, food, lodging), each one on or off.
-- 3. Company-wide, head office picks how the attendance allowance itself is
--    lost: pro-rata per day, a fixed amount per day, or all of it once the
--    month is short by more than a grace number of days.

ALTER TABLE public.payroll_user_settings
  ADD COLUMN IF NOT EXISTS attendance_allowance numeric(12,2) NOT NULL DEFAULT 0
    CHECK (attendance_allowance >= 0);

ALTER TABLE public.payroll_settings
  ADD COLUMN IF NOT EXISTS no_pay_cuts_basic   boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS no_pay_cuts_special boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS no_pay_cuts_food    boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS no_pay_cuts_lodging boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS attendance_deduction_mode text NOT NULL DEFAULT 'forfeit'
    CHECK (attendance_deduction_mode IN ('pro_rata', 'per_day', 'forfeit')),
  ADD COLUMN IF NOT EXISTS attendance_deduction_per_day numeric(12,2) NOT NULL DEFAULT 0
    CHECK (attendance_deduction_per_day >= 0),
  ADD COLUMN IF NOT EXISTS attendance_grace_days integer NOT NULL DEFAULT 0
    CHECK (attendance_grace_days >= 0 AND attendance_grace_days <= 31);
