ALTER TABLE users
  ADD COLUMN password_version integer NOT NULL DEFAULT 0,
  ADD COLUMN password_reset_hash text,
  ADD COLUMN password_reset_expires_at timestamptz,
  ADD COLUMN password_reset_requested_at timestamptz;

CREATE UNIQUE INDEX users_password_reset_hash_key
  ON users (password_reset_hash) WHERE password_reset_hash IS NOT NULL;

ALTER TABLE sessions ADD COLUMN password_version integer NOT NULL DEFAULT 0;
