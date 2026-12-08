ALTER TABLE contacts ADD COLUMN handoff_at INTEGER;
ALTER TABLE contacts ADD COLUMN handoff_reason TEXT CHECK(handoff_reason IS NULL OR length(handoff_reason) <= 500);
CREATE TABLE IF NOT EXISTS contact_messages (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK(direction IN ('in', 'out')),
  external_id TEXT,
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 4096),
  created_at INTEGER NOT NULL,
  UNIQUE(contact_id, external_id)
);
CREATE INDEX IF NOT EXISTS contact_messages_contact ON contact_messages(contact_id, created_at);
