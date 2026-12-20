"""Deterministic Bootstrap inspection and checks within operator-bound repositories.

Generated manifests never authorize execution. Command argv and network targets must
also match AUTO_PM_FOUNDATION_POLICY, provisioned by the local operator.
"""
from .timeout_policy import seconds as platform_timeout
from .timeout_policy import deadline as platform_deadline
import hashlib
import json
import os
import re
import subprocess
import signal
import shlex
import tempfile
import time
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlencode, urlsplit
from urllib.error import HTTPError, URLError
from uuid import uuid4

EXCLUDED = {'.git', '.state', '.aws', '.ssh', 'node_modules', '.venv', 'venv', '__pycache__',
            'dist', 'build', 'coverage', '.next', '.cache', 'vendor', 'Archive', 'release'}
MANIFESTS = {'package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod',
             'Dockerfile', 'compose.yaml', 'docker-compose.yml', 'AGENTS.md', 'README.md'}


def digest(value):
    return hashlib.sha256(value).hexdigest()


def safe_path(root, relative):
    if not isinstance(relative, str) or not relative or '\\' in relative:
        raise ValueError('Relative POSIX path required')
    rel = Path(relative)
    if rel.is_absolute() or '..' in rel.parts or any(p in EXCLUDED or p.startswith('.env') for p in rel.parts):
        raise ValueError('Excluded or escaping path')
    current = Path(root)
    for part in rel.parts:
        current = current / part
        if current.is_symlink():
            raise ValueError('Symlink paths excluded')
    target = current.resolve()
    if not target.is_relative_to(Path(root).resolve()):
        raise ValueError('Path outside repository')
    return target


def git(root, *args):
    result = subprocess.run(['git', '-c', 'safe.directory='+str(root), '-C', str(root), *args], capture_output=True, timeout=platform_timeout('runner.foundation.io.1', 20), check=True)
    return result.stdout.decode('utf-8', errors='replace').strip()


def discover(root):
    root = Path(root).resolve(strict=True)
    files, truncated, languages, instructions, secret_refs = [], False, {}, [], set()
    for folder, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = sorted(d for d in dirs if d not in EXCLUDED and not (Path(folder)/d).is_symlink())
        for name in sorted(names):
            relative = (Path(folder)/name).relative_to(root).as_posix()
            if name.startswith('.') and name not in {'AGENTS.md'}:
                continue
            if any(part in name.lower() for part in ('secret', 'credential', '.pem', '.key', 'token')):
                continue
            try:
                file = safe_path(root, relative)
            except ValueError:
                continue
            if name not in MANIFESTS and file.suffix not in {'.sql', '.yml', '.yaml', '.lock', '.toml', '.csproj', '.sln'}:
                continue
            if not file.is_file() or file.stat().st_size > 300000:
                continue
            raw = file.read_bytes()
            item = {'id': 'file-' + digest(relative.encode())[:16], 'path': relative,
                    'sha256': digest(raw), 'bytes': len(raw), 'kind': 'configuration'}
            # Parse dependency names/versions; never emit arbitrary configuration values.
            if name == 'package.json':
                try:
                    pkg = json.loads(raw)
                    item['dependencies'] = {key: value for key, value in {**pkg.get('dependencies', {}), **pkg.get('devDependencies', {})}.items()
                                            if isinstance(value, str) and len(value) < 100 and not any(x in value for x in ('://', '@', '\\'))}
                    item['script_names'] = sorted(pkg.get('scripts', {}))
                except (ValueError, TypeError):
                    item['error'] = 'Invalid package manifest'
            if name == 'AGENTS.md':
                from .evidence import screen
                try:
                    screen(raw)
                    body = raw.decode('utf-8', errors='replace')[:6000]
                    body = '\n'.join(line for line in body.splitlines() if not re.search(r'(?i)(?:password|secret|token|api.?key)\s*[:=]', line))
                    instructions.append({'path': relative, 'sha256': item['sha256'], 'text': body})
                except ValueError:
                    item['instructionsExcluded'] = 'Possible credential detected'
            if file.suffix in {'.yml', '.yaml'}:
                secret_refs.update(re.findall(r'\$\{([A-Z_][A-Z0-9_]*)', raw.decode('utf-8', errors='replace')))
            files.append(item)
            if len(files) >= 500:
                truncated = True
                break
        if truncated:
            break
    return {'schemaVersion': 1, 'commit': git(root, 'rev-parse', 'HEAD'),
            'dirty': bool(git(root, 'status', '--porcelain')), 'files': files,
            'truncated': truncated, 'engineeringInstructions': instructions, 'environmentReferences': sorted(secret_refs), 'observedAt': time.time(),
            'limitations': ['Inventory and hashes do not establish runtime correctness. No secret values or file bodies collected.']}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def policy(repository_id):
    raw = os.getenv('AUTO_PM_FOUNDATION_POLICY') or '{}'
    policies = json.loads(raw) if raw.lstrip().startswith('{') else json.loads(Path(raw).read_text(encoding='utf-8-sig'))
    return policies.get(repository_id, {})


def admission(base, token, work_package, kind, pinned=None, base_sha=None, design_reference=None, gate1=None, repository=None):
    repository = repository or {}
    body = json.dumps({'project_id': int(work_package['project_id']), 'work_package_id': int(work_package['id']),
                       'job_type': kind, 'manifest_id': pinned, 'base_sha': base_sha, 'design_reference': design_reference, 'gate1': gate1,
                       'repository_id': repository.get('repository_id'), 'base_branch': repository.get('base_branch')}).encode()
    request = Request(base.rstrip('/')+'/api/internal/foundation-admission', data=body,
                      headers={'Authorization': 'Bearer '+token, 'Content-Type': 'application/json'})
    with build_opener(NoRedirect).open(request, timeout=platform_timeout('runner.foundation.io.2', 30)) as response:
        return json.load(response)


def network_target(value):
    url = urlsplit(value)
    if url.scheme not in ('http', 'https') or url.username or url.password or url.fragment:
        raise ValueError('Invalid operator-bound HTTP target')
    return value


def http_status(target, timeout, headers=None):
    with build_opener(NoRedirect).open(Request(network_target(target), headers=headers or {}), timeout=platform_timeout('runner.foundation.io.3', timeout)) as response:
        return response.status


def target_headers(allowed, reference):
    name = allowed.get('bearer_token_env', {}).get(reference)
    if not name:
        return {}
    if not re.fullmatch(r'[A-Z_][A-Z0-9_]*', name) or not os.environ.get(name):
        raise ValueError('Operator-bound readiness credential is unavailable')
    return {'Authorization': 'Bearer '+os.environ[name]}


def service_ready(root, argv, target, timeout, expected):
    if not isinstance(argv, list) or not argv or not all(isinstance(v, str) for v in argv):
        raise ValueError('Operator-approved startup argv required')
    try:
        http_status(target, 1)
    except HTTPError as exc:
        raise ValueError('Startup target already responds; use an HTTP readiness check for an existing service') from exc
    except (URLError, OSError, TimeoutError):
        pass
    else:
        raise ValueError('Startup target already responds; use an HTTP readiness check for an existing service')
    with tempfile.TemporaryFile() as output:
        env = {k: v for k, v in os.environ.items() if k.upper() in {'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'LANG'}}
        process = subprocess.Popen(argv, cwd=root, shell=False, stdout=output, stderr=output,
                                   env=env,
                                   start_new_session=os.name != 'nt',
                                   creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == 'nt' else 0)
        try:
            deadline = platform_deadline('runner.foundation.readiness', timeout, time.monotonic())
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    return False
                try:
                    if http_status(target, min(2, max(.1, deadline-time.monotonic()))) == expected:
                        return True
                except OSError:
                    pass
                time.sleep(.2)
            return False
        finally:
            if process.poll() is None:
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], capture_output=True, timeout=platform_timeout('runner.foundation.io.11', 10))
                else:
                    os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=platform_timeout('runner.foundation.io.12', 5))
                except subprocess.TimeoutExpired:
                    if os.name != 'nt':
                        os.killpg(process.pid, signal.SIGKILL)
                    process.kill()
                    process.wait(timeout=platform_timeout('runner.foundation.io.13', 5))


def trace_visible(target, query_url, timeout, headers=None):
    trace_id, span_id = uuid4().hex, uuid4().hex[:16]
    http_status(target, min(10, timeout), {**(headers or {}), 'traceparent': '00-'+trace_id+'-'+span_id+'-01', 'X-AutoPM-Validation': trace_id})
    query = 'SELECT count() AS spans FROM signoz_traces.signoz_index_v3 WHERE trace_id={trace:String} FORMAT JSON'
    endpoint = network_target(query_url).rstrip('/')+'/?'+urlencode({'query': query, 'param_trace': trace_id})
    deadline = platform_deadline('runner.foundation.trace', timeout, time.monotonic())
    while time.monotonic() < deadline:
        with build_opener(NoRedirect).open(endpoint, timeout=platform_timeout('runner.foundation.io.10', min(5, timeout))) as response:
            payload = json.load(response)
        if int(payload.get('data', [{}])[0].get('spans', 0)) > 0:
            return {'passed': True, 'reference': 'signoz:trace:'+trace_id, 'traceId': trace_id}
        time.sleep(.5)
    return {'passed': False, 'reference': 'signoz:trace:'+trace_id, 'traceId': trace_id}



def checked_command(root, argv, source, env, timeout):
    if argv[0] != 'git':
        return subprocess.run(argv,cwd=root,env=env,capture_output=True,timeout=platform_timeout('runner.foundation.io.4', timeout),shell=False)
    # Git checks need metadata but must not rewrite the mapped repository config.
    # A private exact-commit clone also avoids Windows bind-mount chmod failures.
    deadline=platform_deadline('runner.foundation.command', timeout, time.monotonic())
    with tempfile.TemporaryDirectory() as temporary:
        clone=Path(temporary)/'repository'
        scoped={**env,'GIT_CONFIG_COUNT':'2','GIT_CONFIG_KEY_0':'safe.directory','GIT_CONFIG_VALUE_0':str(root),'GIT_CONFIG_KEY_1':'safe.directory','GIT_CONFIG_VALUE_1':git(root, 'rev-parse', '--absolute-git-dir')}
        # Local transport clears inherited Git config before starting upload-pack.
        # Give that process its own exact source-metadata trust exception.
        upload_pack=shlex.join(['git','-c','safe.directory='+git(root, 'rev-parse', '--absolute-git-dir'),'upload-pack'])
        result=subprocess.run(['git','clone','--no-local','--no-hardlinks','--no-checkout','--upload-pack='+upload_pack,'--',str(root),str(clone)],env=scoped,capture_output=True,timeout=platform_timeout('runner.foundation.io.5', max(.1,deadline-time.monotonic())),shell=False)
        if result.returncode:
            stderr=result.stderr.decode('utf-8',errors='replace').strip()
            raise ValueError(f'Could not create isolated Git validation snapshot (exit {result.returncode}): {stderr}')
        scoped={**env,'GIT_CONFIG_COUNT':'1','GIT_CONFIG_KEY_0':'safe.directory','GIT_CONFIG_VALUE_0':str(clone)}
        subprocess.run(['git','-C',str(clone),'checkout','--detach',source],env=scoped,capture_output=True,check=True,timeout=platform_timeout('runner.foundation.io.6', max(.1,deadline-time.monotonic())),shell=False)
        return subprocess.run(argv,cwd=clone,env=scoped,capture_output=True,timeout=platform_timeout('runner.foundation.io.7', max(.1,deadline-time.monotonic())),shell=False)


def validate(root, manifest, expected_sha, allowed, external=None):
    root = Path(root).resolve(strict=True)
    source = git(root, 'rev-parse', 'HEAD')
    if source != expected_sha or git(root, 'status', '--porcelain'):
        raise ValueError('Validation requires the approved clean source snapshot')
    results = []
    for check in manifest['acceptanceCriteria']:
        started = time.monotonic()
        row = {'id': check['id'], 'required': check['required'], 'passed': False}
        try:
            kind = check['type']
            supported = {'command': {'exit_code'}, 'file': {'exists', 'sha256'}, 'http': {'status'}, 'service': {'status'}, 'trace': set(), 'work_package': set()}
            if kind not in supported or set(check.get('expect', {}))-supported[kind]:
                raise ValueError('Unsupported acceptance expectation fields')
            timeout = check.get('timeout_seconds', 60)
            if type(timeout) is not int or not 1 <= timeout <= 600:
                raise ValueError('Invalid check timeout')
            if kind == 'command':
                ref = check['command_ref']
                argv = allowed.get('commands', {}).get(ref)
                if not argv or argv != manifest['commands'].get(ref) or not isinstance(argv, list) or not all(isinstance(v, str) for v in argv):
                    raise ValueError('Command lacks matching operator-approved argv')
                # No shell parsing, credentials or inherited model-provider environment.
                env = {k: v for k, v in os.environ.items() if k.upper() in {'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'LANG'}}
                result = checked_command(root,argv,source,env,timeout)
                if argv[0]=='git':row['execution_snapshot']='isolated exact-commit Git clone'
                row.update(passed=result.returncode == check.get('expect', {}).get('exit_code', 0), exit_code=result.returncode,
                           output_sha256=digest(result.stdout + result.stderr))
            elif kind == 'file':
                path = safe_path(root, manifest['files'][check['file_ref']])
                exists = path.is_file()
                observed_hash = digest(path.read_bytes()) if exists and check.get('expect', {}).get('sha256') else None
                row.update(file_ref=check['file_ref'], path=manifest['files'][check['file_ref']], exists=exists)
                if observed_hash: row['observed_sha256'] = observed_hash
                row['passed'] = exists == check.get('expect', {}).get('exists', True) and (not check.get('expect', {}).get('sha256') or observed_hash == check['expect']['sha256'])
                if not row['passed']: row['error'] = 'File existence or checksum expectation failed'
            elif kind in ('http', 'service'):
                ref = check['target_ref']
                target = allowed.get('targets', {}).get(ref)
                if not target or target != manifest['targets'].get(ref):
                    raise ValueError('Target lacks operator approval')
                if kind == 'service':
                    argv = allowed.get('commands', {}).get(check['command_ref'])
                    if argv != manifest['commands'].get(check['command_ref']):
                        raise ValueError('Startup command lacks matching operator-approved argv')
                    row['passed'] = service_ready(root, argv, target, timeout, check.get('expect', {}).get('status', 200))
                else:
                    row['passed'] = http_status(target, timeout, {**target_headers(allowed,ref), 'X-AutoPM-Validation': str(uuid4())}) == check.get('expect', {}).get('status', 200)
            elif kind in ('trace', 'work_package'):
                if kind == 'trace':
                    ref = check['target_ref']
                    target = allowed.get('targets', {}).get(ref)
                    if not target or target != manifest['targets'].get(ref) or not allowed.get('trace_query_url'):
                        raise ValueError('Approved trace request and existing backend query binding required')
                    evidence = trace_visible(target, allowed['trace_query_url'], timeout, target_headers(allowed,ref))
                    row.update(passed=evidence['passed'], evidence=evidence)
                    results.append({**row, 'duration_seconds': round(time.monotonic()-started, 4)})
                    continue
                # Adapter must query authoritative backend; supplied booleans are not evidence.
                if not external:
                    raise ValueError('Authoritative '+kind+' adapter unavailable')
                evidence = external(kind, check, manifest)
                row['passed'] = evidence.get('passed') is True and bool(evidence.get('reference'))
                row['evidence'] = evidence
            else:
                raise ValueError('Unsupported check type')
        except (ValueError, KeyError, OSError, TimeoutError, subprocess.SubprocessError) as exc:
            row['error'] = str(exc)[:500]
            row['retryable'] = isinstance(exc,(TimeoutError,subprocess.TimeoutExpired)) or isinstance(exc,URLError) and (not isinstance(exc,HTTPError) or exc.code in (408,429,502,503,504))
        if not row['passed']:
            row['classification'] = ('product_failure' if row.get('error') == 'File existence or checksum expectation failed' else 'inconclusive' if 'exit_code' in row else 'infrastructure')
            row.setdefault('retryable',False)
        row['duration_seconds'] = round(time.monotonic()-started, 4)
        results.append(row)
    return {'projectId': manifest['projectId'], 'manifestVersion': manifest['manifestVersion'],
            'manifestHash': digest(json.dumps(manifest, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()),
            'commit': source, 'timestamp': time.time(), 'checks': results,
            'passed': all(r['passed'] for r in results if r['required'])}


def validate_candidate(root, manifest, expected_sha, allowed, external=None):
    """Validate immutable candidates without changing the operator checkout."""
    from .base_policy import exact
    root=Path(root).resolve(strict=True)
    exact(root, expected_sha)
    with tempfile.TemporaryDirectory() as temporary:
        target=Path(temporary)/'candidate'
        upload=shlex.join(['git','-c','safe.directory='+git(root, 'rev-parse', '--absolute-git-dir'),'upload-pack'])
        subprocess.run(['git','-c','safe.directory='+str(root),'clone','--no-local','--no-hardlinks',
                        '--no-checkout','--upload-pack='+upload,'--',str(root),str(target)],
                       check=True,capture_output=True,timeout=platform_timeout('runner.foundation.io.8', 60))
        subprocess.run(['git','-C',str(target),'checkout','--detach',expected_sha],check=True,capture_output=True,timeout=platform_timeout('runner.foundation.io.9', 30))
        return validate(target,manifest,expected_sha,allowed,external)
