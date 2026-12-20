"""Synthetic test-set creation and retrieval scoring."""
import json
import random
import re
from pathlib import Path

from . import settings
from .ollama_client import generate

QUESTION_PROMPT = (
    "Write ONE specific question that can be answered using only the passage below. "
    "Do not mention 'the passage' or 'the text'. Output only the question.\n\n"
    "Passage:\n{passage}"
)


def make_questions(docs, llm, n, cache_file, progress=None):
    """Have `llm` write `n` questions from random passages; cached to `cache_file`.

    Each item stores the source file and character range, so ground truth is
    independent of how the text is later chunked. Questions are saved as they
    are written, so an interrupted run resumes instead of starting over.
    `progress(message, completed=, total=)` is called after every question.
    """
    def report(message, **details):
        if progress:
            progress(message, **details)

    passage_chars = settings.get("passage_chars")
    cache = Path(cache_file)
    qa = []
    if cache.exists():
        try:
            qa = json.loads(cache.read_text(encoding="utf-8"))
        except ValueError:
            qa = []
        if len(qa) >= n:
            return qa[:n]
        if qa:
            report(f"Resuming: {len(qa)} of {n} questions already saved", phase="tune",
                   completed=len(qa), total=n)

    # Seeded by how many we already have: repeatable, and a resume picks new passages.
    rng = random.Random(len(qa))
    names = list(docs)
    attempts = 0
    report(f"Writing {n} questions with {llm} (the first one is slow while the model loads)",
           phase="tune", completed=len(qa), total=n)
    while len(qa) < n and attempts < n * 4:
        attempts += 1
        name = rng.choice(names)
        text = docs[name]
        if len(text) < passage_chars + 100:
            continue
        start = rng.randrange(0, len(text) - passage_chars)
        passage = text[start:start + passage_chars]
        try:
            raw = generate(llm, QUESTION_PROMPT.format(passage=passage))
        except Exception as exc:
            print("  question generation failed:", exc)
            report(f"Question generation failed: {exc}", phase="tune")
            continue
        raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
        question = raw.splitlines()[-1].strip() if raw else ""
        if len(question) > 15 and question.endswith("?"):
            qa.append({"q": question, "file": name, "start": start, "end": start + passage_chars})
            cache.write_text(json.dumps(qa, indent=1), encoding="utf-8")
            print(f"  [{len(qa)}/{n}] {question[:90]}")
            report(f"Question {len(qa)}/{n}: {question[:90]}", phase="tune",
                   completed=len(qa), total=n)

    return qa


def is_hit(chunk, item):
    """A chunk is correct if it covers enough of the question's source passage."""
    if chunk["file"] != item["file"]:
        return False
    overlap = min(chunk["end"], item["end"]) - max(chunk["start"], item["start"])
    return overlap >= settings.get("min_hit_overlap")


def evaluate(index, qa, mode, k):
    """Return (hit@k, mrr@k) for one retriever over the question set."""
    hits, mrr = 0, 0.0
    for item in qa:
        for rank, chunk in enumerate(index.search(item["q"], k, mode), 1):
            if is_hit(chunk, item):
                hits += 1
                mrr += 1.0 / rank
                break
    return hits / len(qa), mrr / len(qa)
