-- Migration 0012: travel moments, admin-approved business ads, likes and comments (#84, docs/contract/posts.md).

CREATE TABLE posts (
  id               text PRIMARY KEY,
  author_id        text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('moment', 'ad')),
  status           text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  content          text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
  place_id         text CHECK (place_id IS NULL OR place_id ~ '^[a-z0-9-]{1,64}$'),
  photo_url        text CHECK (photo_url IS NULL OR char_length(photo_url) BETWEEN 1 AND 500),
  reviewed_by      text REFERENCES users (id) ON DELETE SET NULL,
  reviewed_at      timestamptz,
  rejection_reason text CHECK (rejection_reason IS NULL OR char_length(rejection_reason) BETWEEN 1 AND 500),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX posts_status_created_idx ON posts (status, created_at DESC, id);
CREATE INDEX posts_author_created_idx ON posts (author_id, created_at DESC, id);

CREATE TABLE post_likes (
  post_id    text NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE post_comments (
  id         text PRIMARY KEY,
  post_id    text NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  author_id  text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  content    text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX post_comments_post_created_idx ON post_comments (post_id, created_at ASC, id);
