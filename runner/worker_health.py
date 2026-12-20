"""A shared worker heartbeat, independent of long-running model/job calls."""
from contextlib import contextmanager
import logging
import os
import threading
from uuid import uuid4
from .sandbox import reconcile_sandboxes


@contextmanager
def worker_liveness(store):
    worker_id = f'{os.getpid()}-{uuid4().hex}'
    stopped = threading.Event()
    store.record_worker_health(worker_id)

    def heartbeat():
        while not stopped.wait(5):
            try:
                store.record_worker_health(worker_id)
            except Exception:
                logging.warning('Runner worker heartbeat could not be saved')

    def maintenance():
        while not stopped.is_set():
            try:
                store.reconcile_abandoned_jobs()
                reconcile_sandboxes(store)
            except Exception:
                logging.warning('Runner sandbox reconciliation could not complete')
            stopped.wait(5)

    threads = [threading.Thread(target=task, daemon=True) for task in (heartbeat, maintenance)]
    for thread in threads:
        thread.start()
    try:
        yield
    finally:
        stopped.set()
        for thread in threads:
            thread.join(timeout=1)
        store.record_worker_health(worker_id, 'stopped')
