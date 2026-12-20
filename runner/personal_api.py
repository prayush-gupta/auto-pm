"""Owner-scoped local plan review and optional publication endpoints."""
import json
import sqlite3
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Header
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import personal, personal_publication
from .store import Fault


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Draft(Strict):
    plan: personal.Plan
    revision: int | None = Field(default=None, ge=1)


class Review(Strict):
    revision: int = Field(ge=1)
    input_hash: str = Field(pattern='^[0-9a-f]{64}$')


class Publication(Strict):
    approval: str
    input_hash: str = Field(pattern='^[0-9a-f]{64}$')
    destination: dict[str, str]


class Command(Strict):
    action: Literal['cancel','resume']
    fence: int = Field(ge=0)


class RetryChoice(Strict):
    mode: Literal['model','ignore','edit','cancel']
    model: str = Field(default='',max_length=512)
    input: str = Field(default='',max_length=1000000)


def create_app(store):
    app = FastAPI(title='Auto-PM personal work', docs_url=None, redoc_url=None, openapi_url=None)
    assets = Path(__file__).with_name('personal_ui')

    @app.exception_handler(Fault)
    async def fault(_, error):
        return JSONResponse({'error':error.code}, status_code=error.status)

    @app.exception_handler(sqlite3.OperationalError)
    async def unavailable(_, error):
        return JSONResponse({'error':'personal_store_unavailable'}, status_code=503)

    @app.exception_handler(RequestValidationError)
    async def invalid(_, error):
        # Validation entries can contain raw submitted strings and credentials.
        return JSONResponse({'error':'invalid_personal_request',
                             'fields':[entry['loc'] for entry in error.errors()]}, status_code=400)

    @app.middleware('http')
    async def private_responses(request, call_next):
        result = await call_next(request)
        result.headers['Cache-Control']='no-store'
        result.headers['Content-Security-Policy']="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        result.headers['Referrer-Policy']='no-referrer'
        return result

    @app.get('/')
    def home():
        return FileResponse(assets / 'index.html')

    @app.get('/retry-json.js')
    def retry_editor():
        return FileResponse(Path(__file__).resolve().parents[1] / 'workspace/public/retry-json.js', media_type='text/javascript')

    @app.get('/panel.js')
    def panel():
        return FileResponse(assets / 'panel.js', media_type='text/javascript')

    @app.get('/panel.css')
    def styles():
        return FileResponse(assets / 'panel.css', media_type='text/css')

    @app.get('/api/projects/{public_id}')
    def project(public_id: str, authorization: str = Header(default='')):
        with store.transaction() as db:
            policy = personal.owner(db, public_id, authorization)
            repo = personal.repository(db, policy['project_id'])
            works = db.execute('SELECT * FROM local_work WHERE project_id=? ORDER BY rowid DESC LIMIT 50',
                               (policy['project_id'],)).fetchall()
            outline = json.loads(policy['outline_settings'] or 'null')
            current_base = personal.base(repo)
            return {'id':public_id,'name':policy['name'],'policy':'personal','owner':policy['owner'],
                    'repository':{'id':repo['repository_id'],'profile':repo['profile'],'base_sha':current_base,
                                  'image':personal.PROFILES[repo['profile']].image},
                    'outline':{key:outline[key] for key in ('origin','collection')} if outline else None,
                    'work':[personal.work_view(db, work, current_base=current_base) for work in works]}

    @app.get('/api/projects/{public_id}/model-retries')
    def retries(public_id: str, authorization: str = Header(default='')):
        from .model_retry import observe
        with store.transaction() as db:
            return observe(db,personal.owner(db,public_id,authorization)['project_id'])

    @app.post('/api/projects/{public_id}/model-retries/{uid}')
    def retry(public_id: str, uid: str, decision: RetryChoice, authorization: str = Header(default='')):
        from .model_retry import decide
        with store.transaction() as db:
            decide(db,personal.owner(db,public_id,authorization)['project_id'],uid,decision.model_dump())
        return {'ok':True}

    @app.post('/api/projects/{public_id}/work')
    def create(public_id: str, request: Draft, authorization: str = Header(default='')):
        with store.transaction() as db:
            return personal.save_draft(db, personal.owner(db, public_id, authorization), None, request.plan, None)

    @app.put('/api/projects/{public_id}/work/{work_id}')
    def edit(public_id: str, work_id: str, request: Draft, authorization: str = Header(default='')):
        with store.transaction() as db:
            return personal.save_draft(db, personal.owner(db, public_id, authorization), work_id, request.plan, request.revision)

    @app.post('/api/projects/{public_id}/work/{work_id}/approve')
    def approve(public_id: str, work_id: str, request: Review, authorization: str = Header(default='')):
        with store.transaction() as db:
            return personal.approve(store, db, personal.owner(db, public_id, authorization), work_id,
                                    request.revision, request.input_hash)

    @app.post('/api/projects/{public_id}/work/{work_id}/approvals/{approval}/qa')
    def qa(public_id: str, work_id: str, approval: str, authorization: str = Header(default='')):
        with store.transaction() as db:
            return personal.queue_qa(store, db, personal.owner(db, public_id, authorization), work_id, approval)

    @app.post('/api/projects/{public_id}/jobs/{job_id}')
    def job(public_id: str, job_id: str, command: Command, authorization: str = Header(default='')):
        with store.transaction() as db:
            policy = personal.owner(db, public_id, authorization)
            if not db.execute('''SELECT 1 FROM local_approvals a JOIN local_work w ON w.id=a.work_id
                WHERE w.project_id=? AND (a.develop_job=? OR a.qa_job=?)''', (policy['project_id'], job_id, job_id)).fetchone():
                raise Fault(404, 'local_job_not_found')
        return store.transition(job_id, command.action, command.fence, require_resume_attestation=True)

    @app.post('/api/projects/{public_id}/work/{work_id}/publication')
    def queue(public_id: str, work_id: str, request: Publication, authorization: str = Header(default='')):
        with store.transaction() as db:
            return personal_publication.queue(db, personal.owner(db, public_id, authorization), work_id,
                                              request.approval, request.destination, request.input_hash)

    @app.post('/api/projects/{public_id}/publications/{identifier}')
    def deliver(public_id: str, identifier: str, authorization: str = Header(default='')):
        return personal_publication.deliver(store, public_id, authorization, identifier)

    return app
