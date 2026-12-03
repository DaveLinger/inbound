-- The email's own Message-ID, so the same email arriving twice (Gmail forwarding and the Gmail
-- script both set up, or the script re-sending after an error) is only read once.
ALTER TABLE emails ADD COLUMN message_id TEXT;
CREATE INDEX emails_message_id ON emails (message_id);
