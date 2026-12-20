"""OpenCode proposals in fresh read-only containers with current IAM checks.

The model receives approved context through stdin and has no filesystem, shell,
network, delegation or other tool permission. Runner validates/applies proposals.
"""
from .timeout_policy import seconds as platform_timeout
import json
import os
import re
import selectors
import signal
import threading
import subprocess
import time
from urllib.parse import urlsplit
from uuid import uuid4


class OpenCodeGenerator:
    def __init__(self, authorize, binary, image='python:3.12-slim', docker='docker'):
        if not callable(authorize) or not isinstance(binary, str) or not binary.startswith('/'):
            raise ValueError('Authoritative OpenCode binding required')
        if image != 'python:3.12-slim':
            raise ValueError('Qualified OpenCode container image required')
        self.authorize, self.binary, self.image, self.docker = authorize, binary, image, docker
        self.last_session_id = None

    def binding(self, model):
        scope = self.authorize()
        binding = scope.get('modelBinding') if isinstance(scope, dict) else None
        if binding and (binding.get('provider') == 'openai_compatible' or binding.get('key_id')):
            raise ValueError('OpenCode is local-only. Choose a native Ollama model for this agent.')
        if not binding or binding.get('model') != model or binding.get('remote') is not False:
            raise ValueError('Current local model proof required')
        if not re.fullmatch(r'(?:sha256:)?[a-f0-9]{64}', str(binding.get('modelDigest', ''))):
            raise ValueError('Current native model digest required')
        age = time.time() * 1000 - binding.get('verifiedAt', 0)
        origin = urlsplit(binding.get('engineOrigin', ''))
        if (not 0 <= age <= 2000 or origin.scheme not in ('http', 'https') or
                origin.hostname not in ('host.docker.internal', 'ollama', '127.0.0.1') or
                origin.username or origin.password or origin.path not in ('', '/') or origin.query or origin.fragment or
                not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}', model) or model.endswith((':cloud', '-cloud'))):
            raise ValueError('Unqualified local inference origin or model')
        return binding

    def run(self, model, prompt, timeout=120):
        if os.getenv('AUTO_PM_PROJECT_PROMPT_RUNNER_EXECUTION') == '1':
            raise ValueError('Project Runner prompts require the scoped IAM generator')
        binding = self.binding(model)
        if not isinstance(prompt, str) or not prompt or len(prompt.encode()) > 262144:
            raise ValueError('OpenCode input budget exceeded')
        if timeout is None:
            timeout = 120
        if not isinstance(timeout, (int, float)) or not 1 <= timeout <= 120:
            raise ValueError('Bounded OpenCode timeout required')
        config = {'model': 'ollama/' + model, 'enabled_providers': ['ollama'], 'autoupdate': False, 'mcp': {},
                  'permission': {'*': 'deny'}, 'default_agent': 'scoped',
                  'agent': {'scoped': {'description': 'Text-only scoped proposal', 'mode': 'primary',
                  'prompt': 'Return only the requested text or JSON. You have no tools. Never inspect or modify files. For JSON file proposals return a files object mapping paths to file content.',
                  'permission': {'*': 'deny'}}}, 'provider': {'ollama': {'npm': '@ai-sdk/openai-compatible',
                  'name': 'Authorized local Ollama', 'options': {'baseURL': binding['engineOrigin'].rstrip('/') + '/v1'},
                  'models': {model: {'name': model, 'limit': {'context': 16384, 'output': 4096}, 'options': {'think': False}}}}}}
        scope = self.authorize()
        execution_id = scope.get('executionId', '')
        if not re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', execution_id):
            raise ValueError('Validated execution identity required')
        name = 'autopm-iam-opencode-' + uuid4().hex
        command = [self.docker, 'run', '--rm', '-i', '--name', name, '--label', 'auto-pm.purpose=iam-scoped-opencode',
                   '--label', 'auto-pm.execution=' + execution_id, '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256', '--memory=1g', '--cpus=1',
                   '--tmpfs', '/tmp:rw,nosuid,nodev,size=268435456', '--tmpfs', '/root:rw,nosuid,nodev,size=134217728',
                   '--workdir', '/tmp', '--env', 'OPENCODE_CONFIG_CONTENT=' + json.dumps(config, separators=(',', ':'))]
        for key, value in {'XDG_CONFIG_HOME': '/tmp/config', 'XDG_DATA_HOME': '/tmp/data', 'XDG_CACHE_HOME': '/tmp/cache',
                           'OPENCODE_DISABLE_MODELS_FETCH': 'true', 'OPENCODE_DISABLE_AUTOUPDATE': 'true',
                           'OPENCODE_DISABLE_PROJECT_CONFIG': 'true', 'OPENCODE_DISABLE_DEFAULT_PLUGINS': 'true',
                           'OPENCODE_DISABLE_CLAUDE_CODE': 'true', 'OPENCODE_DISABLE_EXTERNAL_SKILLS': 'true',
                           'OPENCODE_DISABLE_LSP_DOWNLOAD': 'true'}.items():
            command += ['--env', key + '=' + value]
        # Only the qualified public executable is mounted. No repository, host
        # home, credentials, Docker socket or other execution state reaches it.
        command += ['--mount', 'type=bind,source=' + self.binary + ',target=/opencode,readonly', '--entrypoint', 'python', self.image,
                    '-c', "import os,subprocess; assert subprocess.check_output(['/opencode','--version'],text=True).strip()=='1.19.6'; os.mkdir('/tmp/work'); os.chdir('/tmp/work'); os.execv('/opencode',['/opencode','run','--pure','--format','json','--agent','scoped','--model',os.environ['IAM_OPENCODE_MODEL'],'--title','Authorized scoped proposal'])"]
        # Insert the fixed model before image/entrypoint arguments; never shell-evaluate it.
        position = command.index('--mount')
        command[position:position] = ['--env', 'IAM_OPENCODE_MODEL=ollama/' + model]
        process = None
        output, errors = bytearray(), bytearray()
        from .timeout_policy import deadline as platform_deadline
        deadline, next_check = platform_deadline('runner.opencode.wall', timeout, time.monotonic()), time.monotonic()
        prior_signal = None
        if threading.current_thread() is threading.main_thread():
            prior_signal = signal.getsignal(signal.SIGTERM)
            def cancelled(*_):
                raise ValueError('OpenCode execution cancelled')
            signal.signal(signal.SIGTERM, cancelled)
        try:
            process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            process.stdin.write(prompt.encode())
            process.stdin.close()
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ, output)
                selector.register(process.stderr, selectors.EVENT_READ, errors)
                while selector.get_map() or process.poll() is None:
                    if time.monotonic() >= deadline:
                        raise ValueError('OpenCode execution timeout')
                    if time.monotonic() >= next_check:
                        current = self.binding(model)
                        if any(current.get(key) != binding.get(key) for key in ('engineOrigin', 'model', 'modelDigest', 'remote')):
                            raise ValueError('OpenCode engine binding changed')
                        next_check = time.monotonic() + 1
                    for key, _ in selector.select(timeout=.1):
                        chunk = os.read(key.fileobj.fileno(), 65536)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        key.data.extend(chunk)
                        if len(output) > 8388608 or len(errors) > 65536:
                            raise ValueError('OpenCode output budget exceeded')
            self.binding(model)
            if process.wait(timeout=platform_timeout('runner.iam_opencode.io.3', 2)) != 0:
                raise ValueError('OpenCode execution unavailable')
            text, sessions, finished = [], set(), False
            for line in output.decode('utf-8').splitlines():
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if event.get('sessionID'):
                    sessions.add(event['sessionID'])
                part = event.get('part', {})
                if event.get('type') in ('tool_use', 'error') or part.get('type') == 'tool':
                    raise ValueError('OpenCode tool invocation denied')
                if event.get('type') == 'text':
                    text.append(part.get('text', ''))
                if event.get('type') == 'step_finish':
                    if part.get('reason') != 'stop':
                        raise ValueError('OpenCode proposal incomplete: ' + str(part.get('reason')))
                    finished = True
            if len(sessions) != 1 or not finished or not text:
                raise ValueError('OpenCode session result unverified')
            self.last_session_id = next(iter(sessions))
            return ''.join(text)
        finally:
            if prior_signal is not None:
                signal.signal(signal.SIGTERM, prior_signal)
            # Killing docker's client does not guarantee container termination.
            # Always remove this exact generated container on success or failure.
            try:
                subprocess.run([self.docker, 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=platform_timeout('runner.iam_opencode.io.4', 10), check=False)
            finally:
                if process is not None and process.poll() is None:
                    process.kill()
                    process.wait(timeout=platform_timeout('runner.iam_opencode.io.5', 5))
                if process is not None:
                    for pipe in (process.stdin, process.stdout, process.stderr):
                        if pipe is not None:
                            pipe.close()

    def __call__(self, model, instruction, context, timeout):
        result = self.run(model, instruction + '\nDo not invoke tools. Return exactly one JSON object matching this schema: {"files": {"relative/path.ext": "complete file content"}}. Use the requested file paths as keys inside files. No other top-level keys, markdown or commentary. /no_think\nApproved context:\n' + json.dumps(context) + '\n/no_think', timeout)
        proposal = json.loads(result)
        if not isinstance(proposal, dict) or set(proposal) != {'files'} or not isinstance(proposal['files'], dict):
            raise ValueError('OpenCode file proposal required')
        return proposal


def cleanup_execution(execution_id, docker='docker'):
    """Parent-worker recovery for children terminated before Python cleanup."""
    if not re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', execution_id):
        raise ValueError('Validated execution identity required')
    result = subprocess.run([docker, 'ps', '-aq', '--filter', 'label=auto-pm.purpose=iam-scoped-opencode',
                             '--filter', 'label=auto-pm.execution=' + execution_id], capture_output=True, text=True, timeout=platform_timeout('runner.iam_opencode.io.1', 5), check=True)
    identifiers = result.stdout.split()
    if any(not re.fullmatch(r'[a-f0-9]{12,64}', identifier) for identifier in identifiers):
        raise ValueError('Invalid native container identity')
    if identifiers:
        subprocess.run([docker, 'rm', '-f', *identifiers], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=platform_timeout('runner.iam_opencode.io.2', 10), check=True)
