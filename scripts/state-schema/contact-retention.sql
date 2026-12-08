ALTER TABLE agents ADD COLUMN contact_retention_days INTEGER CHECK(contact_retention_days IS NULL OR contact_retention_days BETWEEN 1 AND 3650);
