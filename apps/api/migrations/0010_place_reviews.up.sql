-- Migration 0010: 1-5 star reviews on places, gated on check-in (#85, docs/contract/user-places.md).
CREATE TABLE place_reviews (
  id         text PRIMARY KEY,
  place_id   text NOT NULL CHECK (place_id ~ '^[a-z0-9-]{1,64}$'),
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rating     integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    text CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (user_id, place_id)
);

CREATE INDEX place_reviews_place_id_idx ON place_reviews (place_id, updated_at DESC, id);
