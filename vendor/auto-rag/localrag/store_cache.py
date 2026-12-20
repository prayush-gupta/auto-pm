"""Keep opened stores in memory between queries.

Opening a store is the slow part of answering a question: dense and hybrid
search read every vector out of SQLite into one matrix, and HNSW loads or builds
its index. Doing that on every request makes each chat message pay it again.
This module keeps up to `store_cache_size` folders loaded and reuses them.

* A cached store is re-opened automatically when ``store.db`` (or the HNSW file)
  changes on disk, so an update or rebuild is picked up on the next query.
* One query runs on a store at a time (its SQLite connection is shared).
* ``build_store`` calls ``invalidate`` first. That matters on Windows, where an
  open connection would block replacing ``store.db`` during a rebuild.
* ``clear()`` releases everything (the UI's "Release loaded data" button).

Set ``store_cache_size`` to 0 to turn caching off: every query opens and closes
its own store, as before.
"""
import threading
from collections import OrderedDict
from contextlib import contextmanager
from pathlib import Path

from . import settings
from .builder import store_path
from .config import HNSW_INDEX_FILE, MEMORY_HNSW_INDEX_FILE
from .reader import Store

_cache = OrderedDict()  # resolved folder -> _Entry, least recently used first
_cache_lock = threading.Lock()
_swap_lock = threading.RLock()  # held while a store file is being replaced on disk


class _Entry:
    def __init__(self, store, signature):
        self.store = store
        self.signature = signature
        self.lock = threading.Lock()  # held while a query uses the store
        self.closed = False


def _key(folder):
    return str(Path(folder).expanduser().resolve())


def _signature(db_file):
    """Changes whenever the store (or its HNSW index) is rewritten."""
    parts = []
    for path in (db_file, db_file.with_name(HNSW_INDEX_FILE),
                 db_file.with_name(MEMORY_HNSW_INDEX_FILE)):
        try:
            stat = path.stat()
            parts.append((stat.st_mtime_ns, stat.st_size))
        except OSError:
            parts.append(None)
    return tuple(parts)


def _retire(entry):
    """Close an entry once any query still using it has finished."""
    with entry.lock:
        if not entry.closed:
            entry.closed = True
            entry.store.close()


def _lookup(key, db_file, limit):
    """Return a live entry for `key`, replacing stale ones. Retiring happens outside the lock."""
    retired = []
    with _swap_lock, _cache_lock:  # no new connection opens while store.db is being swapped
        signature = _signature(db_file)
        entry = _cache.get(key)
        if entry is not None and entry.signature != signature:
            retired.append(_cache.pop(key))
            entry = None
        if entry is None:
            entry = _Entry(Store(db_file, shared=True), signature)
            _cache[key] = entry
        _cache.move_to_end(key)
        while len(_cache) > limit:
            retired.append(_cache.popitem(last=False)[1])
    for old in retired:
        _retire(old)
    return entry


@contextmanager
def cached_store(folder):
    """Yield the folder's loaded Store; use it only inside the ``with`` block."""
    db_file = store_path(folder)
    limit = settings.get("store_cache_size")
    if limit <= 0:
        with _swap_lock:
            store = Store(db_file)
        with store:
            yield store
        return
    key = _key(folder)
    while True:
        entry = _lookup(key, db_file, limit)
        entry.lock.acquire()
        if not entry.closed:
            break
        entry.lock.release()  # retired while we waited: fetch a fresh one
    try:
        yield entry.store
    finally:
        entry.lock.release()


@contextmanager
def exclusive(folder):
    """Block new opens of `folder`'s store and close the cached one, then run the body.

    Used around replacing ``store.db``. Queries already running finish first; queries
    that arrive meanwhile wait and then open the new file.
    """
    with _swap_lock:
        invalidate(folder)
        yield


def invalidate(folder):
    """Drop one folder's cached store (waits for a running query to finish)."""
    with _cache_lock:
        entry = _cache.pop(_key(folder), None)
    if entry is not None:
        _retire(entry)


def clear():
    """Drop every cached store. Returns how many were released."""
    with _cache_lock:
        entries = list(_cache.values())
        _cache.clear()
    for entry in entries:
        _retire(entry)
    return len(entries)


def cached_folders():
    with _cache_lock:
        return list(_cache)
