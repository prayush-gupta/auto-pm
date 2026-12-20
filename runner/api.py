from .timeout_policy import seconds as platform_timeout
import hmac
import json
import os
import sqlite3
import subprocess
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
from pathlib import Path
from uuid import UUID, uuid4
from .tracing import initialize_tracing

from fastapi import Depends, FastAPI, Header, Query, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .models import Claim, Command, Completion, IdeaScan, StatusMap, Submission, ImplementationTask, WorkPackage
from .evidence import current, verified_pair
from .store import Fault, Store


def create_app(db_path, token, status_maps=None):
    if os.getenv("AUTO_PM_IAM_RUNNER") == "1":
        raise ValueError("Legacy Runner API is disabled in scoped IAM mode")
    if not token or len(token) < 24 or not token.isascii():
        raise ValueError("Set a private ASCII Runner token of at least 24 characters")
    maps = status_maps or {}
    for mapping in maps.values():
        names = [mapping.get(k) for k in ("started","ready","clarification")]
        values = names + ([mapping["failed"]] if mapping.get("failed") else [])
        if (not all(isinstance(x,str) and x.strip() for x in values) or
                len(set(x.strip().casefold() for x in values)) != len(values)):
            raise ValueError("Supply distinct, verified project status names")
    store = Store(db_path)

    def authorize(authorization: str = Header(default="")):
        if not hmac.compare_digest(authorization.encode(), ("Bearer " + token).encode()):
            raise Fault(401,"unauthorized")

    app = FastAPI(title="Auto-PM pilot control plane", version="1.6",
                  dependencies=[Depends(authorize)], docs_url=None, redoc_url=None, openapi_url=None)

    if os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
        initialize_tracing("autopm-runner")
        from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
        FastAPIInstrumentor.instrument_app(app)

    app.state.store = store
    from .personal_api import create_app as create_personal_app
    app.mount('/personal', create_personal_app(store))

    def feature_enabled(flag):
        return os.getenv(flag) == '1'

    def error(status, code):
        return JSONResponse({"error":{"code":code,"request_id":uuid4().hex}},status_code=status)

    @app.exception_handler(Fault)
    async def fault_handler(_, exc):
        return error(exc.status,exc.code)

    @app.exception_handler(RequestValidationError)
    async def invalid(_, exc):
        return error(400,"invalid_request")

    @app.exception_handler(sqlite3.OperationalError)
    async def db_error(_, exc):
        return error(503,"runner_unavailable")

    @app.get("/v1/health")
    def health():
        with store.transaction() as db:
            queued = db.execute("SELECT count(*) FROM jobs WHERE state='queued'").fetchone()[0]
        worker = store.worker_health()
        from .release import identity
        return {"version":"1.6","status":"ok","queue_depth":queued,"release":identity(),
                "ready":worker["ready"],"worker_mode":"watch" if worker["ready"] else "unavailable","worker":worker}

    @app.get("/v1/providers")
    def providers():
        return {"providers":[{"id":"ollama","policy":"local_only","availability":"unprobed"}]}

    @app.post('/v1/integrations/independent')
    def independent(body: dict):
        from .independent_transport import dispatch
        return dispatch(store, body, os.getenv('AUTO_PM_WORKSPACE_URL'), token)

    @app.post('/v1/integrations/process')
    def integration_process(body: dict):
        from .integration_cli import run
        try:
            authority = None
            qualified = bool(((body.get('job') or {}).get('correlation') or {}).get('integration_work'))
            if (body.get('mode') == 'publish' or body.get('mode') == 'launch' and body.get('launchAuthorized') is True or
                    qualified and body.get('command', {}).get('tool') == 'git'):
                from .integration_cli import workspace_authority
                authority = workspace_authority(os.getenv('AUTO_PM_WORKSPACE_URL'), token, body)
                authority()
            return run(store, body, authority=authority, qualified_repository=qualified)
        except (OSError, subprocess.SubprocessError) as exc:
            raise Fault(503, 'integration_runner_unavailable') from exc

    @app.get('/v1/integrations/processes/{project_id}/{feature_id}')
    def integration_process_status(project_id: str, feature_id: str):
        from .integration_cli import project_processes
        return project_processes(store, project_id, feature_id)

    @app.post('/v1/integrations/processes/{project_id}/{feature_id}/{operation}/abort')
    def abort_attempt(project_id: str, feature_id: str, operation: str):
        from .integration_cli import cancel_attempt
        return cancel_attempt(store, project_id, feature_id, operation)

    @app.post('/v1/integrations/processes/{project_id}/{feature_id}/abort')
    def abort_integration_processes(project_id: str, feature_id: str):
        from .integration_cli import project_processes
        return project_processes(store, project_id, feature_id, abort=True)

    @app.put("/v1/foundation/authority/{project_id}")
    def foundation_authority(project_id: int, body: dict, feature_id: UUID | None = None):
        if (project_id < 1 or type(body.get("expected_epoch")) is not int or
                type(body.get("enabled")) is not bool or not isinstance(body.get("reason"), str)):
            raise Fault(400, "invalid_authority")
        if body['enabled'] and not feature_enabled('AUTO_PM_FOUNDATION_EXECUTION'):
            raise Fault(409, 'foundation_execution_disabled')
        return store.set_authority(store.authority_key(project_id, feature_id), body["expected_epoch"], body["enabled"], body["reason"])

    @app.get("/v1/foundation/authority/{project_id}")
    def read_foundation_authority(project_id: int, feature_id: UUID | None = None):
        project_id = store.authority_key(project_id, feature_id)
        with store.transaction() as db:
            row = db.execute('SELECT * FROM execution_authority WHERE project_id=?', (str(project_id),)).fetchone()
            return dict(row) if row else {"project_id": str(project_id), "epoch": 0, "enabled": False, "enrolled": False}

    @app.post("/v1/foundation/discovery")
    def foundation_discovery(body: dict):
        if not feature_enabled('AUTO_PM_BOOTSTRAP_ENABLED'):
            raise Fault(404, "bootstrap_disabled")
        from .worker import repositories
        from .foundation import discover
        repo = repositories().get(body.get("repository_id"))
        if repo is None:
            raise Fault(409, "unmapped_repository")
        return discover(repo)

    @app.post('/v1/foundation/repository')
    def foundation_repository(body: dict):
        from .project_repositories import provision
        return provision(store, body.get('project_id'), body.get('workspace_id'), body.get('name'))

    @app.post('/v1/foundation/base-proof')
    def foundation_base_proof(body: dict):
        if not feature_enabled('AUTO_PM_FOUNDATION_EXECUTION'):
            raise Fault(404, 'foundation_execution_disabled')
        from .worker import repositories
        from .base_policy import compatible, ancestor, exact, git
        import subprocess
        repo = repositories().get(body.get('repositoryId'))
        if repo is None:
            raise Fault(409, 'unmapped_repository')
        try:
            selected, target = body['base'], body['target']
            exact(repo, selected)
            exact(repo, target)
            if not ancestor(repo, selected, target):
                raise ValueError('base not integrated on target')
            policy = body.get('policy')
            if policy and policy['repository_id'] != body['repositoryId']:
                raise ValueError('policy repository mismatch')
            proof = compatible(repo, policy, selected) if policy else {}
            prerequisites = policy.get('prerequisites', []) if policy else body.get('prerequisites', [])
            for receipt in prerequisites:
                if (receipt.get('repository_id') != body['repositoryId'] or not receipt.get('accepted') or
                        not receipt.get('qa') or not receipt.get('approval') or receipt.get('invalidated') or
                        not ancestor(repo, receipt['integration_sha'], selected)):
                    raise ValueError('integrated prerequisite unsatisfied')
            commits = git(repo, 'rev-list', '--first-parent', target).decode().splitlines()
            # An ancestor reached only via a side parent is not a retained
            # first-parent baseline, even if merge-base reports ancestry.
            if selected not in commits:
                raise ValueError('base is not on target first-parent history')
            validation_lag=commits.index(selected)
            if body.get('validatedSource'):
                source=body['validatedSource']
                if source not in commits or not ancestor(repo,source,selected):raise ValueError('validation source ancestry unavailable')
                validation_lag=commits.index(source)
            unaffected = []
            target_revoked = False
            for reach in body.get('invalidations', []):
                if reach.get('repositoryId') != body['repositoryId']:
                    raise ValueError('invalidation repository mismatch')
                if reach.get('commit') and not ancestor(repo, reach['commit'], selected):
                    unaffected.append(reach['epoch'])
                if not reach.get('commit') or ancestor(repo,reach['commit'],target):
                    recovered=any(reach['epoch'] in r.get('recoveryOf',[]) and ancestor(repo,r['sha'],target) for r in body.get('recoveries',[]))
                    if not recovered:
                        target_revoked=True
                # An old integration remains an ancestor after a revert. Require
                # recovery or a newly accepted post-invalidation integration for
                # each affected prerequisite; ancestry alone cannot release it.
                if not reach.get('commit') or ancestor(repo,reach['commit'],selected):
                    recovered=any(reach['epoch'] in r.get('recoveryOf',[]) and ancestor(repo,r['sha'],selected) for r in body.get('recoveries',[]))
                    for receipt in prerequisites:
                        requirements=reach.get('requirements', [])
                        scopes=reach.get('scopeIds', [])
                        affected=(not requirements and not scopes or
                                  bool(set(requirements) & set(receipt.get('requirementIds', []))) or
                                  receipt.get('scopeId') in scopes or
                                  bool(requirements) and not receipt.get('requirementIds'))
                        renewed=(receipt.get('readinessEpoch', -1) >= reach['epoch'] and
                                 bool(reach.get('commit')) and receipt['integration_sha'] != reach['commit'] and
                                 ancestor(repo,reach['commit'],receipt['integration_sha']))
                        if affected and not recovered and not renewed:
                            raise ValueError('prerequisite invalidation requires accepted recovery')
            changed = []
            if body.get('reference'):
                exact(repo, body['reference'])
                changed = [p.decode('utf-8') for p in git(repo, 'diff', '--no-renames', '--name-only', '-z', body['reference'], target, '--').split(b'\0') if p]
            return {**proof, 'base': selected, 'target': target, 'ancestryVerified': True,
                    'firstParentLag': commits.index(selected), 'unaffectedInvalidations': unaffected,
                    'changedPaths': changed,'targetRevoked':target_revoked,'validationLag':validation_lag}
        except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
            raise Fault(409, 'foundation_base_requires_review') from exc

    @app.post('/v1/foundation/repository-state')
    def foundation_repository_state(body: dict):
        if not feature_enabled('AUTO_PM_FOUNDATION_EXECUTION'):
            raise Fault(404, 'foundation_execution_disabled')
        from .worker import repositories
        from .base_policy import git, exact
        repo=repositories().get(body.get('repositoryId'))
        if repo is None:
            raise Fault(409, 'unmapped_repository')
        try:
            branch=body['branch']
            if not isinstance(branch,str) or not branch:
                raise ValueError('branch required')
            git(repo,'check-ref-format','refs/heads/'+branch)
            sha=git(repo,'rev-parse','--verify','refs/heads/'+branch+'^{commit}').decode().strip()
            exact(repo,sha)
            result = {'repositoryId': body['repositoryId'], 'branch': branch, 'sha': sha}
            if body.get('projectExecution') is True:
                from .project_foundation import binding
                result['runnerBinding'] = binding(store, body['repositoryId'], repo)[0]
            return result
        except (KeyError,ValueError,OSError,subprocess.SubprocessError) as exc:
            raise Fault(409,'foundation_target_unavailable') from exc

    @app.post('/v1/foundation/integration-evidence')
    def foundation_integration_evidence(body: dict):
        if not feature_enabled('AUTO_PM_FOUNDATION_EXECUTION'):
            raise Fault(404, 'foundation_execution_disabled')
        return integration_evidence(body)

    @app.post('/v1/integrations/evidence')
    def integration_evidence(body: dict):
        from .evidence import verify_integration
        return verify_integration(store, body)

    @app.get('/v1/foundation/validations/{attempt_token}')
    def foundation_validation_receipt(attempt_token: str):
        import re
        if not re.fullmatch('[0-9a-f]{64}',attempt_token):
            raise Fault(400,'invalid_validation_attempt')
        with store.transaction() as db:
            row=db.execute("SELECT * FROM claims WHERE scope='foundation-validation' AND request_key=?",(attempt_token,)).fetchone()
            if not row:raise Fault(404,'validation_receipt_pending')
            return store.claim_view(row)

    @app.post("/v1/foundation/validate")
    def foundation_validate(body: dict):
        if not feature_enabled('AUTO_PM_BOOTSTRAP_ENABLED'):
            raise Fault(404, "bootstrap_disabled")
        from .worker import repositories
        from .foundation import validate_candidate, policy
        import re
        project = body.get("project_id", "")
        if not re.fullmatch(r"[a-f0-9-]{36}", project):
            raise Fault(400, "invalid_project")
        base = os.getenv("AUTO_PM_WORKSPACE_URL")
        if not base:
            raise Fault(503, "workspace_unbound")
        try:
            from urllib.parse import urlencode
            with workspace_client.open(Request(base.rstrip('/') + '/api/runner-foundation/' + project+'?'+urlencode({'candidate_sha':body.get('commit','')}),
                                               headers={"Authorization": "Bearer " + token}), timeout=platform_timeout('runner.api.io.1', 30)) as response:
                approved = json.load(response)
            repo_id = approved["repositoryId"]
            repo = repositories().get(repo_id)
            if repo is None:
                raise Fault(409, "unmapped_repository")
            if body.get("manifest_id") != approved["artifactId"]:
                raise Fault(409, "stale_manifest")
            claim=None
            if approved.get('execution'):
                authority=approved['execution']
                if (body.get('candidate_key')!=authority['candidateKey'] or body.get('attempt_token')!=authority['attemptToken'] or
                        body.get('epoch')!=authority['epoch'] or body.get('generation')!=authority['generation']):
                    raise Fault(409,'stale_validation_attempt')
                claim=store.claim('foundation-validation',authority['attemptToken'],{'project':project,'manifest':body['manifest_id'],'sha':body['commit'],**authority})
                if not claim['acquired']:
                    if claim['state']=='completed':return claim['result']
                    raise Fault(409,'validation_attempt_already_running')
            def external(kind, check, manifest):
                payload = json.dumps({'project_id': project, 'manifest_id': approved['artifactId'], 'check_id': check['id']}).encode()
                with workspace_client.open(Request(base.rstrip('/')+'/api/internal/foundation-evidence', data=payload,
                                                   headers={'Authorization': 'Bearer '+token, 'Content-Type': 'application/json'}), timeout=platform_timeout('runner.api.io.2', 60)) as response:
                    return json.load(response)
            result=validate_candidate(repo, approved["manifest"], body.get("commit"), policy(repo_id), external)
            if claim:store.finish_claim(claim['run_id'],claim['attempt_number'],'completed',result)
            return result
        except (ValueError, KeyError, URLError, OSError, subprocess.SubprocessError) as exc:
            raise Fault(409, "foundation_validation_unavailable") from exc

    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    workspace_client = build_opener(NoRedirect)
    def project_model(project_id, wp, role):
        base = os.getenv("AUTO_PM_WORKSPACE_URL")
        if not base:
            return None
        url = f"{base.rstrip('/')}/api/runner-models/{int(project_id)}/{int(wp)}"
        try:
            with workspace_client.open(Request(url, headers={"Authorization":"Bearer " + token})) as response:
                return json.load(response).get(role)
        except (URLError, OSError, ValueError) as error:
            raise Fault(503, "workspace_model_lookup_failed") from error

    @app.get("/v1/status-maps/{project_id}")
    def status_map(project_id: int, work_package_id: int | None = None):
        with store.transaction() as db:
            row = db.execute("SELECT mapping FROM project_status_maps WHERE project_id=?", (project_id,)).fetchone()
        if row:
            mapping = json.loads(row["mapping"])
        elif str(project_id) not in maps:
            raise Fault(409,"unmapped_project")
        else:
            mapping = maps[str(project_id)]
        if work_package_id:
            model = project_model(project_id,work_package_id,"groom")
            if model:
                return {**mapping, "groom_model":model.get("model") if isinstance(model, dict) else model}
        return mapping

    @app.put("/v1/status-maps/{project_id}")
    def save_status_map(project_id: int, body: StatusMap):
        if not 0 < project_id <= 2**31 - 1:
            raise Fault(400, "invalid_project")
        mapping = body.model_dump(exclude_none=True)
        with store.transaction() as db:
            db.execute("""INSERT INTO project_status_maps VALUES(?,?) ON CONFLICT(project_id)
                          DO UPDATE SET mapping=excluded.mapping""", (project_id, json.dumps(mapping)))
        return mapping

    @app.get("/v1/grooming/{wp}/{revision}")
    def grooming_receipt(wp: int, revision: int):
        with store.transaction() as db:
            row = db.execute("SELECT * FROM claims WHERE scope='groom' AND request_key IN (?,?) ORDER BY CASE WHEN request_key=? THEN 0 ELSE 1 END LIMIT 1",
                             (f"ORCH-{wp}:{revision}:tracker",f"ORCH-{wp}:{revision}",f"ORCH-{wp}:{revision}:tracker")).fetchone()
        if row is None:
            raise Fault(404, "claim_not_found")
        return store.claim_view(row)

    @app.post("/v1/claims")
    def claim(body: Claim):
        return store.claim(body.scope,body.key,body.identity())

    @app.post("/v1/grooming/next")
    def next_idea(body: IdeaScan):
        status_map(body.project_id)
        revisions={}
        statuses={}
        types={}
        for idea in body.ideas:
            wp=idea.work_package_id
            if idea.lock_version >= revisions.get(wp,-1):
                statuses[wp]=idea.status
                types[wp]=idea.type
            revisions[wp]=max(revisions.get(wp,-1),idea.lock_version)
        return store.next_idea(body.project_id,revisions,statuses,types)

    @app.get("/v1/claims/{run_id}")
    def read_claim(run_id: str):
        with store.transaction() as db:
            return store.claim_view(store._claim_row(db,run_id))

    @app.post("/v1/claims/{run_id}/finish")
    def finish(run_id: str, body: Completion):
        return store.finish_claim(run_id,body.attempt_number,body.state,body.result)

    @app.post("/v1/jobs")
    def submit(body: Submission, response: Response):
        qualified = body.work_package.id.startswith('im-')
        if qualified:
            from .integration_cli import workspace_check
            workspace_check(os.getenv('AUTO_PM_WORKSPACE_URL'), token, 'integration-qa-authority',
                            body.model_dump(exclude_unset=True))()
        def verify(db, request):
            from .project_repositories import owned_repository
            if qualified and owned_repository(db, request) is None:
                raise Fault(409, 'integration_runner_repository_unavailable')
            kind = request["job_type"]
            # Execution permissions come only from the authenticated Workspace snapshot.
            request.get("correlation", {}).pop("architecture_context", None)
            base = os.getenv("AUTO_PM_WORKSPACE_URL")
            requested_feature = request.get('correlation', {}).pop('feature_id', None)
            enrolled = store.enrolled(db, request['work_package']['project_id'])
            if (enrolled or requested_feature) and not base:
                raise Fault(409,'workspace_foundation_scope_unbound')
            if not qualified and (kind in ("develop", "remediate", "qa_stage_one") or kind=='qa_stage_two') and base:
                wp = request["work_package"]
                try:
                    payload = json.dumps({"project_id": int(wp["project_id"]), "work_package_id": int(wp["id"]), "job_type": kind,
                                          'base_sha': request.get('repository', {}).get('base_sha'),
                                          'repository_id': request.get('repository', {}).get('repository_id'),
                                          'base_branch': request.get('repository', {}).get('base_branch'),
                                          'gate1': request.get('correlation', {}).get('gate1')}).encode()
                    with workspace_client.open(Request(base.rstrip('/') + '/api/internal/development-tasks', data=payload,
                            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"}), timeout=platform_timeout('runner.api.io.3', 60)) as receipt:
                        snapshot = json.load(receipt)
                    feature = snapshot.get('feature_id')
                    if requested_feature and requested_feature != feature:
                        raise Fault(409, 'feature_ownership_changed')
                    if feature:
                        # Only the authenticated Workspace can qualify a repository
                        # and package for Feature execution across destinations.
                        request.setdefault('correlation', {})['feature_id'] = str(UUID(feature))
                        revision = snapshot.get('binding_revision')
                        pinned = request['correlation'].get('binding_revision')
                        if revision is not None:
                            if pinned is not None and pinned != str(revision):
                                raise Fault(409, 'feature_binding_changed')
                            request['correlation']['binding_revision'] = str(revision)
                        if request.get('repository'):
                            request['verified_repository'] = request['repository']['repository_id']
                    architecture = snapshot.get("architecture", {})
                    if architecture.get('execution'):
                        execution=architecture['execution'];expected = str(execution['runnerEpoch'])
                        if request.get('correlation', {}).get('foundation_epoch') != expected:
                            raise Fault(409, 'foundation_authority_held')
                        correlation=request.setdefault('correlation',{})
                        if correlation.get('foundation_kind',execution['kind'])!=execution['kind']:
                            raise Fault(409,'foundation_scope_changed')
                        correlation['foundation_kind']=execution['kind']
                        if execution['kind']=='feature' and execution.get('validUntil') is not None:
                            deadline=str(execution['validUntil'])
                            if correlation.get('foundation_valid_until',deadline)!=deadline:
                                raise Fault(409,'foundation_scope_changed')
                            correlation['foundation_valid_until']=deadline
                    shared = architecture.get('sharedFoundation')
                    if shared and shared['evidenceRevision'] != request.get('correlation', {}).get('shared_foundation_revision'):
                        raise Fault(409, 'shared_foundation_evidence_changed')
                    if architecture.get("required"):
                        request.setdefault("correlation", {})["architecture_context"] = json.dumps(architecture, separators=(',', ':'))
                    design = snapshot.get('design_reference')
                    if design:
                        from .models import DesignReference
                        pin = DesignReference.model_validate(design).model_dump()
                        if request.get('design_reference') and request['design_reference'] != pin:
                            raise ValueError('The design reference changed; review the job again')
                        request['design_reference'] = pin
                        request['visual_qa'] = snapshot.get('visual_qa', {'staticRoot':'src'})
                    elif request.get('design_reference'):
                        raise ValueError('Design reference approval no longer resolves')
                    tasks = [ImplementationTask.model_validate(t).model_dump() for t in snapshot["tasks"]]
                    if snapshot.get("plan_hash"):
                        if [c["text"] for c in snapshot["criteria"]] != [c["text"] for c in wp["acceptance_criteria"]]:
                            raise ValueError("Task criteria differ from approved story")
                        wp["implementation_tasks"] = tasks
                        wp["task_plan_hash"] = snapshot["plan_hash"]
                        wp["description"] = snapshot["story_description"]
                        request["work_package"] = WorkPackage.model_validate(wp).model_dump(exclude_unset=True)
                    else:
                        wp.pop("implementation_tasks", None)
                        wp.pop("task_plan_hash", None)
                except (URLError, OSError, ValueError, KeyError, TypeError) as error:
                    raise Fault(409, "technical_tasks_require_review") from error
            if not qualified:
                owned_repository(db, request, workspace_verified=bool(request.get('verified_repository')))
            if not qualified and kind in ("develop","remediate","qa_stage_one"):
                wp = request["work_package"]
                selected = project_model(wp["project_id"],wp["id"],kind)
                if isinstance(selected, dict):
                    if request.get("model") and request["model"] != selected["model"] or request.get("key_id") and request["key_id"] != selected.get("key_id"):
                        raise Fault(409, "workspace_model_assignment_changed")
                    request["model"] = selected["model"]
                    if selected.get("key_id"):
                        binding = selected.get("model_binding")
                        if not binding or request.get("model_binding") and request["model_binding"] != binding:
                            raise Fault(409, "workspace_model_assignment_changed")
                        request["model_binding"] = binding
                        request["key_id"] = selected["key_id"]
                        request["policy"] = {**request["policy"], "allowed_providers":["openai_compatible"], "cloud_authorized":True, "max_attempts":1}
                    elif request.get("key_id"):
                        raise Fault(409, "workspace_model_assignment_changed")
                elif request.get("key_id"):
                    raise Fault(409, "workspace_model_assignment_changed")
                elif not request.get("model"):
                    if not selected:
                        raise Fault(409, "workspace_model_unassigned")
                    request["model"] = selected
            if kind != "qa_stage_two":
                return
            p, i = request["work_package"], request["inputs"]
            bundle = current(db,p["project_id"],p["id"],i["commit_sha"],i["test_bundle_hash"])
            if not db.execute("SELECT 1 FROM test_runs WHERE evidence_id=? AND artifact_id=?",
                              (i["test_output_id"],bundle["artifact_id"])).fetchone():
                raise Fault(409,"test_evidence_missing")
            if i["qa_pass"] == "reconciliation":
                verified_pair(db,bundle,i["cycle"],i["blind_report_id"],i["stage_one_report_id"])
        from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
        carrier = {}
        TraceContextTextMapPropagator().inject(carrier)
        result = store.submit(body.model_dump(exclude_unset=True),verify,carrier.get("traceparent"))
        response.status_code = 200 if result["duplicate"] else 202
        return result

    @app.get("/v1/jobs")
    def jobs(cursor: int = Query(0,ge=0), limit: int = Query(50,ge=1,le=200),
             state: str | None=None, work_package_id: str | None=None,
             job_type: str | None=None, updated_since: str | None=None):
        sql = "SELECT rowid AS pos,* FROM jobs WHERE rowid>? AND wp NOT LIKE 'local-%'"
        values = [cursor]
        for column, value in (("state",state),("wp",work_package_id),("job_type",job_type)):
            if value is not None:
                sql += " AND " + column + "=?"
                values.append(value)
        if updated_since:
            sql += " AND updated_at>=?"
            values.append(updated_since)
        with store.transaction() as db:
            rows = db.execute(sql+" ORDER BY rowid LIMIT ?",[*values,limit+1]).fetchall()
        more = len(rows)>limit
        return {"jobs":[store.view(r) for r in rows[:limit]], "truncated":more,
                "next_cursor":rows[limit-1]["pos"] if more else None}

    @app.post("/v1/prototypes/transition")
    def prototype_transition(body: dict):
        from .prototype import transition
        try:
            return transition(body)
        except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
            raise Fault(422, "prototype_transition_failed")

    @app.get("/v1/jobs/{job_id}/visual-evidence")
    def visual_evidence(job_id: str):
        import base64
        with store.transaction() as db:
            row = store.job_row(db, job_id)
            if row['wp'].startswith('local-'):
                raise Fault(404, 'job_not_found')
            request = json.loads(row['request'])
            result = json.loads(row['result'] or '{}')
            evidence = result.get('visual_evidence')
            if not evidence:
                raise Fault(404, 'visual_evidence_unavailable')
            evidence = json.loads(json.dumps(evidence))
            evidence['usage'] = {**evidence.get('usage', {}), 'provider': 'openai_compatible' if request.get('key_id') else 'ollama', 'model': request.get('model'), 'cost': evidence.get('usage', {}).get('cost', {'status':'unknown'})}
            for shot in evidence.get('screenshots', []):
                stored = db.execute('SELECT content FROM objects WHERE hash=?', (shot['artifactHash'],)).fetchone()
                if not stored:
                    raise Fault(409, 'visual_artifact_missing')
                shot['base64'] = base64.b64encode(stored[0]).decode('ascii')
            return {'project_id': request['work_package']['project_id'], 'work_package_id': row['wp'],
                    'job_id': job_id, 'evidence': evidence}

    @app.get("/v1/jobs/{job_id}")
    def job(job_id: str):
        with store.transaction() as db:
            row = store.job_row(db,job_id)
            if row['wp'].startswith('local-'):
                raise Fault(404, 'job_not_found')
            return store.view(row)

    @app.get("/v1/jobs/{job_id}/events")
    def events(job_id: str, after_sequence: int = Query(0,ge=0),limit: int = Query(100,ge=1,le=200)):
        with store.transaction() as db:
            job = store.job_row(db,job_id)
            if job['wp'].startswith('local-'):
                raise Fault(404, 'job_not_found')
            rows = db.execute("SELECT * FROM events WHERE job_id=? AND sequence>? ORDER BY sequence LIMIT ?",
                              (job_id,after_sequence,limit+1)).fetchall()
            latest = db.execute("SELECT MAX(sequence) FROM events WHERE job_id=?",(job_id,)).fetchone()[0]
        return {"events":[{**dict(r),"run_id":job["run_id"],"data":json.loads(r["data"])} for r in rows[:limit]],
                "latest_sequence":latest,"next_cursor":rows[limit-1]["sequence"] if len(rows)>limit else None,
                "truncated":len(rows)>limit}

    @app.post("/v1/jobs/{job_id}/{action}")
    def command(job_id: str, action: str, body: Command):
        if action not in ("cancel","close","resume","heartbeat"):
            raise Fault(404,"unknown_action")
        with store.transaction() as db:
            row = store.job_row(db,job_id)
            if row['wp'].startswith('local-'):
                raise Fault(404, 'job_not_found')
            if row["state"] != body.expected_state:
                raise Fault(409,"invalid_state")
        if action == "heartbeat":
            return store.heartbeat(job_id, body.reason, body.expected_fencing_token)
        if action == "resume":
            return store.transition(job_id, action, body.expected_fencing_token, require_resume_attestation=True)
        return store.transition(job_id,action,body.expected_fencing_token)

    return app


def from_env():
    if os.getenv("AUTO_PM_IAM_RUNNER") == "1":
        from .iam import AuthorityClient, create_scoped_app
        origin = os.getenv("AUTO_PM_IAM_AUTHORITY_URL")
        if not origin:
            # Installation has no execution authority. Every execution route
            # still reaches bound(), which fails closed until configured.
            class UnconfiguredAuthority:
                def check(self, *args, **kwargs):
                    raise Fault(403, 'iam_authority_not_configured')
            authority = UnconfiguredAuthority()
        else:
            authority = AuthorityClient(origin)
        app = create_scoped_app(os.environ["AUTO_PM_IAM_RUNNER_ROOT"], authority)

        @app.get('/installation/readiness')
        def installation_readiness():
            import shutil
            binary = os.getenv('AUTO_PM_IAM_OPENCODE_BINARY', '/usr/local/bin/opencode')
            version = subprocess.run([binary, '--version'], capture_output=True, text=True, timeout=10, check=True).stdout.strip()
            if version != '1.19.6' or not shutil.which('git') or not os.access(os.environ['AUTO_PM_IAM_RUNNER_ROOT'], os.W_OK):
                raise Fault(503, 'installation_dependencies_unavailable')
            with sqlite3.connect(':memory:') as db:
                db.execute('SELECT 1').fetchone()
            return {'ready': True, 'opencodeVersion': version, 'executionConfigured': bool(origin)}
        return app
    config = os.environ.get("AUTO_PM_STATUS_MAPS")
    mappings = json.loads(Path(config).read_text(encoding="utf-8-sig")) if config else {}
    return create_app(os.getenv("AUTO_PM_DB",".state/runner.db"),os.getenv("AUTO_PM_TOKEN"),mappings)
