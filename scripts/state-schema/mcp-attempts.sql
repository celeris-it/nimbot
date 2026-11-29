CREATE TABLE IF NOT EXISTS mcp_attempts (
  attempt_id TEXT PRIMARY KEY,
  integration_id TEXT,
  revision INTEGER,
  transport TEXT NOT NULL,
  operation TEXT NOT NULL,
  tool_name TEXT,
  agent_id TEXT,
  task_id TEXT,
  invocation_id TEXT,
  started_at INTEGER NOT NULL,
  elapsed_ms INTEGER,
  stage TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('pending','succeeded','failed','cancelled','interrupted')),
  diagnostic_json TEXT
);
CREATE INDEX IF NOT EXISTS mcp_attempts_history ON mcp_attempts(integration_id, started_at DESC, attempt_id DESC);
CREATE INDEX IF NOT EXISTS mcp_attempts_retention ON mcp_attempts(started_at DESC, attempt_id DESC);
