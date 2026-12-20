"""Restricted Docker QA for a registered repository and digest-pinned image."""
from .timeout_policy import seconds as platform_timeout
import hashlib
import json
import math
import re
import subprocess
import stat
import tempfile
import time
from .processes import check_owner, check_output, run, ProcessCancelled
from .job_leases import current_ownership
import logging
from pathlib import Path, PurePosixPath
from uuid import uuid4

from .evidence import bundle_profile, current, materialize, screen
from .execution_profiles import IMAGE, PROFILES, ProfileUnavailable, select
from .models import SHA
from .store import now
from .qa_coverage import read_mapping, case_receipt


class MissingImage(ValueError):
    pass


class EmptyDiscovery(ValueError):
    pass


class ExecutionError(ValueError):
    def __init__(self, message, log=b""):
        super().__init__(message)
        self.log = log


def remove_container(name, timeout=None):
    try:
        removed = subprocess.run(["docker", "rm", "-f", "-v", name],
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
            timeout=timeout if timeout is not None else platform_timeout('runner.sandbox.io.1', 10))
        return removed.returncode == 0 or b"no such container" in removed.stderr.lower()
    except (OSError, subprocess.TimeoutExpired):
        return False


def snapshot(repo, sha, dest):
    if not SHA.fullmatch(sha):
        raise ValueError("Full commit required")
    repo=Path(repo).resolve(strict=True)
    git = ["git", "-c", "safe.directory=" + str(repo), "-C", str(repo)]
    resolved = check_output([*git, "rev-parse", "--verify", sha + "^{commit}"], text=True).strip()
    if resolved != sha:
        raise ValueError("Expected exact commit object")
    snapshot_tree(repo, sha, dest)


def snapshot_tree(repo, tree, dest):
    """Read raw Git blobs, without checkout filters or archive attributes."""
    if not SHA.fullmatch(tree):
        raise ValueError("Full Git object required")
    git = ["git", "-c", "safe.directory=" + str(Path(repo).resolve()), "-C", str(repo)]
    entries = check_output([*git, "ls-tree", "-rlz", tree]).rstrip(b"\0").split(b"\0")
    dest.mkdir(exist_ok=False)
    if entries == [b""]:
        return
    files = []
    total = 0
    folded = set()
    for entry in entries:
        metadata, name = entry.split(b"\t", 1)
        mode, kind, oid, size = metadata.split()
        name = name.decode("utf-8")
        key = name.casefold()
        if (kind != b"blob" or mode not in (b"100644", b"100755")
                or "\\" in name or ":" in name or key in folded
                or any(part.casefold() in ('', '.', '..', '.git') or part.endswith((' ', '.'))
                       for part in name.split('/'))):
            raise ValueError("Unsupported or ambiguous repository path")
        folded.add(key)
        total += int(size)
        if total > 64 * 1024 * 1024 or len(files) >= 10000:
            raise ValueError("Repository snapshot exceeds the 64 MiB or 10,000 file limit")
        files.append((oid, int(size), mode, dest.joinpath(*PurePosixPath(name).parts)))
    with tempfile.TemporaryFile() as blobs:
        run([*git, "cat-file", "--batch"], input=b"".join(oid + b"\n" for oid, _, _, _ in files),
            stdout=blobs, check=True)
        blobs.seek(0)
        for oid, size, mode, path in files:
            check_owner()
            if blobs.readline() != oid + b" blob " + str(size).encode() + b"\n":
                raise ValueError("Git snapshot blob mismatch")
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as output:
                output.write(blobs.read(size))
            path.chmod(0o755 if mode == b"100755" else 0o644)
            if blobs.read(1) != b"\n":
                raise ValueError("Git snapshot truncated")


def require_test_image(image):
    if not image or not IMAGE.fullmatch(image):
        raise MissingImage("Use an installed executor image pinned by digest")
    try:
        result = subprocess.run(
            ["docker", "image", "inspect", image],
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=False, timeout=platform_timeout('runner.sandbox.io.2', 15),
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ExecutionError("Docker image inventory unavailable") from error
    if result.returncode:
        message = result.stderr.lower()
        if b"no such image" in message or b"no such object" in message:
            raise MissingImage("The digest-pinned QA image is not installed")
        raise ExecutionError("Docker could not inspect the digest-pinned QA image")


def preflight(store, request):
    profile, image = select(request)
    try:
        require_test_image(image)
    except (MissingImage, ExecutionError) as error:
        hint = f'Install {image or profile.image} on the worker and verify Docker access.'
        if not image:
            hint += ' For an existing Python binding, set AUTO_PM_TEST_IMAGE on the worker.'
        # Preserve the typed preflight reason used by existing consumers.
        error.detail = hint
        raise
    if request['job_type'] == 'qa_stage_two':
        wp, inputs = request['work_package'], request['inputs']
        with store.transaction() as db:
            bundle = current(db, wp['project_id'], wp['id'], inputs['commit_sha'], inputs['test_bundle_hash'])
            check_bundle_profile(db, bundle, profile, image)
            prior = db.execute('SELECT image FROM test_runs WHERE evidence_id=? AND artifact_id=?',
                               (inputs['test_output_id'], bundle['artifact_id'])).fetchone()
            if prior is None or prior['image'] != image:
                raise ProfileUnavailable('Stage 2 needs a Stage 1 receipt for this bundle and image. Run Stage 1 again.')


def remove_volume(name, timeout=None):
    try:
        removed = subprocess.run(['docker', 'volume', 'rm', name], capture_output=True,
                                 timeout=timeout if timeout is not None else platform_timeout('runner.sandbox.io.1', 10))
        return removed.returncode == 0 or b'no such volume' in removed.stderr.lower()
    except (OSError, subprocess.TimeoutExpired):
        return False


def stage_container(command, base, name, image):
    # Docker cp streams through the daemon, so it can use private WSL scratch.
    # The staging container never starts. The test container mounts its input
    # volume read-only and has no access to the worker or the Docker socket.
    staging = name + '-input'
    mount = f'type=volume,src={name},dst=/qa,volume-nocopy'
    commands = [
        ['docker', 'volume', 'create', '--label', 'auto-pm.purpose=qa-sandbox', name],
        ['docker', 'create', '--pull=never', '--name', staging, '--network=none',
         '--mount', mount, image],
        ['docker', 'cp', str(base) + '/.', staging + ':/qa'],
    ]
    if command:
        commands.append(command)
    try:
        for args in commands:
            check_owner()
            subprocess.run(args, capture_output=True, check=True,
                           timeout=platform_timeout('runner.sandbox.io.2', 15))
    except (OSError, subprocess.SubprocessError) as error:
        raise ExecutionError("Could not prepare the QA container; verify host Docker access and image setup",
                             getattr(error, 'stderr', None) or b"") from error


def cleanup_sandbox(name, *, timeout=None):
    results = (remove_container(name, timeout), remove_container(name + '-input', timeout), remove_volume(name, timeout))
    return all(results)


def reconcile_sandboxes(store):
    """Retry exact sandbox cleanup after the job's recorded generation loses authority."""
    with store.transaction() as db:
        reservations = db.execute("""
            SELECT reserved.job_id,
                   json_extract(reserved.data, '$.container_name') AS name,
                   json_extract(reserved.data, '$.fence') AS fence
            FROM events AS reserved JOIN jobs ON jobs.job_id = reserved.job_id
            WHERE reserved.event_type = 'sandbox_reserved'
              AND json_type(reserved.data, '$.fence') = 'integer'
              AND jobs.fence > json_extract(reserved.data, '$.fence')
              AND NOT EXISTS (
                  SELECT 1 FROM events AS cleaned
                  WHERE cleaned.job_id = reserved.job_id AND cleaned.sequence > reserved.sequence
                    AND cleaned.event_type = 'sandbox_cleanup'
                    AND json_extract(cleaned.data, '$.container_name') = json_extract(reserved.data, '$.container_name')
                    AND json_extract(cleaned.data, '$.fence') = json_extract(reserved.data, '$.fence')
                    AND json_type(cleaned.data, '$.confirmed') = 'true'
              )
            ORDER BY reserved.at, reserved.job_id, reserved.sequence
            LIMIT 20
        """).fetchall()
    for reservation in reservations:
        job, name, fence = reservation
        if not re.fullmatch(r'autopm-test-[a-f0-9]{32}', name or ''):
            continue
        # An offline daemon must not block the worker or its heartbeat.
        if not cleanup_sandbox(name, timeout=5):
            continue
        with store.transaction() as db:
            store.event(db, job, 'sandbox_cleanup',
                        {'container_name': name, 'confirmed': True, 'fence': fence, 'reconciled': True})


def completed_log(name):
    try:
        # Read the retained log before removal. Attach can lose the tail of a
        # short test run, including the named-case receipt.
        return subprocess.check_output(['docker', 'logs', name], stderr=subprocess.STDOUT,
                                       timeout=platform_timeout('runner.sandbox.io.4', 5))
    except (OSError, subprocess.SubprocessError) as error:
        raise ExecutionError("Could not retrieve the completed QA container log") from error


def assert_owner(store, db, scope):
    if scope is None:
        return
    owner = store.job_row(db, scope['job'])
    if owner['state'] != 'running' or owner['fence'] != scope['fence']:
        raise ProcessCancelled('Sandbox job ownership changed')
    store.assert_job_lease(owner)
    if owner['wp'].startswith('local-'):
        from .store import Fault
        try:
            store.check_authority(db, json.loads(owner['request']))
        except Fault as error:
            raise ProcessCancelled('Local plan authority changed') from error


def execute_sandbox(store, base, profile, image, project, wp, identity, directory, mode, resources=None):
    resources = resources or {'memory': '256m', 'pids': '64', 'tmp': '32m'}
    if resources not in ({'memory': '256m', 'pids': '64', 'tmp': '32m'}, {'memory': '1g', 'pids': '256', 'tmp': '256m'}):
        raise ValueError('Unknown installation QA resource profile')
    harness = base / 'runner' / profile.harness
    harness.parent.mkdir()
    harness.write_bytes(Path(__file__).with_name(profile.harness).read_bytes())
    base.chmod(0o755)
    for path in base.rglob('*'):
        path.chmod(0o755 if path.is_dir() or path.stat().st_mode & stat.S_IXUSR else 0o644)
    name="autopm-test-"+uuid4().hex
    cmd=["docker","create","--pull=never","--name",name,"--network=none",
         "--log-driver=local","--log-opt=max-size=1m","--log-opt=max-file=2",
         "--label","auto-pm.purpose=qa-sandbox","--label","auto-pm.run="+name,
         "--label","auto-pm.project="+str(project),"--label","auto-pm.work-package="+str(wp),
         "--read-only","--cap-drop=ALL","--security-opt=no-new-privileges","--user","65534:65534",
         "--cpus=1","--memory="+resources['memory'],"--pids-limit="+resources['pids'],"--tmpfs","/tmp:rw,noexec,nosuid,size="+resources['tmp'],
         "--mount",f"type=volume,src={name},dst=/qa,readonly,volume-nocopy",
         "--workdir","/qa/src",
         "--env","AUTO_PM_REVIEWED_COMMIT="+identity,"--entrypoint",profile.entrypoint,image,
         *profile.options, "/qa/runner/" + profile.harness, directory, "/qa/src", mode]
    scope = current_ownership()
    if scope is not None:
        if scope['store'] is not store:
            raise ProcessCancelled('Sandbox ownership context does not match its store')
        with store.transaction() as db:
            assert_owner(store, db, scope)
            store.event(db,scope['job'],'sandbox_reserved',{'container_name':name,'image':image,'fence':scope['fence']})
    import threading
    retained = None
    timed_out = False
    cleanup_attempted = False
    cleanup_confirmed = True
    try:
        stage_container(cmd, base, name, image)
        check_owner()
        attach = ['docker', 'start', '--attach', name]
        with subprocess.Popen(attach,stdout=subprocess.PIPE,stderr=subprocess.STDOUT) as proc:
            log=bytearray()
            def read():
                while chunk:=proc.stdout.read(8192):
                    log.extend(chunk[:max(0,1048576-len(log))])
            reader=threading.Thread(target=read,daemon=True)
            reader.start()
            try:
                configured=platform_timeout('runner.sandbox.io.3')
                if mode=='visual':
                    configured=min(configured or 60,60)
                deadline=math.inf if configured is None else time.monotonic()+configured
                while True:
                    check_owner()
                    remaining=deadline-time.monotonic()
                    if remaining<=0:
                        raise subprocess.TimeoutExpired(cmd, configured)
                    try:
                        code=proc.wait(timeout=min(0.2,remaining))
                        break
                    except subprocess.TimeoutExpired:
                        if time.monotonic()>=deadline:
                            raise
                check_owner()
                retained = completed_log(name)
            except subprocess.TimeoutExpired:
                timed_out = True
                # Exact name generated above, never a shared tag or discovered resource.
                cleanup_confirmed = cleanup_sandbox(name)
                cleanup_attempted = True
                proc.kill()
                proc.wait(timeout=platform_timeout('runner.sandbox.io.5', 5))
                code = 124
            except BaseException:
                # Cancellation/shutdown must remove the exact sandbox, not
                # merely kill its attached Docker client and leave tests running.
                cleanup_confirmed = cleanup_sandbox(name)
                cleanup_attempted = True
                proc.kill()
                proc.wait(timeout=platform_timeout('runner.sandbox.io.5', 5))
                raise
            finally:
                if not cleanup_attempted:
                    cleanup_confirmed = cleanup_sandbox(name)
                    cleanup_attempted = True
                reader.join(timeout=platform_timeout('runner.sandbox.io.4', 5))
    except OSError as error:
        raise ExecutionError(str(error)[:200]) from error
    finally:
        if not cleanup_attempted:
            cleanup_confirmed = cleanup_sandbox(name)
        if scope is not None:
            try:
                with store.transaction() as db:
                    store.event(db,scope['job'],'sandbox_cleanup',{'container_name':name,'confirmed':cleanup_confirmed,'fence':scope['fence']})
            except Exception:
                logging.warning('QA sandbox cleanup receipt could not be saved')
    if not timed_out and not cleanup_confirmed:
        raise ExecutionError("QA container cleanup unconfirmed: "+name)
    content = retained or bytes(log)
    if timed_out:
        content += ("\nAUTO_PM_QA_TIMEOUT: wall limit exceeded; container cleanup confirmed="
                    + str(cleanup_confirmed) + "\n").encode()
    return code, content, timed_out, cleanup_confirmed, name


def run_baseline(store, repo, project, wp, tree, profile, image):
    require_test_image(image)
    with tempfile.TemporaryDirectory() as work:
        base = Path(work) / 'inputs'
        base.mkdir()
        snapshot_tree(repo, tree, base / 'src')
        code, log, timed_out, confirmed, _ = execute_sandbox(
            store, base, profile, image, project, wp, tree, '/qa/src/tests', 'baseline')
    screen(log)
    cases = case_receipt(log)
    receipt = {'tests_run': cases['testsRun'] if cases else 0,
               'status': 'infrastructure failure' if timed_out or not confirmed else
                         'failed' if code else 'not verifiable' if not cases or
                         any(v != 'passed' for v in cases['cases'].values()) else 'passed',
               'tree_sha': tree, 'profile': profile.name, 'image': image, 'exit_code': code,
               'timed_out': timed_out, 'container_cleanup_confirmed': confirmed,
               'log_hash': hashlib.sha256(log).hexdigest()}
    with store.transaction() as db:
        assert_owner(store, db, current_ownership())
        from .evidence import prepare
        prepare(db)
        db.execute("INSERT OR IGNORE INTO objects VALUES(?,?)", (receipt['log_hash'], log))
    return receipt


def check_bundle_profile(db, bundle, profile, image):
    name, pinned_image = bundle_profile(db, bundle)
    if name != profile.name or (pinned_image is not None and pinned_image != image):
        raise ProfileUnavailable('The QA bundle uses a different profile or image. Generate a new Stage 1 bundle for the selected profile.')


def run_tests(store, repo, project, wp, sha, bundle_hash, image):
    require_test_image(image)
    with tempfile.TemporaryDirectory() as work:
        base = Path(work) / 'inputs'
        base.mkdir()
        snapshot(repo, sha, base / 'src')
        tests = base / 'suite'
        with store.transaction() as db:
            bundle = current(db, project, wp, sha, bundle_hash)
            name, _ = bundle_profile(db, bundle)
            profile = PROFILES[name]
            check_bundle_profile(db, bundle, profile, image)
            materialize(db, bundle, tests)
        mapping = read_mapping(tests / 'tests/qa/coverage.json')
        from .test_quality import inspect_suite
        quality = inspect_suite(tests / 'tests/qa', mapping)
        repository_tests = any(path.is_file() and path.suffix in profile.extensions
                               for path in (base / 'src/tests').rglob('test*'))
        code, content, timed_out, cleanup_confirmed, name = execute_sandbox(
            store, base, profile, image, project, wp, sha, '/qa/suite/tests/qa', 'qa')
        summary=re.search(rb"Ran ([0-9]+) tests? in ",content)
        if not timed_out and (code in (125,126,127) or not summary):
            raise ExecutionError("Test harness did not produce a named test run", content)
        if not timed_out and int(summary.group(1))==0 and code == 0:
            raise EmptyDiscovery("Test discovery was empty")
        screen(content)
        h=hashlib.sha256(content).hexdigest()
        evidence="test_"+uuid4().hex
        with store.transaction() as db:
            assert_owner(store, db, current_ownership())
            current(db,project,wp,sha,bundle_hash)
            db.execute("INSERT OR IGNORE INTO objects VALUES(?,?)",(h,content))
            db.execute("INSERT INTO test_runs VALUES(?,?,?,?,?,?)",(evidence,bundle["artifact_id"],image,code,h,now()))
            db.execute("INSERT INTO test_case_results VALUES(?,?,?)",(evidence,bundle_hash,json.dumps({'mapping':mapping,'receipt':case_receipt(content)})))
        return {"repository_tests":repository_tests, "quality":quality, "test_output_id":evidence,"exit_code":code,"test_bundle_hash":bundle_hash,
                "commit_sha":sha,"test_environment_image_digest":image,"test_runner_profile":"test_restricted","execution_profile":profile.name,
                "outcome":"timeout" if timed_out else "success" if code==0 else "tests_failed",
                "container_cleanup_confirmed":cleanup_confirmed,"container_name":name}
