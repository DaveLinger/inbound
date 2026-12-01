-- What's in the box, as the native app read it from Amazon's page: a JSON array of
-- { name, quantity, image_url?, asin? }. NULL until an app reports items.
ALTER TABLE shipments ADD COLUMN items TEXT;
