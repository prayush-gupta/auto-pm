"""One-shot local model choices. Never send personal work to the shared workspace."""
from contextlib import contextmanager
from contextvars import ContextVar
import json
import os
import time
from urllib.request import Request, build_opener
from urllib.parse import urlsplit
from uuid import uuid4

from .store import Fault

_store = ContextVar("authoring_store", default=None)


@contextmanager
def authoring(store):
    token = _store.set(store)
    try:
        yield
    finally:
        _store.reset(token)


def tables(db):
    db.execute("CREATE TABLE IF NOT EXISTS model_watch(project TEXT PRIMARY KEY, until_at INTEGER)")
    db.execute("""CREATE TABLE IF NOT EXISTS model_choices(
        id TEXT PRIMARY KEY, project TEXT, job TEXT, until_at INTEGER, prompt TEXT, answer TEXT)""")
    if not any(row[1]=='budget' for row in db.execute("PRAGMA table_info(model_choices)")):
        db.execute("ALTER TABLE model_choices ADD COLUMN budget TEXT")
    db.execute("DELETE FROM model_choices WHERE until_at<=?", (int(time.time()),))


def observe(db, project):
    tables(db)
    db.execute("INSERT OR REPLACE INTO model_watch VALUES (?,?)", (project, int(time.time())+12))
    return [{'id': row['id'], 'job': row['job'], 'input': row['prompt'], **json.loads(row['budget'] or '{}')} for row in db.execute(
        'SELECT id,job,prompt,budget FROM model_choices WHERE project=? AND answer IS NULL', (project,))]


def decide(db, project, uid, answer):
    tables(db)
    if not db.execute('''UPDATE model_choices SET answer=? WHERE id=? AND project=?
                         AND answer IS NULL AND until_at>?''',
                      (json.dumps(answer), uid, project, int(time.time()))).rowcount:
        raise Fault(409, 'retry_expired')


def personal_choice(store, job, prompt, model, budget):
    uid = uuid4().hex
    with store.transaction() as db:
        row = store.job_row(db, job)
        request = json.loads(row['request'])
        if not request.get('local_approval') or row['state'] != 'running':
            return
        project = request['work_package']['project_id']
        store.check_authority(db, request)
        tables(db)
        if not db.execute('SELECT 1 FROM model_watch WHERE project=? AND until_at>?',
                          (project, int(time.time()))).fetchone():
            return
        db.execute('INSERT INTO model_choices(id,project,job,until_at,prompt,budget) VALUES (?,?,?,?,?,?)',
                   (uid, project, job, int(time.time())+90, prompt, json.dumps(dict(
                       model=model, runnerBudget=budget, subject=dict(
                           task=request.get('job_type'), workPackage=str(request['work_package']['id']),
                           title=str(request['work_package'].get('title') or '')[:160])))))
        fence = row['fence']
    try:
        end = time.monotonic()+90
        while time.monotonic()<end:
            time.sleep(.5)
            with store.transaction(read_only=True) as db:
                choice = db.execute('SELECT answer FROM model_choices WHERE id=?', (uid,)).fetchone()
                current = store.job_row(db, job)
                if not choice or current['state']!='running' or current['fence']!=fence:
                    return
                if choice['answer']:
                    store.check_authority(db, request)
                    return json.loads(choice['answer'])
    finally:
        with store.transaction() as db:
            db.execute('DELETE FROM model_choices WHERE id=?', (uid,))


def ask(context, model, prompt, budget=None):
    if context.get('personal_local'):
        if _store.get() and context.get('job_id'):
            return personal_choice(_store.get(), context['job_id'], prompt, model, budget)
        return
    origin = os.getenv('AUTO_PM_WORKSPACE_URL','')
    url = urlsplit(origin)
    token = os.getenv('AUTO_PM_TOKEN')
    story = context.get('story', {})
    if (not token or not context.get('job_id') or not story.get('project_id') or not story.get('id')
            or url.scheme not in ('http','https') or url.username or url.password
            or url.hostname not in ('web','workspace','localhost','127.0.0.1','::1','host.docker.internal')
            or url.path not in ('','/') or url.query or url.fragment):
        return
    from .iam import NoRedirect
    data = dict(project_id=story['project_id'], work_package_id=story['id'], job_id=context['job_id'],
                role=context.get('job_type'), model=model, prompt=prompt, budget=budget)
    req = Request(origin.rstrip('/')+'/api/internal/runner-model-retry',data=json.dumps(data).encode(),
                  headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
    try:
        with build_opener(NoRedirect).open(req, timeout=95) as response:
            return json.loads(response.read(2000000))
    except (OSError,ValueError):
        return
