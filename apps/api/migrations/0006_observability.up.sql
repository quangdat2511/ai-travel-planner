-- Migration 0006: logs, agent runs and alerts for the ops pages (#81, docs/contract/ops.md).
-- A row holds ids, names of tools and rules, counts and durations. Never a prompt, a person's
-- name or an email address.

CREATE TABLE ops_logs (
  id       bigserial PRIMARY KEY,
  time     timestamptz NOT NULL,
  level    text NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  service  text NOT NULL,
  event    text NOT NULL,
  plan_id  text,
  run_id   text,
  message  text NOT NULL,
  attrs    jsonb NOT NULL DEFAULT '{}'
);

CREATE INDEX ops_logs_plan_id_idx ON ops_logs (plan_id, time);
CREATE INDEX ops_logs_run_id_idx ON ops_logs (run_id, time);
CREATE INDEX ops_logs_time_idx ON ops_logs (time);

CREATE TABLE ops_runs (
  run_id             text PRIMARY KEY,
  plan_id            text NOT NULL,
  phase              text NOT NULL CHECK (phase IN ('propose_places', 'build_schedule', 'save')),
  mode               text NOT NULL CHECK (mode IN ('agent', 'manual')),
  started_at         timestamptz NOT NULL,
  duration_ms        integer NOT NULL CHECK (duration_ms >= 0),
  model              text,
  outcome            text NOT NULL CHECK (outcome IN ('ok', 'limit', 'error')),
  error_code         text,
  limit_reached      text CHECK (limit_reached IN ('tool_calls', 'timeout', 'repair_rounds')),
  tool_calls         integer NOT NULL,
  tool_calls_ok      integer NOT NULL,
  repair_rounds      integer NOT NULL,
  blocked_violations integer NOT NULL,
  input_tokens       integer NOT NULL,
  output_tokens      integer NOT NULL,
  cost_usd           double precision NOT NULL,
  steps              jsonb NOT NULL
);

CREATE INDEX ops_runs_plan_id_idx ON ops_runs (plan_id, started_at);
CREATE INDEX ops_runs_started_at_idx ON ops_runs (started_at);

CREATE TABLE ops_alerts (
  id          text PRIMARY KEY,
  rule        text NOT NULL,
  fired_at    timestamptz NOT NULL,
  resolved_at timestamptz,
  observed    double precision NOT NULL,
  threshold   double precision NOT NULL,
  window_runs integer NOT NULL,
  notified    boolean NOT NULL DEFAULT false,
  message     text NOT NULL
);

CREATE INDEX ops_alerts_fired_at_idx ON ops_alerts (fired_at);
