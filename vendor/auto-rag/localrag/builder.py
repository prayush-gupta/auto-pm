"""Build or incrementally update the SQLite store for a folder."""
import hashlib
import json
import os
import sqlite3
import sys
import time
from collections import Counter
from pathlib import Path

from . import config
from .chunking import build_chunks
from .loaders import load_docs
from .ollama_client import Embedder
from .retrieval import tokenize
from .tuner import tune
from .plan import plan_storage
from .schema import create_schema, get_meta, plan_meta, set_meta, touch_stats

try:
    import numpy as np
except ImportError:
    np = None

try:  # optional: only needed for the `hnsw` approximate search mode
    import hnswlib
except ImportError:
    hnswlib = None

from . import settings
from .config import HNSW_INDEX_FILE, HNSW_SPACE, MEMORY_HNSW_INDEX_FILE

# Meta keys that must match for an existing store to be updated in place.
COMPATIBILITY_KEYS = ("embed_model", "chunker", "chunk_size", "chunk_overlap_percent",
                      "retriever", "vector_dtype", "memory_vector_dtype", "memory_enabled")


# meta key "memx:<path>" = hash of the document text memories were last extracted from.
_MEMX_PREFIX = "memx:"


def _memory_already_extracted(conn, path, sha):
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (_MEMX_PREFIX + path,)).fetchone()
    return bool(row) and row[0] == sha


def store_path(folder):
    return Path(folder) / config.WORK_DIR_NAME / config.STORE_FILE_NAME


def _sha256(text):
    return hashlib.sha256(text.encode("utf-8", errors="ignore")).hexdigest()


def _apply_write_pragmas(conn):
    """Apply WAL and performance pragmas to a SQLite connection used during build."""
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA temp_store=MEMORY")


def _load_config(folder, progress=None):
    best = Path(folder) / config.WORK_DIR_NAME / "best.json"
    if best.exists():
        return json.loads(best.read_text(encoding="utf-8"))
    print("No best.json found: tuning first.")
    return tune(folder, progress=progress)


def _compatible(db_file, expected_meta):
    try:
        conn = sqlite3.connect(str(db_file))
        try:
            meta = get_meta(conn)
        finally:
            conn.close()
    except sqlite3.Error:
        return False
    def stored_value(key):
        # v7.2 stores predate this metadata field; their fixed-window chunker
        # used the same 17% overlap now exposed by the UI.
        if key == "chunk_overlap_percent":
            return meta.get(key, "17")
        return meta.get(key)
    return (str(meta.get("schema_version")) == str(config.STORE_SCHEMA_VERSION)
            and all(str(stored_value(k)) == str(expected_meta[k]) for k in COMPATIBILITY_KEYS))


def _delete_chunks(conn, plan, doc_ids):
    """Remove every chunk (and its vectors / postings) belonging to `doc_ids`."""
    if not doc_ids:
        return
    conn.execute("CREATE TEMP TABLE dead(id INTEGER PRIMARY KEY)")
    for doc_id in doc_ids:
        conn.execute("INSERT INTO dead SELECT id FROM chunks WHERE doc_id = ?", (doc_id,))
    if "postings" in plan.components:
        conn.execute("DELETE FROM postings WHERE chunk_id IN (SELECT id FROM dead)")
    if "vectors" in plan.components:
        conn.execute("DELETE FROM vectors WHERE chunk_id IN (SELECT id FROM dead)")
    conn.execute("DELETE FROM chunks WHERE id IN (SELECT id FROM dead)")
    conn.execute("DROP TABLE dead")


def _insert_document(conn, plan, cfg, embedder, name, sha, chunks):
    row = conn.execute("SELECT id FROM documents WHERE path = ?", (name,)).fetchone()
    if row:
        doc_id = row[0]
        conn.execute("UPDATE documents SET sha256 = ?, n_chunks = ? WHERE id = ?",
                     (sha, len(chunks), doc_id))
    else:
        doc_id = conn.execute(
            "INSERT INTO documents(path, sha256, n_chunks) VALUES (?, ?, ?)",
            (name, sha, len(chunks))).lastrowid

    vectors = None
    if "vectors" in plan.components and chunks:
        vectors = embedder.embed(cfg["embed_model"], [c["text"] for c in chunks], "document")

    inserted_chunks = []
    for order, chunk in enumerate(chunks):
        tokens = tokenize(chunk["text"])
        chunk_id = conn.execute(
            "INSERT INTO chunks(doc_id, ord, char_start, char_end, text, n_tokens) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (doc_id, order, chunk["start"], chunk["end"], chunk["text"], len(tokens)),
        ).lastrowid
        if vectors is not None:
            blob = np.asarray(vectors[order], dtype=plan.vector_dtype).tobytes()
            conn.execute("INSERT INTO vectors(chunk_id, vec) VALUES (?, ?)", (chunk_id, blob))
        if "postings" in plan.components:
            conn.executemany(
                "INSERT INTO postings(term, chunk_id, tf) VALUES (?, ?, ?)",
                [(term, chunk_id, tf) for term, tf in Counter(tokens).items()])
        inserted_chunks.append({"id": chunk_id, "char_start": chunk["start"],
                                "char_end": chunk["end"], "text": chunk["text"]})
    return inserted_chunks


def _sync(conn, plan, cfg, embedder, docs, work_item_chunks, memory_model=None,
          memory_enabled=True, progress=None):
    """Bring the database in line with `docs`.

    Only new and changed documents are (re)chunked, embedded and memory-extracted.
    Unchanged documents reuse their existing chunks, vectors and memories.
    `work_item_chunks` maps document path -> chunk list for new+changed docs only.
    Returns a change summary.
    """
    existing = {path: (doc_id, sha) for doc_id, path, sha in
                conn.execute("SELECT id, path, sha256 FROM documents")}
    hashes = {name: _sha256(text) for name, text in docs.items()}

    removed = [p for p in existing if p not in docs]
    new = [n for n in docs if n not in existing]
    changed = [n for n in docs if n in existing and existing[n][1] != hashes[n]]
    unchanged = len(docs) - len(new) - len(changed)

    # Preserve memory provenance even when extraction/retrieval is temporarily disabled.
    # Otherwise a later re-enable could treat claims from edited files as current.
    has_memory = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_sources'").fetchone()
    if has_memory:
        from .memory import mark_document_memories_stale
        for path in removed + changed:
            mark_document_memories_stale(conn, path)

    # Removed documents go first. Changed ones are deleted and re-inserted together,
    # one document per transaction below, so an interrupted build never leaves a
    # document without chunks (its stored hash still marks it as needing work).
    _delete_chunks(conn, plan, [existing[p][0] for p in removed])
    for path in removed:
        conn.execute("DELETE FROM documents WHERE id = ?", (existing[path][0],))
        conn.execute("DELETE FROM meta WHERE key = ?", (_MEMX_PREFIX + path,))
    conn.commit()
    work_items = new + changed
    if progress:
        progress(f"Processing {len(work_items)} new or changed documents "
                 f"({unchanged} unchanged, skipped)",
                 phase="index", total=len(work_items), completed=0)
    total_memories = 0
    skipped_extraction = 0
    for number, name in enumerate(work_items, 1):
        if name in existing and name in changed:
            _delete_chunks(conn, plan, [existing[name][0]])
        inserted_chunks = _insert_document(conn, plan, cfg, embedder, name, hashes[name],
                                           work_item_chunks[name])
        if memory_enabled and memory_model and inserted_chunks:
            if _memory_already_extracted(conn, name, hashes[name]):
                # Carried over from the previous store: the source text is identical,
                # so asking the LLM again would only repeat the same work.
                skipped_extraction += 1
            else:
                from .memory import extract_and_store_document
                total_memories += extract_and_store_document(
                    conn, embedder, cfg["embed_model"], memory_model,
                    plan.memory_vector_dtype or "float32",
                    name, hashes[name], inserted_chunks, progress=progress)
                set_meta(conn, {_MEMX_PREFIX + name: hashes[name]})
        conn.commit()
        if progress:
            progress(f"Indexed {name}", phase="index", total=len(work_items),
                     completed=number, file=name)
    if skipped_extraction and progress:
        progress(f"Reused existing memories for {skipped_extraction} unchanged document(s)",
                 phase="memory")

    memory_vectors_backfilled = 0
    if memory_enabled:
        from .memory import backfill_memory_vectors
        memory_vectors_backfilled = backfill_memory_vectors(
            conn, embedder, cfg["embed_model"], progress=progress)

    touch_stats(conn)
    n_memories = conn.execute("SELECT COUNT(*) FROM memories WHERE status IN ('active','contested')").fetchone()[0]
    return {"added": len(new), "updated": len(changed),
            "removed": len(removed), "unchanged": unchanged,
            "memories_extracted": total_memories,
            "memory_vectors_backfilled": memory_vectors_backfilled,
            "active_memories": n_memories}


def _write_hnsw_index(conn, plan, db_file, changes):
    """Build (or rebuild) the persisted HNSW index from the `vectors` table.

    The index is written to `<store>.hnsw` next to `store.db` so agents can
    memory-map it at query time instead of scanning every vector. It is only
    rebuilt when the retriever is `hnsw` and the corpus actually changed.
    """
    if plan.retriever != "hnsw":
        return
    if hnswlib is None:
        raise RuntimeError("retriever='hnsw' needs hnswlib: pip install hnswlib")
    changed = changes["added"] + changes["updated"] + changes["removed"]
    index_path = db_file.with_name(HNSW_INDEX_FILE)
    if not changed and index_path.exists():
        return  # nothing to re-index
    rows = conn.execute("SELECT chunk_id, vec FROM vectors ORDER BY chunk_id").fetchall()
    if not rows:
        index_path.unlink(missing_ok=True)
        return
    ids = np.array([r[0] for r in rows], dtype="int64")
    dt = np.dtype(plan.vector_dtype or "float32")
    vecs = np.vstack([np.frombuffer(r[1], dtype=dt) for r in rows]).astype("float32")
    dim = vecs.shape[1]
    index = hnswlib.Index(space=HNSW_SPACE, dim=dim)
    index.init_index(max_elements=len(rows),
                     ef_construction=settings.get("hnsw_ef_construction"),
                     M=settings.get("hnsw_m"))
    index.add_items(vecs, ids)
    tmp = index_path.with_name(index_path.name + ".tmp")
    tmp.unlink(missing_ok=True)
    index.save_index(str(tmp))
    os.replace(tmp, index_path)  # atomic: readers never see a half-written index


def _carry_forward_memories(old_db, new_conn, current_docs, new_embed_model,
                            new_memory_vector_dtype="float32", progress=None):
    """Preserve user-curated and historical memory when chunk indexes are rebuilt."""
    if not old_db.exists():
        return 0
    try:
        source = sqlite3.connect(str(old_db))
        source.row_factory = sqlite3.Row
        old_meta = get_meta(source)
        has_memory = source.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'").fetchone()
        if not has_memory or str(old_meta.get("schema_version")) not in {
                "2", str(config.STORE_SCHEMA_VERSION)}:
            source.close()
            return 0
        old_doc_hashes = dict(source.execute("SELECT path, sha256 FROM documents"))
        memory_tables = (
            "memories", "entities", "memory_sources", "memory_vectors",
            "memory_postings", "memory_entities", "relationships",
            "memory_versions", "memory_suppressions",
        )
        keep_vectors = (old_meta.get("embed_model") == new_embed_model and
                        old_meta.get("memory_vector_dtype", "float32") ==
                        (new_memory_vector_dtype or "float32"))
        copied = 0
        # Use a savepoint so a schema mismatch cannot leave a half-copied graph
        # in the replacement database.
        new_conn.execute("SAVEPOINT carry_forward_memory")
        try:
            for table in memory_tables:
                if table == "memory_vectors" and not keep_vectors:
                    continue
                exists = source.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
                if not exists:
                    continue
                rows = source.execute(f"SELECT * FROM {table}").fetchall()
                if not rows:
                    continue
                old_columns = [column[1] for column in source.execute(f"PRAGMA table_info({table})")]
                new_columns = [column[1] for column in new_conn.execute(f"PRAGMA table_info({table})")]
                shared_columns = [column for column in new_columns if column in old_columns]
                if not shared_columns:
                    continue
                selected_rows = source.execute(
                    f"SELECT {', '.join(shared_columns)} FROM {table}").fetchall()
                placeholders = ",".join("?" for _ in shared_columns)
                columns_sql = ", ".join(shared_columns)
                new_conn.executemany(
                    f"INSERT INTO {table} ({columns_sql}) VALUES ({placeholders})",
                    [tuple(row) for row in selected_rows])
                copied += len(selected_rows)

            # Invalidate provenance only for source files that have actually changed or vanished.
            from .memory import mark_document_memories_stale
            for path, old_hash in old_doc_hashes.items():
                new_text = current_docs.get(path)
                if new_text is None or _sha256(new_text) != old_hash:
                    mark_document_memories_stale(new_conn, path,
                                                 reason="source changed during store rebuild")
            if not keep_vectors:
                new_conn.execute("DELETE FROM memory_vectors")
            for key, value in old_meta.items():
                if key.startswith(_MEMX_PREFIX):
                    new_text = current_docs.get(key[len(_MEMX_PREFIX):])
                    if new_text is not None and _sha256(new_text) == value:
                        set_meta(new_conn, {key: value})
            new_conn.execute("RELEASE SAVEPOINT carry_forward_memory")
        except Exception:
            new_conn.execute("ROLLBACK TO SAVEPOINT carry_forward_memory")
            new_conn.execute("RELEASE SAVEPOINT carry_forward_memory")
            raise
        source.close()
        if copied and progress:
            progress(f"Preserved {copied:,} rows of local memory and history during index rebuild",
                     phase="memory")
        return copied
    except Exception as exc:
        try:
            source.close()
        except Exception:
            pass
        if progress:
            progress(f"Could not carry forward the previous memory database: {exc}", phase="memory")
        return 0


def _base_config_compatible(db_file, cfg):
    """Check document-index settings before deciding which documents need chunking."""
    if not db_file.exists():
        return False, {}, {}
    try:
        conn = sqlite3.connect(str(db_file))
        try:
            meta = get_meta(conn)
            docs = {row[0]: (row[1], row[2]) for row in conn.execute(
                "SELECT path, sha256, n_chunks FROM documents")}
        finally:
            conn.close()
    except sqlite3.Error:
        return False, {}, {}
    expected_memory = str(bool(cfg.get("memory_enabled", False))).lower()
    compatible = (
        str(meta.get("schema_version")) == str(config.STORE_SCHEMA_VERSION)
        and meta.get("embed_model") == str(cfg.get("embed_model", ""))
        and meta.get("chunker") == str(cfg.get("chunker", ""))
        and str(meta.get("chunk_size")) == str(cfg.get("chunk_size", ""))
        and str(meta.get("chunk_overlap_percent", 17)) == str(cfg.get("chunk_overlap_percent", 17))
        and (meta.get("retriever") == str(cfg.get("retriever", "")) or
             {meta.get("retriever"), str(cfg.get("retriever", ""))} == {"dense", "hnsw"})
        and str(meta.get("memory_enabled", "false")).lower() == expected_memory
    )
    return compatible, meta, docs


def _replace_with_retry(src, dst, attempts=8, delay=0.5):
    """os.replace that waits out a briefly locked destination (Windows keeps files open)."""
    for attempt in range(attempts):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(delay)


def _swap_in(folder, tmp, db_file):
    """Replace store.db with the freshly built file.

    While the swap runs, the store cache may not reopen the old file (an open
    connection blocks the replace on Windows), and any cached copy is dropped.
    """
    from . import store_cache
    with store_cache.exclusive(folder):
        _replace_with_retry(tmp, db_file)


def _checkpoint(conn):
    """Checkpoint a build WAL before its database file is closed/replaced."""
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    except sqlite3.Error:
        pass


def build_store(folder, cfg=None, force=False, progress=None, memory=True, memory_model=None):
    """Create or incrementally update the local SQLite/vector/knowledge store.

    Only new and changed documents are chunked on a compatible store. Any rebuild
    (schema/config/vector-dtype change or force=True) prepares all source documents.
    Structured memories and history are carried forward; embeddings are regenerated
    when the embedding model or memory-vector dtype changes.
    """
    folder = Path(folder)
    work = folder / config.WORK_DIR_NAME
    work.mkdir(exist_ok=True)
    db_file = store_path(folder)
    from . import store_cache
    store_cache.invalidate(folder)
    explicit_cfg = cfg is not None
    cfg = dict(cfg or _load_config(folder, progress=progress))
    # The saved UI overlap is authoritative for normal create/update operations.
    # A programmatic caller can still pass an explicit per-build override.
    if not explicit_cfg or "chunk_overlap_percent" not in cfg:
        cfg["chunk_overlap_percent"] = settings.get("chunk_overlap_percent")

    # Select a local chat model for structured memory extraction. If Ollama is
    # temporarily unreachable, preserve the prior model choice and existing memory.
    if memory:
        previous_memory_model = None
        if db_file.exists():
            try:
                previous_conn = sqlite3.connect(str(db_file))
                try:
                    previous_meta = get_meta(previous_conn)
                    if str(previous_meta.get("memory_enabled", "false")).lower() in ("1", "true", "yes"):
                        previous_memory_model = previous_meta.get("memory_model") or None
                finally:
                    previous_conn.close()
            except sqlite3.Error:
                pass
        if memory_model is None:
            # Preserve the existing extraction model on updates. On a new store,
            # choose the first installed chat model as a sensible local default.
            memory_model = previous_memory_model
            if memory_model is None:
                try:
                    from .ollama_client import list_models
                    _, chat_models = list_models()
                    memory_model = chat_models[0] if chat_models else None
                except Exception:
                    memory_model = None
        cfg["memory_enabled"] = bool(memory_model)
        cfg["memory_model"] = memory_model or ""
        if not memory_model and progress:
            progress("No local chat model found: building document index without structured memory",
                     phase="memory")
    else:
        cfg["memory_enabled"] = False
        cfg["memory_model"] = ""
    memory_enabled = bool(cfg.get("memory_enabled") and cfg.get("memory_model"))

    if progress:
        progress("Reading supported documents", phase="read")
    docs = load_docs(folder)
    if not docs:
        raise RuntimeError("No readable documents found.")

    # First establish whether prior chunks can be reused. This check must precede
    # chunk generation; a config/schema rebuild needs every document's chunks.
    base_compatible, old_meta, old_docs = _base_config_compatible(db_file, cfg)
    hashes = {name: _sha256(text) for name, text in docs.items()}
    if base_compatible and not force:
        work_items = [name for name in docs
                      if name not in old_docs or old_docs[name][0] != hashes[name]]
        removed = [name for name in old_docs if name not in docs]
    else:
        work_items = list(docs)
        removed = []

    chunked = {
        name: build_chunks({name: docs[name]}, cfg["chunker"], cfg["chunk_size"],
                     cfg["chunk_overlap_percent"])
        for name in work_items
    }
    if base_compatible and not force:
        old_total = sum(int(value[1]) for value in old_docs.values())
        old_affected = sum(int(old_docs[name][1]) for name in set(work_items) & set(old_docs))
        old_removed = sum(int(old_docs[name][1]) for name in removed)
        n_chunks = old_total - old_affected - old_removed + sum(len(value) for value in chunked.values())
    else:
        n_chunks = sum(len(value) for value in chunked.values())

    # Choose document-vector ANN mode from the complete chunk count.
    if cfg.get("retriever") == "dense" and n_chunks > settings.get("exact_search_max_chunks"):
        if hnswlib is not None and np is not None:
            cfg["retriever"] = "hnsw"
            if progress:
                progress(f"Large corpus ({n_chunks:,} chunks): using local HNSW vector index",
                         phase="plan", chunks=n_chunks, retriever="hnsw")
        elif progress:
            progress(f"Large corpus ({n_chunks:,} chunks): keeping exact dense search; "
                     "install hnswlib for approximate indexing", phase="plan",
                     chunks=n_chunks, retriever="dense")
    if cfg.get("retriever") == "hnsw" and (hnswlib is None or np is None):
        cfg["retriever"] = "dense"
        if progress:
            progress("hnswlib/numpy unavailable: falling back to exact dense search",
                     phase="plan", retriever="dense")

    if progress:
        progress(f"Prepared {len(docs)} documents and {n_chunks} chunks",
                 phase="prepare", documents=len(docs), chunks=n_chunks)

    embedder = Embedder(work / "embeddings.pkl",
                        query_cache_size=settings.get("query_embed_cache_size"))
    dense = cfg["retriever"] in ("dense", "hnsw", "hybrid")
    if dense and np is None:
        raise RuntimeError("A dense, hnsw or hybrid store needs numpy: pip install numpy")

    dim = None
    if dense:
        # Probe a real chunk, never the entire first document (which can exceed the
        # embedding model's context length). If this is a no-change update, reuse meta.
        probe_text = next((items[0]["text"] for items in chunked.values() if items), None)
        if probe_text is not None:
            dim = len(embedder.embed(cfg["embed_model"], [probe_text], "document")[0])
        elif old_meta.get("dim"):
            dim = int(old_meta["dim"])
        else:
            raise RuntimeError("Cannot determine embedding dimension: no chunks are available")

    # Existing memory count informs precision planning. For a fresh corpus, use
    # chunk count as a conservative estimate rather than always assuming zero.
    n_memories = 0
    if db_file.exists():
        try:
            probe = sqlite3.connect(str(db_file))
            try:
                has_table = probe.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'").fetchone()
                if has_table:
                    n_memories = int(probe.execute(
                        "SELECT COUNT(*) FROM memories WHERE status IN ('active','contested')"
                    ).fetchone()[0])
            finally:
                probe.close()
        except sqlite3.Error:
            n_memories = 0
    estimated_memories = max(n_memories, n_chunks if memory_enabled else n_memories)
    plan = plan_storage(cfg, n_chunks, dim, n_memories=estimated_memories)
    if plan.retriever == "hnsw" and hnswlib is None:
        raise RuntimeError("retriever='hnsw' needs hnswlib: pip install hnswlib")
    meta = plan_meta(cfg, plan)

    # A memory-vector dtype change invalidates the vector BLOB interpretation. In
    # that case this is a full rebuild, so make sure all document chunks are ready.
    incremental = bool(db_file.exists() and not force and _compatible(db_file, meta))
    if not incremental and len(chunked) != len(docs):
        chunked = {
            name: build_chunks({name: text}, cfg["chunker"], cfg["chunk_size"],
                         cfg["chunk_overlap_percent"])
            for name, text in docs.items()
        }
        n_chunks = sum(len(value) for value in chunked.values())
        # The full corpus chunk count is unchanged from the exact incremental total;
        # nevertheless recalculate metadata/plan defensively.
        plan = plan_storage(cfg, n_chunks, dim, n_memories=estimated_memories)
        meta = plan_meta(cfg, plan)
        work_items = list(docs)

    try:
        if incremental:
            conn = sqlite3.connect(str(db_file))
            _apply_write_pragmas(conn)
            try:
                with conn:
                    set_meta(conn, meta)
                    changes = _sync(conn, plan, cfg, embedder, docs, chunked,
                                    memory_model=cfg.get("memory_model"),
                                    memory_enabled=memory_enabled, progress=progress)
                    _write_hnsw_index(conn, plan, db_file, changes)
                    _write_memory_hnsw_index(conn, plan, db_file, changes)
                _checkpoint(conn)
            finally:
                conn.close()
            rebuilt = False
        else:
            tmp = db_file.with_name(db_file.name + ".tmp")
            tmp.unlink(missing_ok=True)
            conn = sqlite3.connect(str(tmp))
            _apply_write_pragmas(conn)
            try:
                with conn:
                    create_schema(conn, plan)
                    _carry_forward_memories(db_file, conn, docs, cfg["embed_model"],
                                            plan.memory_vector_dtype or "float32", progress=progress)
                    if force:  # --force means "extract everything again"
                        conn.execute("DELETE FROM meta WHERE key LIKE ?", (_MEMX_PREFIX + "%",))
                    set_meta(conn, meta)
                    changes = _sync(conn, plan, cfg, embedder, docs, chunked,
                                    memory_model=cfg.get("memory_model"),
                                    memory_enabled=memory_enabled, progress=progress)
                    _write_hnsw_index(conn, plan, db_file, changes)
                    _write_memory_hnsw_index(conn, plan, db_file, changes)
                _checkpoint(conn)
            finally:
                conn.close()
            _swap_in(folder, tmp, db_file)
            rebuilt = True

    finally:
        # Keep every vector computed so far, even when the build fails part-way.
        try:
            embedder.save()
        except Exception:
            pass
    if progress:
        progress("Vector DB is ready", phase="complete", changes=changes, rebuilt=rebuilt)
    print(f"Store {'rebuilt' if rebuilt else 'updated'}: {db_file}\n  "
          + ", ".join(f"{k}={v}" for k, v in changes.items()))
    return {"path": str(db_file), "plan": plan, "changes": changes, "rebuilt": rebuilt}

def _write_memory_hnsw_index(conn, plan, db_file, changes):
    """Maintain the optional memory HNSW index from the actual active vector count."""
    index_path = db_file.with_name(MEMORY_HNSW_INDEX_FILE)
    row = conn.execute(
        "SELECT COUNT(*) FROM memory_vectors v JOIN memories m ON m.id=v.memory_id "
        "WHERE m.status IN ('active','contested')").fetchone()
    vector_count = int(row[0] or 0)
    should_index = vector_count > settings.get("memory_hnsw_threshold")
    if not should_index or hnswlib is None or np is None:
        set_meta(conn, {"memory_hnsw": False, "n_memory_vectors": vector_count})
        index_path.unlink(missing_ok=True)
        return

    set_meta(conn, {"memory_hnsw": True, "n_memory_vectors": vector_count})
    changed = (changes.get("added", 0) + changes.get("updated", 0) +
               changes.get("removed", 0) + changes.get("memories_extracted", 0) +
               changes.get("memory_vectors_backfilled", 0)) > 0
    if not changed and index_path.exists():
        return

    rows = conn.execute(
        "SELECT v.memory_id, v.vec FROM memory_vectors v JOIN memories m ON m.id=v.memory_id "
        "WHERE m.status IN ('active','contested') ORDER BY v.memory_id").fetchall()
    if not rows:
        index_path.unlink(missing_ok=True)
        set_meta(conn, {"memory_hnsw": False, "n_memory_vectors": 0})
        return
    dt = np.dtype(get_meta(conn).get("memory_vector_dtype", "float32"))
    ids = np.asarray([r[0] for r in rows], dtype="int64")
    vectors = [np.frombuffer(r[1], dtype=dt) for r in rows]
    dimensions = {len(vector) for vector in vectors}
    if len(dimensions) != 1:
        raise ValueError("Cannot build memory HNSW: memory vectors have inconsistent dimensions")
    vecs = np.vstack(vectors).astype("float32")
    index = hnswlib.Index(space=HNSW_SPACE, dim=vecs.shape[1])
    index.init_index(max_elements=len(rows),
                     ef_construction=settings.get("hnsw_ef_construction"),
                     M=settings.get("hnsw_m"))
    index.add_items(vecs, ids)
    tmp = index_path.with_name(index_path.name + ".tmp")
    tmp.unlink(missing_ok=True)
    index.save_index(str(tmp))
    os.replace(tmp, index_path)

