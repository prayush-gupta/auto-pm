"""Thin client for the local Ollama HTTP API, plus a cached embedder."""
import hashlib
import json
import math
import os
import pickle
import re
import urllib.request
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

try:
    import numpy as np
except ImportError:
    np = None

from . import settings
from .config import EMBED_HINTS, EMBED_PREFIXES, QUERY_EMBED_CACHE_SIZE
from .resource_limits import embedding_batch_size, ollama_options


def call(path, payload=None, timeout=None):
    """POST (or GET when payload is None) to the Ollama server and return JSON."""
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        settings.get("ollama_url") + path, data=data,
        headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=timeout or settings.get("ollama_timeout")) as resp:
        return json.loads(resp.read())


def keep_alive_value():
    """The keep-alive setting as Ollama wants it: plain numbers become ints, durations stay text."""
    value = settings.get("ollama_keep_alive")
    return int(value) if re.fullmatch(r"-?\d+", value) else value


def list_models():
    """Return (embedding_models, chat_models) installed in Ollama."""
    names = [m["name"] for m in call("/api/tags")["models"]]
    embed = [n for n in names if any(h in n.lower() for h in EMBED_HINTS)]
    chat = [n for n in names if n not in embed]
    return embed, chat


def generate(model, prompt, temperature=0.3, keep_alive=False, num_ctx=None,
             runner_options=None):
    """Single non-streaming completion from a chat model.

    Interactive callers pass keep_alive=True (keep the model loaded) and the same
    num_ctx the chat uses: Ollama reloads a model when its context size or other
    runner options differ between requests, so matching them avoids a reload
    between a follow-up's query rewrite and its answer. For that reason a call that
    gives only `num_ctx` sends just temperature + num_ctx (like the chat stream).
    Background jobs that want both a context size and the CPU/batch targets
    (memory extraction) pass runner_options=True.
    """
    if runner_options is None:
        runner_options = not num_ctx
    options = {"temperature": temperature}
    if runner_options:
        options.update(ollama_options())
    if num_ctx:
        options["num_ctx"] = int(num_ctx)
    payload = {
        "model": model,
        "prompt": prompt,
        "stream": False,
        # gpt-oss ignores think=False and always reasons; "low" keeps it short.
        "think": "low" if "gpt-oss" in model.lower() else False,
        "options": options,
    }
    if keep_alive:
        payload["keep_alive"] = keep_alive_value()
    return call("/api/generate", payload).get("response", "")


def warm_chat_model(model, num_ctx=8192):
    """Load a chat model into memory now (no prompt), so the first answer isn't slow."""
    call("/api/generate", {"model": model, "stream": False,
                           "keep_alive": keep_alive_value(),
                           "options": {"num_ctx": num_ctx}})


def _task_prefix(model, kind):
    for key, (query_prefix, doc_prefix) in EMBED_PREFIXES.items():
        if key in model.lower():
            return query_prefix if kind == "query" else doc_prefix
    return ""


class Embedder:
    """Embeds text with a local model and caches vectors on disk.

    With cache_path=None the cache lives in memory only (used for read-only queries).
    Vectors are stored as compact NumPy float32 arrays (or array('f') when NumPy
    is unavailable) instead of Python lists of floats, and the cache is saved
    incrementally rather than re-pickled in full after every call.
    """

    def __init__(self, cache_path=None, keep_alive=False, query_cache_size=0):
        self.keep_alive = keep_alive  # True: ask Ollama to keep the model loaded (queries)
        self.path = Path(cache_path) if cache_path else None
        self.cache = {}          # key -> np.ndarray (float32) or list of floats
        self.dirty = False
        self.on_progress = None  # optional callback(done, total) after each embedding batch
        # Bounded LRU cache for query embeddings (keyed by model+task+normalised text).
        self.query_cache_size = max(0, query_cache_size)
        self.query_cache = OrderedDict()
        if self.path and self.path.exists():
            try:
                loaded = pickle.loads(self.path.read_bytes())
                if not isinstance(loaded, dict):
                    raise ValueError("embedding cache is not a dictionary")
                # Migrate older v7 caches that stored every vector as a Python list.
                # Convert once on load; the next normal save writes compact float32
                # arrays without forcing users to discard their reusable embeddings.
                migrated = {}
                for key, vector in loaded.items():
                    try:
                        if np is not None:
                            compact = np.asarray(vector, dtype="float32")
                            if compact.ndim != 1 or compact.size == 0:
                                continue
                            migrated[key] = compact
                            if (not isinstance(vector, np.ndarray) or
                                    vector.dtype != np.dtype("float32")):
                                self.dirty = True
                        else:
                            from array import array
                            if isinstance(vector, array) and vector.typecode == "f":
                                migrated[key] = vector
                            else:
                                migrated[key] = array("f", vector)
                                self.dirty = True
                    except (TypeError, ValueError, OverflowError):
                        continue
                self.cache = migrated
            except Exception:
                self.cache = {}
                self.dirty = False

    # ---- compact vector storage -------------------------------------------
    @staticmethod
    def _to_storage_vector(vec):
        """Convert a raw vector to a compact storage form."""
        if np is not None:
            return np.asarray(vec, dtype="float32")
        try:
            from array import array
            return array("f", vec)
        except Exception:
            return list(vec)

    @staticmethod
    def _from_storage_vector(stored):
        """Convert a stored vector back to a list of floats."""
        if np is not None and isinstance(stored, np.ndarray):
            return stored.tolist()
        if hasattr(stored, "tolist"):
            return stored.tolist()
        return list(stored)

    @staticmethod
    def _normalise(vec):
        """L2-normalise a vector, returning a list of floats."""
        norm = math.sqrt(sum(x * x for x in vec)) or 1.0
        return [x / norm for x in vec]

    # ---- bounded query cache ----------------------------------------------
    def _query_cache_key(self, model, kind, text):
        # Collapse whitespace but preserve case: e.g. "US" and "us" may embed differently.
        normalised_text = " ".join(str(text).split())
        return hashlib.sha1((model + "|" + kind + "|" + normalised_text).encode()).hexdigest()

    def _get_query_cached(self, model, kind, text):
        if self.query_cache_size <= 0:
            return None
        key = self._query_cache_key(model, kind, text)
        if key in self.query_cache:
            self.query_cache.move_to_end(key)
            return self.query_cache[key]
        return None

    def _set_query_cached(self, model, kind, text, vector):
        if self.query_cache_size <= 0:
            return
        key = self._query_cache_key(model, kind, text)
        self.query_cache[key] = vector
        self.query_cache.move_to_end(key)
        while len(self.query_cache) > self.query_cache_size:
            self.query_cache.popitem(last=False)

    def embed(self, model, texts, kind="document", batch_size=None, parallel=None,
              use_query_cache=False):
        """Return L2-normalised vectors for `texts` (kind: 'document' or 'query').

        Missing texts are split into batches and sent to Ollama `parallel` requests
        at a time. Only this thread touches the cache; workers just do the HTTP call.

        When `use_query_cache` is True (for query vectors), repeated queries are
        served from the bounded in-memory query cache instead of calling Ollama.
        """
        if not texts:
            return []
        batch_size = batch_size or embedding_batch_size()
        parallel = max(1, parallel or settings.get("embed_parallel"))
        prefix = _task_prefix(model, kind)
        keys = [hashlib.sha1((model + prefix + t).encode()).hexdigest() for t in texts]

        # Check the bounded query cache first, then the persistent content cache.
        # Read-only query embedders have no disk cache path, so they still use only
        # the bounded in-memory LRU. Build embedders reuse document vectors across
        # tuning runs and incremental rebuilds.
        cached = {}
        missing_idx = []
        for i, k in enumerate(keys):
            cached_vec = self._get_query_cached(model, kind, texts[i]) if use_query_cache else None
            if cached_vec is None:
                cached_vec = self.cache.get(k)
            if cached_vec is not None:
                cached[i] = self._from_storage_vector(cached_vec)
                if use_query_cache:
                    self._set_query_cached(model, kind, texts[i], cached[i])
                continue
            missing_idx.append(i)

        batches = [missing_idx[s:s + batch_size] for s in range(0, len(missing_idx), batch_size)]

        options = ollama_options()
        num_ctx = settings.get("embed_num_ctx")
        if num_ctx > 0:
            options["num_ctx"] = num_ctx

        def request(idx):
            payload = {
                "model": model,
                "input": [prefix + texts[i] for i in idx],
                "options": options,
            }
            if self.keep_alive:
                payload["keep_alive"] = keep_alive_value()
            return call("/api/embed", payload)["embeddings"]

        def store(idx, vectors):
            for i, vec in zip(idx, vectors):
                norm_vec = self._normalise(vec)
                self.cache[keys[i]] = self._to_storage_vector(norm_vec)
                if use_query_cache:
                    self._set_query_cached(model, kind, texts[i], norm_vec)
            self.dirty = True

        done = 0
        if len(batches) <= 1 or parallel == 1:
            for idx in batches:
                store(idx, request(idx))
                done += len(idx)
                if self.on_progress:
                    self.on_progress(done, len(missing_idx))
        else:
            with ThreadPoolExecutor(max_workers=min(parallel, len(batches))) as pool:
                futures = {pool.submit(request, idx): idx for idx in batches}
                try:
                    for future in as_completed(futures):
                        idx = futures[future]
                        store(idx, future.result())
                        done += len(idx)
                        if self.on_progress:
                            self.on_progress(done, len(missing_idx))
                except BaseException:
                    for pending in futures:
                        pending.cancel()
                    raise

        # Reassemble in original order, converting storage vectors back to lists.
        result = []
        for i in range(len(texts)):
            if i in cached:
                result.append(cached[i])
            else:
                stored = self.cache[keys[i]]
                result.append(self._from_storage_vector(stored))
        return result

    def save(self, force=False):
        """Persist the cache to disk when dirty (or forced)."""
        if self.path and (self.dirty or force):
            tmp = self.path.with_name(self.path.name + ".tmp")
            try:
                tmp.write_bytes(pickle.dumps(self.cache))
                os.replace(tmp, self.path)
                self.dirty = False
            except Exception:
                tmp.unlink(missing_ok=True)
                raise
