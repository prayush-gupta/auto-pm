"""Scoped Runner boundary. PostgreSQL IAM remains the authority for every call."""
from .timeout_policy import seconds as platform_timeout
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import FastAPI, Header
from fastapi.responses import JSONResponse
from .models import Submission, Command
from .store import Store, Fault, digest

UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
FROZEN_FIELDS = ('job_type', 'execution_mode', 'sandbox_profile', 'work_package', 'repository', 'inputs', 'policy', 'model')

def frozen_request(request):
    return {**{key: request.get(key) for key in FROZEN_FIELDS},
            **({"key_id": request["key_id"]} if request.get("key_id") is not None else {}),
            **({"model_binding": request["model_binding"]} if request.get("model_binding") is not None else {})}

def request_hash(request):
    return digest(frozen_request(request))


ACTIONS = {"develop": "development.execute", "remediate": "development.execute",
           "qa_stage_one": "qa.execute", "qa_stage_two": "qa.execute",
           "research": "execution.functional.start", "documentation": "documents.generate"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class AuthorityClient:
    def __init__(self, origin, isolated=False):
        parsed = urlsplit(origin)
        if (parsed.username or parsed.password or parsed.path not in ('', '/') or parsed.query or parsed.fragment or
                parsed.scheme != 'https' and not (isolated and parsed.scheme == 'http' and parsed.hostname in ('127.0.0.1', 'localhost'))):
            raise ValueError('Secure IAM authority origin required')
        self.url = origin.rstrip('/') + '/v1/runner/authority'
        self.client = build_opener(NoRedirect)

    def check(self, token, execution_id, operation, resource_id, prompt_key=None):
        if not isinstance(token, str) or not 1 <= len(token) <= 16384:
            raise Fault(403, 'iam_authority_denied')
        try:
            request = Request(self.url, data=json.dumps({'executionId': execution_id, 'operation': operation,
                                                       'resourceId': resource_id, **({'promptKey': prompt_key} if prompt_key else {})}).encode(),
                              headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
            with self.client.open(request, timeout=platform_timeout('runner.iam.io.1', 2)) as response:
                raw = response.read(65537)
                if response.status != 200 or len(raw) > 65536:
                    raise ValueError('Invalid authority response')
                scope = json.loads(raw)
            for key in ('executionId', 'userId', 'serviceId', 'workspaceId', 'projectId'):
                if not UUID.fullmatch(scope[key]):
                    raise ValueError('Invalid identity scope')
            if scope['executionId'] != execution_id or scope['resourceId'] != resource_id:
                raise ValueError('Foreign scope')
            return scope
        except Exception as exc:
            if isinstance(exc, HTTPError):
                exc.close()
            raise Fault(403, 'iam_authority_denied') from exc

    def generate(self, token, execution_id, resource_id, request, job_id, context, timeout):
        from .store import encode
        operation = ACTIONS[request['job_type']]
        frozen = encode(frozen_request(request))
        body = {'executionId': execution_id, 'resourceId': resource_id, 'operation': operation,
                'jobId': job_id, 'frozenRequest': frozen, 'context': context}
        try:
            call = Request(self.url.removesuffix('/authority') + '/prompt', data=encode(body).encode(),
                           headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
            with self.client.open(call, timeout=platform_timeout('runner.iam.io.2', timeout or 900)) as response:
                raw = response.read(1048577)
                if response.status != 200 or len(raw) > 1048576:
                    raise ValueError('Invalid scoped prompt response')
                result = json.loads(raw)
            if not isinstance(result, dict) or set(result) != {'files'} or not isinstance(result['files'], dict):
                raise ValueError('Invalid scoped file proposal')
            return result
        except HTTPError as exc:
            try:
                payload = json.loads(exc.read(65536))
                detail = payload.get('error') or 'Scoped Runner prompt denied'
            except (ValueError, TypeError):
                detail = 'Scoped Runner prompt denied'
            finally:
                exc.close()
            raise ValueError(str(detail)) from None


def private_directory(root, *components):
    root = Path(root).resolve(strict=True)
    current = root
    for part in components:
        if not UUID.fullmatch(part):
            raise Fault(403, 'invalid_execution_scope')
        current = current / part
        current.mkdir(mode=0o700, exist_ok=True)
        if current.is_symlink() or not current.is_dir() or current.resolve() != current:
            raise Fault(403, 'execution_path_denied')
    return current


class ScopedStore(Store):
    def __init__(self, root, scope, authority, token):
        self.scope, self.authority, self.token = scope, authority, token
        self.directory = private_directory(root, scope['workspaceId'], scope['projectId'], scope['executionId'])
        super().__init__(self.directory / 'runner.sqlite')
        os.chmod(self.path, 0o600)

    def freeze_execution_profile(self, db, body):
        from .execution_profiles import freeze
        freeze(db, body, scope=self.scope)

    def check_request(self, request, operation=None, admission=False):
        prompt_key = {'develop': 'runner.develop', 'remediate': 'runner.remediate', 'qa_stage_one': 'runner.qaStageOne'}.get(request['job_type']) if os.getenv('AUTO_PM_PROJECT_PROMPT_RUNNER_EXECUTION') == '1' else None
        extra = {'prompt_key': prompt_key} if prompt_key else {}
        scope = self.authority.check(self.token, self.scope['executionId'], operation or ACTIONS[request['job_type']], self.scope['resourceId'], **extra)
        if {k:v for k,v in scope.items() if k not in {'modelBinding', 'promptConfiguration'}} != {k:v for k,v in self.scope.items() if k not in {'modelBinding', 'promptConfiguration'}}:
            raise Fault(403, 'execution_binding_changed')
        if prompt_key and scope.get('promptConfiguration', {}).get('key') != prompt_key:
            raise Fault(403, 'runner_prompt_configuration_required')
        if prompt_key and not admission:
            try:
                pinned = json.loads(request.get('correlation', {}).get('prompt_configuration', 'null'))
            except (TypeError, ValueError):
                pinned = None
            if pinned != scope['promptConfiguration']:
                raise Fault(409, 'runner_prompt_restart_required')
        if request.get('key_id') and (scope.get('modelBinding', {}).get('provider') != 'openai_compatible' or scope['modelBinding'].get('key_id') != request['key_id'] or scope['modelBinding'].get('model') != request.get('model')):
            raise Fault(403, 'closed_model_binding_changed')
        if request_hash(request) != scope.get('requestHash'):
            raise Fault(403, 'execution_snapshot_changed')
        wp = request['work_package']
        repo = request.get('repository')
        if (str(wp['project_id']) != scope['nativeProjectId'] or str(wp['id']) != scope['workPackageId'] or
                repo and repo['repository_id'] not in scope['repositoryIds']):
            raise Fault(403, 'execution_resource_denied')
        return scope

    def check_authority(self, db, request):
        self.check_request(request)
        if request.get('correlation', {}).get('feature_id', self.scope['projectId']) != self.scope['projectId']:
            raise Fault(403, 'execution_feature_changed')
        # Existing local fences remain operational checks, never IAM grants.
        return super().check_authority(db, request)

    def submit(self, body, verify=None, traceparent=None):
        scope = self.check_request(body, admission=True)  # Authenticate duplicate requests as well.
        if scope.get('promptConfiguration'):
            from .store import encode
            body.setdefault('correlation', {})['prompt_configuration'] = encode(scope['promptConfiguration'])
        return super().submit(body, verify, traceparent)

    def heartbeat(self, job_id, *args, **kwargs):
        with self.transaction() as db:
            self.check_request(json.loads(self.job_row(db, job_id)['request']))
        return super().heartbeat(job_id, *args, **kwargs)


def create_scoped_app(root, authority, repository_store=None):
    Path(root).mkdir(mode=0o700, parents=True, exist_ok=True)
    app = FastAPI(title='Auto-PM scoped Runner', docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(Fault)
    async def fault_handler(_, exc):
        return JSONResponse({'error': {'code': exc.code}}, status_code=exc.status)

    def bound(execution_id, resource_id, operation, authorization):
        token = authorization.removeprefix('Bearer ') if authorization.startswith('Bearer ') else ''
        scope = authority.check(token, execution_id, operation, resource_id)
        return ScopedStore(root, scope, authority, token)

    def integration_binding(store, body):
        scoped = store.scope
        binding = scoped.get('integration')
        job = body.get('job')
        if not isinstance(job, dict) or not isinstance(binding, dict) or not UUID.fullmatch(str(binding.get('attemptId'))):
            raise Fault(403, 'integration_attempt_denied')
        project = binding.get('parentProjectId')
        expected = {'workspaceId': scoped['workspaceId'], 'projectId': project, 'featureId': scoped['projectId']}
        work, repository = job.get('work_package'), job.get('repository')
        if (not UUID.fullmatch(str(project)) or body.get('scope') != expected or
                body.get('operation') != binding['attemptId'] or body.get('executor') != binding.get('executor') or
                not isinstance(work, dict) or not isinstance(repository, dict) or
                str(work.get('id')) != scoped['workPackageId'] or str(work.get('project_id')) != scoped['nativeProjectId'] or
                repository.get('repository_id') not in scoped['repositoryIds'] or request_hash(job) != scoped['requestHash']):
            raise Fault(403, 'integration_attempt_denied')
        return binding

    @app.post('/v1/executions/{execution_id}/resources/{resource_id}/integrations/process')
    def integration_process(execution_id: str, resource_id: str, body: dict, authorization: str = Header(default='')):
        from hashlib import sha256
        import subprocess
        from .integration_cli import run
        if body.get('mode') == 'publish':
            raise Fault(403, 'integration_publication_requires_workspace_authority')
        launch = body.get('mode') == 'launch' or body.get('mode') == 'inspect' and body.get('launchAuthorized') is True
        action = 'development.execute' if launch else 'execution.output'
        store = bound(execution_id, resource_id, action, authorization)
        binding = integration_binding(store, body)
        if body.get('mode') == 'launch':
            command = body.get('command')
            if not isinstance(command, dict):
                raise Fault(403, 'integration_brief_denied')
            args = command.get('args')
            brief = command.get('stdin') if binding['executor'] in ('codex','claude') else args[-1] if isinstance(args, list) and args else None
            if not isinstance(brief, str) or sha256(brief.encode()).hexdigest() != binding.get('briefHash'):
                raise Fault(403, 'integration_brief_denied')

        def recheck():
            current = authority.check(store.token, execution_id, action, resource_id)
            for key in ('integration','executionId','workspaceId','projectId','repositoryIds','nativeProjectId','workPackageId','requestHash'):
                if current.get(key) != store.scope.get(key):
                    raise Fault(403, 'execution_binding_changed')

        try:
            return run(store, body, authority=recheck if launch else None,
                       repository_store=repository_store or Store(os.getenv('AUTO_PM_DB', '.state/runner.db')),
                       qualified_repository=bool(binding.get('work')))
        except (OSError, subprocess.SubprocessError) as exc:
            raise Fault(503, 'integration_runner_unavailable') from exc

    @app.post('/v1/executions/{execution_id}/resources/{resource_id}/integrations/evidence')
    def integration_evidence(execution_id: str, resource_id: str, body: dict, authorization: str = Header(default='')):
        from .evidence import verify_integration
        store = bound(execution_id, resource_id, 'qa.execute', authorization)
        binding = integration_binding(store, body)
        job = body['job']
        if not binding.get('headSha') or body.get('sha') != binding['headSha']:
            raise Fault(403, 'integration_head_denied')
        return verify_integration(store, {**body, 'projectId': store.scope['nativeProjectId'],
                                          'workPackageId': store.scope['workPackageId'],
                                          'criteria': job['work_package']['acceptance_criteria']})

    @app.post('/v1/executions/{execution_id}/resources/{resource_id}/jobs')
    def submit(execution_id: str, resource_id: str, body: Submission, authorization: str = Header(default='')):
        store = bound(execution_id, resource_id, ACTIONS[body.job_type], authorization)
        request = body.model_dump(exclude_unset=True)
        # Caller correlation cannot select identity, project paths or credentials.
        request.setdefault('correlation', {}).update({'iam_execution_id': execution_id, 'iam_user_id': store.scope['userId'],
                                                     'iam_service_id': store.scope['serviceId'], 'iam_resource_id': resource_id})
        return store.submit(request)

    @app.get('/v1/executions/{execution_id}/resources/{resource_id}/jobs/{job_id}')
    def job(execution_id: str, resource_id: str, job_id: str, authorization: str = Header(default='')):
        store = bound(execution_id, resource_id, 'execution.output', authorization)
        with store.transaction() as db:
            row = store.job_row(db, job_id)
            if json.loads(row['request']).get('correlation', {}).get('iam_resource_id') != resource_id:
                raise Fault(403, 'execution_resource_denied')
            return store.view(row)

    @app.get('/v1/executions/{execution_id}/resources/{resource_id}/jobs/{job_id}/prompt-context')
    def prompt_context(execution_id: str, resource_id: str, job_id: str, authorization: str = Header(default='')):
        import tempfile
        from .worker import repositories
        from .sandbox import snapshot
        from .development_paths import approved_markdown, collect_context
        from .execution_profiles import select
        from .store import encode
        store = bound(execution_id, resource_id, 'execution.output', authorization)
        with store.transaction() as db:
            request = json.loads(store.job_row(db, job_id)['request'])
        if request.get('correlation', {}).get('iam_resource_id') != resource_id:
            raise Fault(403, 'execution_resource_denied')
        store.check_request(request)
        if request['job_type'] not in ('develop', 'remediate', 'qa_stage_one'):
            raise Fault(403, 'runner_prompt_context_denied')
        repo_id = request['repository']['repository_id']
        repo = repositories().get(repo_id)
        if repo is None or repo_id not in store.scope['repositoryIds']:
            raise Fault(403, 'execution_resource_denied')
        profile, _ = select(request)
        sha = request['inputs'].get('commit_sha', request['repository']['base_sha'])
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / 'source'
            snapshot(repo, sha, root)
            sources = {}
            for name in collect_context(root, approved_markdown(request), profile):
                path = root / name
                if path.stat().st_size > 65536:
                    raise Fault(403, 'runner_prompt_context_denied')
                sources[name] = path.read_text(encoding='utf-8')
        store.check_request(request)
        return {'actor': store.scope['userId'], 'frozenRequest': encode(frozen_request(request)),
                'context': {'story': request['work_package'], 'source': sources, 'job_type': request['job_type'], 'job_id': job_id,
                            'execution_profile': profile.name}}

    @app.post('/v1/executions/{execution_id}/resources/{resource_id}/jobs/{job_id}/{action}')
    def command(execution_id: str, resource_id: str, job_id: str, action: str, body: Command, authorization: str = Header(default='')):
        store = bound(execution_id, resource_id, 'execution.control', authorization)
        if action not in ('cancel', 'close', 'resume'):
            raise Fault(404, 'unknown_action')
        with store.transaction() as db:
            row = store.job_row(db, job_id)
            if json.loads(row['request']).get('correlation', {}).get('iam_resource_id') != resource_id:
                raise Fault(403, 'execution_resource_denied')
            if row['state'] != body.expected_state:
                raise Fault(409, 'invalid_state')
        return store.transition(job_id, action, body.expected_fencing_token, require_resume_attestation=True)

    return app
