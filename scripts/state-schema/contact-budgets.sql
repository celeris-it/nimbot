ALTER TABLE agents ADD COLUMN contact_token_budget INTEGER CHECK(contact_token_budget IS NULL OR contact_token_budget > 0);
ALTER TABLE agents ADD COLUMN contacts_token_budget INTEGER CHECK(contacts_token_budget IS NULL OR contacts_token_budget > 0);
