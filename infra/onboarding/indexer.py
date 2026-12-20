"""Container entry point for the scoped Auto-RAG adapter."""
import os
from pathlib import Path

from rag_index import load_localrag, serve

if not os.environ.get("AUTO_PM_RAG_KEY"):
    raise SystemExit("An installation indexer credential is required")
if not os.access(Path(os.environ["AUTO_PM_PROJECTS_ROOT"]), os.W_OK):
    raise SystemExit("The shared Projects volume is not writable")

_, _, settings = load_localrag()
_, errors = settings.update({"ollama_url": "http://ollama:11434"})
if errors:
    raise SystemExit("Auto-RAG installation settings are invalid")
serve(host="0.0.0.0")
