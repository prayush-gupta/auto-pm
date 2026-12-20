"""Independent Project work. Only the authenticated Workspace queue issues jobs."""
import hashlib
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, build_opener
from uuid import UUID

from .development_paths import safe_markdown
from .execution_profiles import select
from .foundation import policy, validate_candidate
from .iam import NoRedirect
from .supervisor import exact_commit, git, stage_proposal


def workspace(payload):
    origin = os.environ['AUTO_PM_WORKSPACE_URL'].rstrip('/')
    token = os.environ['AUTO_PM_TOKEN']
    url = urlsplit(origin)
    if not token or url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError('Missing Project authority service')
    req = Request(origin + '/api/internal/project-foundation', data=json.dumps(payload).encode(),
                  headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    with build_opener(NoRedirect).open(req, timeout=60) as response:
        return json.loads(response.read(2000000))


def binding(store, repository_id, source):
    """Pin the same runtime repository, profile and QA policy at both boundaries."""
    path = Path(source).resolve(strict=True)
    with store.transaction(read_only=True) as db:
        row = db.execute(
            'SELECT r.project_id,r.workspace_id,r.path,p.profile FROM project_repositories r '
            'LEFT JOIN project_execution_profiles p USING(project_id) WHERE r.repository_id=?',
            (repository_id,)).fetchone()
    if row and (row[0] < 1 or Path(row[2]).resolve(strict=True) != path):
        raise ValueError('Repository registration mismatch')
    allowed = policy(repository_id)
    profile, _ = select({'execution_profile': {'name': row[3]}} if row and row[3] else allowed)
    metadata = Path(git(path, 'rev-parse', '--absolute-git-dir')).resolve(strict=True)
    descriptor = [repository_id, str(path), str(metadata), metadata.stat().st_ino,
                  list(row) if row else None, profile.name, allowed]
    return hashlib.sha256(json.dumps(descriptor, sort_keys=True).encode()).hexdigest(), profile, allowed


def execute(store, job, repositories, call):
    identity = {key: job[key] for key in ('projectId', 'workId', 'jobId', 'attempt', 'token', 'phase')}
    repo_id = job['repositoryId']
    source = Path(repositories()[repo_id]).resolve(strict=True)
    fingerprint, profile, allowed = binding(store, repo_id, source)
    if job['runnerBinding'] != fingerprint:
        raise ValueError('Repository binding changed')
    base = exact_commit(source, job['base'])
    target = 'refs/heads/' + job['branch']
    git(source, 'check-ref-format', target)
    ref = 'refs/heads/autopm/foundation/' + str(UUID(job['projectId'])) + '/' + str(UUID(job['jobId']))

    def admit():
        if (binding(store, repo_id, repositories()[repo_id])[0] != fingerprint or
                git(source, 'rev-parse', '--verify', target) != base or
                call(dict(identity, action='admit')).get('active') is not True):
            raise ValueError('Project authority changed')

    admit()
    suite = job['suite']
    if job['phase'] == 'implementation':
        markdown = {p for p in suite['files'].values() if safe_markdown(p)}

        class Observation:
            def emit(self, event, data):
                # No raw patch contents or local paths go into activity logs.
                pass

        with tempfile.TemporaryDirectory() as tmp:
            tree = stage_proposal(source, base, job['files'], markdown, profile,
                                  Path(tmp) / 'index', Observation())
        if tree == git(source, 'rev-parse', base + '^{tree}'):
            raise ValueError('Empty Project proposal')
        # A retry reconstructs exactly the same candidate. Never overwrite an
        # existing ref or change the operator checkout or integration branch.
        date = git(source, 'show', '-s', '--format=%cI', base)
        env = dict(os.environ, GIT_AUTHOR_NAME='Auto-PM', GIT_AUTHOR_EMAIL='runner@localhost',
                   GIT_COMMITTER_NAME='Auto-PM', GIT_COMMITTER_EMAIL='runner@localhost',
                   GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
        head = git(source, 'commit-tree', tree, '-p', base, '-m', 'Project Foundation ' + job['jobId'], env=env)
        admit()
        prior = git(source, 'for-each-ref', '--format=%(objectname)', ref)
        if not prior:
            git(source, 'update-ref', ref, head, '0' * len(head))
    else:
        head = exact_commit(source, job['head'])
    if job.get('validation') and head != base:
        raise ValueError('Revalidation base changed')
    if not job.get('validation') and git(source, 'rev-parse', '--verify', ref) != head:
        raise ValueError('Candidate identity changed')
    admit()
    manifest = dict(suite, projectId=job['projectId'], manifestVersion=job['revision'])
    result = validate_candidate(source, manifest, head, allowed)
    if not result['passed'] or not result['checks'] or result['commit'] != head:
        raise ValueError('Required Project verification failed')
    admit()
    checks = [{'id': row['id'], 'passed': row['passed']} for row in result['checks']]
    return dict(identity, action='finish', head=head, checks=checks)


def poll(store, repositories, call=workspace):
    job = call({'action': 'claim'}).get('job')
    if not job:
        return None
    try:
        receipt = execute(store, job, repositories, call)
    except Exception:
        receipt = {key: job[key] for key in ('projectId', 'workId', 'jobId', 'attempt', 'token', 'phase')}
        receipt['action'] = 'fail'
    # Do not turn a lost successful response into a contradictory failure.
    result = call(receipt)
    if not result.get('recorded'):
        raise ValueError('Project receipt requires reconciliation')
    return {'job_id': job['jobId'], 'state': receipt['action']}

