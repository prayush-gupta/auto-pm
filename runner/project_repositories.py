"""Create and retain the default Foundation codebase beneath the projects root."""
from .timeout_policy import seconds as platform_timeout
import os
import tempfile
import re
import subprocess
from pathlib import Path
from .store import Fault


def git(path, *args):
    return subprocess.check_output(['git', '-c', 'safe.directory='+str(path), '-C', str(path), *args],
                                   text=True, stderr=subprocess.PIPE, timeout=platform_timeout('runner.project_repositories.io.1', 30)).strip()


def provision(store, project_id, workspace_id, name, root=None, *, personal=False):
    if (type(project_id) is not int or (project_id >= 0 if personal else project_id < 1)) or not re.fullmatch(r'[a-f0-9-]{36}', workspace_id or ''):
        raise Fault(400, 'invalid_project_repository_identity')
    if not isinstance(name, str) or not name.strip() or len(name) > 160:
        raise Fault(400, 'invalid_project_repository_name')
    root = root or os.getenv('AUTO_PM_PROJECTS_ROOT')
    if not root:
        raise Fault(409, 'projects_root_unconfigured')
    try:
        root = Path(root).resolve(strict=True)
        if not root.is_dir():
            raise OSError('Projects root is not a directory')
    except OSError as error:
        raise Fault(503, 'projects_root_unavailable') from error
    safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '-', name).strip(' .')
    if not safe_name or safe_name in ('.', '..'):
        raise Fault(400, 'invalid_project_repository_name')
    with store.transaction() as db:
        if personal:
            from .personal import resolve_policy
            mode, policy = resolve_policy(db, project_id)
            if mode != 'personal' or policy['public_id'] != workspace_id:
                raise Fault(409, 'personal_policy_required')
        prior = db.execute('SELECT * FROM project_repositories WHERE project_id=?', (project_id,)).fetchone()
        if prior:
            if prior['workspace_id'] != workspace_id:
                raise Fault(409, 'project_repository_owner_conflict')
            path = Path(prior['path'])
            if path.is_symlink() or not path.resolve().is_relative_to(root) or not (path / '.git').exists():
                raise Fault(409, 'project_repository_changed')
            return dict(prior)
        parent = root / f'{project_id} - {safe_name}'
        path = parent / 'codebase'
        if parent.is_symlink() or path.is_symlink() or not path.resolve().is_relative_to(root):
            raise Fault(409, 'project_repository_path_conflict')
        populated = path.exists() and any(path.iterdir())
        if populated:
            try:
                owned = (not (path / '.git').is_symlink()
                         and git(path, 'config', '--local', 'autopm.workspace') == workspace_id
                         and git(path, 'config', '--local', 'autopm.project') == str(project_id))
            except subprocess.SubprocessError:
                owned = False
            if not owned:
                raise Fault(409, 'project_repository_not_empty')
        path.mkdir(parents=True, exist_ok=True)
        if not populated:
            # Keep Git locks/config/index on Runner's durable native filesystem.
            # Windows worktree mounts do not necessarily support Git's chmod.
            # Publish only fully initialized metadata, so failed creation is replayable.
            base = store.path.parent / 'project-git'
            base.mkdir(exist_ok=True)
            metadata = base / (str(project_id) + '-' + workspace_id)
            if base.is_symlink() or metadata.is_symlink():
                raise Fault(409, 'project_repository_path_conflict')
            try:
                if not metadata.exists():
                    with tempfile.TemporaryDirectory(dir=base) as scratch:
                        work = Path(scratch) / 'worktree'
                        work.mkdir()
                        git(work, 'init', '--initial-branch=main')
                        git(work, 'config', '--local', 'autopm.workspace', workspace_id)
                        git(work, 'config', '--local', 'autopm.project', str(project_id))
                        git(work, '-c', 'user.name=Auto-PM', '-c', 'user.email=auto-pm@localhost',
                            'commit', '--allow-empty', '-m', 'Initialize project codebase')
                        git(work, 'config', '--local', 'core.worktree', str(path))
                        (work / '.git').rename(metadata)
                # A process may have stopped after publishing metadata but before
                # publishing the worktree pointer or database receipt.
                if (git(metadata, 'config', '--local', 'autopm.workspace') != workspace_id
                        or git(metadata, 'config', '--local', 'autopm.project') != str(project_id)
                        or git(metadata, 'config', '--local', 'core.worktree') != str(path)):
                    raise Fault(409, 'project_repository_owner_conflict')
                with (path / '.git').open('x') as pointer:
                    pointer.write('gitdir: ' + str(metadata) + '\n')
            except (OSError, subprocess.SubprocessError) as error:
                raise Fault(503, 'project_repository_initialization_failed') from error
        sha = git(path, 'rev-parse', '--verify', 'HEAD')
        if git(path, 'rev-list', '--count', 'HEAD') != '1' or git(path, 'ls-tree', '-r', 'HEAD'):
            raise Fault(409, 'project_repository_requires_review')
        repository_id = f'local-{workspace_id}' if personal else f'openproject-{project_id}'
        db.execute('INSERT INTO project_repositories VALUES(?,?,?,?,?)',
                   (project_id, repository_id, str(path), workspace_id, sha))
        return dict(project_id=project_id, repository_id=repository_id, path=str(path),
                    workspace_id=workspace_id, base_sha=sha)


def qualified_repository(db, repository_id):
    """Use the same installation map after Workspace has checked repository ownership."""
    row = db.execute('SELECT path FROM project_repositories WHERE repository_id=?', (repository_id,)).fetchone()
    if row:
        return Path(row['path'])
    return installation_repositories().get(repository_id)


def installation_repositories():
    import json
    raw = os.getenv('AUTO_PM_REPOS') or '{}'
    values = json.loads(raw) if raw.lstrip().startswith('{') else json.loads(Path(raw).read_text(encoding='utf-8-sig'))
    return {key: Path(value) for key, value in values.items()}


def owned_repository(db, request, *, workspace_verified=False):
    """Resolve managed job repositories against the submitting runtime project."""
    repo = request.get('repository')
    if not repo:
        return None
    # Qualified QA submission and worker admission independently recheck the
    # registered repository against the current Workspace-owned work receipt.
    qualified_qa = (request.get('job_type') in ('qa_stage_one','qa_stage_two') and
                    request['work_package']['id'].startswith('im-') and request.get('correlation', {}).get('integration_work'))
    if qualified_qa:
        return qualified_repository(db, repo['repository_id'])
    row = db.execute('SELECT project_id,path FROM project_repositories WHERE repository_id=?',
                     (repo['repository_id'],)).fetchone()
    if row is None:
        return None
    if workspace_verified and request.get('verified_repository') == repo['repository_id'] and request.get('correlation', {}).get('feature_id'):
        return Path(row['path'])
    if str(row['project_id']) != str(request['work_package']['project_id']):
        raise Fault(409, 'project_repository_owner_conflict')
    return Path(row['path'])


def registered(db_path):
    import sqlite3
    from contextlib import closing
    path = Path(db_path)
    if not path.exists():
        return {}
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='project_repositories'").fetchone():
            return {}
        return {key: Path(value) for key, value in db.execute('SELECT repository_id,path FROM project_repositories')}
