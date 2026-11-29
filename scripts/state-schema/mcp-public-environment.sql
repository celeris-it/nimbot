ALTER TABLE mcp_definitions ADD COLUMN public_environment_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(public_environment_json) AND json_type(public_environment_json) = 'object');
