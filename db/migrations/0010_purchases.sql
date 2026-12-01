CREATE TABLE IF NOT EXISTS myfp.purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES myfp.users(id) ON DELETE CASCADE,
  merchant text NOT NULL CHECK (char_length(merchant) BETWEEN 1 AND 120),
  order_number text CHECK (char_length(order_number) BETWEEN 1 AND 120),
  purchased_on date NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total numeric(16, 4) NOT NULL CHECK (total >= 0),
  shipping numeric(16, 4) CHECK (shipping >= 0),
  discount numeric(16, 4) CHECK (discount >= 0),
  payment_method text CHECK (char_length(payment_method) BETWEEN 1 AND 80),
  card_issuer text CHECK (char_length(card_issuer) BETWEEN 1 AND 80),
  card_last4 text CHECK (card_last4 ~ '^[0-9]{4}$'),
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 50),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS purchases_user_date_idx ON myfp.purchases (user_id, purchased_on DESC, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS purchases_order_key ON myfp.purchases (user_id, lower(merchant), lower(order_number)) WHERE order_number IS NOT NULL;

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'myfp_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON myfp.purchases TO myfp_app;
  END IF;
END
$grants$;
