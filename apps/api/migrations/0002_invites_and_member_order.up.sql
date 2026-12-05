-- Migration 0002: the invite links of groups (docs/contract/groups.md, section 3), and the order in
-- which members join a group (section 2).

-- The token is never stored. token_hash is its SHA-256, in hex.
CREATE TABLE group_invites (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  group_id   text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  created_by text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX group_invites_group_id_idx ON group_invites (group_id);

-- Two members can join in the same millisecond, so joined_at alone does not give the order of
-- joining. join_order grows with each new member row.
ALTER TABLE group_members ADD COLUMN join_order bigint GENERATED ALWAYS AS IDENTITY;
