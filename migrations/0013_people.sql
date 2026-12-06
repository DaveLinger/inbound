-- Sharing a server (docs/multi-user.md, phase 2): how people sign in, their forwarding
-- addresses, invites, and sign-ins per device.
ALTER TABLE users ADD COLUMN apple_sub TEXT;
ALTER TABLE users ADD COLUMN ingest_address TEXT;
-- SHA-256 of a password the server generated (long and random, so a fast hash is enough).
ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN last_seen_at TEXT;
CREATE UNIQUE INDEX users_apple_sub ON users (apple_sub) WHERE apple_sub IS NOT NULL;
CREATE UNIQUE INDEX users_ingest_address ON users (ingest_address) WHERE ingest_address IS NOT NULL;
CREATE UNIQUE INDEX users_password_hash ON users (password_hash) WHERE password_hash IS NOT NULL;

-- One per signed-in device. Only the SHA-256 of the token is kept.
CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        TEXT,
  created_at   TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX sessions_user ON sessions (user_id);

-- One-time codes the owner sends to someone so they can sign in the first time.
CREATE TABLE invites (
  code_hash  TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT
);
CREATE INDEX invites_user ON invites (user_id);
