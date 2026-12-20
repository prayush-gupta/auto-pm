"""Bound HTTP inactivity and total authoring time independently."""
from contextlib import contextmanager
import math
import os
import socket
import threading
import json
from pathlib import Path
from .timeout_policy import seconds as platform_timeout
from .job_leases import on_cancellation

REQUEST_BUDGETS = json.loads((Path(__file__).resolve().parents[1]/'workspace/request-budgets.json').read_text())
BROKER_TIMEOUT_SECONDS = (REQUEST_BUDGETS['model']['maxAttemptMs'] + REQUEST_BUDGETS['bridge']['finalizeMs']) / 1000


def seconds(name, default, maximum=3600):
    value = float(os.getenv(name, str(default)))
    if not math.isfinite(value) or not 0 < value <= maximum:
        raise ValueError(name + " must be a positive bounded number")
    return value


@contextmanager
def http_deadline(connection, limit):
    configured = platform_timeout('runner.author.wall')
    if limit is not None and (isinstance(limit,bool) or not isinstance(limit,(int,float)) or not math.isfinite(limit) or limit<=0):
        raise ValueError('Authoring deadline must be finite and positive')
    limit = None if configured is None else configured if limit is None else min(limit,configured)
    expired = threading.Event()
    cancelled = threading.Event()
    sockets = []

    def track(response):
        sock = getattr(getattr(response.fp, "raw", None), "_sock", None)
        if sock is not None:
            sockets.append(sock)
            if cancelled.is_set() or expired.is_set():
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                if cancelled.is_set():
                    raise RuntimeError('Runner model request cancelled')
                raise TimeoutError("Model authoring wall deadline exceeded")
        return response

    def close_io():
        for sock in [connection.sock, *sockets]:
            if sock is None:
                continue
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        connection.close()

    def expire():
        expired.set()
        close_io()

    def cancel():
        cancelled.set()
        close_io()

    timer = threading.Timer(limit, expire) if limit is not None else None
    if timer is not None:
        timer.daemon = True
        timer.start()
    try:
        from .processes import check_owner
        check_owner()
        with on_cancellation(cancel):
            if cancelled.is_set():
                raise RuntimeError('Runner model request cancelled')
            yield track
        if cancelled.is_set():
            raise RuntimeError('Runner model request cancelled')
        if expired.is_set():
            raise TimeoutError("Model authoring wall deadline exceeded")
    except Exception as error:
        if cancelled.is_set():
            raise RuntimeError('Runner model request cancelled') from error
        if expired.is_set():
            raise TimeoutError("Model authoring wall deadline exceeded") from error
        raise
    finally:
        if timer is not None:
            timer.cancel()
