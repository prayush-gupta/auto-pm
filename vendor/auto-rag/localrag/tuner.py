"""Grid search over chunking x embedding model x retriever, plus a loader for the winner."""
import json
import sys
import time
from pathlib import Path

from . import config, settings
from .chunking import build_chunks
from .evaluation import evaluate, make_questions
from .loaders import load_docs
from .ollama_client import Embedder, list_models
from .retrieval import Index


def _work_dir(folder):
    path = Path(folder) / config.WORK_DIR_NAME
    path.mkdir(exist_ok=True)
    return path


def tune(folder, llm=None, embed_models=None, chunkers=None, chunk_sizes=None,
         retrievers=None, n_questions=None, k=None, strategy=None, progress=None):
    """Find the best-scoring configuration for the documents in `folder`.

    Anything left as None comes from the saved settings. `strategy` is:

    * "staged" - pick the best chunker and chunk size with the first embedding
      model, then compare the remaining models at that one setting. With 3 models
      and a 2 x 3 grid that is 8 embedding passes instead of 18.
    * "full"   - try every model x chunker x chunk size.

    Writes results.json (all runs) and best.json (winner) to <folder>/.autorag/
    and returns the winning config dict.
    """
    chunkers = list(chunkers or settings.get("chunkers"))
    chunk_sizes = list(chunk_sizes or settings.get("chunk_sizes"))
    retrievers = list(retrievers or settings.get("retrievers"))
    n_questions = n_questions or settings.get("questions")
    k = k or settings.get("top_k")
    strategy = strategy or settings.get("tune_strategy")

    work = _work_dir(folder)
    found_embed, found_chat = list_models()
    embed_models = list(embed_models or found_embed)
    llm = llm or (found_chat[0] if found_chat else None)
    if not embed_models:
        sys.exit("No embedding model found. Try: ollama pull nomic-embed-text")
    if not llm:
        sys.exit("No chat model found. Try: ollama pull qwen3:8b")
    print(f"Embedding models: {embed_models}\nQuestion LLM: {llm}")

    def report(message, **details):
        if progress:
            progress(message, **details)

    docs = load_docs(folder)
    if not docs:
        sys.exit("No readable documents found.")
    print(f"Loaded {len(docs)} documents, {sum(map(len, docs.values())):,} chars")
    report(f"Loaded {len(docs)} documents", phase="tune", documents=len(docs))

    print("Creating test questions...")
    report("Generating evaluation questions", phase="tune")
    qa = make_questions(docs, llm, n_questions, work / "qa.json", progress=report)
    if not qa:
        sys.exit("Could not generate any questions.")

    embedder = Embedder(work / "embeddings.pkl")
    hit_key, mrr_key = f"hit@{k}", f"mrr@{k}"
    grid = [(c, s) for c in chunkers for s in chunk_sizes]
    staged = strategy == "staged" and len(embed_models) > 1
    passes = (len(grid) + len(embed_models) - 1) if staged else len(grid) * len(embed_models)
    total = passes * len(retrievers)
    print(f"Strategy: {'staged' if staged else 'full'} "
          f"({passes} embedding passes, {total} evaluations)")
    report(f"Strategy: {'staged' if staged else 'full'} - {passes} embedding passes",
           phase="tune", completed=0, total=total)

    results = []
    failed = set()
    completed = 0

    def run_cell(model, chunker, size, stage=""):
        """Embed one chunking, score every retriever on it, return its result rows."""
        nonlocal completed
        chunks = build_chunks(docs, chunker, size)
        started = time.time()
        label = f"{model} / {chunker} / {size}"
        if not chunks:
            print(f"  {label}: no chunks produced, skipped")
            report(f"{label}: no chunks produced, skipped", phase="tune")
            return []
        report(f"{stage}Embedding {len(chunks):,} chunks: {label}", phase="tune")
        last = [0.0]

        def embed_progress(done, todo):
            if time.time() - last[0] >= 5 or done >= todo:  # throttle UI updates
                last[0] = time.time()
                msg = f"{stage}Embedding {label}: {done:,}/{todo:,} chunks"
                print(f"    {msg}")
                report(msg, phase="tune")

        embedder.on_progress = embed_progress
        try:
            index = Index(chunks, model, embedder)
        except Exception as exc:
            print(f"  {model} failed: {exc}")
            report(f"{model} failed: {exc}", phase="tune")
            failed.add(model)
            return []
        finally:
            embedder.on_progress = None
        rows = []
        for mode in retrievers:
            try:
                hit, mrr = evaluate(index, qa, mode, k)
            except Exception as exc:  # e.g. hnswlib missing for `hnsw`
                print(f"  {mode} skipped: {exc}")
                continue
            rows.append({
                "embed_model": model, "chunker": chunker, "chunk_size": size,
                "chunk_overlap_percent": settings.get("chunk_overlap_percent"),
                "retriever": mode, hit_key: round(hit, 3), mrr_key: round(mrr, 3),
                "chunks": len(chunks),
            })
            print(f"  {model:24} {chunker:9} {size:5} {mode:7} "
                  f"{hit_key}={hit:.2f} {mrr_key}={mrr:.2f}")
            completed += 1
            report(f"Evaluated {model} / {chunker} / {size} / {mode}",
                   phase="tune", completed=completed, total=total)
        print(f"    ({len(chunks)} chunks, {time.time() - started:.0f}s)")
        return rows

    def rank(row):
        return (-row[mrr_key], -row[hit_key], row["chunks"])

    try:
        if staged:
            # Stage 1: choose chunker and size with one model (the next one if it fails).
            anchor = None
            for model in embed_models:
                stage_rows = []
                for chunker, size in grid:
                    stage_rows += run_cell(model, chunker, size, "Stage 1/2 - ")
                    if model in failed:
                        break
                if stage_rows:
                    anchor, results = model, results + stage_rows
                    break
            if anchor is None:
                sys.exit("No configuration could be evaluated.")
            best_cell = min(results, key=rank)
            chunker, size = best_cell["chunker"], best_cell["chunk_size"]
            print(f"\nStage 1 chose {chunker} / {size} using {anchor}")
            report(f"Stage 1 chose {chunker} / {size} using {anchor}", phase="tune")
            # Stage 2: compare the remaining models at that single setting.
            for model in embed_models:
                if model != anchor and model not in failed:
                    results += run_cell(model, chunker, size, "Stage 2/2 - ")
        else:
            for model in embed_models:
                for chunker, size in grid:
                    if model in failed:
                        break
                    results += run_cell(model, chunker, size)

    finally:
        # Keep the vectors computed so far even if a later cell fails or is interrupted.
        try:
            embedder.save()
        except Exception:
            pass

    if not results:
        # Persist any useful vectors even when no retriever configuration passed.
        embedder.save()
        sys.exit("No configuration could be evaluated.")
    # Persist the accumulated cache once after the tuning grid, rather than
    # serialising the full pickle after every chunker/size/retriever cell.
    embedder.save()
    results.sort(key=rank)
    best = results[0]
    report("Selected best configuration", phase="tune", completed=completed,
           total=total, best=best)
    (work / "results.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
    (work / "best.json").write_text(json.dumps(best, indent=1), encoding="utf-8")
    print("\nBest config:", json.dumps(best))
    return best


class Retriever:
    """Ready-to-query retriever built from a chosen configuration."""

    def __init__(self, folder, cfg):
        self.cfg = cfg
        chunks = build_chunks(load_docs(folder), cfg["chunker"], cfg["chunk_size"],
                              cfg.get("chunk_overlap_percent"))
        mode = cfg["retriever"]
        embedder = Embedder(Path(folder) / config.WORK_DIR_NAME / "embeddings.pkl")
        self.index = Index(chunks, cfg["embed_model"], embedder,
                           dense=mode != "bm25", sparse=mode != "dense")
        embedder.save()

    def search(self, query, k=None):
        return self.index.search(query, k or settings.get("top_k"), self.cfg["retriever"])


def load_retriever(folder):
    """Build a Retriever from best.json, running `tune` first if it doesn't exist."""
    best_path = Path(folder) / config.WORK_DIR_NAME / "best.json"
    if best_path.exists():
        cfg = json.loads(best_path.read_text(encoding="utf-8"))
    else:
        cfg = tune(folder)
    return Retriever(folder, cfg)
