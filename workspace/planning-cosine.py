"""Calculate cosine similarities for indexed project-local pairs."""
import json
import math
import sys


def scores(vectors, pairs):
    norms = [math.hypot(*vector) for vector in vectors]
    for left, right in pairs:
        a, b = vectors[left], vectors[right]
        if len(a) != 768 or len(b) != 768 or not norms[left] or not norms[right]:
            raise ValueError("Incompatible planning embeddings")
        value = math.fsum(x * y for x, y in zip(a, b)) / (norms[left] * norms[right])
        yield min(1.0, max(-1.0, value))


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    json.dump(list(scores(payload["vectors"], payload["pairs"])), sys.stdout, allow_nan=False)
