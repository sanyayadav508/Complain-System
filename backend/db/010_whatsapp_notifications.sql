-- WhatsApp notifications, phone verification and delivery tracking.

-- A mobile number is only used for WhatsApp once the citizen has proved they
-- control it. Existing accounts start unverified and can verify from Settings.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;

CREATE INDEX IF NOT EXISTS users_phone_verified_idx
  ON users (phone_verified) WHERE role = 'user';

-- One-time codes are stored hashed, single-use and time limited.
CREATE TABLE IF NOT EXISTS phone_otps (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  phone_digits text NOT NULL,
  code_hash text NOT NULL,
  purpose text NOT NULL DEFAULT 'registration',
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT phone_otps_purpose_check
    CHECK (purpose IN ('registration', 'profile', 'login')),
  CONSTRAINT phone_otps_attempts_check CHECK (attempts >= 0),
  CONSTRAINT phone_otps_phone_check CHECK (phone_digits ~ '^[0-9]{10,15}$')
);

CREATE INDEX IF NOT EXISTS phone_otps_lookup_idx
  ON phone_otps (phone_digits, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS phone_otps_expiry_idx
  ON phone_otps (expires_at) WHERE consumed_at IS NULL;

-- Every WhatsApp message is written here first, then delivered by the worker.
-- `dedupe_key` prevents the same workflow event from producing two messages.
CREATE TABLE IF NOT EXISTS whatsapp_outbox (
  id bigserial PRIMARY KEY,
  to_phone text NOT NULL,
  template_key text NOT NULL,
  body text NOT NULL DEFAULT '',
  variables jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued',
  provider text NOT NULL DEFAULT '',
  provider_message_id text NOT NULL DEFAULT '',
  error text NOT NULL DEFAULT '',
  attempts integer NOT NULL DEFAULT 0,
  dedupe_key text,
  complaint_id text REFERENCES complaints(id) ON DELETE SET NULL,
  user_id text REFERENCES users(id) ON DELETE SET NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  CONSTRAINT whatsapp_outbox_status_check
    CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped')),
  CONSTRAINT whatsapp_outbox_attempts_check CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_outbox_dedupe_unique
  ON whatsapp_outbox (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS whatsapp_outbox_status_idx
  ON whatsapp_outbox (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS whatsapp_outbox_created_idx
  ON whatsapp_outbox (created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_outbox_complaint_idx
  ON whatsapp_outbox (complaint_id);

-- Provider credentials are optional in the database. Environment variables are
-- the preferred source; a token saved here is encrypted with the same key
-- material as the Aadhaar vault and never returned by the API.
CREATE TABLE IF NOT EXISTS whatsapp_credentials (
  id integer PRIMARY KEY DEFAULT 1,
  access_token text NOT NULL DEFAULT '',
  phone_number_id text NOT NULL DEFAULT '',
  api_url text NOT NULL DEFAULT '',
  verify_token text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_credentials_single_row CHECK (id = 1)
);
