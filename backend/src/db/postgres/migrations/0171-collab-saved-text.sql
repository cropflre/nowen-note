-- Collaboration snapshot schema parity; SQLite remains the runtime store.
ALTER TABLE note_ysnapshots ADD COLUMN IF NOT EXISTS "savedHash" TEXT;
