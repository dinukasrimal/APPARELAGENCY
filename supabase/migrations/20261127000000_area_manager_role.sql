-- Area managers: a person who looks after several agencies.
--
-- An agency's work belongs to the agency, not to one login — several people
-- already share an agency's customers and stock. An area manager extends that
-- idea upwards: they work inside the agencies allocated to them, with the same
-- customers, the same inventory and the same orders as the agency's own staff.
--
-- The enum value must be committed before anything can reference it, so this
-- statement is deliberately alone at the top of the migration.
ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'area_manager';
