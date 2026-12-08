CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  channel TEXT NOT NULL CHECK(channel IN ('telegram', 'discord', 'whatsapp')),
  platform_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '' CHECK(length(display_name) <= 128),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  blocked_at INTEGER,
  UNIQUE(agent_id, channel, platform_user_id)
);
