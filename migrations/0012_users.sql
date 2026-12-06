-- People on this server. A self-hosted server has one, the owner (id 1), and every existing row
-- is theirs. More people come with the sharing work in docs/multi-user.md.
CREATE TABLE users (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  is_owner    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  disabled_at TEXT
);
INSERT INTO users (id, name, is_owner, created_at) VALUES (1, '', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

ALTER TABLE shipments ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE emails ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE devices ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_usage ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;

-- One package per number per person: two people can track the same box.
DROP INDEX shipments_tracking;
CREATE UNIQUE INDEX shipments_tracking ON shipments (user_id, carrier, tracking_number) WHERE tracking_number IS NOT NULL;
DROP INDEX shipments_import_ref;
CREATE UNIQUE INDEX shipments_import_ref ON shipments (user_id, import_ref) WHERE import_ref IS NOT NULL;
CREATE INDEX shipments_user ON shipments (user_id, archived_at);
CREATE INDEX emails_user ON emails (user_id, received_at);

-- Keyed by person as well as name.
CREATE TABLE settings_new (
  user_id    INTEGER NOT NULL DEFAULT 1,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT INTO settings_new (user_id, key, value, updated_at) SELECT 1, key, value, updated_at FROM settings;
DROP TABLE settings;
ALTER TABLE settings_new RENAME TO settings;

CREATE TABLE client_state_new (
  user_id    INTEGER NOT NULL DEFAULT 1,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  detail     TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT INTO client_state_new (user_id, key, value, detail, updated_at) SELECT 1, key, value, detail, updated_at FROM client_state;
DROP TABLE client_state;
ALTER TABLE client_state_new RENAME TO client_state;

CREATE TABLE notify_state_new (
  user_id  INTEGER NOT NULL DEFAULT 1,
  key      TEXT NOT NULL,
  status   TEXT,
  eta_date TEXT,
  PRIMARY KEY (user_id, key)
);
INSERT INTO notify_state_new (user_id, key, status, eta_date) SELECT 1, key, status, eta_date FROM notify_state;
DROP TABLE notify_state;
ALTER TABLE notify_state_new RENAME TO notify_state;
