ALTER TABLE plans
  ADD COLUMN agent_usage jsonb,
  ADD COLUMN confirmation_until timestamptz;
