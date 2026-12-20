"""Chunking strategies. Chunks keep character offsets into their source file."""
import re

from . import settings


def _fixed_spans(start, end, size, overlap_percent=None):
    """Sliding window with a configurable percentage of overlap."""
    if overlap_percent is None:
        overlap_percent = settings.get("chunk_overlap_percent")
    overlap = round(size * max(0, min(75, int(overlap_percent))) / 100)
    step = max(1, size - overlap)
    spans = []
    for a in range(start, end, step):
        b = min(end, a + size)
        spans.append((a, b))
        if b == end:
            break
    return spans


def _paragraph_spans(text, size, overlap_percent=None):
    """Merge whole paragraphs up to `size`; split oversized paragraphs."""
    paragraphs, pos = [], 0
    for part in re.split(r"(\n\s*\n)", text):
        if part.strip():
            paragraphs.append((pos, pos + len(part)))
        pos += len(part)

    spans, current = [], None
    for s, e in paragraphs:
        if e - s > size:
            if current:
                spans.append(current)
                current = None
            spans.extend(_fixed_spans(s, e, size, overlap_percent))
        elif current and e - current[0] <= size:
            current = (current[0], e)
        else:
            if current:
                spans.append(current)
            current = (s, e)
    if current:
        spans.append(current)
    return spans


CHUNKERS = {
    "fixed": lambda text, size, overlap=None: _fixed_spans(0, len(text), size, overlap),
    "paragraph": _paragraph_spans,
}


def build_chunks(docs, chunker, size, overlap_percent=None):
    """Chunk every document; returns dicts with file, start, end, text."""
    split = CHUNKERS[chunker]
    if overlap_percent is None:
        overlap_percent = settings.get("chunk_overlap_percent")
    min_chars = settings.get("min_chunk_chars")
    chunks = []
    for name, text in docs.items():
        for start, end in split(text, size, overlap_percent):
            piece = text[start:end].strip()
            if len(piece) > min_chars:
                chunks.append({"file": name, "start": start, "end": end, "text": piece})
    return chunks
