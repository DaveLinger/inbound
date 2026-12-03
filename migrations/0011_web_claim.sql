-- When a device was handed this package's carrier page to read, other devices aren't given it
-- until this time, so an iPhone and a Mac asking at once don't both load the same page.
ALTER TABLE shipments ADD COLUMN client_claim_until TEXT;
