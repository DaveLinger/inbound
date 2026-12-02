-- Push notifications through the Inbound relay.

-- One row per app install that turned notifications on. `handle` comes from the relay
-- (the device token, sealed); `prefs` is the app's choices as JSON (see notify-core.ts).
CREATE TABLE devices (
  handle      TEXT PRIMARY KEY,
  name        TEXT,
  prefs       TEXT NOT NULL,
  last_error  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- What each package looked like when we last notified about it, so a change is noticed
-- once no matter which path made it (carrier poll, email, the app). Keyed by shipment id,
-- or "client:amazon" for the Amazon session.
CREATE TABLE notify_state (
  key       TEXT PRIMARY KEY,
  status    TEXT,
  eta_date  TEXT
);
-- Start from today's state, so turning this on doesn't announce every existing package.
INSERT INTO notify_state (key, status, eta_date) SELECT id, status, eta_date FROM shipments;
INSERT INTO notify_state (key, status) SELECT 'client:' || key, value FROM client_state;

-- Notifications held back by a device's quiet hours, sent together when they end.
CREATE TABLE pending_notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  handle      TEXT NOT NULL REFERENCES devices(handle) ON DELETE CASCADE,
  event       TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX pending_by_handle ON pending_notifications (handle);
