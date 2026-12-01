-- Deliveries-export imports: the source app's uuid, so re-importing skips rows already here.
ALTER TABLE shipments ADD COLUMN import_ref TEXT;
CREATE UNIQUE INDEX shipments_import_ref ON shipments (import_ref) WHERE import_ref IS NOT NULL;
