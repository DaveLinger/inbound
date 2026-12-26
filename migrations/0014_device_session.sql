-- The sign-in a device's notifications belong to. When that sign-in ends (signed out in the app,
-- or from another device), the device's row goes with it. NULL for the server password, which
-- has no session; the app removes its device itself.
ALTER TABLE devices ADD COLUMN session_hash TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE;
