"""Read-only access to a built store, including hybrid document and memory retrieval."""
import math
import os
import sqlite3
import struct
from collections import defaultdict
from pathlib import Path

from .ollama_client import Embedder
from .retrieval import BM25_B, BM25_K1, CANDIDATES, drop_common_terms, rrf_fuse, tokenize
from .builder import store_path
from .schema import get_meta

try:  # optional: only needed for the `hnsw` approximate search mode
    import hnswlib
except ImportError:
    hnswlib = None

from . import settings
from .config import HNSW_INDEX_FILE, HNSW_SPACE, MEMORY_HNSW_INDEX_FILE

try:
    import numpy as np
except ImportError:
    np = None


class Store:
    """Query a store built by ``build_store``. Opens the database read-only."""

    def __init__(self, db_file, shared=False):
        db_file = Path(db_file)
        if not db_file.exists():
            raise FileNotFoundError(f"{db_file} not found. Build it first: "
                                    "python -m localrag build <folder>")
        self._db_file = db_file
        self.conn = sqlite3.connect(db_file.resolve().as_uri() + "?mode=ro", uri=True,
                                    check_same_thread=not shared)
        self.conn.row_factory = sqlite3.Row
        self.meta = get_meta(self.conn)
        self.components = tuple(c for c in self.meta["components"].split(",") if c)
        # Bounded in-memory cache for query embeddings (avoids repeated Ollama calls).
        self._embedder = Embedder(keep_alive=True,
                                  query_cache_size=settings.get("query_embed_cache_size"))
        self._ids = None
        self._matrix = None
        self._hnsw = None
        self._hnsw_path = db_file.with_name(HNSW_INDEX_FILE)
        # Memory vector cache: loaded once on first semantic memory search.
        self._memory_ids = None
        self._memory_matrix = None
        self._memory_id_to_pos = None
        self._memory_hnsw = None
        self._memory_hnsw_path = db_file.with_name(MEMORY_HNSW_INDEX_FILE)
        self.has_memory = bool(self.conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'").fetchone())

    # ---- lifecycle -------------------------------------------------------
    def close(self):
        self.conn.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    # ---- inspection ------------------------------------------------------
    def info(self):
        """Summary of how this store is built and what it contains."""
        keys = ("embed_model", "chunker", "chunk_size", "retriever", "components",
                "vector_backend", "vector_dtype", "dim", "n_docs", "n_chunks",
                "built_at", "schema_version", "memory_enabled", "memory_model",
                "memory_vector_dtype", "memory_hnsw", "n_memories", "n_memory_vectors")
        result = {k: self.meta.get(k) for k in keys}
        if self.has_memory:
            result["n_memories"] = self.conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
            result["active_memories"] = self.conn.execute(
                "SELECT COUNT(*) FROM memories WHERE status IN ('active','contested')").fetchone()[0]
            result["n_entities"] = self.conn.execute("SELECT COUNT(*) FROM entities").fetchone()[0]
            result["n_relationships"] = self.conn.execute(
                "SELECT COUNT(*) FROM relationships").fetchone()[0]
        else:
            result.update({"n_memories": 0, "active_memories": 0,
                           "n_entities": 0, "n_relationships": 0})
        return result

    def warm(self):
        """Load the document vector index and the Ollama embedding model."""
        mode = self.meta["retriever"]
        if "vectors" in self.components:
            if mode == "hnsw":
                self._load_hnsw_index()
            elif self._matrix is None:
                self._load_vectors()
            # same code path (and Ollama options) as a real query, so the model stays loaded
            self._embedder.embed(self.meta["embed_model"], ["warm up"], "query")

    # ---- public retrieval ------------------------------------------------
    def search(self, query, k=5, mode=None, include_memories=True):
        """Return ranked document chunks and structured memories.

        Document results honour the tuned retriever. Active/contested memories are
        searched semantically and by keyword, then fused with chunk results using
        reciprocal-rank fusion. The default preserves the existing `search()` API
        fields while adding `kind`, memory metadata and source provenance.

        The query is embedded once and the vector is reused for both document and
        memory dense search.
        """
        mode = mode or self.meta["retriever"]
        needs = {"dense": ("vectors",), "hnsw": ("vectors",),
                 "bm25": ("postings",), "hybrid": ("vectors", "postings")}.get(mode)
        if needs is None:
            raise ValueError(f"unknown retriever: {mode}")
        missing = [c for c in needs if c not in self.components]
        if missing:
            raise ValueError(f"mode '{mode}' needs {missing}, which this store doesn't contain "
                             f"(it holds: {', '.join(self.components)})")

        # Embed only when the selected document retriever needs a vector. BM25-only
        # queries must work without Ollama; memory search may independently attempt a
        # semantic vector and safely fall back to keyword/graph retrieval.
        qv_arr = None
        if mode in ("dense", "hnsw", "hybrid"):
            embed_model = self.meta["embed_model"]
            qv = self._embedder.embed(embed_model, [query], "query",
                                      use_query_cache=True)[0]
            qv_arr = np.asarray(qv, dtype="float32") if np is not None else qv

        if mode == "dense":
            scores = self._dense_scores(qv_arr)
        elif mode == "hnsw":
            scores = self._hnsw_scores(qv_arr)
        elif mode == "bm25":
            scores = self._sparse_scores(query)
        else:
            scores = rrf_fuse(self._dense_scores(qv_arr), self._sparse_scores(query))
        chunk_hits = self._fetch(sorted(scores, key=lambda i: -scores[i])[:CANDIDATES], scores)
        if not include_memories or not self.has_memory:
            return [dict(hit, kind="chunk") for hit in chunk_hits[:k]]

        memory_hits = self.search_memories(
            query, k=max(k, CANDIDATES), qv=qv_arr,
            semantic=(mode != "bm25"))
        ranked = defaultdict(float)
        objects = {}
        for rank, hit in enumerate(chunk_hits):
            key = ("chunk", hit["id"])
            ranked[key] += 1.0 / (60 + rank)
            objects[key] = dict(hit, kind="chunk")
        for rank, hit in enumerate(memory_hits):
            key = ("memory", hit["memory_id"])
            ranked[key] += 1.0 / (60 + rank)
            objects[key] = dict(hit, kind="memory")
        best = sorted(ranked, key=lambda item: -ranked[item])[:k]
        return [dict(objects[key], score=float(ranked[key])) for key in best]

    def search_memories(self, query, k=10, category=None, entity=None,
                        expand_graph=True, graph_depth=2, qv=None, semantic=True):
        """Search memories and expand through related entities (one or two graph hops).

        `qv` is an optional pre-computed query vector (float32 list/array) to avoid
        re-embedding the query when it was already embedded for document search.
        """
        memory_flag = str(self.meta.get("memory_enabled", "true")).lower()
        if not self.has_memory or memory_flag in ("0", "false", "no", "none", ""):
            return []
        # Avoid materialising every active memory ID on an unfiltered query. The
        # vector matrix, HNSW index and BM25 SQL already restrict themselves to
        # active/contested rows. Only build an ID set when metadata filters require
        # exact candidate restriction.
        conditions = ["m.status IN ('active','contested')"]
        params = []
        filtered = bool(category or entity)
        if category:
            conditions.append("m.category=?")
            params.append(str(category).lower())
        if entity:
            conditions.append(
                "EXISTS (SELECT 1 FROM memory_entities me JOIN entities e "
                "ON e.id=me.entity_id WHERE me.memory_id=m.id "
                "AND e.normalized_name LIKE ?)")
            params.append(f"%{' '.join(tokenize(entity))}%")

        active_ids = None
        if filtered:
            active_ids = {int(row[0]) for row in self.conn.execute(
                "SELECT m.id FROM memories m WHERE " + " AND ".join(conditions), params)}
            if not active_ids:
                return []

        # If the caller did not already embed this query (e.g. BM25 document
        # retrieval), try once using the actual query text. A stopped Ollama server
        # is not fatal: sparse and graph retrieval remain available.
        if qv is None and semantic:
            try:
                qv = self._embedder.embed(self.meta["embed_model"], [query], "query",
                                          use_query_cache=True)[0]
            except Exception:
                qv = None
        dense_scores = {}
        if qv is not None:
            try:
                # HNSW is used for unfiltered memory search only. For entity/category
                # filters, exact search guarantees that filtering cannot hide matches.
                if category is None and entity is None and self._memory_hnsw_enabled():
                    dense_scores = self._memory_hnsw_scores(qv, active_ids)
                else:
                    dense_scores = self._memory_dense_scores(qv, active_ids)
            except Exception:
                dense_scores = {}
        sparse_scores = self._memory_sparse_scores(query, active_ids)
        scores = rrf_fuse(dense_scores, sparse_scores) if dense_scores else sparse_scores
        ranked = sorted(scores, key=lambda mid: -scores[mid])[:max(k, CANDIDATES)]
        selected_scores = {mid: scores[mid] for mid in ranked}

        related_via = {}
        if expand_graph and ranked:
            # Set-based bounded graph expansion: at most two entity/memory batches
            # per hop, rather than one SQL round-trip for each node.
            depth_limit = max(1, min(int(graph_depth), 2))
            base_ids = ranked[:min(8, len(ranked))]
            marks = ",".join("?" for _ in base_ids)
            rows = self.conn.execute(
                f"SELECT me.entity_id, e.name FROM memory_entities me "
                f"JOIN entities e ON e.id=me.entity_id WHERE me.memory_id IN ({marks})",
                base_ids).fetchall()
            frontier = {int(row[0]): row[1] for row in rows}
            seen_entities = set()
            for depth in range(depth_limit):
                entity_ids = [eid for eid in frontier if eid not in seen_entities][:40]
                if not entity_ids:
                    break
                seen_entities.update(entity_ids)
                entity_marks = ",".join("?" for _ in entity_ids)
                neighbours = self.conn.execute(
                    f"SELECT DISTINCT me.entity_id, e.name, m.id "
                    f"FROM memory_entities me JOIN entities e ON e.id=me.entity_id "
                    f"JOIN memories m ON m.id=me.memory_id "
                    f"WHERE me.entity_id IN ({entity_marks}) "
                    f"AND m.status IN ('active','contested') LIMIT 800",
                    entity_ids).fetchall()
                discovered_memory_ids = set()
                for entity_id, entity_name, memory_id in neighbours:
                    mid = int(memory_id)
                    if active_ids is not None and mid not in active_ids:
                        continue
                    discovered_memory_ids.add(mid)
                    if mid not in selected_scores:
                        selected_scores[mid] = 1.0 / (75 + len(selected_scores) + depth * 20)
                        related_via[mid] = entity_name
                if depth + 1 >= depth_limit or not discovered_memory_ids:
                    break
                memory_ids = list(discovered_memory_ids)
                mem_marks = ",".join("?" for _ in memory_ids)
                related_rows = self.conn.execute(
                    f"SELECT me.entity_id, e.name FROM memory_entities me "
                    f"JOIN entities e ON e.id=me.entity_id "
                    f"WHERE me.memory_id IN ({mem_marks})", memory_ids).fetchall()
                frontier = {int(row[0]): row[1] for row in related_rows
                            if int(row[0]) not in seen_entities}

        ordered = sorted(selected_scores, key=lambda mid: -selected_scores[mid])[:k]
        return self._fetch_memories(ordered, selected_scores, related_via)

    def related_memories(self, entity_name, k=20):
        """Return active facts connected to an entity (knowledge-graph lookup)."""
        memory_flag = str(self.meta.get("memory_enabled", "true")).lower()
        if (not self.has_memory or
                memory_flag in ("0", "false", "no", "none", "")):
            return []
        rows = self.conn.execute(
            "SELECT DISTINCT m.id FROM entities e JOIN memory_entities me ON me.entity_id=e.id "
            "JOIN memories m ON m.id=me.memory_id WHERE e.normalized_name LIKE ? "
            "AND m.status IN ('active','contested') ORDER BY m.confidence DESC LIMIT ?",
            (f"%{' '.join(tokenize(entity_name))}%", max(1, min(int(k), 100))))
        ids = [int(row[0]) for row in rows]
        return self._fetch_memories(ids, {mid: 1.0 / (i + 1) for i, mid in enumerate(ids)})

    # ---- document vector indexes ----------------------------------------
    def _load_vectors(self):
        if np is None:
            raise RuntimeError("dense search needs numpy: pip install numpy")
        dtype = self.meta["vector_dtype"]
        rows = self.conn.execute("SELECT chunk_id, vec FROM vectors ORDER BY chunk_id").fetchall()
        self._ids = np.array([r[0] for r in rows], dtype="int64")
        self._matrix = (np.vstack([np.frombuffer(r[1], dtype=dtype) for r in rows])
                        .astype("float32") if rows else np.zeros((0, 1), dtype="float32"))

    def _build_hnsw_from_db(self, dim):
        rows = self.conn.execute("SELECT chunk_id, vec FROM vectors ORDER BY chunk_id").fetchall()
        if not rows:
            return None
        ids = np.array([r[0] for r in rows], dtype="int64")
        dt = np.dtype(self.meta["vector_dtype"] or "float32")
        vecs = np.vstack([np.frombuffer(r[1], dtype=dt) for r in rows]).astype("float32")
        index = hnswlib.Index(space=HNSW_SPACE, dim=int(dim))
        index.init_index(max_elements=len(rows),
                         ef_construction=settings.get("hnsw_ef_construction"),
                         M=settings.get("hnsw_m"))
        index.add_items(vecs, ids)
        return index

    def _load_hnsw_index(self):
        if hnswlib is None:
            raise RuntimeError("hnsw search needs hnswlib: pip install hnswlib")
        if np is None:
            raise RuntimeError("hnsw search needs numpy: pip install numpy")
        if self._hnsw is not None:
            return self._hnsw
        dim = int(self.meta["dim"])
        index = hnswlib.Index(space=HNSW_SPACE, dim=dim)
        loaded = False
        if self._hnsw_path.exists():
            try:
                index.load_index(str(self._hnsw_path))
                expected_count = int(self.conn.execute(
                    "SELECT COUNT(*) FROM vectors").fetchone()[0])
                actual_count = (int(index.get_current_count())
                                if hasattr(index, "get_current_count") else expected_count)
                loaded = actual_count == expected_count
            except Exception:
                loaded = False
        if not loaded:
            built = self._build_hnsw_from_db(dim)
            if built is None:
                # An empty vector table has no usable ANN index. The caller treats
                # None as an empty result rather than operating on an uninitialised index.
                self._hnsw = None
                return None
            index = built
            try:
                tmp = self._hnsw_path.with_name(self._hnsw_path.name + ".tmp")
                tmp.unlink(missing_ok=True)
                index.save_index(str(tmp))
                os.replace(tmp, self._hnsw_path)
            except OSError:
                pass
        index.set_ef(settings.get("hnsw_ef_search"))
        self._hnsw = index
        return self._hnsw

    def _hnsw_scores(self, qv):
        index = self._load_hnsw_index()
        if index is None:
            return {}
        index.set_ef(settings.get("hnsw_ef_search"))
        n = int(self.meta["n_chunks"])
        if n == 0:
            return {}
        qv_arr = np.atleast_2d(np.asarray(qv, dtype="float32"))
        labels, distances = index.knn_query(qv_arr, k=min(CANDIDATES, n))
        # hnswlib "l2" distances are squared L2; convert to cosine similarity.
        sims = 1.0 - distances[0] / 2.0
        return {int(labels[0][i]): float(sims[i]) for i in range(len(labels[0]))}

    def _dense_scores(self, qv):
        """Cosine similarity over the cached document matrix.

        `qv` is a pre-computed query vector (list or np.ndarray of float32).
        Uses argpartition (O(n)) instead of argsort (O(n log n)) for top-k.
        """
        if self._matrix is None:
            self._load_vectors()
        if len(self._ids) == 0:
            return {}
        qv_arr = np.asarray(qv, dtype="float32")
        sims = self._matrix @ qv_arr
        n = len(sims)
        k = min(CANDIDATES, n)
        if k >= n:
            order = np.argsort(-sims)
        else:
            part = np.argpartition(-sims, kth=k - 1)[:k]
            order = part[np.argsort(-sims[part])]
        return {int(self._ids[i]): float(sims[i]) for i in order}

    # ---- memory vector index (cached in RAM) ----------------------------
    def _load_memory_vectors(self):
        """Load all active memory vectors once into a contiguous RAM matrix.

        Subsequent queries filter via NumPy indexing instead of re-reading SQLite.
        """
        if np is None:
            raise RuntimeError("memory semantic search needs numpy: pip install numpy")
        dtype = self.meta.get("memory_vector_dtype", "float32")
        rows = self.conn.execute(
            "SELECT v.memory_id, v.vec FROM memory_vectors v "
            "JOIN memories m ON m.id = v.memory_id "
            "WHERE m.status IN ('active','contested') ORDER BY v.memory_id").fetchall()
        self._memory_ids = np.array([r[0] for r in rows], dtype="int64")
        self._memory_matrix = (np.vstack(
            [np.frombuffer(r[1], dtype=dtype) for r in rows]).astype("float32")
            if rows else np.zeros((0, 1), dtype="float32"))
        # ID -> matrix position mapping for fast filtering.
        self._memory_id_to_pos = {int(mid): pos for pos, mid in enumerate(self._memory_ids)}

    def _memory_dense_scores(self, qv, allowed_ids=None):
        """Exact cosine similarity over cached memory vectors.

        With no filter, multiply directly against the cached contiguous matrix. A
        filtered query creates only the required sub-matrix and remains exact.
        """
        if np is None:
            raise RuntimeError("memory semantic search needs numpy: pip install numpy")
        if self._memory_matrix is None:
            self._load_memory_vectors()
        if len(self._memory_ids) == 0:
            return {}
        if allowed_ids is None:
            sub_ids, sub_mat = self._memory_ids, self._memory_matrix
        else:
            if not allowed_ids:
                return {}
            positions = [self._memory_id_to_pos[mid] for mid in allowed_ids
                         if mid in self._memory_id_to_pos]
            if not positions:
                return {}
            position_array = np.asarray(positions, dtype="int64")
            sub_ids = self._memory_ids[position_array]
            sub_mat = self._memory_matrix[position_array]
        qv_arr = np.asarray(qv, dtype="float32")
        sims = sub_mat @ qv_arr
        n = len(sims)
        k = min(CANDIDATES, n)
        if k >= n:
            order = np.argsort(-sims)
        else:
            part = np.argpartition(-sims, kth=k - 1)[:k]
            order = part[np.argsort(-sims[part])]
        return {int(sub_ids[i]): float(sims[i]) for i in order}

    def _memory_hnsw_enabled(self):
        return str(self.meta.get("memory_hnsw", "false")).lower() in ("1", "true", "yes")

    def _load_memory_hnsw_index(self):
        """Load or rebuild the persisted HNSW index for memory vectors."""
        if not self._memory_hnsw_enabled() or hnswlib is None or np is None:
            return None
        if self._memory_hnsw is not None:
            return self._memory_hnsw
        dtype = np.dtype(self.meta.get("memory_vector_dtype", "float32"))
        sample = self.conn.execute("SELECT vec FROM memory_vectors LIMIT 1").fetchone()
        if sample is None or len(sample[0]) % dtype.itemsize:
            return None
        dim = len(sample[0]) // dtype.itemsize
        if dim <= 0:
            return None
        index = hnswlib.Index(space=HNSW_SPACE, dim=dim)
        index_valid = False
        if self._memory_hnsw_path.exists():
            try:
                # All supported memory mutations invalidate this sidecar. Also check
                # its count against SQLite so an interrupted build cannot leave a
                # stale index silently omitting newly active memories.
                index.load_index(str(self._memory_hnsw_path))
                expected_count = int(self.conn.execute(
                    "SELECT COUNT(*) FROM memory_vectors v JOIN memories m "
                    "ON m.id=v.memory_id WHERE m.status IN ('active','contested')"
                ).fetchone()[0])
                actual_count = (int(index.get_current_count())
                                if hasattr(index, "get_current_count") else expected_count)
                index_valid = actual_count == expected_count
            except Exception:
                index_valid = False
        if not index_valid:
            rows = self.conn.execute(
                "SELECT v.memory_id, v.vec FROM memory_vectors v "
                "JOIN memories m ON m.id=v.memory_id "
                "WHERE m.status IN ('active','contested') ORDER BY v.memory_id").fetchall()
            if not rows:
                return None
            ids = np.array([r[0] for r in rows], dtype="int64")
            vectors = [np.frombuffer(r[1], dtype=dtype) for r in rows]
            dims = {len(v) for v in vectors}
            if len(dims) != 1:
                raise ValueError("memory vectors have inconsistent dimensions")
            vecs = np.vstack(vectors).astype("float32")
            index = hnswlib.Index(space=HNSW_SPACE, dim=vecs.shape[1])
            index.init_index(max_elements=len(rows),
                             ef_construction=settings.get("hnsw_ef_construction"),
                             M=settings.get("hnsw_m"))
            index.add_items(vecs, ids)
            try:
                tmp = self._memory_hnsw_path.with_name(self._memory_hnsw_path.name + ".tmp")
                tmp.unlink(missing_ok=True)
                index.save_index(str(tmp))
                os.replace(tmp, self._memory_hnsw_path)
            except OSError:
                pass
        index.set_ef(settings.get("hnsw_ef_search"))
        self._memory_hnsw = index
        return self._memory_hnsw

    def _memory_hnsw_scores(self, qv, allowed_ids=None):
        """Approximate nearest-neighbour scores over active memory vectors."""
        index = self._load_memory_hnsw_index()
        if index is None:
            return {}
        count = int(index.get_current_count()) if hasattr(index, "get_current_count") else 0
        if count <= 0:
            return {}
        index.set_ef(max(settings.get("hnsw_ef_search"), min(count, CANDIDATES * 4)))
        qv_arr = np.atleast_2d(np.asarray(qv, dtype="float32"))
        candidate_k = min(count, max(CANDIDATES, CANDIDATES * 4))
        labels, distances = index.knn_query(qv_arr, k=candidate_k)
        sims = 1.0 - distances[0] / 2.0
        result = {}
        for i, label in enumerate(labels[0]):
            mid = int(label)
            if allowed_ids is None or mid in allowed_ids:
                result[mid] = float(sims[i])
        return result

    # ---- keyword document retrieval -------------------------------------
    def _sparse_scores(self, query):
        n = int(self.meta.get("n_chunks", 0))
        avg = float(self.meta.get("avg_tokens", 1.0)) or 1.0
        terms = sorted(set(tokenize(query)))[:400]  # remain below SQLite's bind limit
        if not terms or n <= 0:
            return {}
        # Document frequency first (an index-only count), so words found in most
        # chunks ("the", "is") can be skipped instead of reading their huge postings.
        marks = ",".join("?" for _ in terms)
        doc_freq = dict(self.conn.execute(
            f"SELECT term, COUNT(*) FROM postings WHERE term IN ({marks}) GROUP BY term",
            terms).fetchall())
        terms = drop_common_terms([t for t in terms if t in doc_freq], doc_freq, n)
        if not terms:
            return {}
        marks = ",".join("?" for _ in terms)
        rows = self.conn.execute(
            f"SELECT p.term, p.chunk_id, p.tf, c.n_tokens FROM postings p "
            f"JOIN chunks c ON c.id=p.chunk_id WHERE p.term IN ({marks})",
            terms).fetchall()
        scores = defaultdict(float)
        for term, chunk_id, tf, length in rows:
            df = doc_freq[term]
            idf = math.log(1 + (n - df + 0.5) / (df + 0.5))
            norm = tf + BM25_K1 * (1 - BM25_B + BM25_B * length / avg)
            scores[int(chunk_id)] += idf * tf * (BM25_K1 + 1) / norm
        return dict(sorted(scores.items(), key=lambda kv: -kv[1])[:CANDIDATES])

    def _memory_sparse_scores(self, query, allowed_ids=None):
        terms = sorted(set(tokenize(query)))[:400]
        if not terms or (allowed_ids is not None and not allowed_ids):
            return {}
        marks = ",".join("?" for _ in terms)
        stats = self.conn.execute(
            "SELECT COUNT(*), AVG(length(text)) FROM memories "
            "WHERE status IN ('active','contested')").fetchone()
        n = max(1, int(stats[0] or 0))
        avg_len = max(1.0, float(stats[1] or 1.0))
        rows = self.conn.execute(
            f"WITH term_df AS (SELECT p.term, COUNT(*) AS df FROM memory_postings p "
            f"JOIN memories m ON m.id=p.memory_id "
            f"WHERE p.term IN ({marks}) AND m.status IN ('active','contested') "
            f"GROUP BY p.term) "
            f"SELECT p.term, p.memory_id, p.tf, length(m.text), d.df "
            f"FROM memory_postings p JOIN memories m ON m.id=p.memory_id "
            f"JOIN term_df d ON d.term=p.term WHERE p.term IN ({marks}) "
            f"AND m.status IN ('active','contested')",
            terms + terms).fetchall()
        scores = defaultdict(float)
        for term, memory_id, tf, length, df in rows:
            memory_id = int(memory_id)
            if allowed_ids is not None and memory_id not in allowed_ids:
                continue
            idf = math.log(1 + (n - df + 0.5) / (df + 0.5))
            norm = tf + BM25_K1 * (1 - BM25_B + BM25_B * (length or 0) / avg_len)
            scores[memory_id] += idf * tf * (BM25_K1 + 1) / norm
        return dict(sorted(scores.items(), key=lambda pair: -pair[1])[:CANDIDATES])

    # ---- result materialisation -----------------------------------------
    def _fetch(self, chunk_ids, scores):
        if not chunk_ids:
            return []
        marks = ",".join("?" * len(chunk_ids))
        rows = {r[0]: r for r in self.conn.execute(
            f"SELECT c.id, d.path, c.char_start, c.char_end, c.text FROM chunks c "
            f"JOIN documents d ON d.id=c.doc_id WHERE c.id IN ({marks})", chunk_ids)}
        return [{"id": i, "file": rows[i][1], "start": rows[i][2], "end": rows[i][3],
                 "text": rows[i][4], "score": float(scores[i])} for i in chunk_ids if i in rows]

    def _fetch_memories(self, memory_ids, scores, related_via=None):
        if not memory_ids:
            return []
        marks = ",".join("?" * len(memory_ids))
        memories = {int(r["id"]): dict(r) for r in self.conn.execute(
            f"SELECT * FROM memories WHERE id IN ({marks})", memory_ids)}
        # Batch-fetch sources for all memories at once (N+1 fix).
        source_rows = self.conn.execute(
            f"SELECT memory_id, document_path, char_start, char_end, excerpt, "
            f"is_current, source_reliability, created_at FROM memory_sources "
            f"WHERE memory_id IN ({marks}) ORDER BY memory_id, is_current DESC, created_at DESC",
            memory_ids).fetchall()
        sources_by_memory = defaultdict(list)
        for r in source_rows:
            sources_by_memory[int(r["memory_id"])].append(dict(r))
        # Batch-fetch entities for all memories at once (N+1 fix).
        entity_rows = self.conn.execute(
            f"SELECT me.memory_id, e.name FROM memory_entities me "
            f"JOIN entities e ON e.id=me.entity_id WHERE me.memory_id IN ({marks})",
            memory_ids).fetchall()
        entities_by_memory = defaultdict(list)
        for r in entity_rows:
            entities_by_memory[int(r["memory_id"])].append(r[0])

        output = []
        for memory_id in memory_ids:
            item = memories.get(int(memory_id))
            if not item:
                continue
            source_rows_mem = sources_by_memory.get(memory_id, [])
            source = source_rows_mem[0] if source_rows_mem else None
            entities = entities_by_memory.get(memory_id, [])
            output.append({
                "memory_id": int(memory_id), "id": int(memory_id), "kind": "memory",
                "file": ("(user-corrected local memory)" if item.get("extractor_model") == "user-edited"
                         else source["document_path"] if source else "(memory without source)"),
                "start": source["char_start"] if source else 0,
                "end": source["char_end"] if source else 0,
                "text": item["text"], "score": float(scores.get(memory_id, 0.0)),
                "category": item["category"], "confidence": float(item["confidence"]),
                "status": item["status"], "subject": item["subject"],
                "predicate": item["predicate"], "object": item["object"],
                "extractor_model": item["extractor_model"],
                "entities": entities,
                "source_excerpt": (source["excerpt"] if source and item.get("extractor_model") != "user-edited" else ""),
                "sources": source_rows_mem,
                "related_via": (related_via or {}).get(memory_id),
            })
        return output


def open_store(folder):
    """Open ``<folder>/.autorag/store.db`` read-only."""
    return Store(store_path(folder))
