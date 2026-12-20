BEGIN;
-- Existing hashed chunk IDs cannot establish order. Unknown legacy locations
-- remain NULL until an authorised rebuild; never infer positions from hashes.
ALTER TABLE rag.chunks ADD COLUMN IF NOT EXISTS position integer CHECK(position>=0);
ALTER TABLE rag.chunks ADD COLUMN IF NOT EXISTS heading text;
ALTER TABLE rag.chunks ADD COLUMN IF NOT EXISTS start_line integer CHECK(start_line>=1);
COMMIT;
