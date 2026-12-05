-- Reverts migration 0002. It deletes every invite link and the order of joining.

ALTER TABLE group_members DROP COLUMN join_order;
DROP TABLE group_invites;
