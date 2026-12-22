-- Migration 0009: reports of a problem on a stop (#83, docs/contract/reports.md). A report copies
-- the stop and keeps the id of the run that built the schedule.
CREATE TABLE plan_reports (
  id             text PRIMARY KEY,
  plan_id        text NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  trip_id        text NOT NULL,
  group_id       text NOT NULL,
  reporter_id    text NOT NULL,
  day_index      integer NOT NULL CHECK (day_index >= 0),
  stop_index     integer NOT NULL CHECK (stop_index >= 0),
  date           text NOT NULL,
  place_id       text NOT NULL,
  arrive         text NOT NULL,
  leave          text NOT NULL,
  reason         text NOT NULL CHECK (reason IN ('closed', 'wrong_price', 'too_far', 'not_a_fit')),
  note           text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  run_id         text,
  plan_revision  integer NOT NULL CHECK (plan_revision >= 1),
  created_at     timestamptz NOT NULL
);

CREATE INDEX plan_reports_plan_id_idx ON plan_reports (plan_id, created_at);
CREATE INDEX plan_reports_created_at_idx ON plan_reports (created_at);
