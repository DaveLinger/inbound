-- Keys and setup values entered in the apps (src/worker/settings.ts). Keys are encrypted.
-- Worker secrets and vars still win over anything here.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
