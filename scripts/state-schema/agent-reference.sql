ALTER TABLE agents ADD COLUMN reference_text TEXT NOT NULL DEFAULT '' CHECK(length(reference_text) <= 32000);
