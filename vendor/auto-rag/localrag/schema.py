"""SQLite schema and metadata helpers.

Tables
  meta       key/value: model, dim, dtype, chunker, retriever, corpus statistics
  documents  one row per source file, with a content hash for change detection
  chunks     chunk text with character offsets into the source file
  vectors    one embedding per chunk (BLOB)               [dense / hnsw / hybrid only]
  postings   term -> (chunk, term frequency) for BM25     [bm25 / hybrid only]
  memories   structured facts, preferences, decisions and reusable knowledge
  entities   normalized people, organisations, projects and other named concepts
  relationships  subject-predicate-object links to memory records
  memory_sources  provenance links from memories to original source passages
  memory_vectors  local embeddings for semantic memory retrieval
  memory_versions  prior memory states retained for audit/history
"""
import json
from datetime import datetime, timezone

from .config import STORE_SCHEMA_VERSION

BASE_SCHEMA = """
CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE documents (
    id       INTEGER PRIMARY KEY,
    path     TEXT NOT NULL UNIQUE,
    sha256   TEXT NOT NULL,
    n_chunks INTEGER NOT NULL
);
CREATE TABLE chunks (
    id         INTEGER PRIMARY KEY,
    doc_id     INTEGER NOT NULL REFERENCES documents(id),
    ord        INTEGER NOT NULL,
    char_start INTEGER NOT NULL,
    char_end   INTEGER NOT NULL,
    text       TEXT NOT NULL,
    n_tokens   INTEGER NOT NULL
);
CREATE INDEX chunks_doc ON chunks(doc_id);
"""

VECTORS_SCHEMA = """
CREATE TABLE vectors (
    chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id),
    vec      BLOB NOT NULL
);
"""

POSTINGS_SCHEMA = """
CREATE TABLE postings (
    term     TEXT NOT NULL,
    chunk_id INTEGER NOT NULL,
    tf       INTEGER NOT NULL,
    PRIMARY KEY (term, chunk_id)
) WITHOUT ROWID;
"""

MEMORY_SCHEMA = """
CREATE TABLE memories (
    id INTEGER PRIMARY KEY,
    text TEXT NOT NULL,
    category TEXT NOT NULL,
    confidence REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    subject TEXT NOT NULL DEFAULT '',
    predicate TEXT NOT NULL DEFAULT '',
    object TEXT NOT NULL DEFAULT '',
    subject_norm TEXT NOT NULL DEFAULT '',
    predicate_norm TEXT NOT NULL DEFAULT '',
    object_norm TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL UNIQUE,
    extractor_model TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX memories_status_category ON memories(status, category);
CREATE INDEX memories_fact_key ON memories(subject_norm, predicate_norm, object_norm);
CREATE TABLE entities (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(normalized_name, entity_type)
);
CREATE INDEX entities_name ON entities(normalized_name);
CREATE TABLE memory_entities (
    memory_id INTEGER NOT NULL REFERENCES memories(id),
    entity_id INTEGER NOT NULL REFERENCES entities(id),
    role TEXT NOT NULL DEFAULT 'mentioned',
    PRIMARY KEY(memory_id, entity_id, role)
) WITHOUT ROWID;
CREATE INDEX memory_entities_entity ON memory_entities(entity_id, memory_id);
CREATE TABLE relationships (
    id INTEGER PRIMARY KEY,
    memory_id INTEGER NOT NULL REFERENCES memories(id),
    subject_entity_id INTEGER NOT NULL REFERENCES entities(id),
    predicate TEXT NOT NULL,
    object_entity_id INTEGER REFERENCES entities(id),
    object_text TEXT,
    confidence REAL NOT NULL DEFAULT 0.5,
    UNIQUE(memory_id, subject_entity_id, predicate, object_text)
);
CREATE INDEX relationships_subject ON relationships(subject_entity_id, predicate);
CREATE INDEX relationships_object ON relationships(object_entity_id, predicate);
CREATE TABLE memory_sources (
    id INTEGER PRIMARY KEY,
    memory_id INTEGER NOT NULL REFERENCES memories(id),
    document_path TEXT NOT NULL,
    document_sha256 TEXT NOT NULL,
    chunk_id INTEGER NOT NULL,
    char_start INTEGER NOT NULL,
    char_end INTEGER NOT NULL,
    excerpt TEXT NOT NULL,
    is_current INTEGER NOT NULL DEFAULT 1,
    source_reliability REAL,
    created_at TEXT NOT NULL,
    UNIQUE(memory_id, document_path, document_sha256, chunk_id)
);
CREATE INDEX memory_sources_current ON memory_sources(memory_id, is_current);
CREATE INDEX memory_sources_path ON memory_sources(document_path, is_current);
CREATE TABLE memory_vectors (
    memory_id INTEGER PRIMARY KEY REFERENCES memories(id),
    vec BLOB NOT NULL
);
CREATE TABLE memory_postings (
    term TEXT NOT NULL,
    memory_id INTEGER NOT NULL REFERENCES memories(id),
    tf INTEGER NOT NULL,
    PRIMARY KEY(term, memory_id)
) WITHOUT ROWID;
CREATE INDEX memory_postings_memory ON memory_postings(memory_id);
CREATE TABLE memory_versions (
    id INTEGER PRIMARY KEY,
    memory_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    category TEXT NOT NULL,
    confidence REAL NOT NULL,
    status TEXT NOT NULL,
    subject TEXT NOT NULL,
    predicate TEXT NOT NULL,
    object TEXT NOT NULL,
    changed_at TEXT NOT NULL,
    change_reason TEXT NOT NULL
);
CREATE INDEX memory_versions_memory ON memory_versions(memory_id, changed_at);
CREATE TABLE memory_suppressions (
    content_hash TEXT PRIMARY KEY,
    memory_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


def create_schema(conn, plan):
    conn.executescript(BASE_SCHEMA)
    # Structured memory is always available, even for BM25-only document search.
    conn.executescript(MEMORY_SCHEMA)
    if "vectors" in plan.components:
        conn.executescript(VECTORS_SCHEMA)
    if "postings" in plan.components:
        conn.executescript(POSTINGS_SCHEMA)


def set_meta(conn, values):
    conn.executemany(
        "INSERT INTO meta(key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [(k, str(v)) for k, v in values.items()],
    )


def get_meta(conn):
    return dict(conn.execute("SELECT key, value FROM meta"))


def plan_meta(cfg, plan):
    """Metadata describing the configuration this store was built with."""
    return {
        "schema_version": STORE_SCHEMA_VERSION,
        "memory_enabled": cfg.get("memory_enabled", True),
        "memory_model": cfg.get("memory_model", ""),
        "embed_model": cfg["embed_model"],
        "chunker": cfg["chunker"],
        "chunk_size": cfg["chunk_size"],
        "chunk_overlap_percent": cfg.get("chunk_overlap_percent", 17),
        "retriever": cfg["retriever"],
        "components": ",".join(plan.components),
        "vector_backend": ("hnswlib" if plan.retriever == "hnsw"
                           else "sqlite_exact" if "vectors" in plan.components
                           else "none"),
        "vector_dtype": plan.vector_dtype or "none",
        "memory_vector_dtype": plan.memory_vector_dtype or "float32",
        "memory_hnsw": bool(plan.memory_hnsw),
        "dim": plan.dim if plan.dim is not None else 0,
        "config": json.dumps(cfg),
    }


def touch_stats(conn):
    """Refresh corpus statistics used by BM25 and by `info`."""
    n_chunks, total_tokens = conn.execute(
        "SELECT COUNT(*), COALESCE(SUM(n_tokens), 0) FROM chunks").fetchone()
    n_docs = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
    has_memories = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'").fetchone()
    if has_memories:
        n_memories, active_memories = conn.execute(
            "SELECT COUNT(*), SUM(CASE WHEN status IN ('active','contested') THEN 1 ELSE 0 END) "
            "FROM memories").fetchone()
        n_entities = conn.execute("SELECT COUNT(*) FROM entities").fetchone()[0]
        n_relationships = conn.execute("SELECT COUNT(*) FROM relationships").fetchone()[0]
    else:
        n_memories = active_memories = n_entities = n_relationships = 0
    set_meta(conn, {
        "n_chunks": n_chunks,
        "n_docs": n_docs,
        "n_memories": n_memories or 0,
        "active_memories": active_memories or 0,
        "n_entities": n_entities,
        "n_relationships": n_relationships,
        "avg_tokens": (total_tokens / n_chunks) if n_chunks else 1.0,
        "built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    })
