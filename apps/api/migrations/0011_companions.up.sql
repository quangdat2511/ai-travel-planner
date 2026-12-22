-- Migration 0010: travel companions opt-in, blocks and reports (docs/contract/companions.md).

CREATE TABLE companion_profiles (
  user_id    text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  opted_in   boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE companion_blocks (
  blocker_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  blocked_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE INDEX companion_blocks_blocked_idx ON companion_blocks (blocked_id);

CREATE TABLE companion_reports (
  id          text PRIMARY KEY,
  reporter_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reported_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reason      text NOT NULL CHECK (reason IN ('spam', 'harassment', 'inappropriate', 'fake_profile', 'other')),
  note        text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (reporter_id <> reported_id)
);

CREATE INDEX companion_reports_created_at_idx ON companion_reports (created_at);
