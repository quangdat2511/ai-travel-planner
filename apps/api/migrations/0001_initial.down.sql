-- Reverts migration 0001. It deletes every account, session, group and user place.

DROP TABLE user_places;
DROP TABLE group_members;
DROP TABLE groups;
DROP TABLE sessions;
DROP TABLE users;
