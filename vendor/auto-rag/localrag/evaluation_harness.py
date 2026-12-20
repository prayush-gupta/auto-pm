"""Retrieval evaluation harness for the localrag knowledge engine.

Provides repeatable, offline evaluation of retrieval quality and latency:

  * Recall@K  - fraction of queries where at least one relevant result appears
  * Precision@K - fraction of returned results that are relevant
  * MRR@K     - mean reciprocal rank of the first relevant result
  * NDCG@K    - normalised discounted cumulative gain
  * Query latency - end-to-end retrieval time per query
  * Ingestion time - time to build/update the store

Usage::

    from localrag.evaluation_harness import EvaluationSuite, TestCase

    suite = EvaluationSuite("C:/docs")
    suite.add_test_case(TestCase(
        query="refund policy",
        expected_sources=[("refunds.txt", 0, 500)],
        expected_memories=[42],
    ))
    results = suite.evaluate(k=5)
    print(results)
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Callable, Optional

from .builder import build_store
from .reader import open_store


@dataclass
class TestCase:
    """A single evaluation test case.

    ``query`` is the user question.
    ``expected_sources`` is a list of (file, char_start, char_end) tuples that
    should be retrieved for this query.
    ``expected_memories`` is a list of memory IDs that should be retrieved.
    ``relevance`` is an optional dict mapping result identifier -> relevance score (0-1)
    for NDCG computation.
    """
    query: str
    expected_sources: list = field(default_factory=list)
    expected_memories: list = field(default_factory=list)
    relevance: Optional[dict] = None


@dataclass
class EvalResult:
    query: str
    recall_at_k: float
    precision_at_k: float
    mrr_at_k: float
    ndcg_at_k: float
    latency_ms: float
    n_returned: int
    n_relevant_found: int


def _dcg(scores):
    """Discounted cumulative gain."""
    return sum((2 ** s - 1) / math.log2(i + 2) for i, s in enumerate(scores))


def _ndcg(relevance_scores):
    """Normalised DCG."""
    if not relevance_scores:
        return 0.0
    ideal = sorted(relevance_scores, reverse=True)
    dcg = _dcg(relevance_scores)
    idcg = _dcg(ideal)
    return dcg / idcg if idcg > 0 else 0.0


class EvaluationSuite:
    """Run retrieval evaluation against a localrag store."""

    def __init__(self, folder, build_first=True, memory=True, memory_model=None,
                 progress=None):
        self.folder = Path(folder)
        self.test_cases = []
        self.build_first = build_first
        self.memory = memory
        self.memory_model = memory_model
        self.progress = progress
        self.store = None
        self._build_time_ms = 0.0

    def add_test_case(self, test_case):
        self.test_cases.append(test_case)

    def load_test_cases_from_json(self, path):
        """Load test cases from a JSON file.

        Expected format::
            [
              {"query": "...", "expected_sources": [[file, start, end], ...],
               "expected_memories": [1, 2], "relevance": {"chunk:3": 1.0}}
            ]
        """
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        for item in data:
            self.add_test_case(TestCase(
                query=item["query"],
                expected_sources=[tuple(s) for s in item.get("expected_sources", [])],
                expected_memories=list(item.get("expected_memories", [])),
                relevance=item.get("relevance"),
            ))

    def build(self):
        """Build (or update) the store, timing the ingestion."""
        start = time.perf_counter()
        build_store(str(self.folder), memory=self.memory,
                    memory_model=self.memory_model, progress=self.progress)
        self._build_time_ms = (time.perf_counter() - start) * 1000
        if self.progress:
            self.progress(f"Store built in {self._build_time_ms:.0f} ms",
                          phase="eval", ingestion_ms=self._build_time_ms)

    def _open(self):
        if self.store is None:
            self.store = open_store(str(self.folder))
        return self.store

    def close(self):
        """Close the underlying read-only store, if it was opened."""
        if self.store is not None:
            self.store.close()
            self.store = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()

    def evaluate(self, k=5, mode=None, include_memories=True):
        """Run all test cases and return per-query results plus aggregates."""
        store = self._open()
        results = []
        for tc in self.test_cases:
            t0 = time.perf_counter()
            hits = store.search(tc.query, k=k, mode=mode,
                                include_memories=include_memories)
            latency_ms = (time.perf_counter() - t0) * 1000

            # Determine which returned hits are relevant.
            relevant_found = 0
            relevance_scores = []
            for hit in hits:
                is_relevant = False
                rel = 0.0
                # Match by source file + character range.
                for (efile, estart, eend) in tc.expected_sources:
                    if (hit.get("kind") == "chunk" and
                            hit.get("file") == efile and
                            hit.get("start") == estart and
                            hit.get("end") == eend):
                        is_relevant = True
                        rel = 1.0
                        break
                # Match by memory ID.
                if hit.get("kind") == "memory" and hit.get("memory_id") in tc.expected_memories:
                    is_relevant = True
                    rel = 1.0
                # Custom relevance override.
                hit_key = f"{hit.get('kind')}:{hit.get('id') or hit.get('memory_id')}"
                if tc.relevance and hit_key in tc.relevance:
                    rel = float(tc.relevance[hit_key])
                    is_relevant = rel > 0
                if is_relevant:
                    relevant_found += 1
                relevance_scores.append(rel)

            n_returned = len(hits)
            n_expected = len(tc.expected_sources) + len(tc.expected_memories)
            recall = relevant_found / n_expected if n_expected > 0 else 0.0
            precision = relevant_found / n_returned if n_returned > 0 else 0.0

            # MRR: rank of first relevant result.
            mrr = 0.0
            for rank, hit in enumerate(hits, 1):
                hit_key = f"{hit.get('kind')}:{hit.get('id') or hit.get('memory_id')}"
                rel = tc.relevance.get(hit_key, 0.0) if tc.relevance else 0.0
                if rel > 0 or any(
                    hit.get("kind") == "chunk" and
                    hit.get("file") == efile and
                    hit.get("start") == estart and hit.get("end") == eend
                    for (efile, estart, eend) in tc.expected_sources
                ) or (hit.get("kind") == "memory"
                      and hit.get("memory_id") in tc.expected_memories):
                    mrr = 1.0 / rank
                    break

            ndcg = _ndcg(relevance_scores)

            results.append(EvalResult(
                query=tc.query,
                recall_at_k=round(recall, 4),
                precision_at_k=round(precision, 4),
                mrr_at_k=round(mrr, 4),
                ndcg_at_k=round(ndcg, 4),
                latency_ms=round(latency_ms, 2),
                n_returned=n_returned,
                n_relevant_found=relevant_found,
            ))

        # Aggregates.
        n = len(results)
        aggregate = {
            "mean_recall@k": round(sum(r.recall_at_k for r in results) / n, 4) if n else 0.0,
            "mean_precision@k": round(sum(r.precision_at_k for r in results) / n, 4) if n else 0.0,
            "mean_mrr@k": round(sum(r.mrr_at_k for r in results) / n, 4) if n else 0.0,
            "mean_ndcg@k": round(sum(r.ndcg_at_k for r in results) / n, 4) if n else 0.0,
            "mean_latency_ms": round(sum(r.latency_ms for r in results) / n, 2) if n else 0.0,
            "ingestion_ms": round(self._build_time_ms, 2),
            "n_queries": n,
            "k": k,
        }
        return {"per_query": [asdict(r) for r in results], "aggregate": aggregate}

    def save_results(self, results, path):
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(results, indent=2), encoding="utf-8")


def quick_evaluate(folder, test_cases_path, k=5, build_first=True,
                   memory=True, memory_model=None, output_path=None):
    """Convenience: build store, load test cases, evaluate, save results."""
    suite = EvaluationSuite(folder, build_first=build_first, memory=memory,
                            memory_model=memory_model)
    if test_cases_path:
        suite.load_test_cases_from_json(test_cases_path)
    try:
        if build_first:
            suite.build()
        results = suite.evaluate(k=k)
        if output_path:
            suite.save_results(results, output_path)
        return results
    finally:
        suite.close()
