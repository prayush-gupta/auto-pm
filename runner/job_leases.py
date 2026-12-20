"""Renew only the job fence actually started by this execution context."""
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
import logging
import os
import threading
from uuid import uuid4

from .timeout_policy import seconds

_SCOPE = ContextVar('runner_job_lease', default=None)


def current_ownership():
    return _SCOPE.get()


def ownership(store, job):
    scope = _SCOPE.get()
    return scope if scope and scope['store'] is store and scope['job'] == job else None


def started(store, job, fence):
    scope = ownership(store, job)
    if scope is not None:
        scope['fence'] = fence


def cancel_io(scope):
    scope['cancelled'].set()
    with scope['lock']:
        callbacks = list(scope['callbacks'])
    for callback in callbacks:
        try:
            callback()
        except Exception:
            logging.warning('Runner could not close one cancelled I/O handle')


@contextmanager
def on_cancellation(callback):
    scope = current_ownership()
    if scope is None:
        yield
        return
    with scope['lock']:
        scope['callbacks'].add(callback)
    try:
        if scope['cancelled'].is_set():
            callback()
        yield
    finally:
        with scope['lock']:
            scope['callbacks'].discard(callback)


@contextmanager
def job_liveness(store, job, interval=None):
    if ownership(store, job) is not None:
        yield
        return
    duration = seconds('runner.worker.lease')
    if duration is None:
        raise RuntimeError('Runner ownership lease must be finite')
    interval = min(5, duration/3) if interval is None else interval
    scope = {'store': store, 'job': job, 'fence': None, 'worker': f'job-{os.getpid()}-{uuid4().hex}',
             'cancelled':threading.Event(), 'lock':threading.Lock(), 'callbacks':set()}
    token = _SCOPE.set(scope)
    stopped = threading.Event()

    def renew():
        while not stopped.wait(interval):
            fence = scope['fence']
            if fence is None:
                continue
            try:
                store.heartbeat(job, scope['worker'], fence)
            except Exception as error:
                logging.warning('Runner job lease could not be renewed; stale results remain fenced')
                if getattr(error, 'code', '') in ('lease_conflict', 'invalid_state', 'job_lease_expired', 'local_approval_required', 'local_approval_stale', 'personal_repository_profile_required'):
                    cancel_io(scope)
                    return

    thread = threading.Thread(target=renew, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stopped.set()
        thread.join(timeout=1)
        _SCOPE.reset(token)


def maintain_job_lease(function):
    @wraps(function)
    def run(store, job_id, *args, **kwargs):
        with job_liveness(store, job_id):
            return function(store, job_id, *args, **kwargs)
    return run
