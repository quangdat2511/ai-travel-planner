-- Migration 0007: the mode of a plan (#82, docs/contract/plans.md, section 5.4). A person builds
-- a manual plan. Every plan before this migration came from the agent.
ALTER TABLE plans
  ADD COLUMN mode text NOT NULL DEFAULT 'agent' CHECK (mode IN ('agent', 'manual'));
