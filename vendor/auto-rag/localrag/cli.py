"""Command-line interface for tuning, building, querying and managing local memory."""
import argparse
import json

from . import settings
from .builder import build_store
from .reader import open_store
from .memory import list_memories, update_memory, forget_memory, rate_memory_source
from .tuner import load_retriever, tune


def build_parser():
    parser = argparse.ArgumentParser(prog="localrag", description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    t = sub.add_parser("tune", help="find the best RAG config for a folder")
    t.add_argument("folder")
    t.add_argument("--llm", help="chat model used to write test questions")
    t.add_argument("--embed", nargs="*", help="embedding models to test (default: all installed)")
    t.add_argument("--questions", type=int, default=settings.get("questions"))

    b = sub.add_parser("build", help="build or update the persistent SQLite store")
    b.add_argument("folder")
    b.add_argument("--force", action="store_true", help="rebuild from scratch")
    b.add_argument("--no-memory", action="store_true", help="disable structured memory extraction")
    b.add_argument("--memory-model", help="local Ollama chat model for fact/entity extraction")

    q = sub.add_parser("query", help="query the persistent store (for agents)")
    q.add_argument("folder")
    q.add_argument("query")
    q.add_argument("-k", type=int, default=settings.get("top_k"))
    q.add_argument("--mode", help="retriever mode: dense, hnsw, bm25 or hybrid "
                                  "(default: the tuned retriever stored in the DB)")
    q.add_argument("--json", action="store_true", help="machine-readable output")

    i = sub.add_parser("info", help="show how the store is built")
    i.add_argument("folder")

    m = sub.add_parser("memories", help="inspect extracted structured memories")
    m.add_argument("folder")
    m.add_argument("--all", action="store_true", help="include superseded and forgotten memories")
    m.add_argument("--limit", type=int, default=100)
    m.add_argument("--json", action="store_true")

    mu = sub.add_parser("memory-update", help="correct a stored memory while preserving its history")
    mu.add_argument("folder")
    mu.add_argument("id", type=int)
    mu.add_argument("text")
    mu.add_argument("--category", choices=["fact", "preference", "decision", "event", "project", "procedure", "policy"])

    mf = sub.add_parser("memory-forget", help="soft-delete a memory from future retrieval")
    mf.add_argument("folder")
    mf.add_argument("id", type=int)

    mr = sub.add_parser("memory-source-rate", help="set a user-assessed source reliability score")
    mr.add_argument("folder")
    mr.add_argument("id", type=int)
    mr.add_argument("document_path", help="source path as shown by the memories command")
    mr.add_argument("reliability", type=float, help="score from 0.0 (low) to 1.0 (high)")

    a = sub.add_parser("ask", help="query in memory with the best config (no store needed)")
    a.add_argument("folder")
    a.add_argument("query")
    a.add_argument("-k", type=int, default=settings.get("top_k"))
    return parser


def _print_hits(hits):
    for hit in hits:
        print(f"\n[{hit['score']:.3f}] {hit['file']}\n{hit['text'][:400]}")


def main(argv=None):
    args = build_parser().parse_args(argv)
    if args.cmd == "tune":
        tune(args.folder, llm=args.llm, embed_models=args.embed, n_questions=args.questions)
    elif args.cmd == "build":
        build_store(args.folder, force=args.force, memory=not args.no_memory,
                    memory_model=args.memory_model)
    elif args.cmd == "query":
        with open_store(args.folder) as store:
            hits = store.search(args.query, args.k, mode=args.mode)
        if args.json:
            print(json.dumps(hits, ensure_ascii=False))
        else:
            _print_hits(hits)
    elif args.cmd == "info":
        with open_store(args.folder) as store:
            print(json.dumps(store.info(), indent=2))
    elif args.cmd == "memories":
        rows = list_memories(args.folder, include_inactive=args.all, limit=args.limit)
        if args.json:
            print(json.dumps(rows, ensure_ascii=False, indent=2))
        else:
            for row in rows:
                source = row["sources"][0]["document_path"] if row["sources"] else "(no source)"
                print(f"#{row['id']} [{row['status']}/{row['category']}] {row['text']}\n  source: {source}")
    elif args.cmd == "memory-update":
        row = update_memory(args.folder, args.id, args.text, category=args.category)
        print(json.dumps(row, ensure_ascii=False, indent=2))
    elif args.cmd == "memory-forget":
        print("Forgotten" if forget_memory(args.folder, args.id) else "Memory not found")
    elif args.cmd == "memory-source-rate":
        row = rate_memory_source(args.folder, args.id, args.document_path, args.reliability)
        print(json.dumps(row, ensure_ascii=False, indent=2))
    else:
        _print_hits(load_retriever(args.folder).search(args.query, args.k))


if __name__ == "__main__":
    main()
