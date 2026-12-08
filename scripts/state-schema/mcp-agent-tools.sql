CREATE TABLE IF NOT EXISTS mcp_agent_tool_grants (
  agent_id TEXT NOT NULL,
  definition_id TEXT NOT NULL REFERENCES mcp_definitions(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  PRIMARY KEY (agent_id, definition_id, tool_name)
);
