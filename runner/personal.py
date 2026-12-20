"""Local work identity and owner approval for the shared Runner."""
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
from pathlib import Path
import re
import secrets
import subprocess
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field

from .execution_profiles import PROFILES, configure
from .store import Fault, digest, encode, now
from .timeout_policy import seconds

SCHEMA = """
CREATE TABLE IF NOT EXISTS local_project_policies (
    project_id INTEGER PRIMARY KEY CHECK(project_id < 0),
    public_id TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('personal','team')),
    owner TEXT NOT NULL, epoch INTEGER NOT NULL, credential_hash TEXT NOT NULL,
    credential_expires TEXT NOT NULL, outline_settings TEXT
);
CREATE TABLE IF NOT EXISTS local_work (
    id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES local_project_policies(project_id),
    revision INTEGER NOT NULL, input TEXT NOT NULL, input_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS local_approvals (
    id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES local_work(id),
    revision INTEGER NOT NULL, input TEXT NOT NULL, input_hash TEXT NOT NULL,
    actor TEXT NOT NULL, policy_epoch INTEGER NOT NULL, approved_at TEXT NOT NULL, valid_until TEXT NOT NULL,
    develop_job TEXT REFERENCES jobs(job_id), qa_job TEXT REFERENCES jobs(job_id)
);
"""

DEVELOP = 'develop'
QA = 'qa_stage_one'
LOCAL_EFFECTS = ('write_local_git_branch', 'run_restricted_tests')


class Plan(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=160)
    scope: str = Field(min_length=1, max_length=12000)
    checks: list[str] = Field(min_length=1, max_length=12)
    profile: str
    repository_id: str
    base_sha: str = Field(pattern=r'^([0-9a-f]{40}|[0-9a-f]{64})$')
    model: str = Field(min_length=1, max_length=240)


def expires(key):
    limit = seconds(key)
    if limit is None:
        raise RuntimeError('Local approval and authentication require finite authority')
    return (datetime.now(timezone.utc) + timedelta(seconds=limit)).isoformat()


def local_request(request):
    work = request.get('work_package') or {}
    return (str(work.get('project_id', '')).startswith('-')
            or str(work.get('id', '')).startswith('local-')
            or 'local_approval' in request)


def resolve_policy(db, project):
    row = db.execute('SELECT * FROM local_project_policies WHERE project_id=?', (project,)).fetchone()
    return (row['mode'], row) if row else ('team', None)


def owner(db, public_id, authorization):
    row = db.execute('SELECT * FROM local_project_policies WHERE public_id=?', (public_id,)).fetchone()
    credential = authorization.removeprefix('Bearer ') if authorization.startswith('Bearer ') else ''
    if (not row or not credential or len(credential) > 256
            or not hmac.compare_digest(row['credential_hash'], digest_credential(credential))
            or row['credential_expires'] <= now()):
        raise Fault(404, 'personal_project_not_available')
    if resolve_policy(db, row['project_id'])[0] != 'personal':
        raise Fault(409, 'personal_policy_required')
    return row


def digest_credential(value):
    return hashlib.sha256(value.encode()).hexdigest()


def configure_project(store, *, public_id, name, actor, profile, outline=None):
    """Trusted host operator opt-in with an expiring project-owner credential."""
    from .project_repositories import provision
    public_id = str(UUID(public_id))
    if not name.strip() or len(name) > 160 or not actor.strip() or len(actor) > 200 or profile not in PROFILES:
        raise ValueError('Provide a project name, owner identity and supported profile')
    credential = secrets.token_urlsafe(32)
    with store.transaction() as db:
        row = db.execute('SELECT * FROM local_project_policies WHERE public_id=?', (public_id,)).fetchone()
        if row:
            if row['mode'] != 'personal':
                raise Fault(409, 'personal_policy_required')
            project = row['project_id']
            epoch = row['epoch'] + int(row['owner'] != actor)
            db.execute('UPDATE local_project_policies SET owner=?,epoch=?,credential_hash=?,credential_expires=?,outline_settings=coalesce(?,outline_settings) WHERE project_id=?',
                       (actor, epoch, digest_credential(credential), expires('security.session'), encode(outline) if outline is not None else None, project))
        else:
            project = db.execute('SELECT coalesce(min(project_id),0)-1 FROM local_project_policies').fetchone()[0]
            db.execute('INSERT INTO local_project_policies VALUES (?,?,?,?,?,?,?,?,?)',
                       (project, public_id, name, 'personal', actor, 1, digest_credential(credential),
                        expires('security.session'), encode(outline)))
    repo = provision(store, project, public_id, name, personal=True)
    with store.transaction() as db:
        configure(db, project, profile)
    return {'project': public_id, 'credential': credential, 'repository': repo['repository_id']}


def repository(db, project):
    row = db.execute('''SELECT r.*,p.profile FROM project_repositories r
        JOIN project_execution_profiles p USING(project_id) WHERE r.project_id=?''', (project,)).fetchone()
    if not row or row['profile'] not in PROFILES:
        raise Fault(409, 'personal_repository_profile_required')
    return row


def base(repo):
    from .project_repositories import git
    path = Path(repo['path'])
    try:
        if (path.is_symlink() or git(path, 'config', '--local', 'autopm.workspace') != repo['workspace_id']
                or git(path, 'config', '--local', 'autopm.project') != str(repo['project_id'])):
            raise Fault(409, 'personal_repository_changed')
        return git(path, 'rev-parse', '--verify', 'refs/heads/main^{commit}')
    except (OSError, subprocess.SubprocessError) as error:
        raise Fault(409, 'personal_repository_changed') from error


def work_row(db, project, work_id):
    row = db.execute('SELECT * FROM local_work WHERE id=? AND project_id=?', (work_id, project)).fetchone()
    if not row:
        raise Fault(404, 'local_work_not_found')
    return row


def snapshot(repo, plan, public_id):
    if (plan.profile != repo['profile'] or plan.repository_id != repo['repository_id'] or plan.base_sha != base(repo)):
        raise Fault(409, 'personal_review_base_or_profile_changed')
    if (any(not check.strip() or len(check) > 1000 for check in plan.checks)
            or len(set(check.strip() for check in plan.checks)) != len(plan.checks)
            or re.search(r'[\x00-\x1f\x7f]|(?:^openrouter:|-cloud$|:cloud$)', plan.model, re.I)):
        raise Fault(400, 'personal_plan_checks_or_local_model_invalid')
    return {**plan.model_dump(), 'checks': [c.strip() for c in plan.checks], 'project': public_id,
            'image': PROFILES[plan.profile].image, 'effects': list(LOCAL_EFFECTS)}


def save_draft(db, policy, work_id, plan, expected_revision):
    project = policy['project_id']
    data = snapshot(repository(db, project), plan, policy['public_id'])
    fingerprint = digest(data)
    if work_id:
        row = work_row(db, project, work_id)
        if row['revision'] != expected_revision:
            raise Fault(409, 'local_review_changed')
        if row['input_hash'] != fingerprint:
            db.execute('UPDATE local_work SET revision=revision+1,input=?,input_hash=? WHERE id=?',
                       (encode(data), fingerprint, work_id))
    else:
        work_id = 'local-' + str(uuid4())
        db.execute('INSERT INTO local_work VALUES (?,?,?,?,?)', (work_id, project, 1, encode(data), fingerprint))
    return work_view(db, work_row(db, project, work_id))


def plan_config_current(db, work, plan):
    try:
        repo = repository(db, work['project_id'])
    except Fault:
        return False
    return (repo['repository_id'] == plan['repository_id'] and repo['profile'] == plan['profile']
            and PROFILES[repo['profile']].image == plan['image'])


def check_job(db, request):
    project = request['work_package']['project_id']
    mode, policy = resolve_policy(db, project)
    approval_id = request.get('local_approval')
    if mode != 'personal' or not approval_id:
        raise Fault(409, 'local_approval_required')
    work = work_row(db, project, request['work_package']['id'])
    approval = db.execute('SELECT * FROM local_approvals WHERE id=? AND work_id=?',
                          (approval_id, work['id'])).fetchone()
    if (not approval or approval['revision'] != work['revision'] or approval['input_hash'] != work['input_hash']
            or approval['policy_epoch'] != policy['epoch'] or approval['valid_until'] <= now()):
        raise Fault(409, 'local_approval_stale')
    plan = json.loads(approval['input'])
    if not plan_config_current(db, work, plan):
        raise Fault(409, 'local_approval_stale')
    kind = request['job_type']
    commit = None
    if kind == QA:
        commit = developed_commit(db, approval)
    elif kind != DEVELOP:
        raise Fault(409, 'local_job_type_denied')
    expected = job_request(project, work['id'], approval_id, plan, kind, commit)
    if set(request) - set(expected) - {'execution_profile'} or any(request.get(key) != value for key, value in expected.items()):
        raise Fault(409, 'local_approval_input_mismatch')
    binding = request.get('execution_profile')
    if binding and binding != {'name': plan['profile'], 'image': plan['image']}:
        raise Fault(409, 'local_approval_stale')
    return approval['policy_epoch']


def job_request(project, work, approval, plan, kind, commit=None):
    return {
        'idempotency_key': 'local:' + approval + ':' + kind, 'local_approval': approval,
        'job_type': kind, 'model': plan['model'], 'execution_mode': 'qa' if kind == QA else 'automated_development',
        'sandbox_profile': 'local_only',
        'work_package': {'project_id': str(project), 'id': work, 'title': plan['title'], 'description': plan['scope'],
                         'acceptance_criteria': [{'id': f'AC-{i}', 'text': text} for i, text in enumerate(plan['checks'], 1)]},
        'repository': {'repository_id': plan['repository_id'], 'base_branch': 'main', 'base_sha': plan['base_sha']},
        'inputs': {'commit_sha': commit, 'test_context': 'local_approved_plan'} if commit else {},
        'policy': {'allowed_providers': ['ollama'], 'cloud_authorized': False, 'max_attempts': 1,
                   'max_duration_seconds': 3600, 'max_cost_usd': 0},
    }


def approve(store, db, policy, work_id, revision, input_hash):
    work = work_row(db, policy['project_id'], work_id)
    plan = json.loads(work['input'])
    if (work['revision'] != revision or not hmac.compare_digest(work['input_hash'], input_hash)
            or not plan_config_current(db, work, plan)
            or base(repository(db, work['project_id'])) != plan['base_sha']):
        raise Fault(409, 'local_review_changed')
    existing = db.execute('''SELECT * FROM local_approvals WHERE work_id=? AND revision=?
        AND input_hash=? AND policy_epoch=? AND valid_until>? ORDER BY approved_at DESC LIMIT 1''',
                          (work_id, revision, input_hash, policy['epoch'], now())).fetchone()
    if not existing:
        approval = str(uuid4())
        # Authority renewal may reuse a confirmed artifact of the same input.
        # An interrupted or uncertain attempt is never accepted as a result.
        prior = db.execute('''SELECT * FROM local_approvals WHERE work_id=? AND revision=? AND input_hash=?
                            ORDER BY approved_at DESC LIMIT 1''', (work_id, revision, input_hash)).fetchone()
        retained_job = None
        if prior:
            try:
                developed_commit(db, prior)
                retained_job = prior['develop_job']
            except Fault:
                pass
        db.execute('''INSERT INTO local_approvals(id,work_id,revision,input,input_hash,actor,policy_epoch,approved_at,valid_until)
                      VALUES (?,?,?,?,?,?,?,?,?)''',
                   (approval, work_id, revision, work['input'], input_hash, policy['owner'], policy['epoch'],
                    now(), expires('security.binding')))
        if retained_job is None:
            retained_job = store.submit_in_transaction(
                db, job_request(work['project_id'], work_id, approval, plan, DEVELOP),
            )['job_id']
        db.execute('UPDATE local_approvals SET develop_job=? WHERE id=?', (retained_job, approval))
    return work_view(db, work)


def developed_commit(db, approval):
    row = db.execute('SELECT state,result FROM jobs WHERE job_id=?', (approval['develop_job'],)).fetchone()
    result = json.loads(row['result'] or '{}') if row and row['state'] == 'finished' else {}
    if result.get('outcome') not in ('success', 'empty_diff') or not result.get('baseline', {}).get('container_cleanup_confirmed'):
        raise Fault(409, 'local_development_receipt_required')
    return result['commit_sha']


def queue_qa(store, db, policy, work_id, approval_id):
    work = work_row(db, policy['project_id'], work_id)
    record = db.execute('SELECT * FROM local_approvals WHERE id=? AND work_id=?', (approval_id, work_id)).fetchone()
    if not record:
        raise Fault(404, 'local_approval_not_found')
    request = job_request(work['project_id'], work_id, approval_id, json.loads(record['input']), QA, developed_commit(db, record))
    check_job(db, request)
    validate_base(db, request)
    if not record['qa_job']:
        job = store.submit_in_transaction(db, request)
        db.execute('UPDATE local_approvals SET qa_job=? WHERE id=?', (job['job_id'], approval_id))
    return work_view(db, work)


def work_view(db, work, *, current_base=None):
    from .store import Store
    from .personal_publication import view as publication_view
    plan = json.loads(work['input'])
    mode, policy = resolve_policy(db, work['project_id'])
    records = db.execute('SELECT * FROM local_approvals WHERE work_id=? ORDER BY approved_at DESC LIMIT 50',
                         (work['id'],)).fetchall()
    history = []
    for row in records:
        jobs = [Store.view(db.execute('SELECT * FROM jobs WHERE job_id=?', (job,)).fetchone())
                for job in (row['develop_job'], row['qa_job']) if job]
        publications = publication_view(db, row['develop_job'])
        history.append({'id': row['id'], 'revision': row['revision'], 'input_hash': row['input_hash'],
                        'input': json.loads(row['input']), 'approved_by': row['actor'], 'approved_at': row['approved_at'],
                        'valid_until': row['valid_until'], 'jobs': jobs, 'publications': publications})
    latest = records[0] if records else None
    approved = latest and latest['revision'] == work['revision'] and latest['input_hash'] == work['input_hash']
    active = (approved and mode == 'personal' and latest['policy_epoch'] == policy['epoch']
              and latest['valid_until'] > now() and plan_config_current(db, work, plan)
              and (current_base is None or plan['base_sha'] == current_base))
    return {'id': work['id'], 'revision': work['revision'], 'input_hash': work['input_hash'], 'input': plan,
            'status': 'locally_approved' if approved else 'draft', 'authority_current': bool(active), 'approvals': history}


def validate_base(db, request):
    repo = repository(db, request['work_package']['project_id'])
    if base(repo) != request['repository']['base_sha']:
        raise Fault(409, 'local_approval_base_changed')
