ALTER TABLE agents ADD COLUMN global_listening INTEGER NOT NULL DEFAULT 0 CHECK(global_listening IN (0, 1));
