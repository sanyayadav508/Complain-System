-- 009 Google Sign-In for citizen accounts.
-- Additive only: existing email/password accounts keep working. `auth_provider`
-- records how the account was created; linking a Google identity to an existing
-- email account leaves the password login intact.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS google_id text,
  ADD COLUMN IF NOT EXISTS auth_provider text NOT NULL DEFAULT 'Email',
  ADD COLUMN IF NOT EXISTS profile_photo text NOT NULL DEFAULT '';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_auth_provider_check;
ALTER TABLE users
  ADD CONSTRAINT users_auth_provider_check
  CHECK (auth_provider IN ('Email', 'Google'));

-- A Google subject ID may only belong to one account. Existing email accounts
-- are linked by their verified email instead of creating a duplicate row.
CREATE UNIQUE INDEX IF NOT EXISTS users_google_id_unique
  ON users (google_id)
  WHERE google_id IS NOT NULL AND google_id <> '';

UPDATE users
SET auth_provider = 'Email'
WHERE auth_provider IS NULL OR auth_provider = '';
