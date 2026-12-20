"""Runtime resource targets, taken from the saved settings (editable in the browser UI).

RAM is reduced through smaller Ollama request batches. This is a usage target,
not an operating-system memory limit; the Ollama server is a separate process.
"""
import os

from . import settings

try:
    from threadpoolctl import threadpool_limits
except ImportError:  # the UI requirements install this; library users may omit it
    threadpool_limits = None

CPU_CORES = None  # set by configure(); None means "use the saved setting"
RAM_GB = None


def _cores():
    return CPU_CORES if CPU_CORES is not None else settings.get("cpu_cores")


def _ram():
    return RAM_GB if RAM_GB is not None else settings.get("ram_gb")


def configure(cpu_cores=None, ram_gb=None):
    """Apply resource targets to this Python process and to Ollama requests.

    With no arguments the saved settings are used. Explicit values override
    them for this process only (they are not saved).
    """
    global CPU_CORES, RAM_GB
    CPU_CORES = max(1, int(cpu_cores if cpu_cores is not None else settings.get("cpu_cores")))
    RAM_GB = max(1, int(ram_gb if ram_gb is not None else settings.get("ram_gb")))
    if threadpool_limits is not None:
        threadpool_limits(limits=CPU_CORES)
    # Also keep common math runtimes from starting wide pools if imported later.
    for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
                 "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
        os.environ[name] = str(CPU_CORES)


def ollama_options():
    """Ollama runner options for inference threads and temporary batch memory."""
    # num_batch is a memory/performance tradeoff, not a strict RAM limit.
    return {"num_thread": _cores(),
            "num_batch": max(32, min(512, _ram() * 32))}


def embedding_batch_size():
    """Texts per /api/embed request.

    An explicit "Embedding batch size" setting wins. Otherwise the size scales
    with the RAM target (RAM_GB x 4: 2 GB -> 8 ... 32 GB -> 128), up to the
    "Automatic batch size maximum" setting.
    """
    fixed = settings.get("embed_batch_size")
    if fixed > 0:
        return fixed
    return max(1, min(settings.get("embed_batch_max"), _ram() * 4))


def memory_extraction_batch_size():
    """Chunks per memory extraction LLM call, adapted to available RAM.

    Limited RAM -> smaller batches (fewer chunks per prompt, less KV cache).
    More RAM -> larger batches (fewer LLM calls, faster ingestion).
    """
    fixed = settings.get("memory_extraction_batch_size")
    if fixed > 0:
        return fixed
    ram = _ram()
    if ram <= 4:
        return 4
    if ram <= 8:
        return 6
    return 8


def use_hnsw_for_documents(n_chunks):
    """Decide whether to use HNSW for document vectors based on corpus size."""
    if n_chunks <= settings.get("exact_search_max_chunks"):
        return False
    return hnswlib_available()


def use_hnsw_for_memories(n_memories):
    """Decide whether to use HNSW for memory vectors based on count and RAM."""
    if n_memories <= settings.get("memory_hnsw_threshold"):
        return False
    # Don't use HNSW on very tight RAM unless the corpus is large enough to matter.
    if _ram() <= 2 and n_memories < 50_000:
        return False
    return hnswlib_available()


def use_lazy_vector_loading():
    """Whether to load vectors lazily (only on first query) vs upfront.

    On limited RAM, defer loading until needed to keep the process footprint small.
    """
    return _ram() <= 4


def hnswlib_available():
    try:
        import hnswlib  # noqa: F401
        return True
    except ImportError:
        return False
