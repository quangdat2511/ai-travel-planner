-- Migration 0008: editing a saved schedule together (#82, docs/contract/plans.md, section 5.8).
-- Each write of a plan adds 1 to revision. An edit from an old revision is refused.
ALTER TABLE plans
  ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  ADD COLUMN updated_by text;
UPDATE plans SET updated_by = created_by;
ALTER TABLE plans ALTER COLUMN updated_by SET NOT NULL;
