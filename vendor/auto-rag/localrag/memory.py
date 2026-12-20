"""Structured, provenance-aware local memory for the SQLite knowledge store.

Memory extraction is deliberately conservative: the local chat model may only
write claims explicitly supported by a source chunk. Every memory retains one or
more source references; source changes are versioned rather than silently erased.
"""
import hashlib
import json
import re
import sqlite3
from array import array
from datetime import datetime, timezone
from pathlib import Path

from . import settings
from .ollama_client import Embedder, generate
from .retrieval import tokenize

VALID_CATEGORIES = {"fact", "preference", "decision", "event", "project", "procedure", "policy"}
VALID_ENTITY_TYPES = {"person", "organization", "place", "product", "project", "topic", "event", "other"}

EXTRACTION_PROMPT = r'''You are extracting durable, reusable knowledge for a private local memory system.
Read the source passage and return ONLY valid JSON with this exact shape:
{"memories":[{"text":"one concise, self-contained claim","category":"fact|preference|decision|event|project|procedure|policy","confidence":0.0,"subject":"entity or topic","predicate":"relationship or attribute","object":"value or related entity","entities":[{"name":"entity name","type":"person|organization|place|product|project|topic|event|other","role":"subject|object|mentioned"}]}]}

Rules:
- Extract only claims directly supported by the passage; never infer or add outside facts.
- Prioritise durable facts, explicit preferences, decisions, project context, policies,
  procedures, important events, named entities and relationships useful in future chats.
- Ignore filler, generic statements, speculative ideas, ungrounded opinions and transient
  details that have no likely future value.
- Keep numbers, dates, units, qualifiers, uncertainty and negation exactly as stated.
- Each memory must make sense on its own without the surrounding passage.
- Use a short stable subject and predicate for factual claims when possible. Leave them
  empty rather than guessing. The object should preserve the actual value or relationship.
- Confidence is 0 to 1 and reflects how explicitly the source supports the claim.
- Return an empty memories array when there is nothing worth retaining.
- At most 8 memories. Do not duplicate the same claim in different wording.

SOURCE PASSAGE:
{passage}
'''

# Batch extraction prompt: multiple numbered passages, one LLM call.
# Each memory references its source chunk by 1-based index.
BATCH_EXTRACTION_PROMPT = r'''You are extracting durable, reusable knowledge for a private local memory system.
Read the numbered source passages and return ONLY valid JSON with this exact shape:
{"memories":[{"chunk_index":1,"text":"one concise, self-contained claim","category":"fact|preference|decision|event|project|procedure|policy","confidence":0.0,"subject":"entity or topic","predicate":"relationship or attribute","object":"value or related entity","entities":[{"name":"entity name","type":"person|organization|place|product|project|topic|event|other","role":"subject|object|mentioned"}]}]}

Rules:
- Extract only claims directly supported by the passage; never infer or add outside facts.
- chunk_index refers to the numbered passage the claim comes from.
- Prioritise durable facts, explicit preferences, decisions, project context, policies,
  procedures, important events, named entities and relationships useful in future chats.
- Ignore filler, generic statements, speculative ideas, ungrounded opinions and transient
  details that have no likely future value.
- Keep numbers, dates, units, qualifiers, uncertainty and negation exactly as stated.
- Each memory must make sense on its own without the surrounding passage.
- Use a short stable subject and predicate for factual claims when possible. Leave them
  empty rather than guessing. The object should preserve the actual value or relationship.
- Confidence is 0 to 1 and reflects how explicitly the source supports the claim.
- Return an empty memories array when there is nothing worth retaining.
- At most 8 memories per passage. Do not duplicate the same claim in different wording.

SOURCE PASSAGES:
{passages}
'''


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def normalize(value):
    value = str(value or "").casefold().strip()
    return " ".join(re.findall(r"[\w]+", value, flags=re.UNICODE))


def _hash_form(text):
    """Casefolded words plus the symbols that change a claim's meaning (-5 vs 5, C++ vs C#, 5% vs 5)."""
    return " ".join(re.findall(r"\w+|[-+%#$€£<>=]", str(text or "").casefold()))


def content_hash(text):
    return hashlib.sha256(_hash_form(text).encode("utf-8")).hexdigest()


def legacy_content_hash(text):
    """Hash used before v7.3 (symbols ignored); kept so existing stores still match."""
    return hashlib.sha256(normalize(text).encode("utf-8")).hexdigest()


def find_memory(conn, text, columns="id"):
    """Row of the memory with this claim, or None.

    Looks up the current hash, then the pre-v7.3 hash, accepting a legacy match only
    when the stored text really is the same claim (so "-5" never matches "5").
    """
    row = conn.execute(f"SELECT {columns} FROM memories WHERE content_hash=?",
                       (content_hash(text),)).fetchone()
    if row:
        return row
    legacy = conn.execute(f"SELECT {columns}, text FROM memories WHERE content_hash=?",
                          (legacy_content_hash(text),)).fetchone()
    if legacy and content_hash(legacy[-1]) == content_hash(text):
        return legacy[:-1]
    return None


def _json_from_response(raw):
    raw = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.S | re.I).strip()
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I).strip()
    try:
        return json.loads(raw)
    except ValueError:
        decoder = json.JSONDecoder()
        for i, char in enumerate(raw):
            if char == "{":
                try:
                    value, _ = decoder.raw_decode(raw[i:])
                    return value
                except ValueError:
                    continue
    return {}


def extract_memories(passage, model):
    """Return validated memory candidates; malformed model output safely yields []."""
    if not passage or not passage.strip() or not model:
        return []
    try:
        payload = _json_from_response(generate(
            model, EXTRACTION_PROMPT.replace("{passage}", passage[:7000]),
            temperature=0.0, keep_alive=False))
    except Exception:
        return []
    rows = payload.get("memories", []) if isinstance(payload, dict) else []
    if not isinstance(rows, list):
        return []
    cleaned, seen = [], set()
    for row in rows[:8]:
        if not isinstance(row, dict):
            continue
        text = " ".join(str(row.get("text", "")).split())[:800]
        key = content_hash(text)
        if len(text) < 12 or key in seen:
            continue
        seen.add(key)
        category = str(row.get("category", "fact")).lower().strip()
        if category not in VALID_CATEGORIES:
            category = "fact"
        try:
            confidence = max(0.0, min(1.0, float(row.get("confidence", 0.65))))
        except (TypeError, ValueError):
            confidence = 0.65
        subject = " ".join(str(row.get("subject", "")).split())[:200]
        predicate = " ".join(str(row.get("predicate", "")).split())[:120]
        obj = " ".join(str(row.get("object", "")).split())[:300]
        entities = []
        raw_entities = row.get("entities", [])
        if isinstance(raw_entities, list):
            for entity in raw_entities[:12]:
                if not isinstance(entity, dict):
                    continue
                name = " ".join(str(entity.get("name", "")).split())[:160]
                if not name:
                    continue
                typ = str(entity.get("type", "other")).lower().strip()
                role = str(entity.get("role", "mentioned")).lower().strip()
                entities.append({
                    "name": name,
                    "type": typ if typ in VALID_ENTITY_TYPES else "other",
                    "role": role if role in {"subject", "object", "mentioned"} else "mentioned",
                })
        cleaned.append({"text": text, "category": category, "confidence": confidence,
                        "subject": subject, "predicate": predicate, "object": obj,
                        "entities": entities})
    return cleaned


def extract_memories_batch(passages, model, batch_size=6):
    """Extract memories from multiple passages in a single LLM call.

    `passages` is a list of (index, text) tuples. Each extracted memory references
    its source by 1-based position in the list. Returns a list of
    (passage_index, cleaned_memory_dict) tuples.
    """
    if not passages or not model:
        return []
    # Build the numbered passages text.
    parts = []
    for idx, text in passages:
        safe = " ".join(str(text).split())[:6000]
        parts.append(f"[{idx}] {safe}")
    passages_text = "\n\n".join(parts)
    try:
        from . import settings
        raw = generate(
            model, BATCH_EXTRACTION_PROMPT.replace("{passages}", passages_text),
            temperature=0.0, keep_alive=False,
            num_ctx=settings.get("memory_extraction_num_ctx"), runner_options=True)
    except Exception:
        return None
    try:
        payload = _json_from_response(raw)
    except Exception:
        return None
    if not isinstance(payload, dict) or "memories" not in payload:
        return None
    rows = payload.get("memories", [])
    if not isinstance(rows, list):
        return None
    cleaned = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        try:
            chunk_index = int(row.get("chunk_index", 0))
        except (TypeError, ValueError):
            continue
        if chunk_index < 1 or chunk_index > len(passages):
            continue
        text = " ".join(str(row.get("text", "")).split())[:800]
        if len(text) < 12:
            continue
        key = content_hash(text)
        if key in seen:
            continue
        seen.add(key)
        category = str(row.get("category", "fact")).lower().strip()
        if category not in VALID_CATEGORIES:
            category = "fact"
        try:
            confidence = max(0.0, min(1.0, float(row.get("confidence", 0.65))))
        except (TypeError, ValueError):
            confidence = 0.65
        subject = " ".join(str(row.get("subject", "")).split())[:200]
        predicate = " ".join(str(row.get("predicate", "")).split())[:120]
        obj = " ".join(str(row.get("object", "")).split())[:300]
        entities = []
        raw_entities = row.get("entities", [])
        if isinstance(raw_entities, list):
            for entity in raw_entities[:12]:
                if not isinstance(entity, dict):
                    continue
                name = " ".join(str(entity.get("name", "")).split())[:160]
                if not name:
                    continue
                typ = str(entity.get("type", "other")).lower().strip()
                role = str(entity.get("role", "mentioned")).lower().strip()
                entities.append({
                    "name": name,
                    "type": typ if typ in VALID_ENTITY_TYPES else "other",
                    "role": role if role in {"subject", "object", "mentioned"} else "mentioned",
                })
        cleaned.append((chunk_index, {"text": text, "category": category,
                                      "confidence": confidence, "subject": subject,
                                      "predicate": predicate, "object": obj,
                                      "entities": entities}))
    if rows and not cleaned:
        return None
    return cleaned


def _snapshot(conn, memory_row, reason):
    conn.execute(
        "INSERT INTO memory_versions(memory_id, text, category, confidence, status, "
        "subject, predicate, object, changed_at, change_reason) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (memory_row["id"], memory_row["text"], memory_row["category"],
         memory_row["confidence"], memory_row["status"], memory_row["subject"],
         memory_row["predicate"], memory_row["object"], utc_now(), reason))


def _get_memory(conn, memory_id):
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT * FROM memories WHERE id=?", (memory_id,)).fetchone()
    return dict(row) if row else None


def _entity_id(conn, name, entity_type):
    norm = normalize(name)
    if not norm:
        return None
    conn.execute(
        "INSERT OR IGNORE INTO entities(name, normalized_name, entity_type, created_at) "
        "VALUES (?, ?, ?, ?)", (name, norm, entity_type, utc_now()))
    return conn.execute(
        "SELECT id FROM entities WHERE normalized_name=? AND entity_type=?",
        (norm, entity_type)).fetchone()[0]


def _add_graph(conn, memory_id, item):
    entity_ids = {}
    for ent in item["entities"]:
        eid = _entity_id(conn, ent["name"], ent["type"])
        entity_ids[(normalize(ent["name"]), ent["role"])] = eid
        conn.execute("INSERT OR IGNORE INTO memory_entities(memory_id, entity_id, role) "
                     "VALUES (?, ?, ?)", (memory_id, eid, ent["role"]))

    subject_id = None
    if item["subject"]:
        subject_norm = normalize(item["subject"])
        subject_id = next((eid for (norm, _role), eid in entity_ids.items()
                           if norm == subject_norm), None)
        if subject_id is None:
            subject_id = _entity_id(conn, item["subject"], "topic")
            conn.execute("INSERT OR IGNORE INTO memory_entities(memory_id, entity_id, role) "
                         "VALUES (?, ?, 'subject')", (memory_id, subject_id))

    object_id = None
    if item["object"]:
        for (norm, role), eid in entity_ids.items():
            if role == "object" and (norm == normalize(item["object"]) or norm in normalize(item["object"])):
                object_id = eid
                break
    if subject_id and item["predicate"]:
        conn.execute(
            "INSERT OR IGNORE INTO relationships(memory_id, subject_entity_id, predicate, "
            "object_entity_id, object_text, confidence) VALUES (?, ?, ?, ?, ?, ?)",
            (memory_id, subject_id, normalize(item["predicate"]), object_id,
             item["object"] or None, item["confidence"]))


def _reconcile_conflict_group(conn, subject_norm, predicate_norm):
    if not subject_norm or not predicate_norm:
        return
    rows = conn.execute(
        "SELECT id, status, object_norm FROM memories WHERE subject_norm=? AND predicate_norm=? "
        "AND object_norm<>'' AND status IN ('active','contested')",
        (subject_norm, predicate_norm)).fetchall()
    distinct_objects = {row[2] for row in rows}
    has_conflict = len(distinct_objects) > 1
    target_status = "contested" if has_conflict else "active"
    for memory_id, status, _object_norm in rows:
        if status != target_status:
            old = _get_memory(conn, memory_id)
            if old:
                _snapshot(conn, old, "conflict detected" if has_conflict else "conflict no longer present")
            conn.execute("UPDATE memories SET status=?, updated_at=? WHERE id=?",
                         (target_status, utc_now(), memory_id))


def _record_conflicts(conn, memory_id):
    row = conn.execute(
        "SELECT subject_norm, predicate_norm FROM memories WHERE id=?",
        (memory_id,)).fetchone()
    if row:
        _reconcile_conflict_group(conn, row[0], row[1])


def _store_candidates(conn, embedder, embed_model, vector_dtype, document_path,
                      document_sha, chunk_id, start, end, passage, candidates):
    new_vectors = []
    for item in candidates:
        digest = content_hash(item["text"])
        row = find_memory(conn, item["text"], "id, status")
        if not row:
            suppressed = conn.execute(
                "SELECT memory_id FROM memory_suppressions WHERE content_hash IN (?, ?)",
                (digest, legacy_content_hash(item["text"]))).fetchone()
            if suppressed:
                # A user correction deliberately overruled this extracted wording.
                # Do not recreate the rejected wording on the next document build.
                continue
        if row:
            memory_id, status = row
            if status == "superseded":
                old = _get_memory(conn, memory_id)
                _snapshot(conn, old, "reaffirmed by a current source")
                conn.execute("UPDATE memories SET status='active', updated_at=? WHERE id=?",
                             (utc_now(), memory_id))
        else:
            now = utc_now()
            memory_id = conn.execute(
                "INSERT INTO memories(text, category, confidence, status, subject, predicate, object, "
                "subject_norm, predicate_norm, object_norm, content_hash, extractor_model, "
                "created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ",
                (item["text"], item["category"], item["confidence"], item["subject"],
                 item["predicate"], item["object"], normalize(item["subject"]),
                 normalize(item["predicate"]), normalize(item["object"]), digest,
                 embed_model, now, now)).lastrowid
            new_vectors.append((memory_id, item["text"]))
            _add_graph(conn, memory_id, item)

        conn.execute(
            "INSERT OR IGNORE INTO memory_sources(memory_id, document_path, document_sha256, "
            "chunk_id, char_start, char_end, excerpt, is_current, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)",
            (memory_id, document_path, document_sha, chunk_id, start, end,
             passage[:1000], utc_now()))
        conn.execute("UPDATE memories SET updated_at=? WHERE id=?", (utc_now(), memory_id))
        if not (row and row[1] == "forgotten"):
            _record_conflicts(conn, memory_id)

        # Previously forgotten memories stay forgotten when the source is rebuilt.
        if row and row[1] == "forgotten":
            conn.execute("UPDATE memory_sources SET is_current=0 WHERE memory_id=? "
                         "AND document_path=? AND document_sha256=? AND chunk_id=?",
                         (memory_id, document_path, document_sha, chunk_id))

    if new_vectors:
        try:
            vectors = embedder.embed(embed_model, [t for _, t in new_vectors], "document")
            # Use the plan's memory_vector_dtype (float32 or float16) for storage.
            try:
                import numpy as np
                dt = np.dtype(vector_dtype or "float32")
                blob_for = lambda vector: np.asarray(vector, dtype=dt).tobytes()
            except ImportError:
                if vector_dtype == "float16":
                    import struct
                    blob_for = lambda vector: struct.pack("<" + "e" * len(vector), *vector)
                else:
                    blob_for = lambda vector: array("f", vector).tobytes()
            for (memory_id, _), vector in zip(new_vectors, vectors):
                conn.execute("INSERT OR REPLACE INTO memory_vectors(memory_id, vec) VALUES (?, ?)",
                             (memory_id, blob_for(vector)))
        except Exception:
            # Keyword + graph retrieval remains available if memory-vector embedding fails.
            pass

    # Add keyword postings for new or previously unseen memory rows.
    for item in candidates:
        row = find_memory(conn, item["text"], "id")
        if not row:
            continue
        memory_id = row[0]
        terms = {}
        for term in tokenize(" ".join((item["text"], item["subject"], item["predicate"], item["object"]))):
            terms[term] = terms.get(term, 0) + 1
        conn.executemany("INSERT OR IGNORE INTO memory_postings(term, memory_id, tf) VALUES (?, ?, ?)",
                         [(term, memory_id, tf) for term, tf in terms.items()])


def extract_and_store_document(conn, embedder, embed_model, memory_model, vector_dtype,
                               document_path, document_sha, chunks, progress=None):
    """Extract supported memories from this document's inserted chunk rows.

    Chunks are grouped into batches (default 6) so a single LLM extraction call
    covers multiple chunks, dramatically reducing the number of chat-model calls
    during ingestion. Each extracted memory references its source chunk by index.
    """
    if not memory_model:
        return 0
    saved = 0
    conn.row_factory = sqlite3.Row
    from . import config as _cfg
    from .resource_limits import memory_extraction_batch_size
    batch_size = max(1, min(memory_extraction_batch_size(),
                            _cfg.MEMORY_EXTRACTION_MAX_BATCH))

    # Group chunks into batches for batched LLM extraction.
    for batch_start in range(0, len(chunks), batch_size):
        batch = chunks[batch_start:batch_start + batch_size]
        passages = [(i + 1, chunk["text"]) for i, chunk in enumerate(batch)]
        batch_results = extract_memories_batch(passages, memory_model, batch_size=batch_size)
        if batch_results is None:
            # One retry at batch level. If it still fails, fall back to individual
            # passages so a malformed response cannot silently discard a whole batch.
            batch_results = extract_memories_batch(passages, memory_model, batch_size=batch_size)
        if batch_results is None:
            batch_results = []
            for local_index, chunk in enumerate(batch, 1):
                for candidate in extract_memories(chunk["text"], memory_model):
                    batch_results.append((local_index, candidate))
            if progress:
                progress(f"Batch extraction failed for {document_path}; used per-chunk fallback",
                         phase="memory", file=document_path)
        # Map batch results back to the original chunks.
        results_by_chunk = {}
        for chunk_index, item in batch_results:
            results_by_chunk.setdefault(chunk_index - 1, []).append(item)
        for offset, chunk in enumerate(batch):
            candidates = results_by_chunk.get(offset, [])
            if candidates:
                _store_candidates(
                    conn, embedder, embed_model, vector_dtype, document_path, document_sha,
                    chunk["id"], chunk["char_start"], chunk["char_end"], chunk["text"], candidates)
                saved += len(candidates)
        if progress:
            progress(f"Extracted memory from {document_path} "
                     f"({min(batch_start + batch_size, len(chunks))}/{len(chunks)} chunks)",
                     phase="memory", file=document_path,
                     completed=min(batch_start + batch_size, len(chunks)), total=len(chunks))
    return saved


def backfill_memory_vectors(conn, embedder, embed_model, progress=None):
    """Create missing semantic vectors for active memories, e.g. after Ollama was offline."""
    rows = conn.execute(
        "SELECT m.id, m.text FROM memories m LEFT JOIN memory_vectors v ON v.memory_id=m.id "
        "WHERE v.memory_id IS NULL AND m.status IN ('active','contested') ORDER BY m.id").fetchall()
    if not rows:
        return 0
    try:
        vectors = embedder.embed(embed_model, [row[1] for row in rows], "document")
        meta = dict(conn.execute("SELECT key, value FROM meta"))
        dtype = meta.get("memory_vector_dtype", "float32")
        try:
            import numpy as np
            blobs = [np.asarray(vector, dtype=dtype).tobytes() for vector in vectors]
        except ImportError:
            if dtype == "float16":
                import struct
                blobs = [struct.pack("<" + "e" * len(vector), *vector) for vector in vectors]
            else:
                blobs = [array("f", vector).tobytes() for vector in vectors]
        conn.executemany("INSERT OR REPLACE INTO memory_vectors(memory_id, vec) VALUES (?, ?)",
                         [(row[0], blob) for row, blob in zip(rows, blobs)])
        if progress:
            progress(f"Created semantic vectors for {len(rows)} stored memories", phase="memory")
        return len(rows)
    except Exception as exc:
        if progress:
            progress(f"Memory embeddings unavailable; keyword and graph retrieval remain enabled ({exc})",
                     phase="memory")
        return 0


def mark_document_memories_stale(conn, document_path, reason="source document changed or removed"):
    """Deactivate only memories that no longer have any current source."""
    conn.execute("UPDATE memory_sources SET is_current=0 WHERE document_path=? AND is_current=1",
                 (document_path,))
    rows = conn.execute(
        "SELECT DISTINCT m.id, m.subject_norm, m.predicate_norm FROM memories m "
        "JOIN memory_sources s ON s.memory_id=m.id WHERE s.document_path=? "
        "AND m.status IN ('active','contested')", (document_path,)).fetchall()
    conflict_groups = {(row[1], row[2]) for row in rows if row[1] and row[2]}
    for memory_id, _subject_norm, _predicate_norm in rows:
        current = conn.execute("SELECT 1 FROM memory_sources WHERE memory_id=? AND is_current=1 LIMIT 1",
                               (memory_id,)).fetchone()
        if current:
            continue
        old = _get_memory(conn, memory_id)
        if old:
            _snapshot(conn, old, reason)
            conn.execute("UPDATE memories SET status='superseded', updated_at=? WHERE id=?",
                         (utc_now(), memory_id))
    for subject_norm, predicate_norm in conflict_groups:
        _reconcile_conflict_group(conn, subject_norm, predicate_norm)


def _db_path(folder):
    return Path(folder) / ".autorag" / "store.db"


def list_memories(folder, include_inactive=False, limit=100):
    """List extracted memories and their current source references."""
    db = _db_path(folder)
    if not db.exists():
        raise FileNotFoundError(db)
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        where = "" if include_inactive else "WHERE m.status IN ('active','contested')"
        rows = conn.execute(
            f"SELECT m.* FROM memories m {where} ORDER BY m.updated_at DESC LIMIT ?",
            (max(1, min(int(limit), 1000)),)).fetchall()
        out = []
        for row in rows:
            item = dict(row)
            item["sources"] = [dict(r) for r in conn.execute(
                "SELECT document_path, char_start, char_end, excerpt, is_current, source_reliability "
                "FROM memory_sources WHERE memory_id=? ORDER BY is_current DESC, id",
                (row["id"],))]
            out.append(item)
        return out
    finally:
        conn.close()




def _invalidate_memory_hnsw(folder):
    """Remove the persisted memory ANN index after memory IDs/vectors/status change."""
    from .config import MEMORY_HNSW_INDEX_FILE
    index_path = Path(folder) / ".autorag" / MEMORY_HNSW_INDEX_FILE
    try:
        index_path.unlink(missing_ok=True)
    except OSError:
        # The reader validates/rebuilds the index; failure to remove is non-fatal.
        pass


def update_memory(folder, memory_id, text, category=None):
    """Correct a memory manually, retaining its previous value in version history."""
    from .config import STORE_FILE_NAME, WORK_DIR_NAME
    db = Path(folder) / WORK_DIR_NAME / STORE_FILE_NAME
    conn = sqlite3.connect(db)
    try:
        with conn:
            old = _get_memory(conn, int(memory_id))
            if not old:
                raise KeyError(f"Memory {memory_id} not found")
            new_text = " ".join(str(text).split())[:800]
            if len(new_text) < 8:
                raise ValueError("Memory text must contain at least 8 characters")
            _snapshot(conn, old, "manually corrected by user")
            new_category = category if category in VALID_CATEGORIES else old["category"]
            digest = content_hash(new_text)
            duplicate = conn.execute("SELECT id FROM memories WHERE content_hash=? AND id<>?",
                                     (digest, int(memory_id))).fetchone()
            if duplicate:
                raise ValueError(f"That claim already exists as memory {duplicate[0]}")
            conn.execute(
                "INSERT OR REPLACE INTO memory_suppressions(content_hash, memory_id, reason, created_at) "
                "VALUES (?, ?, 'replaced by a manual correction', ?)",
                (old["content_hash"], int(memory_id), utc_now()))
            conn.execute(
                "UPDATE memories SET text=?, category=?, content_hash=?, subject='', predicate='', "
                "object='', subject_norm='', predicate_norm='', object_norm='', status='active', "
                "extractor_model='user-edited', updated_at=? WHERE id=?",
                (new_text, new_category, digest, utc_now(), int(memory_id)))
            conn.execute("DELETE FROM relationships WHERE memory_id=?", (int(memory_id),))
            conn.execute("DELETE FROM memory_entities WHERE memory_id=?", (int(memory_id),))
            conn.execute("DELETE FROM memory_postings WHERE memory_id=?", (int(memory_id),))
            terms = {}
            for term in tokenize(new_text):
                terms[term] = terms.get(term, 0) + 1
            conn.executemany("INSERT INTO memory_postings(term, memory_id, tf) VALUES (?, ?, ?)",
                             [(t, int(memory_id), tf) for t, tf in terms.items()])
            meta = dict(conn.execute("SELECT key, value FROM meta"))
            embed_model = meta.get("embed_model")
            if embed_model:
                try:
                    vector = Embedder(keep_alive=True).embed(embed_model, [new_text], "document")[0]
                    try:
                        import numpy as np
                        blob = np.asarray(vector, dtype=meta.get("memory_vector_dtype", "float32")).tobytes()
                    except ImportError:
                        dtype = meta.get("memory_vector_dtype", "float32")
                        if dtype == "float16":
                            import struct
                            blob = struct.pack("<" + "e" * len(vector), *vector)
                        else:
                            blob = array("f", vector).tobytes()
                    conn.execute("INSERT OR REPLACE INTO memory_vectors(memory_id, vec) VALUES (?, ?)",
                                 (int(memory_id), blob))
                except Exception:
                    conn.execute("DELETE FROM memory_vectors WHERE memory_id=?", (int(memory_id),))
            _reconcile_conflict_group(conn, old.get("subject_norm", ""),
                                      old.get("predicate_norm", ""))
    finally:
        conn.close()
    _invalidate_memory_hnsw(folder)
    try:
        from . import store_cache
        store_cache.invalidate(folder)
    except Exception:
        pass
    return _get_memory_by_folder(folder, memory_id)


def _get_memory_by_folder(folder, memory_id):
    db = _db_path(folder)
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute("SELECT * FROM memories WHERE id=?", (int(memory_id),)).fetchone()
        if not row:
            return None
        item = dict(row)
        item["sources"] = [dict(source) for source in conn.execute(
            "SELECT document_path, char_start, char_end, excerpt, is_current, source_reliability "
            "FROM memory_sources WHERE memory_id=? ORDER BY is_current DESC, id",
            (int(memory_id),))]
        return item
    finally:
        conn.close()


def forget_memory(folder, memory_id):
    """Soft-delete a memory so it is excluded from search but remains auditable."""
    from .config import STORE_FILE_NAME, WORK_DIR_NAME
    db = Path(folder) / WORK_DIR_NAME / STORE_FILE_NAME
    conn = sqlite3.connect(db)
    forgotten = False
    try:
        with conn:
            old = _get_memory(conn, int(memory_id))
            if old:
                _snapshot(conn, old, "manually forgotten by user")
                conn.execute("UPDATE memories SET status='forgotten', updated_at=? WHERE id=?",
                             (utc_now(), int(memory_id)))
                conn.execute("UPDATE memory_sources SET is_current=0 WHERE memory_id=?",
                             (int(memory_id),))
                _reconcile_conflict_group(conn, old.get("subject_norm", ""),
                                          old.get("predicate_norm", ""))
                forgotten = True
    finally:
        conn.close()
    if forgotten:
        _invalidate_memory_hnsw(folder)
        try:
            from . import store_cache
            store_cache.invalidate(folder)
        except Exception:
            pass
    return forgotten

def rate_memory_source(folder, memory_id, document_path, reliability):
    """Set a user-assessed reliability score (0..1) for one supporting source.

    A null score means unknown; the application deliberately does not guess the
    trustworthiness of an arbitrary local document from its wording or filename.
    """
    try:
        rating = float(reliability)
    except (TypeError, ValueError):
        raise ValueError("Source reliability must be a number between 0 and 1")
    if not 0.0 <= rating <= 1.0:
        raise ValueError("Source reliability must be between 0 and 1")
    db = _db_path(folder)
    conn = sqlite3.connect(db)
    try:
        with conn:
            cursor = conn.execute(
                "UPDATE memory_sources SET source_reliability=? "
                "WHERE memory_id=? AND document_path=?",
                (rating, int(memory_id), str(document_path)))
            if cursor.rowcount == 0:
                exists = conn.execute("SELECT 1 FROM memory_sources WHERE memory_id=? LIMIT 1",
                                      (int(memory_id),)).fetchone()
                if not exists:
                    raise KeyError(f"Memory {memory_id} not found")
                raise KeyError(f"Source {document_path!r} is not linked to memory {memory_id}")
    finally:
        conn.close()
    try:
        from . import store_cache
        store_cache.invalidate(folder)
    except Exception:
        pass
    return _get_memory_by_folder(folder, memory_id)
