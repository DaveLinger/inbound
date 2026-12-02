-- Carriers Inbound can't track (DHL, OnTrac, …): the name to show. `carrier` stays NULL for
-- these, so they're never polled; the apps show them in gray.
ALTER TABLE shipments ADD COLUMN carrier_name TEXT;
