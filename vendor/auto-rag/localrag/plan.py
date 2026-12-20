"""Decide how the corpus should be stored, based on the tuned config and corpus size."""
from __future__ import annotations

from dataclasses import dataclass, field

from . import settings


@dataclass
class StoragePlan:
    retriever: str
    components: tuple          # subset of ("vectors", "postings")
    vector_dtype: str | None   # "float32", "float16" or None when no vectors are stored
    dim: int | None
    n_chunks: int
    est_vector_mb: float       # size of the vectors if stored as float32
    memory_vector_dtype: str | None = None  # "float32", "float16" or None
    est_memory_mb: float = 0.0 # size of memory vectors if stored as float32
    memory_hnsw: bool = False  # whether to build a HNSW index for memory vectors
    notes: list = field(default_factory=list)

    def describe(self):
        lines = [
            f"retriever={self.retriever}  chunks={self.n_chunks:,}  "
            f"stores={'+'.join(self.components)}",
        ]
        if self.vector_dtype:
            lines.append(f"vectors: dim={self.dim} dtype={self.vector_dtype} "
                         f"(~{self.est_vector_mb:.0f} MB as float32)")
        if self.memory_vector_dtype:
            lines.append(f"memory vectors: dtype={self.memory_vector_dtype} "
                         f"(~{self.est_memory_mb:.0f} MB as float32)")
        if self.memory_hnsw:
            lines.append("memory HNSW index: enabled")
        lines += [f"note: {n}" for n in self.notes]
        return "\n".join(lines)


def plan_storage(cfg, n_chunks, dim=None, n_memories=0):
    """Choose which structures to build.

    Rules:
      1. Store only what the winning retriever reads.
            dense  -> vectors            hnsw  -> vectors (approx. HNSW index)
            bm25   -> postings           hybrid -> both
          Chunk text and per-document hashes are always stored.
      2. Vectors are float32 unless they would exceed VECTOR_FLOAT16_ABOVE_MB,
         then float16 (half the size on disk, small precision loss).
      3. Memory vectors follow the same float16 rule via MEMORY_FLOAT16_ABOVE_MB.
      4. Memory vectors get a HNSW index when the active memory count exceeds
         MEMORY_HNSW_THRESHOLD.
      5. Warn when exact dense search will be slow (> EXACT_SEARCH_MAX_CHUNKS chunks).
    """
    from . import config

    mode = cfg["retriever"]
    components, notes = [], []
    dtype, est_mb = None, 0.0
    memory_dtype, est_memory_mb = None, 0.0
    memory_hnsw = False

    if mode in ("dense", "hnsw", "hybrid"):
        if dim is None:
            raise ValueError("embedding dimension is required for a dense, hnsw or hybrid store")
        components.append("vectors")
        est_mb = n_chunks * dim * 4 / 1e6
        dtype = "float16" if est_mb > settings.get("float16_above_mb") else "float32"
        if dtype == "float16":
            notes.append(f"vectors would be {est_mb:.0f} MB as float32, so stored as float16")
        if mode != "hnsw" and n_chunks > settings.get("exact_search_max_chunks"):
            notes.append(f"{n_chunks:,} chunks: exact dense search may be slow; "
                         "use retriever='hnsw' for approximate HNSW search")
    if mode in ("bm25", "hybrid"):
        components.append("postings")
    if mode == "bm25":
        notes.append("keyword-only store: queries need no Ollama and no embeddings")

    # Memory vector precision decision.
    if n_memories > 0:
        est_memory_mb = n_memories * (dim or 768) * 4 / 1e6
        memory_dtype = "float16" if est_memory_mb > settings.get("memory_float16_above_mb") else "float32"
        if memory_dtype == "float16":
            notes.append(f"memory vectors would be {est_memory_mb:.0f} MB as float32, "
                         f"so stored as float16")
        # Automatic HNSW for memory vectors beyond the threshold.
        if n_memories > settings.get("memory_hnsw_threshold"):
            memory_hnsw = True
            notes.append(f"{n_memories:,} memories: automatic HNSW index enabled")

    return StoragePlan(mode, tuple(components), dtype, dim, n_chunks, est_mb,
                       memory_dtype, est_memory_mb, memory_hnsw, notes)
