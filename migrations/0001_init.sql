-- Inbound core schema.

CREATE TABLE shipments (
  id               TEXT PRIMARY KEY,              -- uuid
  title            TEXT NOT NULL,
  carrier          TEXT,                          -- ups | fedex | usps | NULL (unknown)
  tracking_number  TEXT,
  direction        TEXT NOT NULL DEFAULT 'inbound',   -- inbound | outbound
  category         TEXT,                          -- return | sale | gift | warranty | personal | other
  merchant         TEXT,
  counterparty     TEXT,                          -- recipient (outbound) or sender
  order_number     TEXT,
  status           TEXT NOT NULL DEFAULT 'unknown',
  status_text      TEXT,
  eta_date         TEXT,                          -- YYYY-MM-DD
  eta_window       TEXT,
  eta_source       TEXT,                          -- carrier | email | manual
  delivered_at     TEXT,
  last_location    TEXT,
  last_event_at    TEXT,
  carrier_url      TEXT,
  needs_review     INTEGER NOT NULL DEFAULT 0,    -- low-confidence parse
  created_via      TEXT NOT NULL,                 -- email | app | mcp | api
  source_email_id  TEXT,
  linked_shipment_id TEXT,
  next_poll_at     TEXT,                          -- ISO; NULL = don't poll
  last_polled_at   TEXT,
  last_poll_error  TEXT,
  archived_at      TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX shipments_tracking ON shipments (carrier, tracking_number)
  WHERE tracking_number IS NOT NULL;
CREATE INDEX shipments_poll ON shipments (next_poll_at) WHERE archived_at IS NULL;

CREATE TABLE events (
  shipment_id  TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  timestamp    TEXT NOT NULL,
  status       TEXT NOT NULL,
  description  TEXT NOT NULL,
  location     TEXT,
  carrier_code TEXT,
  source       TEXT NOT NULL DEFAULT 'carrier',   -- carrier | email
  PRIMARY KEY (shipment_id, timestamp, description)
);

CREATE TABLE emails (
  id              TEXT PRIMARY KEY,
  received_at     TEXT NOT NULL,
  envelope_from   TEXT,
  from_header     TEXT,
  subject         TEXT,
  text_body       TEXT,                          -- truncated plain text
  parse_kind      TEXT,                          -- which parser handled it
  parse_result    TEXT,                          -- JSON
  outcome         TEXT NOT NULL                  -- created | updated | ignored | rejected | verification | error
);
CREATE INDEX emails_received ON emails (received_at);
