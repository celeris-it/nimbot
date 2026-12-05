CREATE TABLE IF NOT EXISTS web_chat_files (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK(direction IN ('input', 'output')),
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size BETWEEN 0 AND 10485760),
  ordinal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(task_id, direction, ordinal)
);
CREATE INDEX IF NOT EXISTS web_chat_files_task ON web_chat_files(task_id, direction, ordinal);
CREATE INDEX IF NOT EXISTS web_chat_files_expiry ON web_chat_files(created_at) WHERE task_id IS NULL;
CREATE TABLE IF NOT EXISTS web_chat_exports (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0, 1))
);
