CREATE TABLE duel_rooms (
  code TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
