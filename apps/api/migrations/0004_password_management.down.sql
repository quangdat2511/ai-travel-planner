-- Discard sessions revoked by a password change before removing version checks.
DELETE FROM sessions s USING users u WHERE s.user_id = u.id AND s.password_version <> u.password_version;
ALTER TABLE sessions DROP COLUMN password_version;
DROP INDEX users_password_reset_hash_key;
ALTER TABLE users
  DROP COLUMN password_version,
  DROP COLUMN password_reset_hash,
  DROP COLUMN password_reset_expires_at,
  DROP COLUMN password_reset_requested_at;
