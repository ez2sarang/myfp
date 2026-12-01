CREATE TABLE IF NOT EXISTS myfp.shopit_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES myfp.users(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS shopit_connections_user_idx ON myfp.shopit_connections (user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS myfp.shopit_seen_orders (
  user_id uuid NOT NULL REFERENCES myfp.users(id) ON DELETE CASCADE,
  receipt_hash text NOT NULL CHECK (receipt_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (user_id, receipt_hash)
);

ALTER TABLE myfp.purchases ADD COLUMN IF NOT EXISTS shopit_label text CHECK (char_length(shopit_label) BETWEEN 1 AND 40);

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'myfp_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON myfp.shopit_connections TO myfp_app;
    GRANT SELECT, INSERT, DELETE ON myfp.shopit_seen_orders TO myfp_app;
  END IF;
END
$grants$;
