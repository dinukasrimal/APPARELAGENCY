-- Sewing machines sit in the same inventory as garments but answer a different
-- question: "how many machines do we hold?" rather than "how much stock?".
-- Flagging the product lets the inventory screen count them on their own
-- without separating them out of the stock figures.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS is_machine boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_products_is_machine ON public.products (id) WHERE is_machine;
