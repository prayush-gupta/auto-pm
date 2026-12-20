-- Optional acceleration in the same RLS-protected database. Requires an
-- operator-qualified pgvector installation; never installs another service.
BEGIN;
DO $$ BEGIN
 IF to_regtype('public.vector') IS NULL THEN RAISE EXCEPTION 'Qualified pgvector extension required'; END IF;
END $$;
ALTER TABLE rag.chunks ADD COLUMN IF NOT EXISTS embedding_vector public.vector
 GENERATED ALWAYS AS ((embedding::text)::public.vector) STORED;
SET LOCAL maintenance_work_mem='128MB';
CREATE INDEX IF NOT EXISTS rag_chunk_ann_768 ON rag.chunks USING hnsw
 ((embedding_vector::public.vector(768)) public.vector_cosine_ops)
 WHERE public.vector_dims(embedding_vector)=768;
COMMIT;
