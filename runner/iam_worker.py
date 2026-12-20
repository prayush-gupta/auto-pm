"""One isolated scoped execution per process; no shared human/admin credentials."""
from .timeout_policy import seconds as platform_timeout
import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from .iam import AuthorityClient, ScopedStore, ACTIONS


def execute_scoped(store, job_id, repos=None, model=None, generate=None, knowledge=None):
    from .worker import execute
    from .opencode import generate as local_generate
    with store.transaction() as db:
        request = json.loads(store.job_row(db, job_id)['request'])
    store.check_request(request)  # Revalidate after every worker restart.
    repos = {key: Path(value) for key, value in (repos or {}).items() if key in store.scope['repositoryIds']}
    if request.get('repository') and request['repository']['repository_id'] not in repos:
        raise ValueError('Qualified project repository required')

    if request.get('key_id') and (os.getenv('AUTO_PM_IAM_OPENCODE') == '1' or os.getenv('AUTO_PM_OPENCODE')):
        raise ValueError('OpenCode is local-only. Choose a native Ollama model for this agent.')
    if request.get('key_id') and os.getenv('AUTO_PM_PROJECT_PROMPT_RUNNER_EXECUTION') != '1':
        raise ValueError('Closed scoped Runner models require the authenticated project-prompt broker path')
    selected_generate=generate or local_generate
    if generate is None and os.getenv('AUTO_PM_IAM_OPENCODE') == '1':
        from .iam_opencode import OpenCodeGenerator
        selected_generate=OpenCodeGenerator(lambda:store.check_request(request), os.environ['AUTO_PM_IAM_OPENCODE_BINARY'])
    if os.getenv('AUTO_PM_PROJECT_PROMPT_RUNNER_EXECUTION') == '1' and request['job_type'] in ('develop', 'remediate', 'qa_stage_one'):
        def scoped_generate(model, instruction, context, timeout):
            return store.authority.generate(store.token, store.scope['executionId'], store.scope['resourceId'],
                                            request, job_id, context, timeout)
        selected_generate = scoped_generate
    if knowledge is not None:
        from .intelligence import with_intelligence
        selected_generate=with_intelligence(selected_generate, knowledge, lambda:store.check_request(request))

    def guarded_generate(*args, **kwargs):
        store.check_request(request)
        result = selected_generate(*args, **kwargs)
        store.check_request(request)
        return result
    return execute(store, job_id, repos=repos, model=model, generate=guarded_generate)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True)
    parser.add_argument('--execution', required=True)
    parser.add_argument('--resource', required=True)
    parser.add_argument('--job', required=True)
    parser.add_argument('--authority', required=True)
    parser.add_argument('--child', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    # Pipe input avoids bearer tokens in argv, process listings and SQLite.
    credential = sys.stdin.readline(16386).strip()
    authority = AuthorityClient(args.authority)
    scope = authority.check(credential, args.execution, 'execution.output', args.resource)
    store = ScopedStore(args.root, scope, authority, credential)
    with store.transaction() as db:
        request = json.loads(store.job_row(db, args.job)['request'])
    store.check_request(request)
    if args.child:
        from .worker import repositories
        print(json.dumps(execute_scoped(store, args.job, repos=repositories())))
        return
    environment = {key: value for key, value in os.environ.items() if key in
                   {'PATH', 'PYTHONPATH', 'LANG', 'SYSTEMROOT', 'WINDIR', 'AUTO_PM_DB', 'AUTO_PM_TIMEOUT_POLICY_FILE', 'AUTO_PM_REPOS', 'AUTO_PM_TEST_IMAGE', 'AUTO_PM_MODEL', 'AUTO_PM_IAM_OPENCODE', 'AUTO_PM_IAM_OPENCODE_BINARY', 'AUTO_PM_PROJECT_PROMPT_RUNNER_EXECUTION'}}
    for name in ('tmp', 'home', 'cache', 'artifacts'):
        (store.directory / name).mkdir(mode=0o700, exist_ok=True)
    environment.update({'TMPDIR': str(store.directory / 'tmp'), 'TEMP': str(store.directory / 'tmp'),
                        'TMP': str(store.directory / 'tmp'), 'HOME': str(store.directory / 'home'),
                        'XDG_CACHE_HOME': str(store.directory / 'cache'), 'XDG_DATA_HOME': str(store.directory / 'home'),
                        'AUTO_PM_IAM_RUNNER': '1'})
    child = subprocess.Popen([sys.executable, '-m', 'runner.iam_worker', *sys.argv[1:], '--child'],
                             stdin=subprocess.PIPE, env=environment, cwd=Path(__file__).resolve().parent.parent,
                             start_new_session=True, text=True)
    child.stdin.write(credential + '\n')
    child.stdin.close()
    try:
        while child.poll() is None:
            time.sleep(1)
            store.check_request(request)
            with store.transaction() as db:
                if store.job_row(db, args.job)['state'] == 'cancelled':
                    raise ValueError('Execution cancelled')
    except BaseException:
        if os.getenv('AUTO_PM_IAM_OPENCODE') == '1':
            from .iam_opencode import cleanup_execution
            try:
                cleanup_execution(scope['executionId'])
            except Exception:
                print('Native container termination unverified', file=sys.stderr)
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=platform_timeout('runner.iam_worker.io.1', 2))
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
        with store.transaction() as db:
            row = store.job_row(db, args.job)
        if row['state'] in ('queued', 'running', 'paused', 'interrupted'):
            store.transition(args.job, 'cancel', row['fence'])
        raise
    if child.returncode:
        raise SystemExit(child.returncode)


if __name__ == '__main__':
    main()
