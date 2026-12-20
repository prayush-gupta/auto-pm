"""Run installed integration CLIs in isolated Runner containers."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time

from .execution_profiles import IMAGE
from .project_repositories import owned_repository, qualified_repository as owned_qualified_repository
from .store import Fault

TOOLS = {'opencode': 'opencode', 'codex': 'codex', 'claude': 'claude', 'antigravity': 'agy'}
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
SHA = re.compile(r'[0-9a-f]{40}')
SESSION = re.compile(r'[\w.-]{1,200}', re.ASCII)
PROBES = {
    'opencode': (['--version'], ['run', '--help'], ['models', 'ollama', '--pure'], ['models', 'llamacpp', '--pure'], ['models', '--standalone']),
    'codex': (['--version'], ['exec', '--help'], ['login', 'status']),
    'claude': (['--version'], ['--help'], ['auth', 'status']),
    'antigravity': (['--version'], ['--help'], ['usage', '--json']),
}
GIT_READS = (['rev-parse', '--show-toplevel'], ['symbolic-ref', '--quiet', '--short', 'HEAD'],
             ['rev-parse', '--verify', 'HEAD^{commit}'], ['status', '--porcelain', '--untracked-files=all'])
EVENT_KEYS = ('type', 'sessionID', 'thread_id', 'session_id', 'conversation_id', 'subtype',
              'is_error', 'status', 'finished_reason')

def workspace_authority(origin, token, body):
    payload = {key: body.get(key) for key in ('scope','operation','connectionId','requestKey','job','mode','executor')}
    if body.get('mode') == 'publish':
        payload['publication'] = {key: body['command'].get(key) for key in ('repository', 'headSha')}
    check = workspace_check(origin, token, 'integration-authority', payload)
    if body.get('executor') == 'opencode' and (body['job'].get('correlation') or {}).get('local_runtime'):
        from .opencode_relay import client
        check.infer = client(origin, token, body)
    return check


def verify_qualified_qa(request):
    body = {key: value for key, value in request.items() if key not in ('execution_profile',)}
    workspace_check(os.getenv('AUTO_PM_WORKSPACE_URL'), os.getenv('AUTO_PM_TOKEN'),
                    'integration-qa-authority', body)()


def workspace_check(origin, token, path, body):
    from urllib.request import Request, build_opener
    from urllib.error import HTTPError
    from urllib.parse import urlsplit
    from .iam import NoRedirect
    base = urlsplit(origin or '')
    if not token or base.scheme not in ('http','https') or not base.hostname or base.username or base.password or base.query or base.fragment:
        raise Fault(409, 'integration_workspace_authority_unavailable')
    payload = json.dumps(body).encode()
    client = build_opener(NoRedirect)

    def check():
        request = Request(origin.rstrip('/') + '/api/internal/' + path, data=payload,
                          headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        try:
            with client.open(request, timeout=2) as response:
                if response.status == 200 and json.loads(response.read(1024)).get('active') is True:
                    return
        except HTTPError as error:
            error.close()
        except (OSError, ValueError, AttributeError):
            pass
        raise Fault(403, 'integration_execution_revoked')
    return check


def invoke(args, *, timeout=20, **kwargs):
    kwargs.setdefault('stderr', subprocess.DEVNULL)
    return subprocess.run(args, timeout=timeout, **kwargs)


def profile(tool, project):
    image = os.getenv('AUTO_PM_INTEGRATION_' + tool.upper() + '_IMAGE', '')
    if not IMAGE.fullmatch(image) or invoke(['docker', 'image', 'inspect', image], stdout=subprocess.DEVNULL).returncode:
        raise Fault(409, 'integration_runner_image_unavailable')
    options = ['--env', 'HOME=/home/agent', '--tmpfs', '/home/agent:rw,nosuid,nodev,size=64m']
    if tool == 'opencode':
        network = os.getenv('AUTO_PM_INTEGRATION_LOCAL_NETWORK', '')
        if not re.fullmatch(r'[A-Za-z0-9][\w.-]{0,99}', network):
            raise Fault(409, 'integration_runner_local_network_required')
        inspection = invoke(['docker', 'network', 'inspect', '--format', '{{.Internal}}', network],
                            stdout=subprocess.PIPE)
        if inspection.returncode or inspection.stdout.strip() != b'true':
            raise Fault(409, 'integration_runner_local_network_required')
        return image, options
    volume = f'autopm-integration-{project}-{tool}'
    if invoke(['docker', 'volume', 'inspect', volume], stdout=subprocess.DEVNULL).returncode:
        raise Fault(409, 'integration_runner_identity_unavailable')
    return image, options + ['--mount', f'type=volume,source={volume},target=/provider-auth,readonly']


def git(work, args):
    env = {key: os.environ[key] for key in ('PATH', 'SYSTEMROOT', 'WINDIR') if key in os.environ}
    env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT='0')
    return invoke(['git', '-c', 'safe.directory=' + str(work), '-c', 'core.hooksPath=/dev/null',
                   '-c', 'core.fsmonitor=false', '-c', 'protocol.file.allow=always',
                   '-C', str(work), *args], stdout=subprocess.PIPE, text=True,
                  env=env)


def worktree_isolated(work):
    metadata = work / '.git'
    config = metadata / 'config'
    if metadata.is_symlink() or config.is_symlink() or not config.is_file():
        return False
    for name in ('commondir', 'gitdir', 'objects/info/alternates', 'config.worktree'):
        record = metadata / name
        if record.exists() or record.is_symlink():
            return False
    original = work.parent / (work.name + '.git-config')
    return not original.is_symlink() and original.is_file() and original.read_bytes() == config.read_bytes()


def local_provider(job):
    pin = (job.get('correlation') or {}).get('local_runtime')
    if pin is None:
        return 'ollama'
    if (not isinstance(pin, dict) or pin.get('runtime') not in ('ollama', 'llama.cpp')
            or pin.get('model') != job.get('model')
            or not all(re.fullmatch('[a-f0-9]{64}', str(pin.get(k))) for k in
                       (('revision', 'weights', 'configuration') if pin['runtime'] == 'llama.cpp' else ('configuration',)))):
        raise Fault(409, 'integration_runtime_changed')
    return 'llamacpp' if pin['runtime'] == 'llama.cpp' else 'ollama'


def model_options(job, standalone=False):
    model = job.get('model', '')
    policy = job.get('policy', {})
    managed = (job.get('correlation') or {}).get('local_runtime') is not None
    origin = 'http://ollama:11434' if managed else os.getenv('OLLAMA_URL', 'http://ollama:11434')
    if (not re.fullmatch(r'http://(?:ollama|host\.docker\.internal)(?::[0-9]+)?/?', origin)
            or not re.fullmatch(r'[\w][\w.:/-]{0,127}', model, re.ASCII)
            or model.lower().endswith((':cloud', '-cloud')) or job.get('key_id')
            or policy.get('allowed_providers') != ['ollama'] or policy.get('cloud_authorized') is not False):
        raise Fault(409, 'integration_runner_local_model_required')
    provider = local_provider(job)
    if managed:
        origin = 'http://127.0.0.1:11434'
    if standalone:
        config = {'model': provider + '/' + model, 'update': 'disable', 'providers': {provider: {
            'name': provider, 'package': '@opencode/ai/providers/openai-compatible',
            'settings': {'baseURL': origin.rstrip('/') + '/v1'}, 'models': {model: {'name': model}}}}}
        return ['--env', 'AUTOPM_OPENCODE_CONFIG=' + json.dumps(config)]
    config = {'model': provider + '/' + model, 'enabled_providers': [provider], 'autoupdate': False, 'mcp': {},
              'provider': {provider: {'npm': '@ai-sdk/openai-compatible', 'options': {'baseURL': origin.rstrip('/') + '/v1'},
                                      'models': {model: {'name': model}}}}}
    return ['--env', 'OPENCODE_CONFIG_CONTENT=' + json.dumps(config), '--env', 'OPENCODE_DISABLE_PROJECT_CONFIG=true',
            '--env', 'OPENCODE_DISABLE_DEFAULT_PLUGINS=true', '--env', 'OPENCODE_DISABLE_EXTERNAL_SKILLS=true']


class OpenCodeProgress:
    # Counts are diagnostic only. Never retain arguments, diffs or tool output.
    def __init__(self):
        self.failed = {}
        self.last_failure = None
        self.streak = 0
        self.idle = self.truncated = self.errors = 0
        self.complete = False

    @property
    def stalled(self):
        return self.streak >= 3 or self.truncated >= 3

    def observe(self, record):
        if not isinstance(record, dict):
            return {}
        if record.get('type') == 'error' or record.get('is_error') is True:
            self.errors += 1
        self.complete = False
        part = record.get('part')
        if not isinstance(part, dict):
            return {}
        kind = record.get('type')
        self.complete = kind == 'step_finish' and part.get('reason') == 'stop'
        if kind == 'step_finish':
            self.idle += 1
            self.truncated = self.truncated + 1 if part.get('reason') == 'length' else 0
            if self.truncated >= 2:
                return {'progress': 'repeated_truncation'}
            if self.idle >= 12:
                return {'progress': 'no_confirmed_edit'}
        state = part.get('state')
        if kind != 'tool_use' or not isinstance(state, dict):
            return {}
        tool = part.get('tool')
        if not isinstance(tool, str):
            return {}
        args = state.get('input')
        key = hashlib.sha256(json.dumps([tool, args], sort_keys=True).encode()).digest()
        metadata = state.get('metadata')
        exit_code = metadata.get('exit') if isinstance(metadata, dict) else None
        if (state.get('status') == 'error' or tool == 'invalid'
                or tool == 'bash' and type(exit_code) is int and exit_code != 0):
            self.streak = self.streak + 1 if self.last_failure == key else 1
            self.last_failure = key
            self.failed[key] = self.failed.get(key, 0) + 1
            return {'progress': 'repeated_failure' if self.failed[key] >= 2 else 'tool_failed'}
        if state.get('status') != 'completed':
            return {}
        self.last_failure = None
        self.streak = 0
        recovered = self.failed.pop(key, None)
        label = 'tool_completed'
        if tool in ('read', 'glob', 'grep'):
            label = 'discovery'
        elif tool in ('edit', 'write', 'apply_patch'):
            self.idle = 0
            label = 'edit_reported'
        elif tool == 'bash':
            cmd = args.get('command') if isinstance(args, dict) else ''
            if isinstance(cmd, str) and re.search(r'\b(pytest|unittest|test|test[.]sh)\b', cmd):
                label = 'test_command'
        return {'progress': 'retry_completed' if recovered else label}


def projected(event):
    """Retain driver protocol markers without model text, diagnostics or tool output."""
    if not isinstance(event, dict):
        return {}
    result = {key: event[key] for key in EVENT_KEYS
              if isinstance(event.get(key), bool) or (isinstance(event.get(key), str) and SESSION.fullmatch(event[key]))}
    part = event.get('part')
    if isinstance(part, dict) and part.get('reason') == 'stop':
        result['part'] = {'reason': 'stop'}
    usage = event.get('usage')
    if isinstance(usage, dict):
        result['usage'] = {key: usage[key] for key in ('input_tokens', 'output_tokens', 'cached_input_tokens')
                           if type(usage.get(key)) is int and 0 <= usage[key] <= 10**12}
    cost = event.get('total_cost_usd')
    if type(cost) in (float, int) and 0 <= cost <= 10**6:
        result['total_cost_usd'] = cost
    item = event.get('item')
    if isinstance(item, dict) and item.get('type') in ('command_execution', 'file_change'):
        result['activity'] = item['type']
    if isinstance(part, dict) and event.get('type') == 'tool_use':
        tool = part.get('tool')
        if tool in ('bash', 'read', 'glob', 'grep', 'write', 'edit', 'apply_patch'):
            result['activity'] = ('command_execution' if tool == 'bash' else
                                  'repository_read' if tool in ('read', 'glob', 'grep') else 'file_change')
    if event.get('type') in ('error', 'turn.failed') or event.get('is_error') is True:
        error = event.get('error')
        if isinstance(error, dict):
            code = error.get('status_code', error.get('code'))
            result['failureCategory'] = {401: 'authentication', 403: 'permission', 429: 'rate_limit',
                                         'ETIMEDOUT': 'timeout', 'ECONNRESET': 'network'}.get(
                                             code if type(code) in (int, str) else None, 'executor')
    message = None
    if isinstance(item, dict) and item.get('type') == 'agent_message':
        message = item.get('text')
    elif event.get('type') == 'result':
        message = event.get('result')
    elif event.get('type') == 'text' and isinstance(part, dict):
        message = part.get('text')
    elif event.get('conversation_id'):
        message = event.get('response')
    if isinstance(message, str):
        question = re.fullmatch(r'AUTOPM_BLOCKER: ([^\r\n]{8,600}\?)', message.strip())
        if question and not re.search(r'(?i)(?:password|bearer|token|credential|api[ _-]?key|secret|https?://|[\w-]{28,}|[\x00-\x1f])', message):
            result['question'] = question[1]
    return result


def probe_output(tool, args, raw):
    text = raw[:65536].decode('utf-8', 'replace')
    if args == ['--version']:
        version = re.search(r'(?<![0-9.])\d+\.\d+\.\d+\b', text)
        return version.group(0) if version else ''
    if '--help' in args:
        return ' '.join(sorted(set(re.findall(r'--[a-z][a-z-]{1,40}\b', text))))
    if tool == 'opencode':
        return '\n'.join(line for line in text.splitlines() if re.fullmatch(r'(?:ollama|llamacpp)/[\w.:/-]{1,128}', line, re.ASCII))
    if tool == 'codex':
        return 'Logged in using the installed identity' if re.search(r'Logged in (?:using|via)', text, re.I) else ''
    try:
        value = json.loads(text)
    except ValueError:
        return ''
    if not isinstance(value, dict):
        return ''
    if tool == 'claude':
        return json.dumps({'loggedIn': value.get('loggedIn') is True})
    command = value.get('command') or {}
    data = command.get('data') or {} if isinstance(command, dict) else {}
    if value.get('status') == 'SUCCESS' and not value.get('error') and isinstance(data, dict) and isinstance(data.get('groups'), list):
        return '{"status":"SUCCESS","command":{"data":{"groups":[]}}}'
    return ''


def status(row, operation):
    elapsed = {}
    if row['started'] is not None:
        elapsed['elapsedSeconds'] = max(0, int((row['ended'] or time.time()) - row['started']))
    if row['changes']:
        elapsed['changes'] = json.loads(row['changes'])
    return {**elapsed, 'handle': operation, 'status': row['state'], 'sessionId': row['session'],
            'exitCode': row['exit_code'], 'stdout': row['events']}


def prepare(db):
    db.execute("""CREATE TABLE IF NOT EXISTS integration_processes(
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, state TEXT NOT NULL,
        session TEXT, exit_code INT, events TEXT NOT NULL DEFAULT '', deadline REAL NOT NULL,
        project TEXT NOT NULL, feature TEXT NOT NULL, started REAL, ended REAL)""")
    columns = {row[1] for row in db.execute('PRAGMA table_info(integration_processes)')}
    if 'changes' not in columns:
        db.execute('ALTER TABLE integration_processes ADD COLUMN changes TEXT')
    if 'assignment' not in columns:
        db.execute('ALTER TABLE integration_processes ADD COLUMN assignment TEXT')
    for field in ('writer', 'predecessor', 'revision'):
        if field not in columns:
            db.execute('ALTER TABLE integration_processes ADD COLUMN ' + field + ' TEXT')
    for field in ('started', 'ended'):
        if field not in columns:
            db.execute('ALTER TABLE integration_processes ADD COLUMN ' + field + ' REAL')


def cancel_attempt(store, project, feature, operation):
    if not all(UUID.fullmatch(value) for value in (project, feature, operation)):
        raise Fault(400, 'integration_runner_invalid_scope')
    with store.transaction() as db:
        prepare(db)
        row = db.execute('SELECT state,exit_code FROM integration_processes WHERE project=? AND feature=? AND id=?',
                         (project, feature, operation)).fetchone()
        if not row:
            return {'status': 'unknown'}
        if row['state'] == 'finished' and row['exit_code'] == 0:
            return {'status': 'finished'}
        if row['state'] not in ('running', 'stopping', 'timeout', 'unknown', 'finished', 'blocked'):
            return {'status': row['state']}
        db.execute("UPDATE integration_processes SET state='stopping' WHERE id=?", (operation,))
    from .sandbox import remove_container
    name = 'autopm-integration-' + operation
    if not remove_container(name, 3) or not remove_container(name + '-export', 3):
        return {'status': 'stopping'}
    with store.transaction() as db:
        db.execute("UPDATE integration_processes SET state='cancelled', ended=? WHERE id=? AND state='stopping'",
                   (time.time(), operation))
    return {'status': 'cancelled'}


def project_processes(store, project, feature, abort=False):
    if not UUID.fullmatch(project) or not UUID.fullmatch(feature):
        raise Fault(400, 'integration_runner_invalid_scope')
    with store.transaction() as db:
        prepare(db)
        active = db.execute("""SELECT id FROM integration_processes WHERE project=? AND feature=?
            AND state IN ('running','stopping') AND (? OR deadline>=?)""", (project, feature, abort, time.time())).fetchall()
        if abort:
            db.execute("UPDATE integration_processes SET state='stopping' WHERE project=? AND feature=? AND state='running'",
                       (project, feature))
    if not abort:
        return {'active': len(active)}
    from .sandbox import remove_container
    stopped = [row['id'] for row in active[:4] if remove_container('autopm-integration-' + row['id'], timeout=3)]
    with store.transaction() as db:
        db.executemany("UPDATE integration_processes SET state='cancelled' WHERE id=? AND state='stopping'",
                       ((operation,) for operation in stopped))
    return {'cancelled': stopped, 'unconfirmed': len(active) - len(stopped)}


def container(image, options, tool, args, seconds, name, work=None):
    network = os.getenv('AUTO_PM_INTEGRATION_LOCAL_NETWORK' if tool == 'opencode' else 'AUTO_PM_INTEGRATION_NETWORK')
    if not network or network in ('host', 'none') or not re.fullmatch(r'[\w.-]{1,100}', network):
        raise Fault(409, 'integration_runner_network_unavailable')
    command = ['docker', 'run', '--rm', '-i', '--pull=never', '--name', name, '--network', network,
               '--log-driver=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
               '--pids-limit=256', '--memory=2g', '--cpus=2',
               '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m', *options]
    if work is not None:
        command += ['--user', '0:0', '--mount', f'type=volume,source={name},target=/work,volume-nocopy', '--workdir', '/work']
        for key, value in {
            'GIT_AUTHOR_NAME': 'Auto-PM Runner', 'GIT_COMMITTER_NAME': 'Auto-PM Runner',
            'GIT_AUTHOR_EMAIL': 'autopm@localhost', 'GIT_COMMITTER_EMAIL': 'autopm@localhost',
            'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
            'GIT_CONFIG_COUNT': '2', 'GIT_CONFIG_KEY_0': 'core.hooksPath', 'GIT_CONFIG_VALUE_0': '/dev/null',
            'GIT_CONFIG_KEY_1': 'safe.directory', 'GIT_CONFIG_VALUE_1': '/work',
        }.items():
            command += ['--env', key + '=' + value]
    invocation = ['/usr/bin/timeout', '-k', '3', str(seconds), TOOLS[tool], *args]
    if tool == 'opencode':
        if '--standalone' in args[:2]:
            return [*command, '--entrypoint', '/bin/sh', image, '-ec',
                    'umask 077; mkdir -p "$HOME/.config/opencode"; '
                    'printf %s "$AUTOPM_OPENCODE_CONFIG" > "$HOME/.config/opencode/opencode.json"; '
                    'unset AUTOPM_OPENCODE_CONFIG; exec "$@"', 'autopm', *invocation]
        return [*command, '--entrypoint', invocation[0], image, *invocation[1:]]
    return [*command, '--entrypoint', '/bin/sh', image, '-ec',
            'umask 077; cp -R /provider-auth/. "$HOME"/; exec "$@"', 'autopm-runner', *invocation]


def publish_branch(source, operation, job, command, authority):
    repository, head = command.get('repository'), command.get('headSha')
    branch = job['inputs']['job_branch']
    base = job['repository']['base_branch']
    if (not authority or os.getenv('AUTO_PM_ALLOW_PUSH') != '1' or
            not isinstance(repository, str) or not re.fullmatch(r'[\w-]+/[\w.-]+', repository, re.ASCII) or
            not SHA.fullmatch(str(head)) or not re.fullmatch(r'[\w][\w./-]{0,198}', base) or branch == base):
        raise Fault(403, 'integration_publication_denied')

    def read(*args):
        result = git(source, list(args))
        if result.returncode:
            raise Fault(409, 'integration_publication_unconfirmed')
        return result.stdout.strip()

    authority()
    if read('rev-parse', '--verify', 'refs/autopm/integrations/' + operation + '^{commit}') != head:
        raise Fault(409, 'integration_publication_changed')
    expected = 'https://github.com/' + repository.lower()
    remote = read('remote', 'get-url', '--push', '--all', 'origin')
    if remote.lower() not in (expected, expected + '.git'):
        raise Fault(409, 'integration_publication_destination')
    repair = (job['inputs'].get('remediation') or {}).get('head')
    if repair and (not SHA.fullmatch(str(repair)) or read('merge-base', head, repair) != repair or head == repair):
        raise Fault(409, 'integration_publication_changed')
    ref = 'refs/heads/' + branch
    read('check-ref-format', ref)
    base_ref = 'refs/heads/' + base
    read('check-ref-format', base_ref)

    def observe():
        observed = dict()
        for line in read('ls-remote', '--heads', remote, base_ref, ref).splitlines():
            sha, name = line.split('\t')
            observed[name] = sha
        if observed.get(base_ref) != job['repository']['base_sha'] or observed.get(ref) not in (repair, head):
            raise Fault(409, 'integration_publication_changed')
        return observed.get(ref)

    if observe() != head:
        authority()
        # Create only, or fast-forward the reviewed failed head with an exact lease.
        git(source, ['push', '--no-follow-tags', '--recurse-submodules=no', '--force-with-lease=' + ref + ':' + (repair or ''),
                     remote, head + ':' + ref])
        if observe() != head:
            raise Fault(409, 'integration_publication_unconfirmed')
    authority()
    return {'headSha': head}


def run(store, body, *, authority=None, repository_store=None, qualified_repository=False):
    scope, job, mode, operation, command = (body.get(key) for key in ('scope', 'job', 'mode', 'operation', 'command'))
    if not isinstance(scope, dict) or not isinstance(job, dict) or not isinstance(command, dict):
        raise Fault(400, 'integration_runner_invalid_request')
    if any(not UUID.fullmatch(str(scope.get(key))) for key in ('workspaceId', 'projectId', 'featureId')):
        raise Fault(400, 'integration_runner_invalid_scope')
    tool, args = command.get('tool'), command.get('args')
    selected = body.get('executor')
    if selected not in TOOLS or tool not in (selected, 'git') or not isinstance(args, list) or len(args) > 20 or any(
            not isinstance(arg, str) or len(arg) > 16000 or '\0' in arg for arg in args):
        raise Fault(400, 'integration_runner_invalid_command')
    if command.get('cwd') != '/work':
        raise Fault(400, 'integration_runner_invalid_worktree')
    project = scope['projectId']
    probe = mode == 'inspect' and tool == selected and args in PROBES[tool] and command.get('stdin') is None
    if probe:
        from uuid import uuid4
        image, options = profile(tool, project)
        if tool == 'opencode':
            if args[0] == 'models' and args[1] != '--standalone' and args[1] != local_provider(job):
                raise Fault(409, 'integration_runtime_changed')
            options += model_options(job, '--standalone' in args[:2])
        result = invoke(container(image, options, tool, args, 12, 'autopm-probe-' + uuid4().hex),
                        timeout=17, stdout=subprocess.PIPE, input=b'',
                        stderr=subprocess.STDOUT if args == ['login', 'status'] else subprocess.DEVNULL)
        return {'exitCode': result.returncode, 'stdout': probe_output(tool, args, result.stdout)}
    if not UUID.fullmatch(str(operation)):
        raise Fault(400, 'integration_runner_invalid_attempt')
    repo = job.get('repository') or {}
    base, branch = repo.get('base_sha'), (job.get('inputs') or {}).get('job_branch')
    if not SHA.fullmatch(str(base)) or not re.fullmatch(r'pm/[A-Za-z0-9][\w./-]{0,180}', str(branch)) or '..' in branch:
        raise Fault(400, 'integration_runner_invalid_git_scope')
    start = ((job.get('inputs') or {}).get('remediation') or {}).get('head', base)
    if not SHA.fullmatch(str(start)):
        raise Fault(409, 'integration_runner_invalid_git_scope')
    git_args = tool == 'git' and (args in GIT_READS or args == ['merge-base', base, 'HEAD'])
    fingerprint = hashlib.sha256(json.dumps([scope, job, selected], sort_keys=True).encode()).hexdigest()
    root = store.path.parent.resolve() / 'integration-worktrees'
    work = root / operation
    if root.is_symlink() or work.is_symlink():
        raise Fault(409, 'integration_runner_worktree_changed')
    with store.transaction() as db:
        prepare(db)
        row = db.execute('SELECT * FROM integration_processes WHERE id=?', (operation,)).fetchone()
        if row and row['fingerprint'] != fingerprint:
            raise Fault(409, 'integration_runner_scope_changed')
        if mode == 'observe':
            if tool != selected or args or command.get('sessionId') != operation:
                raise Fault(400, 'integration_runner_invalid_observation')
            if not row or row['state'] == 'running' and row['deadline'] < time.time():
                return {'status': 'unknown', 'handle': operation}
            return status(row, operation)
        if row and mode == 'launch' and body.get('launchAuthorized') is True:
            if row['state'] == 'running' and row['deadline'] < time.time():
                return {'status': 'unknown', 'handle': operation}
            return status(row, operation)
        source = owned_repository(db, job) if repository_store is None and not qualified_repository else None
    if repository_store is not None or qualified_repository:
        with (repository_store or store).transaction() as db:
            if qualified_repository:
                source = owned_qualified_repository(db, job['repository']['repository_id'])
            else:
                source = owned_repository(db, job)
    if source is None or source.is_symlink() or not source.is_dir():
        raise Fault(409, 'integration_runner_repository_unavailable')
    if mode == 'publish':
        if (tool != selected or args or not row or row['state'] != 'finished' or row['exit_code'] != 0
                or command.get('stdin') is not None):
            raise Fault(409, 'integration_publication_unavailable')
        return publish_branch(source, operation, job, command, authority)
    if mode == 'inspect' and git_args and command.get('stdin') is None:
        if not work.is_dir():
            if body.get('launchAuthorized') is not True or row:
                raise Fault(409, 'integration_runner_worktree_unavailable')
            root.mkdir(mode=0o700, exist_ok=True)
            work.mkdir(mode=0o700)
            for step in (['init'], ['fetch', '--no-tags', str(source), start],
                         ['checkout', '-b', branch, start]):
                if git(work, step).returncode:
                    raise Fault(409, 'integration_runner_checkout_failed')
            (root / (operation + '.git-config')).write_bytes((work / '.git' / 'config').read_bytes())
        if not worktree_isolated(work):
            raise Fault(409, 'integration_runner_worktree_changed')
        result = git(work, args)
        value = result.stdout[:65536]
        if args == ['rev-parse', '--show-toplevel'] and Path(value.strip()).resolve() == work.resolve():
            value = '/work'
        return {'exitCode': result.returncode, 'stdout': value}
    if (mode != 'launch' or body.get('launchAuthorized') is not True or tool != selected
            or not work.is_dir() or not worktree_isolated(work)):
        raise Fault(409, 'integration_runner_launch_denied')
    local_model = local_provider(job) + '/' + str(job.get('model')) if tool == 'opencode' else None
    prefix = {'opencode': ['run', '--pure', '--format', 'json', '--dir', '/work', '--model', local_model, '--'],
              'codex': ['-a', 'never', 'exec', '--json', '--sandbox', 'workspace-write', '--cd', '/work', '-'],
              'claude': ['--print', '--verbose', '--output-format', 'stream-json', '--permission-mode', 'acceptEdits'],
              'antigravity': ['--mode', 'accept-edits', '--sandbox', '--output-format', 'json', '--print']}[tool]
    if tool == 'opencode' and args[:2] == ['run', '--standalone']:
        prefix = ['run', '--standalone', '--format', 'json', '--model', local_model, '--']
    model = (job.get('correlation') or {}).get('executor_model')
    if model is not None:
        if tool not in ('codex', 'claude', 'antigravity') or not isinstance(model, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,99}', model):
            raise Fault(400, 'integration_runner_invalid_model')
        position = len(prefix) - int(tool in ('codex', 'antigravity'))
        prefix[position:position] = ['--model', model]
    uses_stdin = tool in ('codex', 'claude')
    stdin = command.get('stdin')
    valid_input = (isinstance(stdin, str) and 0 < len(stdin) <= 16000 and '\0' not in stdin
                   if uses_stdin else stdin is None)
    if args[:len(prefix)] != prefix or len(args) != len(prefix) + (not uses_stdin) or not valid_input:
        raise Fault(400, 'integration_runner_invalid_launch')
    clean = git(work, GIT_READS[3])
    if (git(work, ['rev-parse', 'HEAD']).stdout.strip() != start or
            git(work, ['merge-base', base, start]).stdout.strip() != base or clean.returncode or clean.stdout
            or git(work, GIT_READS[1]).stdout.strip() != branch):
        raise Fault(409, 'integration_runner_worktree_changed')
    # Repository-local provider overrides must not be loaded by the installed identity.
    forbidden = {'.claude', '.codex', '.opencode', '.gemini', '.antigravity', '.mcp.json', 'opencode.json', 'opencode.jsonc'}
    tracked = git(work, ['ls-files', '-z'])
    if tracked.returncode or any(forbidden.intersection(part.lower() for part in Path(name).parts)
                                 or any(part.lower().startswith('.env') for part in Path(name).parts)
                                 for name in tracked.stdout.split('\0')):
        raise Fault(409, 'integration_runner_repository_configuration')
    image, options = profile(tool, project)
    if tool == 'opencode':
        options += model_options(job, '--standalone' in args[:2])
    seconds = (job.get('policy') or {}).get('max_duration_seconds', 120)
    if type(seconds) is not int or not 1 <= seconds <= (
            3600 if tool == 'opencode' and (job.get('correlation') or {}).get('local_runtime') else 120):
        raise Fault(400, 'integration_runner_invalid_deadline')
    name = 'autopm-integration-' + operation
    launch = container(image, options, tool, args, seconds, name, work)
    previous = (job.get('correlation') or {}).get('continue_from')
    assignment = hashlib.sha256(json.dumps([scope, repo, branch, job.get('work_package'),
                                            job['inputs'].get('story_revision'), job['inputs'].get('execution_context')], sort_keys=True).encode()).hexdigest()
    writer = hashlib.sha256(json.dumps([project, scope['featureId'], repo['repository_id'], branch]).encode()).hexdigest()
    with store.transaction() as db:
        # BEGIN IMMEDIATE serializes reservations, including concurrent fresh operation IDs.
        # Older rows lack branch bindings. Require reconciliation in their Feature.
        busy = db.execute('''SELECT 1 FROM integration_processes WHERE project=? AND feature=? AND id<>?
            AND (writer=? OR writer IS NULL) AND state IN ('running','stopping','unknown')''',
                          (project, scope['featureId'], operation, writer)).fetchone()
        if busy:
            raise Fault(409, 'integration_writer_unconfirmed')
        if previous is not None:
            if not isinstance(previous, str) or not UUID.fullmatch(previous) or previous == operation or not authority:
                raise Fault(409, 'integration_continuation_invalid')
            retained = db.execute("SELECT assignment,state,revision FROM integration_processes WHERE id=?", (previous,)).fetchone()
            if (not retained or retained['assignment'] != assignment or retained['state'] != 'cancelled'
                    or retained['revision'] != start or db.execute(
                        'SELECT 1 FROM integration_processes WHERE predecessor=? AND id<>?', (previous, operation)).fetchone()):
                raise Fault(409, 'integration_continuation_unverified')
        outcome = db.execute("""INSERT OR IGNORE INTO integration_processes(id,fingerprint,state,deadline,project,feature,started,assignment)
                               VALUES(?,?,'running',?,?,?,?,?)""",
                             (operation, fingerprint, time.time() + seconds + 8, project, scope['featureId'], time.time(), assignment))
        if not outcome.rowcount:
            existing = db.execute('SELECT * FROM integration_processes WHERE id=?', (operation,)).fetchone()
            if existing['fingerprint'] != fingerprint:
                raise Fault(409, 'integration_runner_scope_changed')
            return status(existing, operation)
        db.execute('UPDATE integration_processes SET writer=?,predecessor=?,revision=? WHERE id=?',
                   (writer, previous, start, operation))
    managed = tool == 'opencode' and bool((job.get('correlation') or {}).get('local_runtime'))
    start_process(store, operation, name, tool, image, launch, stdin, seconds, work, source, start, branch, authority, previous, managed)
    return {'handle': operation, 'status': 'running'}


def start_process(*args):
    threading.Thread(target=execute, args=args, daemon=True).start()


def retain_commit(work, source, base, branch, name, image, operation):
    config_hash = hashlib.sha256((work / '.git' / 'config').read_bytes()).hexdigest()
    script = """
set -eu
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_OPTIONAL_LOCKS=0
test ! -L .git && test ! -L .git/config
test ! -e .git/commondir && test ! -e .git/objects/info/alternates
test "$(sha256sum .git/config | cut -d ' ' -f1)" = "$1"
git_read() { git -c safe.directory=/work -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
test -z "$(git_read status --porcelain --untracked-files=all)"
test "$(git_read symbolic-ref --quiet HEAD)" = "$2"
test "$(git_read rev-parse HEAD)" != "$3"
test "$(git_read merge-base HEAD "$3")" = "$3"
exec git -c safe.directory=/work bundle create - "$2" "^$3"
"""
    with tempfile.TemporaryDirectory(dir=work.parent) as directory:
        bundle = Path(directory) / 'result.bundle'
        with bundle.open('wb') as output:
            result = invoke(['docker', 'run', '--rm', '--pull=never', '--name', name + '-export', '--network=none',
                             '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=512m',
                             '--mount', f'type=volume,source={name},target=/work,readonly,volume-nocopy',
                             '--workdir', '/work', '--entrypoint', '/bin/sh', image, '-c', script,
                             'autopm-export', config_hash, 'refs/heads/' + branch, base],
                            stdout=output, timeout=15)
        if result.returncode or not 0 < bundle.stat().st_size <= 64 * 1024 * 1024:
            return False
        transfer = git(work, ['fetch', '--no-tags', str(bundle), 'refs/heads/' + branch])
        if transfer.returncode:
            return False
        head = git(work, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).stdout.strip()
        if not SHA.fullmatch(head) or head == base or git(work, ['merge-base', base, head]).stdout.strip() != base:
            return False
        if git(work, ['reset', '--hard', head]).returncode:
            return False
        return (git(source, ['fetch', '--no-tags', '--no-write-fetch-head', str(bundle), head]).returncode == 0 and
                git(source, ['update-ref', 'refs/autopm/integrations/' + operation, head, '0' * 40]).returncode == 0)


def restore_files(previous, name, image):
    # Read the interrupted tree with the new checkout's Git metadata. Neither
    # previous Git configuration nor provider identity mounts are reused.
    volume = 'autopm-integration-' + previous
    if invoke(['docker', 'volume', 'inspect', volume], stdout=subprocess.DEVNULL).returncode:
        return False
    readers = invoke(['docker', 'ps', '-q', '--filter', 'volume=' + volume], stdout=subprocess.PIPE)
    if readers.returncode or readers.stdout.strip():
        return False
    script = """
set -eu
test -d /prior/.git && test ! -L /prior/.git && test -f /prior/.git/HEAD
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
safe_git() { git -c safe.directory=/work -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
(
 export GIT_DIR=/work/.git GIT_WORK_TREE=/prior GIT_INDEX_FILE=/tmp/index
 cd /prior
 safe_git read-tree HEAD
 safe_git add -A -- .
 safe_git ls-files --stage > /tmp/files
 if grep -Eq '^(120000|160000)' /tmp/files; then exit 1; fi
 safe_git ls-files > /tmp/paths
 if grep -Ei '(^|/)([.]claude|[.]codex|[.]opencode|[.]gemini|[.]antigravity|[.]mcp[.]json|opencode[.]jsonc?|[.]env[^/]*)(/|$)' /tmp/paths; then exit 1; fi
 safe_git diff --cached --no-ext-diff --no-textconv --binary HEAD > /tmp/recovery.patch
)
if test -s /tmp/recovery.patch; then safe_git apply --index /tmp/recovery.patch; fi
"""
    args = ['docker', 'run', '--rm', '--pull=never', '--name', name + '-restore', '--network=none',
            '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=512m', '--pids-limit=64',
            '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m', '--log-driver=none',
            '--mount', f'type=volume,source={volume},target=/prior,readonly',
            '--mount', f'type=volume,source={name},target=/work', '--workdir', '/work',
            '--entrypoint', '/bin/sh', image, '-ec', script]
    try:
        return invoke(args, timeout=15, stdout=subprocess.DEVNULL).returncode == 0
    finally:
        invoke(['docker', 'rm', '-f', name + '-restore'], timeout=3, stdout=subprocess.DEVNULL)


def codex_completed(events, session):
    records = [json.loads(line) for line in events]
    return bool(session and records and records[-1].get('type') == 'turn.completed'
                and [e.get('thread_id') for e in records if e.get('type') == 'thread.started'] == [session]
                and not any(e.get('type') in ('turn.failed', 'error') for e in records))


def execute(store, operation, name, tool, image, launch, stdin, seconds, work, source, base, branch,
            authority=None, previous=None, managed=False):
    from .sandbox import cleanup_sandbox, stage_container, ExecutionError
    state, exit_code, events, session = 'unknown', None, [], None
    changes = None
    process = None
    timer = relay = None
    finished = threading.Event()
    deadline = time.monotonic() + seconds
    def cleanup():
        try:
            invoke(['docker', 'rm', '-f', '-v', name], timeout=3, stdout=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            pass
        if process and process.poll() is None:
            process.kill()
    def watch():
        while not finished.wait(0.5):
            if not check_authority():
                cleanup()
                return
            with store.transaction() as db:
                row = db.execute('SELECT state FROM integration_processes WHERE id=?', (operation,)).fetchone()
            if not row or row['state'] != 'running':
                cleanup()
                return
    def check_authority():
        if authority is None:
            return True
        complete = threading.Event()
        allowed = False

        def check():
            nonlocal allowed
            try:
                authority()
                allowed = True
            except Fault:
                pass
            finally:
                complete.set()

        threading.Thread(target=check, daemon=True).start()
        if complete.wait(3) and allowed:
            return True
        with store.transaction() as db:
            db.execute("UPDATE integration_processes SET state='stopping' WHERE id=? AND state='running'", (operation,))
        return False
    try:
        if not check_authority():
            return
        stage_container(None, work, name, image)
        if previous and (not check_authority() or not restore_files(previous, name, image)):
            return
        if not check_authority():
            return
        if managed:
            from .opencode_relay import Relay
            relay = Relay(name, getattr(authority, 'infer', None))
            relay.start(launch)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            state = 'timeout'
            return
        with store.transaction() as db:
            if db.execute('SELECT state FROM integration_processes WHERE id=?', (operation,)).fetchone()['state']!='running':
                return
            process = subprocess.Popen(launch, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        timer = threading.Timer(remaining, cleanup)
        timer.start()
        threading.Thread(target=watch, daemon=True).start()
        process.stdin.write((stdin or '').encode())
        process.stdin.close()
        last_event_write = 0
        progress = OpenCodeProgress() if tool == 'opencode' else None
        size, document = 0, bytearray()
        while raw := process.stdout.readline(65537):
            size += len(raw)
            if len(raw) > 65536 or size > 2 * 1024 * 1024:
                return
            if tool == 'antigravity':
                document.extend(raw)
                continue
            try:
                record = json.loads(raw)
                event = projected(record)
                if progress:
                    event.update(progress.observe(record))
            except ValueError:
                continue
            identity = next((event[k] for k in ('sessionID', 'thread_id', 'session_id', 'conversation_id') if event.get(k)), None)
            if identity and session != identity:
                if session:
                    return
                session = identity
                with store.transaction() as db:
                    db.execute('UPDATE integration_processes SET session=? WHERE id=?', (session, operation))
            if event:
                events.append(json.dumps(event))
                if time.monotonic() - last_event_write >= 1:
                    with store.transaction() as db:
                        db.execute("UPDATE integration_processes SET events=? WHERE id=? AND state='running'",
                                   ('\n'.join(events[-32:]), operation))
                    last_event_write = time.monotonic()
            if managed and progress.stalled:
                state = 'blocked'
                return
        if tool == 'antigravity' and document:
            try:
                event = projected(json.loads(document))
            except ValueError:
                event = {}
            session = event.get('conversation_id')
            if event:
                events.append(json.dumps(event))
        exit_code = process.wait(timeout=5)
        state = 'timeout' if exit_code in (124, 137) else 'finished'
        if exit_code == 0 and any(json.loads(entry).get('question') for entry in events):
            state = 'blocked'
        elif exit_code == 0 and progress and (not progress.complete or progress.errors):
            state = 'unknown'
        elif exit_code == 0 and tool == 'codex' and not codex_completed(events, session):
            state = 'unknown'
        elif exit_code == 0:
            # An exception during export must never leave a successful process receipt.
            state = 'unknown'
            with store.transaction() as db:
                allowed = db.execute('SELECT state FROM integration_processes WHERE id=?', (operation,)).fetchone()['state']=='running'
            if not allowed or not check_authority() or not session or not retain_commit(work, source, base, branch, name, image, operation):
                state = 'unknown'
            else:
                head = git(work, ['rev-parse', 'HEAD']).stdout.strip()
                stats = git(work, ['diff', '--no-ext-diff', '--no-textconv', '--numstat', base, head, '--'])
                if stats.returncode == 0 and stats.stdout.strip():
                    rows = [line.replace('\t', ' ') for line in stats.stdout.splitlines()
                            if re.fullmatch(r'[0-9-]+\t[0-9-]+\t[ -~]{1,240}', line)]
                    summary = ' | '.join(rows)
                    if len(summary) > 2000:
                        summary = summary[:1996] + ' ...'
                    changes = json.dumps({'head': head, 'summary': summary})
                    state = 'finished'
    except (OSError, subprocess.SubprocessError, ExecutionError, Fault):
        state = 'unknown'
    finally:
        finished.set()
        if timer:
            timer.cancel()
        cleanup()
        if relay:
            relay.close()
        if process:
            if process.stdin and not process.stdin.closed:
                process.stdin.close()
            if process.stdout:
                process.stdout.close()
        clean = False
        try:
            invoke(['docker', 'rm', '-f', name + '-export'], timeout=3, stdout=subprocess.DEVNULL)
            if state == 'finished' and exit_code == 0:
                clean = cleanup_sandbox(name, timeout=3)
            else:
                # Quarantine the attempt volume. Only remove containers, never
                # promote interrupted files or reuse this worktree on replay.
                from .sandbox import remove_container
                clean = remove_container(name, 3) and remove_container(name + '-input', 3)
            if not clean:
                state = 'unknown'
        except (OSError, subprocess.SubprocessError):
            state = 'unknown'
        with store.transaction() as db:
            db.execute("UPDATE integration_processes SET ended=?,changes=? WHERE id=?", (time.time(), changes, operation))
            db.execute("UPDATE integration_processes SET state=?,exit_code=?,events=? WHERE id=? AND state='running'",
                       (state, exit_code, '\n'.join(events), operation))
            db.execute("UPDATE integration_processes SET exit_code=?,events=? WHERE id=? AND state IN ('stopping','cancelled')",
                       (exit_code, '\n'.join(events), operation))
            if clean:
                db.execute("UPDATE integration_processes SET state='cancelled' WHERE id=? AND state='stopping'", (operation,))
