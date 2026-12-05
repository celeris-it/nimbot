ALTER TABLE tasks ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'build' CHECK(execution_mode IN ('plan', 'build'));
CREATE TABLE IF NOT EXISTS agent_execution_modes (agent_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('plan', 'build')));
