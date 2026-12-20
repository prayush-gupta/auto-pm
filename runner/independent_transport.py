"""Authenticated key-only bridge to the existing independent Runner."""
import hashlib
import json
import re
import threading
from urllib.parse import urlsplit
from urllib.request import Request, ProxyHandler, build_opener

from .iam import NoRedirect
from .timeout_policy import seconds
from .independent_sessions import launch, runtime, reconcile
from .project_repositories import qualified_repository
from .store import Fault


def client(origin, token, store):
    url = urlsplit(origin or '')
    if not token or url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise Fault(409, 'independent_workspace_unavailable')

    def call(key, completion=None):
        data = {'key': key}
        if completion is not None:
            data['completion'] = completion
        req = Request(origin.rstrip('/') + '/api/internal/independent', data=json.dumps(data).encode(),
                      headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        try:
            with build_opener(ProxyHandler({}), NoRedirect).open(req, timeout=min(300, seconds("opencode.inference") or 120) if completion else 10) as response:
                return json.loads(response.read(2**21))
        except (OSError, ValueError) as exc:
            raise Fault(403, 'independent_revoked') from exc

    def resolve(key):
        grant = call(key)
        if grant.get('key') != key or (runtime(grant) != 'codex' and not grant.get('correlation', {}).get('local_runtime')):
            raise Fault(403, 'independent_revoked')
        with store.transaction() as db:
            path = qualified_repository(db, grant['repository'])
        if not path or path.is_symlink() or not path.is_dir():
            raise Fault(409, 'independent_repository_unavailable')
        return path, grant

    return resolve, call


def dispatch(store, body, origin, token):
    key = body.get('key')
    if (set(body) - {'key', 'mode'} or body.get('mode', 'launch') not in ('launch', 'observe', 'reconcile')
            or not isinstance(key, str) or not re.fullmatch('[a-f0-9]{64}', key)):
        raise Fault(400, 'invalid_session_key')
    resolve, call = client(origin, token, store)
    repo, grant = resolve(key)
    if not hasattr(store, '_independent_workers'):
        store.__dict__.setdefault('_independent_workers', {})
    workers = store._independent_workers
    binding = hashlib.sha256(json.dumps(grant, sort_keys=True).encode()).hexdigest()
    mode = body.get('mode', 'launch')
    if mode == 'reconcile':
        if key in workers:
            raise Fault(409, 'independent_worker_active')
        with store.transaction() as db:
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name='independent_sessions'").fetchone():
                raise Fault(404, 'independent_session_unknown')
        return reconcile(store, key, resolve)
    pending = dict(key=key, head=grant['head'], role=grant['role'], runtime=runtime(grant),
                   requestedModel=grant['model'], state='pending')
    with store.transaction() as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='independent_sessions'").fetchone():
            row = db.execute('SELECT * FROM independent_sessions WHERE id=?', (key,)).fetchone()
            if row:
                if row['binding'] != binding:
                    raise Fault(409, 'independent_scope_changed')
                if key in workers:
                    return pending
                if row['result']:
                    return json.loads(row['result'])
                if key not in workers:
                    raise Fault(409, 'independent_reconciliation_required')
                return pending
        if key in workers:
            if workers[key] != binding:
                raise Fault(409, 'independent_scope_changed')
            return pending
        if mode == 'observe':
            raise Fault(404, 'independent_session_unknown')
        workers[key] = binding

    def run():
        try:
            def current(k):
                value = resolve(k)
                if value != (repo, grant):
                    raise Fault(409, 'independent_scope_changed')
                return value
            result = launch(store, key, current, lambda: False, infer=lambda data: call(key, data))
            if grant['role'] == 'author' and result.get('supplement'):
                from .qa_revision import replay_author
                replay_author(store, key, current)
        except (Fault, ValueError, OSError):
            # launch retains uncertain receipts. Never replay them on observation.
            pass
        finally:
            workers.pop(key, None)
    try:
        threading.Thread(target=run, daemon=True).start()
    except RuntimeError:
        workers.pop(key, None)
        raise Fault(503, 'independent_worker_unavailable')
    return pending
