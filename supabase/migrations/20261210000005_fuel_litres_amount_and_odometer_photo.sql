-- A fuel log that records only a mileage reading cannot answer "how many
-- kilometres per litre is this rep getting", because the litres were never
-- captured. Someone had already resorted to typing an amount into the notes
-- field. These columns give litres, money and the odometer photograph a proper
-- home so the expense report can work from data rather than from free text.
ALTER TABLE public.fuel_recharges
  ADD COLUMN IF NOT EXISTS litres numeric CHECK (litres IS NULL OR litres > 0),
  ADD COLUMN IF NOT EXISTS amount numeric CHECK (amount IS NULL OR amount >= 0),
  ADD COLUMN IF NOT EXISTS odometer_photo_url text,
  ADD COLUMN IF NOT EXISTS odometer_photo_path text;

COMMENT ON COLUMN public.fuel_recharges.litres IS
  'Litres put in. Needed for kilometres per litre; null for rows recorded before this column existed.';
COMMENT ON COLUMN public.fuel_recharges.amount IS
  'Money paid for this fill, in LKR.';
COMMENT ON COLUMN public.fuel_recharges.odometer_photo_url IS
  'Photograph of the odometer taken at the pump, as evidence for the mileage typed in.';
