"""Claim queued Runner jobs and execute the matching specialist locally."""
import argparse
import logging
import json
import os
import time
import signal
from pathlib import Path

from .opencode import generate as default_generate
from .execution_profiles import ProfileUnavailable
from .qa import blocked, stage_one, stage_two
from .store import Fault, Store
from .supervisor import develop
from .tracing import get_tracer
from .worker_health import worker_liveness
from .job_leases import maintain_job_lease, current_ownership
from . import personal
from .processes import ProcessCancelled


def repositories():
    from .project_repositories import installation_repositories, registered
    return {**installation_repositories(),
            **registered(Path(os.getenv('AUTO_PM_DB', '.state/runner.db')).resolve())}


@maintain_job_lease
def _execute(store, job_id, repos=None, model=None, generate=None):
    with store.transaction() as db:
        row=store.job_row(db, job_id)
        if row["state"]!="queued":
            return store.view(row)
        expired=store.reconcile_expired_job(db,row)
        if expired:
            return expired
        req=json.loads(row["request"])
        from .project_repositories import owned_repository
        repo = owned_repository(db, req, workspace_verified=bool(req.get('verified_repository')))
        is_local = personal.local_request(req)
        if is_local:
            store.check_authority(db, req)
            personal.validate_base(db, req)
    if req.get('verified_repository'):
        from .integration_cli import workspace_check
        correlation = req.get('correlation', {})
        workspace_check(os.getenv('AUTO_PM_WORKSPACE_URL'), os.getenv('AUTO_PM_TOKEN'),
                        'feature-execution-authority', {
                            'feature_id': correlation.get('feature_id'),
                            'binding_revision': correlation.get('binding_revision'),
                            'project_id': req['work_package']['project_id'],
                            'work_package_id': req['work_package']['id'],
                            'repository_id': req['repository']['repository_id'],
                            'base_sha': req['repository']['base_sha'],
                            'base_branch': req['repository']['base_branch'],
                            'job_type': req['job_type'], 'gate1': correlation.get('gate1')
                        })()
    generate=generate or default_generate
    model=req.get("model") or model or os.getenv("AUTO_PM_MODEL")
    qualified=req['work_package']['id'].startswith('im-')
    if qualified:
        from .integration_cli import verify_qualified_qa
        if repo is None:
            raise Fault(409, 'integration_runner_repository_unavailable')
        verify_qualified_qa(req)
    if req.get("repository") and repo is None:
        repos=repositories() if repos is None else repos
        repo=repos.get(req["repository"]["repository_id"])
        if repo is None:
            start=store.transition(job_id,"start")
            if start["state"]!="running":
                return start
            return store.transition(job_id,"finish",start["fencing_token"],
                                    {"outcome":"failed_unknown","error":"unmapped_repository"})
        repo=Path(repo)
    kind=req["job_type"]
    if kind in ('develop', 'remediate', 'qa_stage_one', 'qa_stage_two'):
        from .sandbox import preflight
        preflight(store, req)
    if kind in ("develop", "remediate", "qa_stage_one") and not model:
        raise ValueError("Select an installed local model for this agent before execution")
    if not qualified and not is_local and kind in ("develop", "remediate", "qa_stage_one") and os.getenv("AUTO_PM_WORKSPACE_URL"):
        from .foundation import admission
        pinned = json.loads(req.get("correlation", {}).get("architecture_context", "{}"))
        # Recheck immediately before starting. Running jobs keep their stored context.
        admission(os.environ["AUTO_PM_WORKSPACE_URL"], os.environ["AUTO_PM_TOKEN"], req["work_package"], kind, pinned.get("artifactId"),req.get('repository',{}).get('base_sha'), req.get('design_reference'), req.get('correlation', {}).get('gate1'), req.get('repository'))
    try:
        if kind in ("develop","remediate"):
            return develop(store, job_id, repo, req["repository"]["repository_id"], model, None, generate)
        if kind=="qa_stage_one":
            return stage_one(store, job_id, repo, req["repository"]["repository_id"], model, None, generate)
        if kind=="qa_stage_two":
            return stage_two(store,job_id,repo)
    except (ProcessCancelled, Fault) as error:
        if not is_local or isinstance(error, Fault) and not error.code.startswith(('local_', 'personal_')):
            raise
        scope = current_ownership()
        with store.transaction() as db:
            row=store.job_row(db,job_id)
        if row['state']=='running' and row['fence']==scope['fence']:
            return store.transition(job_id,'interrupt',scope['fence'],{'outcome':'interrupted','reason':'local_authority_lost'})
        return store.view(row)
    if kind in ("documentation","research"):
        return blocked(store, job_id, kind)
    start=store.transition(job_id,"start")
    if start["state"]!="running":
        return start
    return store.transition(job_id,"finish",start["fencing_token"],{
        "outcome":"unsupported","stage":kind,"deliverable":"blocked_pending_implementation"})


def execute(store, job_id, repos=None, model=None, generate=None):
    tracer = get_tracer(__name__)
    from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
    with store.transaction() as db:
        row = db.execute("SELECT traceparent FROM job_trace_context WHERE job_id=?",(job_id,)).fetchone()
    context = TraceContextTextMapPropagator().extract({"traceparent":row[0]}) if row else None
    with tracer.start_as_current_span("autopm.job.execute",context=context) as span:
        span.set_attribute("autopm.job_id", job_id)
        try:
            result = _execute(store, job_id, repos, model, generate)
            if isinstance(result, dict):
                if result.get("outcome"):
                    span.set_attribute("autopm.job.outcome", str(result["outcome"]))
                if result.get("state"):
                    span.set_attribute("autopm.job.state", str(result["state"]))
            return result
        except Exception as exc:
            from opentelemetry.trace import Status, StatusCode
            span.record_exception(exc)
            span.set_status(Status(StatusCode.ERROR, type(exc).__name__))
            raise


def once(store, *, project_first=False):
    store.reconcile_abandoned_jobs()
    with store.transaction(read_only=True) as db:
        row=db.execute("SELECT job_id,fence FROM jobs WHERE state='queued' ORDER BY rowid LIMIT 1").fetchone()
    if (project_first or not row) and os.getenv('AUTO_PM_FOUNDATION_EXECUTION') == '1' and os.getenv('AUTO_PM_WORKSPACE_URL') and os.getenv('AUTO_PM_TOKEN'):
        from .project_foundation import poll
        result = poll(store, repositories)
        if result:
            return result
    if not row:
        return None
    try:
        return execute(store, row["job_id"])
    except Exception as error:
        detail = str(error) if isinstance(error, ProfileUnavailable) else getattr(error, 'detail', None)
        if isinstance(error, Fault) and error.code.startswith(('local_', 'personal_')):
            detail = error.code
        interrupted = store.interrupt_queued_job(row["job_id"], row["fence"], type(error).__name__, detail)
        if interrupted is not None:
            logging.error("Runner job %s needs configuration review (%s)", row["job_id"], type(error).__name__)
            return interrupted
        # Execution started or ownership changed: its effects require the normal
        # fenced recovery path, never pretend it was a safe pre-start failure.
        raise


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db",default=os.getenv("AUTO_PM_DB",".state/runner.db"))
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument("--once",action="store_true")
    mode.add_argument("--watch",action="store_true")
    parser.add_argument("--poll-seconds",type=float,default=2)
    args=parser.parse_args()
    def shutdown(_signum, _frame):
        raise SystemExit(0)  # Unwind command contexts so their process groups stop.
    signal.signal(signal.SIGTERM, shutdown)
    if not 0.1<=args.poll_seconds<=60:
        parser.error("--poll-seconds must be between 0.1 and 60")
    # Validate configuration, but allow a new shared deployment to start before
    # its first managed repository is registered. Each job still resolves its binding.
    repositories()
    store=Store(args.db)
    if args.watch:
        logging.basicConfig(level=logging.INFO)
        with worker_liveness(store):
            project_first = False
            while True:
                try:
                    # Alternate priority to avoid starving either queue.
                    prefer_project, project_first = project_first, not project_first
                    result=once(store, project_first=prefer_project)
                except Exception as error:
                    logging.error("Runner polling requires recovery (%s)", type(error).__name__)
                    time.sleep(args.poll_seconds)
                    continue
                if result is None:
                    time.sleep(args.poll_seconds)
                else:
                    logging.info("Runner job %s reached %s",result.get("job_id"),result.get("state"))
    print(json.dumps(once(store) if args.once else {"processed":False},indent=2))


if __name__=="__main__":
    main()
