CREATE TABLE git_credentials (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  secret_ref TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1
);
