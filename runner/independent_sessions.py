"""Trusted Runner API. Resolve grants from retained authority, never HTTP fields."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
from uuid import uuid4

from . import integration_cli as cli
from .sandbox import stage_container, snapshot, remove_container, remove_volume
from .store import Fault

ROLES = {'review', 'quality', 'functional', 'defect', 'author', 'comparison',
         'reconciliation', 'improvement', 'investigation', 'evidence'}


def source_lines(path):
    data = path.read_bytes()
    return 0 if b'\0' in data else data.count(b'\n') + int(bool(data) and not data.endswith(b'\n'))


def report(event, lines=None, *, author=False):
    """Retain only constrained references. Free-form findings require independent review."""
    if event.get('type') != 'text':
        return None
    part = event.get('part')
    text = part.get('text') if isinstance(part, dict) else None
    if not isinstance(text, str) or len(text) > 8192:
        return None
    try:
        value = json.loads(text)
    except ValueError:
        return None
    if not isinstance(value, dict) or value.get('status') not in (
            'passed', 'failed', 'not verifiable', 'human review required'):
        return None
    refs = value.get('references')
    if not isinstance(refs, list) or not 1 <= len(refs) <= 32:
        return None
    if not all(isinstance(ref, str) and re.fullmatch(r'[a-zA-Z0-9_.-]{1,64}(?:/[a-zA-Z0-9_.-]{1,64}){0,8}:[1-9][0-9]{0,6}', ref)
               and '..' not in ref and not re.search(r'(?i)token|secret|password|credential|[a-z0-9_-]{28}', ref)
               for ref in refs):
        return None
    result = {'status': value['status'], 'references': refs}
    if lines is None:
        return result
    for ref in refs:
        path, number = ref.split(':')
        if lines.get(path, 0) < int(number):
            return None
    if author:
        additions = value.get('additions')
        if not isinstance(additions, dict) or set(additions) != {'files', 'coverage'}:
            return None
        if not all(isinstance(v, dict) and v for v in additions.values()):
            return None
    # Only structured reports can reach Workspace. Reject unrecognized fields.
    if set(value) != {'status', 'references', 'criteria', 'findings'} | ({'additions'} if author else set()):
        return None
    if not isinstance(value['criteria'], list) or not isinstance(value['findings'], list):
        return None
    if re.search(r'(?i)bearer\s|private key|password\s*[:=]|api[_-]?key\s*[:=]|(?:sk-|ghp_)[\w-]{12}', text):
        return None
    return value


def runtime(grant):
    if grant.get('provider') != 'executor.codex':
        return cli.local_provider(grant)
    approved = grant.get('correlation', {}).get('subscription') or {}
    policy = grant.get('policy', {})
    if (grant.get('role') not in ROLES - {'author', 'comparison'}
            or grant.get('version') not in ('0.175.0', '0.176.0')
            or policy.get('allowed_providers') != ['codex'] or policy.get('cloud_authorized') is not True
            or policy.get('max_cost_usd') != 0 or policy.get('max_attempts') != 1
            or not approved.get('connectionId') or approved.get('connectionId') != grant.get('request', {}).get('executor', {}).get('connectionId')
            or approved.get('subscription') is not True or approved.get('sourceApproved') is not True
            or any(approved.get(k) != grant[k] for k in ('project', 'feature', 'head', 'key', 'model'))
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,99}', grant['model'])):
        raise Fault(403, 'independent_subscription_required')
    return 'codex'


def command(grant, name):
    role = grant['role']
    if grant['provider'] == 'executor.codex':
        runtime(grant)
        image, opts = cli.profile('codex', grant['project'])
        prompt = grant['brief']
        if not isinstance(prompt, str) or not 0 < len(prompt) <= 12000 or '\0' in prompt:
            raise Fault(409, 'invalid_session_brief')
        opts += ['--mount', f'type=volume,source={name},target=/work,readonly,volume-nocopy', '--workdir', '/work']
        args = ['-a', 'never', 'exec', '--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
                '--sandbox', 'read-only', '--cd', '/work', '--model', grant['model'], '--', prompt]
        command = cli.container(image, opts, 'codex', args, grant['seconds'], name)
        # Require the approved CLI and subscription inside the same pinned image.
        pos = command.index('autopm-runner') - 1
        command[pos] = (
            'export CODEX_HOME=/provider-auth/.codex; '
            'test "$(codex --version)" = "codex-cli ' + grant['version'] + '" && '
            'codex login status 2>&1 | grep -Fxq "Logged in using ChatGPT" && exec "$@"')
        return image, command
    if role not in ROLES or grant['provider'] != 'executor.opencode':
        raise Fault(409, 'independent_executor_unavailable')
    image, opts = cli.profile('opencode', grant['project'])
    opts = opts + cli.model_options(grant, grant['version'] == '2.1.3')
    prompt = grant['brief']
    if not isinstance(prompt, str) or not 0 < len(prompt) <= 12000 or '\0' in prompt:
        raise Fault(409, 'invalid_session_brief')
    if role != 'comparison':
        prompt += (' Return a final JSON object with status (passed, failed, not verifiable, human review required)'
                   ' and references (array of repository paths with line numbers such as src/app.py:12).')
        if role == 'author':
            prompt += (' Use /tests only for scratch files. Also include additions in the final JSON: '
                       '{"files":{"tests/qa/test_name.py":"full source"},"coverage":{"criterion ID":["test_name.Class.test_method"]}}. '
                       'Supply only new modules. Do not modify existing tests.')
    args = ['run', '--pure', '--format', 'json', '--dir', '/work', '--model',
            cli.local_provider(grant) + '/' + grant['model'], '--', prompt]
    if grant['version'] == '2.1.3':
        args = ['run', '--standalone', '--format', 'json', '--model', cli.local_provider(grant) + '/' + grant['model'], '--', prompt]
    elif grant['version'] != '1.19.6':
        raise Fault(409, 'independent_version_unsupported')
    source = f'type=volume,source={name},target=/work,volume-nocopy'
    if role != 'comparison':
        source += ',readonly'
    opts += ['--mount', source, '--workdir', '/work']
    if role == 'author':
        opts += ['--mount', f'type=volume,source={name}-tests,target=/tests,volume-nocopy']
    return image, cli.container(image, opts, 'opencode', args, grant['seconds'], name)


def reconcile(store, key, resolve):
    """After worker loss, fence the retained attempt before a new approval.

    The caller must establish loss of the old worker first. Never adopt its
    files as a successful assessment or infer success from container absence.
    """
    _, grant = resolve(key)
    binding = hashlib.sha256(json.dumps(grant, sort_keys=True).encode()).hexdigest()
    with store.transaction() as db:
        row = db.execute('SELECT * FROM independent_sessions WHERE id=? AND binding=?',
                         (key, binding)).fetchone()
        if not row or grant['key'] != key:
            raise Fault(409, 'independent_scope_changed')
        prior = json.loads(row['result']) if row['result'] else {}
        if prior and prior.get('state') != 'unknown':
            return prior
        name = row['container']
        if not re.fullmatch('autopm-independent-[0-9a-f]{32}', name):
            raise Fault(409, 'independent_container_changed')
    if (not all(remove_container(name + suffix, 4) for suffix in ('', '-broker', '-input'))
            or not remove_volume(name, 4) or (grant['role'] == 'author' and not remove_volume(name + '-tests', 4))):
        return {'key': key, 'state': 'unknown'}
    result = {**prior, 'key': key, 'environment': name, 'state': 'cancelled'}
    with store.transaction() as db:
        db.execute('UPDATE independent_sessions SET result=? WHERE id=? AND binding=? AND result IS ?',
                   (json.dumps(result), key, binding, row['result']))
        return json.loads(db.execute('SELECT result FROM independent_sessions WHERE id=?', (key,)).fetchone()[0])


def prepare_review(store, repo, grant, tree, result):
    from .evidence import verify_integration, current, materialize, bundle_profile
    from .sandbox import run_tests
    from .qa_coverage import recorded_criteria
    proof = grant['proof']
    project, work, head, digest = (proof[k] for k in ('projectId', 'workPackageId', 'sha', 'bundleHash'))
    if (project, head, digest) != (grant['feature'], grant['head'], grant['revision']['bundle']):
        raise Fault(409, 'independent_evidence_scope')
    result['verified'] = verify_integration(store, proof)
    if grant['role'] not in ('quality', 'author', 'functional'):
        return
    with store.transaction() as db:
        bundle = current(db, project, work, head, digest)
        _, image = bundle_profile(db, bundle)
        materialize(db, bundle, tree / '.autopm-suite')
    if grant['role'] == 'functional':
        tested = run_tests(store, repo, project, work, head, digest, image)
        wp = dict(project_id=project, id=work, acceptance_criteria=proof['criteria'])
        rows = recorded_criteria(store, wp, tested['test_output_id'], tested['exit_code'])
        result['functional'] = dict(outcome=tested['outcome'], evidence=tested['test_output_id'], criteria=rows)


def launch(store, key, resolve, cancelled, *, infer=None):
    """resolve(key) must return (owned repository path, complete current approved grant).

    Caller supplies a bounded revocation check and consumes quarantined volumes
    through a separate validator. Never mount untrusted output on the host.
    """
    grant_key = re.fullmatch('[a-f0-9]{64}', key)
    if not grant_key:
        raise Fault(400, 'invalid_session_key')
    repo, grant = resolve(key)
    grant = json.loads(json.dumps(grant))
    head, seconds = grant['head'], grant['seconds']
    if (not cli.SHA.fullmatch(head) or type(seconds) is not int or not 1 <= seconds <= (1800 if grant.get('provider') == 'executor.opencode' else 120)
            or not all(cli.UUID.fullmatch(grant[k]) for k in ('project', 'feature'))
            or not grant['repository'] or grant['key'] != key or grant['publication'] is not False):
        raise Fault(403, 'independent_grant_invalid')
    provider = runtime(grant)
    fingerprint = hashlib.sha256(json.dumps(grant, sort_keys=True).encode()).hexdigest()
    name = 'autopm-independent-' + uuid4().hex
    with store.transaction() as db:
        db.execute('''CREATE TABLE IF NOT EXISTS independent_sessions(
            id TEXT PRIMARY KEY, binding TEXT NOT NULL, container TEXT NOT NULL, result TEXT)''')
        row = db.execute('SELECT * FROM independent_sessions WHERE id=?', (key,)).fetchone()
        if row:
            if row['binding'] != fingerprint:
                raise Fault(409, 'independent_scope_changed')
            return json.loads(row['result']) if row['result'] else {'key': key, 'state': 'unknown'}
        db.execute('INSERT INTO independent_sessions VALUES(?,?,?,NULL)', (key, fingerprint, name))
    start = time.monotonic()
    result = {'runtime': provider, 'key': key, 'state': 'unknown', 'head': head, 'role': grant['role'],
              'environment': name, 'requestedModel': grant['model'], 'events': []}

    def check():
        try:
            revoked = cancelled() or resolve(key) != (repo, grant)
        except Fault:
            revoked = True
        if revoked:
            return 'cancelled'
        if time.monotonic() - start >= seconds:
            return 'timeout'

    process = relay = None
    try:
        image, args = command(grant, name)
        with tempfile.TemporaryDirectory() as directory:
            tree = Path(directory) / 'source'
            snapshot(repo, head, tree)
            forbidden = {'.codex', '.opencode', 'opencode.json', 'opencode.jsonc', '.mcp.json', '.autopm-history'}
            if any(f.name.lower() in forbidden or f.name.lower().startswith('.env') for f in tree.rglob('*')):
                raise Fault(409, 'independent_repository_configuration')
            if grant.get('history') is True:
                # Only the approved commit and its parent IDs. No remotes, refs or config.
                history = cli.git(repo, ['show', '-s', '--format=%H %P', head])
                if history.returncode or not history.stdout.startswith(head):
                    raise Fault(409, 'independent_history_unavailable')
                (tree / '.autopm-history').write_text(history.stdout)
            if grant.get('proof'):
                if check():
                    raise Fault(409, 'independent_revoked')
                prepare_review(store, repo, grant, tree, result)
            lines = {f.relative_to(tree).as_posix(): source_lines(f)
                     for f in tree.rglob('*') if f.is_file()}
            stage_container(None, tree, name, image)
        state = check()
        if not state:
            if (grant.get('correlation') or {}).get('local_runtime'):
                from .opencode_relay import Relay
                relay = Relay(name, infer)
                relay.start(args)
            process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                       stderr=subprocess.DEVNULL)
            while True:
                try:
                    output = process.communicate(timeout=.5)[0]
                    break
                except subprocess.TimeoutExpired as exc:
                    state = check()
                    if state or len(exc.output or b'') > 2**21:
                        state = state or 'failed'
                        break
            if not state:
                state = check()
            if not state and not process.returncode and len(output) <= 2**21:
                records = [json.loads(line) for line in output.splitlines()]
                events = [cli.projected(record) for record in records]
                final = next((record for record in reversed(records)
                              if isinstance(record, dict) and record.get('type') == 'text'), None)
                if provider == 'codex':
                    message = next((r['item'] for r in reversed(records)
                                    if r.get('type') == 'item.completed' and isinstance(r.get('item'), dict)
                                    and r['item'].get('type') == 'agent_message'), None)
                    final = {'type': 'text', 'part': message}
                checked = report(final, lines, author=grant['role']=='author') if final else None
                if checked:
                    result.update(report=checked, repository=grant['repository'], project=grant['project'],
                                  feature=grant['feature'], provider=grant['provider'], revision=grant.get('revision'))
                sessions = {e['sessionID'] for e in events if e.get('sessionID')}
                result['events'] = events[-32:]
                if provider == 'codex':
                    threads = {e['thread_id'] for e in events if e.get('thread_id') and e.get('type') == 'thread.started'}
                    if (len(threads) == 1 and events[-1].get('type') == 'turn.completed'
                            and not any(e.get('type') in ('error', 'turn.failed') for e in events)):
                        result.update(session=threads.pop(), evidence=hashlib.sha256(output).hexdigest())
                        state = 'completed'
                elif (len(sessions) == 1 and not any(e.get('type') == 'error' for e in events)
                        and events[-1].get('type') == 'step_finish' and events[-1].get('part') == {'reason': 'stop'}):
                    result.update(session=sessions.pop(), evidence=hashlib.sha256(output).hexdigest())
                    state = 'completed'
        result['state'] = state or 'failed'
    finally:
        clean = remove_container(name, 4) and remove_container(name + '-input', 4)
        if process:
            if process.poll() is None:
                process.kill()
            process.wait()
            process.stdout.close()
        if relay:
            relay.close()
        clean = remove_volume(name, 4) and clean
        if grant['role'] == 'author':
            clean = remove_volume(name + '-tests', 4) and clean
        if not clean:
            result['state'] = 'unknown'
        result['durationMs'] = int((time.monotonic() - start) * 1000)
        with store.transaction() as db:
            additions = result.get('report', {}).pop('additions', None)
            if additions and result['state'] == 'completed' and result.get('verified'):
                from .evidence import screen
                raw = json.dumps(additions, sort_keys=True, ensure_ascii=False).encode()
                screen(raw)
                result['supplement'] = hashlib.sha256(raw).hexdigest()
                db.execute('INSERT OR IGNORE INTO objects VALUES(?,?)', (result['supplement'], raw))
            db.execute('UPDATE independent_sessions SET result=? WHERE id=? AND result IS NULL', (json.dumps(result), key))
            stored = db.execute('SELECT result FROM independent_sessions WHERE id=?', (key,)).fetchone()
    return json.loads(stored[0])
