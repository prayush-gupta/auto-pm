"""User-editable settings, saved to ``settings.json`` and editable from the browser UI.

``SCHEMA`` is the single source of truth: it drives validation, the defaults,
and the form the UI renders. Code reads values with ``settings.get("key")`` at
the moment it needs them, so a saved change applies to the next operation
without restarting the server. (Values read once per run, such as the tuning
grid, apply from the next run; batch size and parallelism are read per
request, so they take effect on the very next embedding call.)

The file lives next to ``ui.py`` by default; override with LOCALRAG_SETTINGS.
"""
import json
import os
import re
import threading
from pathlib import Path

from . import config

SETTINGS_FILE = Path(os.environ.get("LOCALRAG_SETTINGS")
                     or Path(__file__).resolve().parent.parent / "settings.json")

CHUNKERS = ("fixed", "paragraph")
RETRIEVERS = ("dense", "bm25", "hybrid", "hnsw")


def _spec(key, label, group, kind, default, help="", **extra):
    return {"key": key, "label": label, "group": group, "type": kind,
            "default": default, "help": help, **extra}


SCHEMA = [
    # -- Resources -----------------------------------------------------------
    _spec("cpu_cores", "CPU cores", "Resources", "choice", 2,
          "Threads for NumPy and for Ollama inference.",
          choices=[1, 2, 4, 6, 8, 10, 12, 14, 20]),
    _spec("ram_gb", "RAM target (GB)", "Resources", "choice", 4,
          "Scales the automatic embedding batch size. An approximate target, "
          "not a hard cap on Ollama's separate process.",
          choices=[2, 4, 8, 16, 32]),

    # -- Embedding throughput -----------------------------------------------
    _spec("embed_batch_size", "Embedding batch size", "Embedding", "int", 0,
          "Texts sent per /api/embed request. 0 = automatic (RAM target x 4, "
          "up to the maximum below).", min=0, max=1024),
    _spec("embed_batch_max", "Automatic batch size maximum", "Embedding", "int", 128,
          "Upper bound used when the batch size is automatic.", min=1, max=1024),
    _spec("embed_parallel", "Parallel embedding requests", "Embedding", "int", 2,
          "Batches in flight at once. Ollama only runs them concurrently if "
          "OLLAMA_NUM_PARALLEL is at least this high; otherwise they queue.",
          min=1, max=16),
    _spec("embed_num_ctx", "Embedding context window (tokens)", "Embedding", "int", 2048,
          "Context window requested for embedding calls. Smaller uses less memory "
          "per request. 0 = the model's default.", min=0, max=131072),

    # -- Ollama --------------------------------------------------------------
    _spec("ollama_url", "Ollama URL", "Ollama", "str", config.OLLAMA_URL,
          "Address of the local Ollama server."),
    _spec("ollama_timeout", "Request timeout (seconds)", "Ollama", "int", 600,
          "Applies to embedding, generation and chat requests.", min=10, max=86400),
    _spec("ollama_keep_alive", "Keep models loaded for", "Ollama", "duration", "30m",
          "How long Ollama keeps a model in memory after a chat, query or warm-up, "
          "e.g. 10m, 2h. -1 = until Ollama stops, 0 = unload right away. Avoids the slow "
          "first answer after a pause. Not applied while tuning or building, so those "
          "runs don't keep every model in RAM."),

    # -- Search --------------------------------------------------------------
    _spec("store_cache_size", "Folders kept loaded in memory", "Search", "int", 3,
          "Loaded folders answer questions without re-reading their vectors. Each one "
          "holds its vector matrix in RAM. 0 = off (open and close per question). "
          "Use Release loaded data below to free them now.", min=0, max=20),

    # -- Chat ----------------------------------------------------------------
    _spec("chat_history_messages", "Messages of history sent to the model", "Chat", "int", 6,
          "How many recent messages the model sees when you build on a conversation "
          "(3 = the last question and answer plus the new one). Saved chats keep "
          "everything regardless; this only limits what is sent. 0 = none.",
          min=0, max=40),

    # -- Tuning --------------------------------------------------------------
    _spec("tune_strategy", "Search strategy", "Tuning", "choice", "staged",
          "staged: choose chunker and size with the first embedding model, then "
          "compare the other models at that setting only. full: try every "
          "combination.", choices=["staged", "full"]),
    _spec("chunkers", "Chunkers to try", "Tuning", "multi", list(config.DEFAULT_CHUNKERS),
          "", choices=list(CHUNKERS)),
    _spec("chunk_sizes", "Chunk sizes to try (characters)", "Tuning", "intlist",
          list(config.DEFAULT_CHUNK_SIZES), "Comma-separated, e.g. 400, 800, 1500. These are character counts, not tokens.",
          min=50, max=20000),
    _spec("chunk_overlap_percent", "Chunk overlap (%)", "Tuning", "int", 17,
          "Overlap between adjacent fixed-size chunks. 17% preserves the previous default; "
          "0 disables overlap. Changing this setting triggers rechunking on the next build.",
          min=0, max=75),
    _spec("retrievers", "Retrievers to try", "Tuning", "multi",
          list(config.DEFAULT_RETRIEVERS),
          "hnsw is approximate search and needs hnswlib installed.",
          choices=list(RETRIEVERS)),
    _spec("questions", "Evaluation questions", "Tuning", "int", config.DEFAULT_QUESTIONS,
          "Default number of test questions for a tuning run.", min=1, max=200),
    _spec("top_k", "Default results (top k)", "Tuning", "int", config.DEFAULT_TOP_K,
          "Results scored per question and returned by default.", min=1, max=50),
    _spec("passage_chars", "Test passage size (characters)", "Tuning", "int",
          config.PASSAGE_CHARS, "Size of the passage each test question is written from. "
          "Delete .autorag/qa.json after changing it.", min=100, max=5000),
    _spec("min_hit_overlap", "Minimum hit overlap (characters)", "Tuning", "int",
          config.MIN_HIT_OVERLAP_CHARS,
          "A chunk must cover this much of the source passage to count as a hit.",
          min=1, max=5000),

    # -- Index and storage ---------------------------------------------------
    _spec("min_chunk_chars", "Minimum chunk length", "Index", "int", config.MIN_CHUNK_CHARS,
          "Shorter chunks are dropped.", min=1, max=2000),
    _spec("float16_above_mb", "Store float16 vectors above (MB)", "Index", "int",
          config.VECTOR_FLOAT16_ABOVE_MB,
          "Vectors larger than this are stored at half precision. Changing it "
          "rebuilds the store on the next create.", min=1, max=1_000_000),
    _spec("memory_float16_above_mb", "Store float16 memory vectors above (MB)", "Index", "int",
          config.VECTOR_FLOAT16_ABOVE_MB,
          "Memory vectors larger than this are stored at half precision. "
          "Changing it rebuilds memory vectors on the next create.", min=1, max=1_000_000),
    _spec("exact_search_max_chunks", "Exact search warning threshold (chunks)", "Index",
          "int", config.EXACT_SEARCH_MAX_CHUNKS,
          "Above this, the build suggests the hnsw retriever.", min=1000, max=100_000_000),
    _spec("hnsw_m", "HNSW connections (M)", "Index", "int", config.HNSW_M,
          "Takes effect when the HNSW index is next built.", min=4, max=128),
    _spec("hnsw_ef_construction", "HNSW build depth", "Index", "int",
          config.HNSW_EF_CONSTRUCTION, "", min=10, max=2000),
    _spec("hnsw_ef_search", "HNSW search depth", "Index", "int", config.HNSW_EF_SEARCH,
          "Higher is more accurate and slower.", min=10, max=2000),
    _spec("memory_extraction_batch_size", "Chunks per memory extraction batch", "Memory", "int",
          config.MEMORY_EXTRACTION_BATCH_SIZE,
          "How many document chunks are sent to the memory extraction model in "
          "a single request. Larger batches reduce LLM calls but need more "
          "context window. Start with 4–6 and increase only after checking VRAM "
          "and extraction quality. 0 = automatic based on the RAM target.",
          min=0, max=config.MEMORY_EXTRACTION_MAX_BATCH),
    _spec("memory_extraction_num_ctx", "Memory extraction context window (tokens)",
          "Memory", "int", 8192,
          "Context window requested for batched fact/entity extraction. Increase "
          "only if the model truncates the batch response; larger windows use more VRAM.",
          min=2048, max=131072),
    _spec("memory_hnsw_threshold", "Memory HNSW threshold (memories)", "Memory", "int",
          config.MEMORY_HNSW_THRESHOLD,
          "Active memories above this count get an automatic HNSW index. "
          "Below this, exact vector search is used.", min=100, max=1_000_000),
    _spec("query_embed_cache_size", "Query embedding cache size", "Memory", "int",
          config.QUERY_EMBED_CACHE_SIZE,
          "Bounded LRU cache for query embeddings. Repeated queries within a "
          "conversation are served from RAM instead of calling Ollama again. "
          "0 = off.", min=0, max=10000),
]

_BY_KEY = {s["key"]: s for s in SCHEMA}
_lock = threading.RLock()
_values = None


def defaults():
    return {s["key"]: s["default"] for s in SCHEMA}


def coerce(spec, raw):
    """Validate one value against its spec; returns the cleaned value or raises ValueError."""
    kind = spec["type"]
    if kind == "int":
        if isinstance(raw, bool) or raw in ("", None):
            raise ValueError("enter a whole number")
        try:
            value = int(float(raw))
        except (TypeError, ValueError):
            raise ValueError("enter a whole number") from None
        if "min" in spec and value < spec["min"]:
            raise ValueError(f"must be at least {spec['min']}")
        if "max" in spec and value > spec["max"]:
            raise ValueError(f"must be at most {spec['max']}")
        return value
    if kind == "choice":
        for choice in spec["choices"]:
            if str(choice) == str(raw):
                return choice
        raise ValueError("choose one of the listed options")
    if kind == "multi":
        items = raw if isinstance(raw, list) else [x.strip() for x in str(raw).split(",")]
        items = [x for x in items if x]
        bad = [x for x in items if x not in spec["choices"]]
        if bad:
            raise ValueError(f"unknown option: {', '.join(map(str, bad))}")
        if not items:
            raise ValueError("choose at least one")
        return [c for c in spec["choices"] if c in items]  # canonical order, no duplicates
    if kind == "intlist":
        items = raw if isinstance(raw, list) else [x for x in str(raw).replace(";", ",").split(",")]
        out = []
        for item in items:
            if str(item).strip() == "":
                continue
            out.append(coerce({**spec, "type": "int"}, item))
        if not out:
            raise ValueError("enter at least one number")
        return sorted(set(out))
    if kind == "duration":
        value = str(raw).strip().lower()
        if not re.fullmatch(r"-?\d+|(\d+(\.\d+)?(ms|s|m|h))+", value):
            raise ValueError("use a duration like 30m, 2h or 90s (or -1 / 0)")
        return value
    if kind == "str":
        value = str(raw).strip()
        if not value:
            raise ValueError("cannot be empty")
        return value.rstrip("/") if spec["key"] == "ollama_url" else value
    raise ValueError(f"unsupported setting type {kind}")


def _load():
    global _values
    values = defaults()
    try:
        saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    for key, raw in (saved.items() if isinstance(saved, dict) else ()):
        if key in _BY_KEY:
            try:
                values[key] = coerce(_BY_KEY[key], raw)
            except ValueError:
                pass  # a bad saved value falls back to the default
    _values = values


def all_values():
    with _lock:
        if _values is None:
            _load()
        return dict(_values)


def get(key):
    return all_values()[key]


def update(changes):
    """Validate and save `changes` ({key: value}). All-or-nothing.

    Returns (values, errors); when `errors` is non-empty nothing was saved.
    """
    global _values
    errors, cleaned = {}, {}
    for key, raw in changes.items():
        spec = _BY_KEY.get(key)
        if spec is None:
            errors[key] = "unknown setting"
            continue
        try:
            cleaned[key] = coerce(spec, raw)
        except ValueError as exc:
            errors[key] = str(exc)
    if errors:
        return all_values(), errors
    with _lock:
        values = all_values()
        values.update(cleaned)
        # Persist only what differs from the defaults, so new defaults reach users.
        diff = {k: v for k, v in values.items() if v != _BY_KEY[k]["default"]}
        SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SETTINGS_FILE.with_name(SETTINGS_FILE.name + ".tmp")
        tmp.write_text(json.dumps(diff, indent=1), encoding="utf-8")
        os.replace(tmp, SETTINGS_FILE)
        _values = values
        return dict(values), {}


def reset():
    """Delete saved overrides and return to the defaults."""
    global _values
    with _lock:
        SETTINGS_FILE.unlink(missing_ok=True)
        _values = defaults()
        return dict(_values)
