"""Versioned, installation-owned commands selected by a runtime project record."""
from dataclasses import dataclass
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path


@dataclass(frozen=True)
class ExecutionProfile:
    name: str
    image: str
    extensions: tuple[str, ...]
    entrypoint: str
    options: tuple[str, ...]
    harness: str
    language: str
    test_contract: str

    def test_path(self, name):
        return name.startswith('test_') and name.endswith(self.extensions)


PYTHON = ExecutionProfile(
    'python-v1', 'python@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b',
    ('.py',), 'python', ('-I', '-B'), 'qa_harness.py', 'Python',
    'Use unittest in test_*.py. Case IDs look like test_title.Title.test_normalize.',
)
NODE = ExecutionProfile(
    'node-typescript-v1', 'node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb',
    ('.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'), 'node', ('--experimental-transform-types',),
    'qa_node.mjs', 'Node.js JavaScript or TypeScript',
    'Use node:test in test_*.mjs or test_*.mts (also JS, CJS, TS and CTS). '
    'Use unique identifier test names and filenames. Case IDs look like test_title.case.normalizes_title. '
    'Import the implementation from /qa/src/src/. Use only Node built-ins and repository modules.',
)
PROFILES = {profile.name: profile for profile in (PYTHON, NODE)}
IMAGE = re.compile(r'[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}')


class ProfileUnavailable(ValueError):
    pass


def configure(db, project, name):
    if name not in PROFILES:
        raise ProfileUnavailable('Choose python-v1 or node-typescript-v1.')
    if not db.execute('SELECT 1 FROM project_repositories WHERE project_id=?', (project,)).fetchone():
        raise ProfileUnavailable('Register the project repository before selecting an execution profile.')
    if int(project) < 0:
        prior = db.execute('SELECT profile FROM project_execution_profiles WHERE project_id=?', (project,)).fetchone()
        if prior and prior['profile'] != name:
            db.execute('UPDATE local_project_policies SET epoch=epoch+1 WHERE project_id=?', (project,))
    db.execute('INSERT INTO project_execution_profiles VALUES (?,?) '
               'ON CONFLICT(project_id) DO UPDATE SET profile=excluded.profile', (project, name))


def freeze(db, request, *, scope=None):
    if request['job_type'] not in ('develop', 'remediate', 'qa_stage_one', 'qa_stage_two'):
        return
    project = request['work_package']['project_id']
    qualified = (request['work_package']['id'].startswith('im-') or
                 bool(request.get('verified_repository')) and request['verified_repository'] == request['repository']['repository_id'])
    row = db.execute(
        'SELECT p.profile, r.repository_id FROM project_execution_profiles p '
        'JOIN project_repositories r USING(project_id) WHERE ' + ('r.repository_id=?' if qualified else 'p.project_id=?'),
        (request['repository']['repository_id'] if qualified else project,),
    ).fetchone()
    if scope is not None:
        path = Path(os.getenv('AUTO_PM_DB', '.state/runner.db')).resolve()
        if path.is_file():
            with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)) as shared:
                if shared.execute("SELECT 1 FROM sqlite_master WHERE name='project_execution_profiles'").fetchone():
                    owner = shared.execute(
                        'SELECT r.workspace_id, r.repository_id, p.profile FROM project_repositories r '
                        'LEFT JOIN project_execution_profiles p USING(project_id) WHERE r.project_id=?',
                        (project,),
                    ).fetchone()
                    if owner:
                        if owner[:2] != (scope['projectId'], request['repository']['repository_id']):
                            from .store import Fault
                            raise Fault(409, 'project_repository_owner_conflict')
                        row = (owner[2], owner[1]) if owner[2] is not None else None
    # Legacy projects retain the operator-installed Python image. When absent,
    # the pending job can pick it up after setup without another submission.
    if row:
        if request.get('repository', {}).get('repository_id') != row[1]:
            from .store import Fault
            raise Fault(409, 'project_repository_profile_binding_mismatch')
        profile = PROFILES.get(row[0])
        request['execution_profile'] = {'name': row[0], 'image': profile.image if profile else None}
    else:
        request['execution_profile'] = {'name': PYTHON.name, 'legacy': True,
                                        'image': os.getenv('AUTO_PM_TEST_IMAGE') or None}


def select(request, image=None):
    binding = request.get('execution_profile', {'name': PYTHON.name, 'legacy': True})
    profile = PROFILES.get(binding.get('name'))
    if profile is None or (binding.get('legacy') and profile is not PYTHON):
        raise ProfileUnavailable('Select a supported project execution profile and submit a new job.')
    pinned = binding.get('image')
    if binding.get('legacy'):
        if pinned and image is not None and image != pinned:
            raise ProfileUnavailable('Use the Python image saved on this job or submit a new job.')
        return profile, pinned or (os.getenv('AUTO_PM_TEST_IMAGE') if image is None else image)
    if (pinned is not None and pinned != profile.image) or (image is not None and image != profile.image):
        raise ProfileUnavailable('Use the digest configured by the selected project execution profile.')
    return profile, profile.image


def source_path(name, profile, *, output=False):
    if not isinstance(name, str) or not (name.endswith(profile.extensions) or profile is NODE and name.endswith(('.html', '.css'))):
        return False
    if output and not name.startswith('src/'):
        return False
    if profile is NODE and not name.startswith('src/'):
        return False
    return len(name) <= 200 and name.count('/') < 8 and bool(
        re.fullmatch(r'(?:[A-Za-z0-9_][A-Za-z0-9_-]*/)*[A-Za-z0-9_][A-Za-z0-9_.-]*', name)
    )
