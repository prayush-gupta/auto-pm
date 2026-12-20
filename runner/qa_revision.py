"""Runner-only supplemental authoring and optional disposable mutation probe."""
import hashlib
import json
import re
import tempfile
from pathlib import Path

from .evidence import bundle_profile, current, materialize, register_bundle, safe_member, screen
from .execution_profiles import PROFILES
from .qa_coverage import case_receipt, read_mapping


def extend(store, project, wp, sha, original, generate):
    """Generate additions via an authorized author session. Never overwrite a test."""
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory) / 'suite'
        with store.transaction() as db:
            bundle = current(db, project, wp, sha, original)
            name, image = bundle_profile(db, bundle)
            profile = PROFILES[name]
            materialize(db, bundle, root)
        coverage = root/'tests/qa/coverage.json'
        mapping = read_mapping(coverage)
        additions = generate({'bundle': original, 'coverage': json.loads(json.dumps(mapping)),
                              'instruction': 'Return new test modules and additional criterion mappings only.'})
        files = additions['files']
        if not files or not additions['coverage'] or len(files)>64:
            raise ValueError('Additional tests and mappings required')
        for path, content in files.items():
            safe_member(path, profile)
            if not profile.test_path(Path(path).name) or len(content)>262144:
                raise ValueError('Only new tests allowed')
            (root/path).parent.mkdir(exist_ok=True, parents=True)
            with (root/path).open('x', encoding='utf8') as out:
                out.write(content)
        for criterion, tests in additions['coverage'].items():
            if not isinstance(tests, list) or not tests:
                raise ValueError('Named tests required')
            mapping.setdefault(criterion, []).extend(tests)
        coverage.write_text(json.dumps(mapping), encoding='utf8')
        if read_mapping(coverage)!=mapping:
            raise ValueError('Invalid coverage')
        return register_bundle(store, root, project, wp, sha, profile, image, predecessor=original)


def author_additions(store, key, resolve):
    """Runner-only transfer. Never accept inline files from a workspace request."""
    repo, grant = resolve(key)
    binding = hashlib.sha256(json.dumps(grant, sort_keys=True).encode()).hexdigest()
    if grant['role'] != 'author' or grant['key'] != key:
        raise ValueError('An independent author assignment is required')
    with store.transaction() as db:
        row = db.execute('SELECT result FROM independent_sessions WHERE id=? AND binding=?',
                         (key, binding)).fetchone()
        result = json.loads(row[0]) if row and row[0] else {}
        if (result.get('state') != 'completed' or not result.get('supplement')
                or result.get('role') != 'author' or result.get('head') != grant['head']
                or result.get('revision') != grant['revision'] or result.get('key') != key):
            raise ValueError('Missing current author evidence')
        raw = db.execute('SELECT content FROM objects WHERE hash=?', (result['supplement'],)).fetchone()
        if not raw or hashlib.sha256(raw[0]).hexdigest() != result['supplement']:
            raise ValueError('Invalid supplemental artifact')
        additions = json.loads(raw[0])
    proof = grant['proof']
    allowed = {c['id'] for c in proof['criteria']}
    modules = {Path(path).stem for path in additions['files']}
    if (not set(additions['coverage']) <= allowed or not all(isinstance(s,str) for s in additions['files'].values())
            or any(not isinstance(names,list) or not names for names in additions['coverage'].values())
            or {name.split('.')[0] for names in additions['coverage'].values() for name in names} != modules):
        raise ValueError('Supplemental coverage must name the new modules and approved criteria')
    if resolve(key) != (repo, grant):
        raise ValueError('Author binding changed')
    return grant, additions


def extend_author(store, key, resolve):
    grant, additions = author_additions(store, key, resolve)
    proof = grant['proof']
    return extend(store, grant['feature'], proof['workPackageId'], grant['head'],
                  proof['bundleHash'], lambda _: additions)


def replay_author(store, key, resolve):
    """One diagnostic replay inside the claimed session. Never issue delivery proof."""
    from .sandbox import run_tests
    repo, grant = resolve(key)
    proof = grant['proof']
    suite = extend_author(store, key, resolve)
    with store.transaction() as db:
        _, image = bundle_profile(db, suite)
    if resolve(key) != (repo, grant):
        raise ValueError('Author binding changed')
    tested = run_tests(store, repo, grant['feature'], proof['workPackageId'],
                       grant['head'], suite['hash'], image)
    if not tested['container_cleanup_confirmed'] or resolve(key) != (repo, grant):
        raise ValueError('Unconfirmed supplemental replay')
    scope = regression_scope(grant['feature'], proof['workPackageId'], grant['repository'],
                             grant['request']['scope']['execution'], proof['criteria'])
    replay = dict(scope=scope, original=proof['bundleHash'], bundle=suite['hash'], head=grant['head'],
                  evidence=tested['test_output_id'], outcome=tested['outcome'])
    binding = hashlib.sha256(json.dumps(grant, sort_keys=True).encode()).hexdigest()
    with store.transaction() as db:
        current(db, grant['feature'], proof['workPackageId'], grant['head'], suite['hash'])
        row = db.execute('SELECT result FROM independent_sessions WHERE id=? AND binding=?', (key, binding)).fetchone()
        result = json.loads(row[0])
        result['replay'] = replay
        db.execute('UPDATE independent_sessions SET result=? WHERE id=? AND binding=?', (json.dumps(result), key, binding))


def regression_scope(feature, work, repository, execution, criteria):
    return hashlib.sha256(json.dumps([feature, work, repository, execution, criteria], sort_keys=True).encode()).hexdigest()


def reuse_suite(store, job, profile, image):
    """Pin a retained supplemental suite to a new head of this exact approved execution."""
    correlation = job['correlation']
    wp = job['work_package']
    feature, work = wp['project_id'], wp['id']
    scope = regression_scope(feature, work, job['repository']['repository_id'],
                             correlation['qa_regression_execution'], wp['acceptance_criteria'])
    key = correlation['qa_regression_author']
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)/'suite'
        with store.transaction() as db:
            row = db.execute('SELECT result FROM independent_sessions WHERE id=?', (key,)).fetchone()
            receipt = json.loads(row[0]) if row and row[0] else {}
            replay = receipt.get('replay', {})
            if (receipt.get('state') != 'completed' or receipt.get('key') != key or receipt.get('role') != 'author'
                    or replay.get('scope') != scope or replay.get('bundle') != correlation['qa_regression_bundle']
                    or replay.get('outcome') not in ('success', 'tests_failed')):
                raise ValueError('Supplemental regression scope changed')
            bundle = db.execute('SELECT b.* FROM bundles b JOIN test_runs r USING(artifact_id) '
                                'WHERE b.project=? AND b.wp=? AND b.sha=? AND b.hash=? AND r.evidence_id=?',
                                (feature, work, replay['head'], replay['bundle'], replay['evidence'])).fetchone()
            if not bundle or bundle_profile(db, bundle) != (profile.name, image):
                raise ValueError('Regression suite profile changed')
            materialize(db, bundle, root)
        return register_bundle(store, root, feature, work, job['inputs']['commit_sha'], profile, image)


def mutation(store, repo, project, wp, sha, original, image, module, line):
    """Probe one Python boundary operator. This never writes a qualifying test run."""
    from .sandbox import snapshot, require_test_image, check_bundle_profile, execute_sandbox
    require_test_image(image)
    if not re.fullmatch(r'src/(?:\w+/)*\w+\.py', module) or type(line) is not int or line<1:
        raise ValueError('Select a Python source line')
    with tempfile.TemporaryDirectory() as directory:
        base = Path(directory)/'inputs'
        base.mkdir()
        snapshot(repo, sha, base/'src')
        with store.transaction() as db:
            bundle = current(db, project, wp, sha, original)
            profile = PROFILES['python-v1']
            check_bundle_profile(db, bundle, profile, image)
            materialize(db, bundle, base/'suite')
            row = db.execute('SELECT details FROM test_case_results JOIN test_runs USING(evidence_id) '
                             'WHERE artifact_id=? AND exit_code=0 ORDER BY test_runs.rowid DESC LIMIT 1',
                             (bundle['artifact_id'],)).fetchone()
            reference = json.loads(row[0]).get('receipt') if row else None
            if not reference or not reference['cases'] or set(reference['cases'].values())!={'passed'}:
                raise ValueError('A passing named baseline is required')
        target = base/'src'/module
        lines = target.read_bytes().splitlines(keepends=True)
        changed, count = re.subn(rb'([<>])=', rb'\1', lines[line-1])
        if count!=1:
            raise ValueError('Select one boundary comparison')
        lines[line-1] = changed
        target.write_bytes(b''.join(lines))
        code, log, timeout, cleaned, _ = execute_sandbox(
            store, base, profile, image, project, wp, sha, '/qa/suite/tests/qa', 'qa')
        screen(log)
        receipt = case_receipt(log)
        verdict = 'not verifiable'
        if not timeout and cleaned and receipt and receipt['cases'].keys()==reference['cases'].keys():
            states = set(receipt['cases'].values())
            if code==1 and 'failed' in states and states <= {'passed','failed'}:
                verdict = 'killed'
            elif code==0 and states=={'passed'}:
                verdict = 'survived'
        with store.transaction() as db:
            current(db, project, wp, sha, original)
            db.execute("INSERT OR IGNORE INTO objects VALUES(?,?)", (hashlib.sha256(log).hexdigest(), log))
        return dict(head=sha, bundle=original, file=module, line=line, verdict=verdict,
                    log_hash=hashlib.sha256(log).hexdigest())
