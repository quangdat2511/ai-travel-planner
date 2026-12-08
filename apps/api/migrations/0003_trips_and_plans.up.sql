-- Migration 0003: trips and plans for two-step confirmation and Save (#14).

CREATE TABLE trips (
  id         text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,64}$'),
  group_id   text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  title      text NOT NULL,
  start_date text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  end_date   text NOT NULL CHECK (end_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by text NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX trips_group_id_idx ON trips (group_id, created_at);

CREATE TABLE plans (
  id                text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,64}$'),
  trip_id           text NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  group_id          text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  created_by        text NOT NULL REFERENCES users (id),
  status            text NOT NULL CHECK (status IN ('proposed', 'draft', 'saved')),
  prompt            text,
  idempotency_key   text,
  request_hash      text,
  proposed_places   jsonb NOT NULL,
  day_frame         text,
  pinned_place_ids  text[] NOT NULL DEFAULT '{}',
  removed_place_ids text[] NOT NULL DEFAULT '{}',
  schedule          jsonb,
  cost              jsonb,
  warnings          text[] NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  saved_at          timestamptz
);

CREATE INDEX plans_trip_id_idx ON plans (trip_id, created_at);

CREATE UNIQUE INDEX plans_idempotency_idx
  ON plans (trip_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
