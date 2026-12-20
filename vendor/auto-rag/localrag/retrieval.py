"""Retrievers: dense (embeddings), BM25 (keywords), HNSW (approximate ANN)
and hybrid (rank fusion)."""
import math
import re
from collections import Counter, defaultdict

try:
    import numpy as np
except ImportError:  # pure-Python fallback is used
    np = None

try:  # optional: only needed for the `hnsw` approximate search mode
    import hnswlib
except ImportError:
    hnswlib = None

from . import settings
from .config import HNSW_SPACE

CANDIDATES = 50   # candidates taken from each retriever before fusion
RRF_K = 60        # reciprocal-rank-fusion constant
BM25_K1 = 1.5
BM25_B = 0.75
# Terms found in more than this share of the chunks add almost nothing to a BM25
# score (idf is near zero) but force a scan of most of the index, so they are
# skipped. Only applied to corpora of at least COMMON_TERM_MIN_CHUNKS chunks, and
# never when it would leave the query with no terms at all.
COMMON_TERM_FRACTION = 0.5
COMMON_TERM_MIN_CHUNKS = 200


def drop_common_terms(terms, doc_freq, n_chunks):
    """Remove very common query terms. `doc_freq` maps term -> number of chunks."""
    if n_chunks < COMMON_TERM_MIN_CHUNKS:
        return list(terms)
    limit = COMMON_TERM_FRACTION * n_chunks
    kept = [t for t in terms if doc_freq.get(t, 0) <= limit]
    return kept or list(terms)


def rrf_fuse(*score_maps):
    """Reciprocal rank fusion of several {item: score} maps."""
    fused = defaultdict(float)
    for part in score_maps:
        for rank, item in enumerate(sorted(part, key=lambda x: -part[x])):
            fused[item] += 1.0 / (RRF_K + rank)
    return fused


def tokenize(text):
    return re.findall(r"\w+", text.lower())


class BM25:
    """Minimal Okapi BM25 over a list of texts."""

    def __init__(self, texts, k1=BM25_K1, b=BM25_B):
        self.k1, self.b = k1, b
        self.tf = [Counter(tokenize(t)) for t in texts]
        self.lengths = [sum(c.values()) for c in self.tf]
        self.avg_len = (sum(self.lengths) / len(self.lengths)) if self.lengths else 1
        self.avg_len = self.avg_len or 1
        self.n = len(texts)
        self.postings = defaultdict(list)
        for i, counts in enumerate(self.tf):
            for word in counts:
                self.postings[word].append(i)

    def scores(self, query):
        out = defaultdict(float)
        words = set(tokenize(query))
        words = drop_common_terms(
            [w for w in words if w in self.postings],
            {w: len(self.postings[w]) for w in words if w in self.postings}, self.n)
        for word in words:
            docs = self.postings.get(word)
            if not docs:
                continue
            idf = math.log(1 + (self.n - len(docs) + 0.5) / (len(docs) + 0.5))
            for i in docs:
                f = self.tf[i][word]
                norm = f + self.k1 * (1 - self.b + self.b * self.lengths[i] / self.avg_len)
                out[i] += idf * f * (self.k1 + 1) / norm
        return out


class Index:
    """Searchable index over a list of chunks."""

    def __init__(self, chunks, embed_model, embedder, dense=True, sparse=True):
        self.chunks = chunks
        self.model = embed_model
        self.embedder = embedder
        texts = [c["text"] for c in chunks]
        self.bm25 = BM25(texts) if sparse else None
        self.vectors = None
        self._hnsw = None
        if dense and texts:
            vecs = embedder.embed(embed_model, texts, "document")
            self.vectors = np.array(vecs, dtype="float32") if np is not None else vecs

    def _dense_scores(self, query):
        if not self.chunks:
            return {}
        qv = self.embedder.embed(self.model, [query], "query")[0]
        if np is not None:
            sims = self.vectors @ np.array(qv, dtype="float32")
            n = len(sims)
            k = min(CANDIDATES, n)
            if k >= n:
                order = np.argsort(-sims)
            else:
                part = np.argpartition(-sims, kth=k - 1)[:k]
                order = part[np.argsort(-sims[part])]
            return {int(i): float(sims[i]) for i in order}
        sims = [sum(a * b for a, b in zip(v, qv)) for v in self.vectors]
        order = sorted(range(len(sims)), key=lambda i: -sims[i])[:CANDIDATES]
        return {i: sims[i] for i in order}

    def _build_hnsw(self):
        """Build an in-memory HNSW index over the stored document vectors."""
        if self.vectors is None:
            raise RuntimeError("no vectors stored: cannot build HNSW index")
        vecs = np.asarray(self.vectors, dtype="float32")
        n = vecs.shape[0]
        index = hnswlib.Index(space=HNSW_SPACE, dim=vecs.shape[1])
        index.init_index(max_elements=n,
                         ef_construction=settings.get("hnsw_ef_construction"),
                         M=settings.get("hnsw_m"))
        index.add_items(vecs, np.arange(n, dtype="int64"))
        index.set_ef(settings.get("hnsw_ef_search"))
        self._hnsw = index

    def _hnsw_scores(self, query):
        """Approximate nearest-neighbour scores via the HNSW index.

        Vectors are L2-normalised, so squared L2 distance ranks identically to
        cosine similarity:  cos = 1 - d^2 / 2.  Scores are therefore on the
        same [-1, 1] scale as the exact dense search.
        """
        if not self.chunks:
            return {}
        if hnswlib is None:
            raise RuntimeError("hnsw search needs hnswlib: pip install hnswlib")
        if np is None:
            raise RuntimeError("hnsw search needs numpy: pip install numpy")
        if self._hnsw is None:
            self._build_hnsw()
        n = len(self.chunks)
        if n == 0:
            return {}
        qv = np.array(self.embedder.embed(self.model, [query], "query")[0],
                      dtype="float32")
        labels, distances = self._hnsw.knn_query(
            np.atleast_2d(qv), k=min(CANDIDATES, n))
        # hnswlib "l2" distances are squared L2; convert to cosine similarity.
        sims = 1.0 - distances[0] / 2.0
        return {int(labels[0][i]): float(sims[i]) for i in range(len(labels[0]))}

    def _sparse_scores(self, query):
        if self.bm25 is None:
            raise RuntimeError("this index was built without keyword (BM25) data")
        scores = self.bm25.scores(query)
        return dict(sorted(scores.items(), key=lambda kv: -kv[1])[:CANDIDATES])

    def search(self, query, k=5, mode="hybrid"):
        if mode == "dense":
            scores = self._dense_scores(query)
        elif mode == "hnsw":
            scores = self._hnsw_scores(query)
        elif mode == "bm25":
            scores = self._sparse_scores(query)
        elif mode == "hybrid":
            scores = rrf_fuse(self._dense_scores(query), self._sparse_scores(query))
        else:
            raise ValueError(f"unknown retriever: {mode}")
        top = sorted(scores, key=lambda i: -scores[i])[:k]
        return [dict(self.chunks[i], score=float(scores[i])) for i in top]
