"""localrag: tune a local RAG pipeline with Ollama and persist it as a SQLite store."""
from .builder import build_store, store_path
from .plan import StoragePlan, plan_storage
from .reader import Store, open_store
from .qa import KnowledgeBase, ask, search
from .memory import list_memories, update_memory, forget_memory, rate_memory_source
from .tuner import Retriever, load_retriever, tune

__all__ = [
    "tune", "load_retriever", "Retriever",
    "KnowledgeBase", "ask", "search",
    "build_store", "open_store", "Store", "StoragePlan", "plan_storage", "store_path",
    "list_memories", "update_memory", "forget_memory", "rate_memory_source",
]
