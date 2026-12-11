-- A sales manager signs off what a rep actually achieved, by checking the
-- invoices behind the figure against stock, and voids the duplicates that a
-- dropped connection leaves behind. Added as its own value so the role can be
-- assigned like any other; what it may do is decided by permissions, not by
-- the role name appearing in code.
--
-- Must be its own migration: a new enum value cannot be used by statements in
-- the same transaction that adds it.
ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'sales_manager';
