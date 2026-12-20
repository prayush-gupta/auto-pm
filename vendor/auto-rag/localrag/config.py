"""Shared constants and default search-space settings."""

OLLAMA_URL = "http://localhost:11434"

# Folder (inside the documents folder) where caches and results are stored.
WORK_DIR_NAME = ".autorag"

# File types read as plain text. Other formats (pdf, docx, xlsx, pptx, doc, xls, ppt)
# are handled by readers in loaders.py. json is also read as text, then pretty-printed.
TEXT_EXTENSIONS = {".txt", ".md", ".rst", ".csv", ".log", ".yaml", ".yml"}
MIN_DOC_CHARS = 200

# Model-name fragments used to tell embedding models from chat models.
EMBED_HINTS = ("embed", "bge", "minilm", "e5", "gte", "arctic")

# Some embedding models expect task prefixes: (query_prefix, document_prefix).
EMBED_PREFIXES = {
    "nomic-embed-text": ("search_query: ", "search_document: "),
    "e5": ("query: ", "passage: "),
}

# Persistent store (SQLite).
STORE_FILE_NAME = "store.db"
STORE_SCHEMA_VERSION = 3
VECTOR_FLOAT16_ABOVE_MB = 256     # store float16 when float32 vectors would exceed this
EXACT_SEARCH_MAX_CHUNKS = 200_000  # beyond this, exact dense search gets slow

# HNSW approximate nearest-neighbour index (retriever="hnsw").
# Requires `pip install hnswlib`. Vectors are L2-normalised, so for unit
# vectors squared L2 distance ranks identically to cosine similarity:
#   cos = 1 - d^2 / 2   (d^2 = ||a-b||^2)
HNSW_INDEX_FILE = "store.hnsw"          # persisted index next to store.db
HNSW_SPACE = "l2"                       # hnswlib space: "l2" / "ip" / "cosine"
HNSW_M = 16                             # max connections per node (build quality)
HNSW_EF_CONSTRUCTION = 200              # index-build search depth
HNSW_EF_SEARCH = 50                     # query-time search depth (higher = more accurate)

# Search space explored by `tune`.
DEFAULT_CHUNKERS = ("fixed", "paragraph")
DEFAULT_CHUNK_SIZES = (400, 800, 1500)
# "hnsw" is an opt-in approximate search mode (needs hnswlib installed).
DEFAULT_RETRIEVERS = ("dense", "bm25", "hybrid")
HNSW_RETRIEVERS = ("dense", "bm25", "hybrid", "hnsw")

# Evaluation settings.
DEFAULT_QUESTIONS = 30
DEFAULT_TOP_K = 5
PASSAGE_CHARS = 500          # size of the passage a test question is written from
MIN_HIT_OVERLAP_CHARS = 150  # chunk must cover this much of the source passage
MIN_CHUNK_CHARS = 30

# -- Memory extraction batching ----------------------------------------------
MEMORY_EXTRACTION_BATCH_SIZE = 6       # chunks per LLM extraction request
MEMORY_EXTRACTION_MAX_BATCH = 12       # upper bound for batch size

# -- Memory vector HNSW ------------------------------------------------------
MEMORY_HNSW_THRESHOLD = 10_000         # active memories above this get HNSW
MEMORY_HNSW_M = 16
MEMORY_HNSW_EF_CONSTRUCTION = 200
MEMORY_HNSW_EF_SEARCH = 50
MEMORY_HNSW_INDEX_FILE = "store.memory.hnsw"

# -- Query embedding cache ---------------------------------------------------
QUERY_EMBED_CACHE_SIZE = 128           # bounded LRU cache for query embeddings
