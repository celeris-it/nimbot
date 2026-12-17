ALTER TABLE agents ADD COLUMN owner_user_id TEXT CHECK(owner_user_id IS NULL OR length(owner_user_id) = 36);
ALTER TABLE agents ADD COLUMN can_create_agents INTEGER NOT NULL DEFAULT 0 CHECK(can_create_agents IN (0, 1));
ALTER TABLE agents ADD COLUMN created_by_agent_id TEXT;
ALTER TABLE agents ADD COLUMN created_by_task_id TEXT;
ALTER TABLE agents ADD COLUMN created_by_invocation_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS agents_created_by_invocation ON agents(created_by_task_id, created_by_invocation_id) WHERE created_by_invocation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agents_owner_user ON agents(owner_user_id);
