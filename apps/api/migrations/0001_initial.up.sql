-- Migration 0001: accounts, sessions, groups and their members, and the places of each user.
-- docs/decisions/0001-database.md gives the rules of the schema.

-- An id is 1 to 64 characters from a-z, 0-9 and '-', as in docs/contract/get-places.md.

CREATE TABLE users (
  id            text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,64}$'),
  email         text NOT NULL,
  display_name  text NOT NULL,
  -- A slow hash (#10). The password itself is never stored.
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'traveler' CHECK (role IN ('traveler', 'business', 'admin')),
  -- Values from the interest list of the dataset. The API checks them.
  interests     text[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One account per email, whatever the letter case.
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- The token is never stored. token_hash is its SHA-256, in hex.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE groups (
  id         text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,64}$'),
  name       text NOT NULL,
  owner_id   text NOT NULL REFERENCES users (id),
  -- The total budget of the group, in dong. NULL means that nobody set it yet.
  budget_vnd integer CHECK (budget_vnd >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE group_members (
  group_id         text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id          text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- The spending cap of the member, in dong. Only the member sets it (rule P1).
  -- NULL means that the member did not set it yet.
  spending_cap_vnd integer CHECK (spending_cap_vnd >= 0),
  joined_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX group_members_user_id_idx ON group_members (user_id);

-- place_id names a place of data/places.json. The places are not in the database.
CREATE TABLE user_places (
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  place_id   text NOT NULL CHECK (place_id ~ '^[a-z0-9-]{1,64}$'),
  kind       text NOT NULL CHECK (kind IN ('visited', 'want_to_go')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, place_id, kind)
);
