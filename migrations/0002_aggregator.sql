-- Which aggregator (if any) tracks this number because the carrier's own API can't.
ALTER TABLE shipments ADD COLUMN aggregator TEXT;
