-- Updates pushed by the native apps (Amazon order pages read on the device).
-- When an app last checked this package, and why it couldn't, if it couldn't.
ALTER TABLE shipments ADD COLUMN client_checked_at TEXT;
ALTER TABLE shipments ADD COLUMN client_error TEXT;
-- Set when you rename a package, so an app's item name never overwrites your title.
ALTER TABLE shipments ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0;

-- Small per-source state reported by the apps, e.g. key 'amazon' = signed_in | signed_out | challenge.
CREATE TABLE client_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  detail     TEXT,
  updated_at TEXT NOT NULL
);
