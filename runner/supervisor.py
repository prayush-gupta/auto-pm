"""Apply approved proposals through a private Git index and restricted verification."""
import json
from .job_leases import maintain_job_lease
import os
import subprocess
from .processes import run as run_process, check_output, ProcessCancelled
import tempfile
from pathlib import Path

from .author import draft, local_model
from .development_paths import approved_markdown, require_output
from .evidence import screen
from .execution_profiles import select
from .sandbox import preflight, run_baseline
from .live_desk import Capture


def git(repo, *args, env=None, data=None):
    output = check_output(
        ["git", "-c", "safe.directory=" + str(Path(repo).resolve()), "-c", "core.hooksPath=/dev/null",
         "-c", "core.fsmonitor=false", "-c", "commit.gpgSign=false", "-C", str(repo), *args],
        text=data is None, stderr=subprocess.STDOUT, env=env, input=data,
    )
    return (output.decode("ascii") if data is not None else output).strip()


def exact_commit(repo, sha):
    resolved=git(repo,"rev-parse","--verify",sha+"^{commit}")
    if resolved!=sha:
        raise ValueError("unrelated_commit")
    return resolved


def is_ancestor(repo, ancestor, sha):
    result=run_process(["git","-c","safe.directory="+str(Path(repo).resolve()),"-C",str(repo),"merge-base","--is-ancestor",ancestor,sha],
                          capture_output=True,text=True)
    return result.returncode==0


def stage_proposal(repo, base, files, markdown, profile, index, observation):
    env = {**os.environ, 'GIT_INDEX_FILE': str(index)}
    git(repo, 'read-tree', base, env=env)
    for name, text in files.items():
        require_output(name, markdown, profile)
        incoming = text.replace("\r\n", "\n").replace("\r", "\n")
        content = incoming.encode('utf-8')
        screen(content)
        if name in markdown and (len(content) > 65536 or not incoming.strip() or "\x00" in incoming):
            raise ValueError('checks_failed')
        prior = git(repo, 'ls-files', '--stage', '--', name, env=env)
        mode = '100644'
        if prior:
            metadata, _, filename = prior.partition('\t')
            if filename != name or metadata.split()[0] not in ('100644', '100755'):
                raise ValueError('worktree_escape')
            mode, old_oid, _ = metadata.split()
        oid = git(repo, 'hash-object', '-w', '--stdin', env=env, data=content)
        if prior and oid == old_oid:
            continue
        git(repo, 'update-index', '--add', '--cacheinfo', f'{mode},{oid},{name}', env=env)
        observation.emit('file.updated' if prior else 'file.created', {
            'summary': 'Staged ' + name + ' in the private index. Checks and a verified commit are pending.'})
    tree = git(repo, 'write-tree', env=env)
    return tree


def register_commit(store, job_id, repo, sha):
    from .store import Fault
    with store.transaction() as db:
        if store.job_row(db, job_id)['wp'].startswith('local-'):
            raise Fault(409, 'local_development_receipt_required')
    repo=Path(repo).resolve(strict=True)
    try:
        resolved=exact_commit(repo,sha)
    except (subprocess.CalledProcessError, ValueError):
        with store.transaction() as db:
            row=store.job_row(db,job_id)
        start=store.transition(job_id,"start",row["fence"])
        if start["state"]!="running":
            return start
        return store.transition(job_id,"finish",start["fencing_token"],{
            "outcome":"unrelated_commit","commit_sha":sha,"deliverable":"rejected_human_commit"})
    with store.transaction() as db:
        row=store.job_row(db,job_id)
        req=json.loads(row["request"])
        fence=row["fence"]
    if req["job_type"] not in ("develop","remediate"):
        raise ValueError("Register commits only for development jobs")
    base=req["repository"]["base_sha"]
    if base==resolved:
        raise ValueError("Registered SHA must differ from the approved base")
    if not is_ancestor(repo, base, resolved):
        start=store.transition(job_id,"start",fence)
        if start["state"]!="running":
            return start
        return store.transition(job_id,"finish",start["fencing_token"],{
            "outcome":"unrelated_commit","commit_sha":resolved,"deliverable":"rejected_human_commit"})
    start=store.transition(job_id,"start",fence)
    if start["state"]!="running":
        return start
    return store.transition(job_id,"finish",start["fencing_token"],{
        "outcome":"success","commit_sha":resolved,"deliverable":"registered_human_commit","branch":None})


@maintain_job_lease
def develop(store, job_id, repo, repository_id, model, paths, generate=local_model, push=False):
    repo=Path(repo).resolve(strict=True)
    with store.transaction() as db:
        row=store.job_row(db,job_id)
        req=json.loads(row["request"])
    if req["job_type"] not in ("develop","remediate") or req["repository"]["repository_id"]!=repository_id:
        raise ValueError("Job type or configured repository does not match")
    base=req["repository"]["base_sha"]
    try:
        exact_commit(repo, base)
    except (subprocess.CalledProcessError, ValueError):
        start=store.transition(job_id,"start",row["fence"])
        if start["state"]!="running":
            return start
        return store.transition(job_id,"finish",start["fencing_token"],{
            "outcome":"unrelated_commit","error":"approved base is not in the mapped repository"})
    preflight(store, req)
    profile, image = select(req)
    wp=req["work_package"]["id"]
    run=row["run_id"]
    branch=req.get("inputs",{}).get("job_branch") or f"pm/{wp}/{run}"
    from .design_reference_loader import loader
    if req.get('design_reference'):
        if os.getenv('AUTO_PM_OPENCODE') or os.getenv('AUTO_PM_IAM_OPENCODE') == '1':
            raise ValueError('The selected OpenCode route cannot deliver approved design images')
        from .author import local_model as design_generator
        proposal=draft(store,job_id,repo,repository_id,model,paths,design_generator,finalize=False,design_reference_loader=loader(store))
    else:
        proposal=draft(store,job_id,repo,repository_id,model,paths,generate,finalize=False)
    if proposal["state"]!="running":
        return proposal
    fence=proposal["fencing_token"]
    store.heartbeat(job_id,"supervisor",fence)
    digest=proposal["result"].get("proposal_sha256")
    if not digest:
        return store.transition(job_id,"finish",fence,proposal["result"])
    with store.transaction() as db:
        blob=db.execute("SELECT content FROM proposals WHERE hash=?",(digest,)).fetchone()
    files=json.loads(blob[0])["files"]
    markdown=approved_markdown(req)
    observation = Capture(store, job_id, phase='apply')
    observation.emit('tool.started', {'summary': 'Preparing the approved proposal in a private Git index.'})
    try:
        ref = 'refs/heads/' + branch
        if not branch.startswith('pm/'):
            raise ValueError('unrelated_commit')
        git(repo, 'check-ref-format', ref)
        with tempfile.TemporaryDirectory() as temp:
            tree = stage_proposal(repo, base, files, markdown, profile, Path(temp) / 'index', observation)
        observation.emit('test.started', {'summary': 'Checking the proposed tree in the restricted executor.'})
        evidence = run_baseline(store, repo, req["work_package"]["project_id"], wp, tree, profile, image)
        if evidence['exit_code'] or not evidence['container_cleanup_confirmed']:
            observation.emit('test.failed', {'summary': 'The restricted baseline did not pass.'})
            return store.transition(job_id, "finish", fence, {
                'outcome': 'timeout' if evidence['timed_out'] else 'checks_failed',
                'stage': 'baseline', 'branch': branch, 'baseline': evidence,
            })
        observation.emit('test.completed', {'summary': 'The proposed tree passed the restricted baseline.'})
        diff = git(repo, 'diff', '--no-ext-diff', '--no-textconv', '--stat', base, tree, '--')
        if tree == git(repo, 'rev-parse', base + '^{tree}'):
            observation.emit('tool.completed', {'summary': 'The verified proposal made no repository changes.'})
            return store.transition(job_id, "finish", fence, {
                'outcome': 'empty_diff', 'commit_sha': base, 'branch': branch, 'diff': diff,
                'baseline': evidence, 'deliverable': 'empty_diff',
            })
        sha = git(repo, '-c', 'user.name=Auto-PM supervisor', '-c', 'user.email=auto-pm@localhost',
                  'commit-tree', tree, '-p', base, '-m', f'Apply approved story {wp} ({run})')
        if git(repo, 'rev-parse', sha + '^{tree}') != tree:
            raise ValueError('unrelated_commit')

        def retain_branch():
            if 'branch ' + ref in git(repo, 'worktree', 'list', '--porcelain').splitlines():
                raise ValueError('worktree_escape')
            # Create only. An existing branch is another owned effect that
            # must be reconciled before a new proposal can replace it.
            existing = run_process(
                ['git', '-c', 'safe.directory=' + str(repo), '-C', str(repo),
                 'rev-parse', '--verify', '--quiet', ref], capture_output=True, text=True)
            if existing.returncode != 0 or existing.stdout.strip() != sha:
                git(repo, 'update-ref', ref, sha, '0' * len(sha))
            return {'commit_sha': sha, 'ref': ref}

        if push:
            if os.getenv('AUTO_PM_ALLOW_PUSH') != '1':
                raise ValueError('Push is disabled until AUTO_PM_ALLOW_PUSH is set')

            def publish():
                remote = git(repo, 'ls-remote', '--heads', 'origin', ref)
                if remote and remote.split()[0] != sha:
                    raise ValueError('Remote job branch conflicts with the immutable result')
                retain_branch()
                if not remote:
                    git(repo, 'push', '--force-with-lease=' + ref + ':', 'origin', sha + ':' + ref)
                return {'commit_sha': sha, 'ref': ref}

            store.effect(job_id, fence, 'push:' + job_id + ':' + sha, 'git_push', publish)
        else:
            store.effect(job_id, fence, 'branch:' + job_id + ':' + sha, 'git_branch', retain_branch)
        observation.emit('tool.completed', {'summary': 'The Runner confirmed a commit on the isolated job branch.'})
        return store.transition(job_id, "finish", fence, {
            **(proposal["result"] or {}), 'outcome': 'success', 'commit_sha': sha, 'branch': branch,
            'diff': diff, 'baseline': evidence, 'deliverable': 'applied_branch_commit',
        })
    except ProcessCancelled:
        raise
    except ValueError as error:
        code=str(error)
        observation.emit('test.failed' if code=='checks_failed' else 'tool.failed',{'summary':'The proposal could not pass the required checks or be applied safely. Review the failed attempt before retrying.'})
        if code in ("checks_failed", "empty_diff", "unrelated_commit", "worktree_escape"):
            return store.transition(job_id,"finish",fence,{"outcome":code,"stage":"apply","branch":branch})
        return store.transition(job_id,"finish",fence,{"outcome":"failed_unknown","stage":"apply","error":code[:300]})
    except Exception as error:
        observation.emit('tool.failed',{'summary':'The apply operation did not finish with a verified result. Review saved progress before retrying.'})
        return store.transition(job_id,"finish",fence,{
            "outcome":"failed_unknown","stage":"apply","error":str(error)[:300]})
