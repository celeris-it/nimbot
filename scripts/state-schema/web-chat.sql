CREATE UNIQUE INDEX IF NOT EXISTS tasks_web_request ON tasks(agent_id, web_request_id) WHERE platform = 'web';
CREATE INDEX IF NOT EXISTS tasks_chat ON tasks(agent_id, seq) WHERE (schedule_id IS NULL AND platform IN ('telegram', 'discord', 'web')) OR platform = 'web';
CREATE TABLE IF NOT EXISTS task_chat_notices (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS task_chat_notices_task ON task_chat_notices(task_id);
