"""Trusted-side QA transfer after the producer has stopped. The SQLite file is private to the Runner."""
import hashlib
import json
import re
import stat
from pathlib import Path, PurePosixPath
from uuid import uuid4

from .models import SHA
from .execution_profiles import PYTHON, PROFILES
from .store import Fault, digest, encode, now


def screen(content):
    if re.search(rb"-----BEGIN [^\n]*PRIVATE KEY-----|(?:ghp_|sk-)[A-Za-z0-9_-]{20,}", content):
        raise ValueError("Possible credential in artifact")


def prepare(db):
    db.execute("""CREATE TABLE IF NOT EXISTS bundles(
      artifact_id TEXT PRIMARY KEY, project TEXT, wp TEXT, sha TEXT, version INTEGER, hash TEXT,
      manifest TEXT, UNIQUE(project,wp,version))""")
    db.execute("CREATE TABLE IF NOT EXISTS objects(hash TEXT PRIMARY KEY,content BLOB NOT NULL)")
    db.execute("""CREATE TABLE IF NOT EXISTS reports(
      report_id TEXT PRIMARY KEY, artifact_id TEXT REFERENCES bundles(artifact_id),
      stage TEXT, cycle INTEGER, payload TEXT, created_at TEXT)""")
    db.execute("""CREATE TABLE IF NOT EXISTS bundle_execution_profiles(
      artifact_id TEXT PRIMARY KEY REFERENCES bundles(artifact_id), profile TEXT NOT NULL, image TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS test_runs(
      evidence_id TEXT PRIMARY KEY, artifact_id TEXT REFERENCES bundles(artifact_id), image TEXT,
      exit_code INTEGER, log_hash TEXT REFERENCES objects(hash), created_at TEXT)""")
    db.execute("""CREATE TABLE IF NOT EXISTS test_case_results(
      evidence_id TEXT PRIMARY KEY REFERENCES test_runs(evidence_id),bundle_hash TEXT NOT NULL,details TEXT NOT NULL)""")


def regular(path, directory=False):
    s = path.lstat()
    if stat.S_ISLNK(s.st_mode) or getattr(s,"st_file_attributes",0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("Linked entries are forbidden")
    if directory and not stat.S_ISDIR(s.st_mode):
        raise ValueError("Expected a directory")
    if not directory and (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1):
        raise ValueError("Expected a single-link regular file")
    return s


def safe_member(name, profile=PYTHON):
    parts = name.split("/")
    if (len(name)>200 or len(parts)>8 or not all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*",part)
            and not part.endswith(".") and part.split(".")[0].upper() not in
            {"CON","PRN","AUX","NUL",*(f"COM{i}" for i in range(1,10)),*(f"LPT{i}" for i in range(1,10))}
            for part in parts)):
        raise ValueError("Unsafe artifact path")
    if parts[0] != "tests" or len(parts)<3 or parts[1]!="qa":
        raise ValueError("Bundle paths must be under tests/qa")
    if PurePosixPath(name).suffix not in (*profile.extensions, ".json", ".txt", ".csv"):
        raise ValueError("Unexpected file type")


def collect(root, profile=PYTHON):
    root = Path(root)
    regular(root,True)
    entries = {}
    seen = set()
    count = total = 0

    def walk(folder, depth):
        nonlocal count,total
        if depth>8:
            raise ValueError("QA output depth limit")
        for path in sorted(folder.iterdir()):
            count += 1
            if count>128:
                raise ValueError("QA output entry limit")
            if path.is_dir():
                regular(path,True)
                walk(path,depth+1)
                continue
            size = regular(path).st_size
            name = path.relative_to(root).as_posix()
            safe_member(name, profile)
            if name.casefold() in seen or size>262144 or total+size>2097152:
                raise ValueError("Duplicate path or bundle exceeds size limits")
            seen.add(name.casefold())
            data = path.read_bytes()
            if len(data)!=size:
                raise ValueError("Output changed during transfer")
            data.decode("utf-8")
            screen(data)
            entries[name]=data
            total+=size
    walk(root,0)
    if not any(profile.test_path(PurePosixPath(n).name) for n in entries):
        raise ValueError("At least one test module is required")
    return entries


def register_bundle(store, root, project, wp, sha, profile=PYTHON, image=None, *, predecessor=None):
    if not SHA.fullmatch(sha):
        raise ValueError("Exact SHA required")
    files = collect(root, profile)
    manifest = {n:hashlib.sha256(b).hexdigest() for n,b in files.items()}
    fingerprint = digest(manifest if image is None else {"files": manifest, "profile": profile.name, "image": image})
    with store.transaction() as db:
        prepare(db)
        prev=db.execute("SELECT * FROM bundles WHERE project=? AND wp=? ORDER BY version DESC LIMIT 1",
                        (project,wp)).fetchone()
        if predecessor is not None:
            current(db, project, wp, sha, predecessor)
        if prev and (prev["sha"],prev["hash"])==(sha,fingerprint):
            return dict(prev)
        for n,b in files.items():
            db.execute("INSERT OR IGNORE INTO objects VALUES(?,?)",(manifest[n],b))
        aid="bundle_"+uuid4().hex
        db.execute("INSERT INTO bundles VALUES(?,?,?,?,?,?,?)",
                   (aid,project,wp,sha,prev["version"]+1 if prev else 1,fingerprint,encode(manifest)))
        if image is not None:
            db.execute("INSERT INTO bundle_execution_profiles VALUES(?,?,?)", (aid, profile.name, image))
        return dict(db.execute("SELECT * FROM bundles WHERE artifact_id=?",(aid,)).fetchone())


def current(db,project,wp,sha,bundle_hash):
    prepare(db)
    row=db.execute("SELECT * FROM bundles WHERE project=? AND wp=? ORDER BY version DESC LIMIT 1",
                   (project,wp)).fetchone()
    if not row or (row["sha"],row["hash"])!=(sha,bundle_hash):
        raise Fault(409,"stale_or_missing_bundle")
    return row


def bundle_profile(db, bundle):
    binding = db.execute('SELECT profile,image FROM bundle_execution_profiles WHERE artifact_id=?',
                         (bundle['artifact_id'],)).fetchone()
    return (binding['profile'], binding['image']) if binding else (PYTHON.name, None)


def materialize(db, bundle, destination):
    profile = PROFILES[bundle_profile(db, bundle)[0]]
    destination.mkdir(exist_ok=False)
    for name,h in json.loads(bundle["manifest"]).items():
        safe_member(name, profile)
        data=db.execute("SELECT content FROM objects WHERE hash=?",(h,)).fetchone()[0]
        if hashlib.sha256(data).hexdigest()!=h:
            raise ValueError("Stored artifact integrity failure")
        path=destination/name
        path.parent.mkdir(parents=True,exist_ok=True)
        with path.open("xb") as f:
            f.write(data)


def record_report(store, project, wp, sha, bundle_hash, stage, cycle, payload):
    if stage not in ("stage_one","blind","reconciliation") or type(cycle) is not int or cycle<1:
        raise ValueError("Invalid pass or cycle")
    with store.transaction() as db:
        bundle=current(db,project,wp,sha,bundle_hash)
        run=db.execute("SELECT * FROM test_runs WHERE evidence_id=? AND artifact_id=?",
                       (payload["test_output_id"],bundle["artifact_id"])).fetchone()
        if not run:
            raise Fault(409,"test_evidence_missing")
        criteria=payload.get("criteria")
        if not isinstance(criteria,list) or not criteria:
            raise ValueError("Per-criterion evidence is required")
        ids=set()
        for c in criteria:
            if (not isinstance(c.get("id"),str) or not c["id"].strip() or c["id"] in ids or
                c.get("verdict") not in ("pass","fail","not_verifiable","not_applicable") or
                not isinstance(c.get("rationale"),str) or not c["rationale"].strip()):
                raise ValueError("Invalid criterion verdict")
            ids.add(c["id"])
            if c["verdict"]=="pass" and (c.get("evidence_id")!=run["evidence_id"] or run["exit_code"]!=0):
                raise ValueError("Passing criterion requires successful evidence")
        if stage=="reconciliation":
            verified_pair(db,bundle,cycle,payload["blind_report_id"],payload["stage_one_report_id"])
        rid="report_"+uuid4().hex
        db.execute("INSERT INTO reports VALUES(?,?,?,?,?,?)",
                   (rid,bundle["artifact_id"],stage,cycle,encode(payload),now()))
        return rid


def verified_pair(db,bundle,cycle,blind,stage_one):
    for rid,stage in ((blind,"blind"),(stage_one,"stage_one")):
        if not db.execute("SELECT 1 FROM reports WHERE report_id=? AND stage=? AND cycle=? AND artifact_id=?",
                          (rid,stage,cycle,bundle["artifact_id"])).fetchone():
            raise Fault(409,"verified_reports_required")


def verify_integration(store, body):
    try:
        evidence=body['evidence'];criteria=body['criteria'];cycle=evidence.get('cycle',1)
        expected={c['id'] for c in criteria}
        if not expected or len(expected)!=len(criteria) or type(cycle) is not int or cycle<1:
            raise ValueError('exact frozen criteria required')
        with store.transaction() as db:
            bundle=current(db,str(body['projectId']),str(body['workPackageId']),body['sha'],body['bundleHash'])
            verified_pair(db,bundle,cycle,evidence['blind_report_id'],evidence['stage_one_report_id'])
            def verified_run(evidence_id):
                run=db.execute('SELECT * FROM test_runs WHERE evidence_id=? AND artifact_id=?',
                               (evidence_id,bundle['artifact_id'])).fetchone()
                if not run or run['exit_code']!=0:
                    raise Fault(409,'integration_test_evidence_not_passing')
                log=db.execute('SELECT content FROM objects WHERE hash=?',(run['log_hash'],)).fetchone()
                if not log or hashlib.sha256(log[0]).hexdigest()!=run['log_hash']:
                    raise Fault(409,'integration_evidence_integrity_failed')
                return run
            primary=verified_run(evidence['test_output_id'])
            reports=[evidence['stage_one_report_id'],evidence['blind_report_id']]
            if evidence.get('reconciliation_report_id'):
                reports.append(evidence['reconciliation_report_id'])
            matched=False
            seen=set()
            for report_id in reports:
                row=db.execute('SELECT * FROM reports WHERE report_id=? AND artifact_id=? AND cycle=?',
                               (report_id,bundle['artifact_id'],cycle)).fetchone()
                reconciliation = report_id == evidence.get('reconciliation_report_id')
                if not row or reconciliation and row['stage']!='reconciliation':
                    raise Fault(409,'verified_reports_required')
                payload=json.loads(row['payload']);verdicts=payload.get('criteria',[])
                run=verified_run(payload['test_output_id'])
                if run['evidence_id'] in seen or run['image'] != primary['image']:
                    raise Fault(409,'independent_replay_required')
                seen.add(run['evidence_id'])
                if reconciliation and (payload.get('stage_one_report_id')!=reports[0] or payload.get('blind_report_id')!=reports[1]):
                    raise Fault(409,'reconciliation_pair_changed')
                from .qa_coverage import criteria as mapped_criteria
                details=db.execute('SELECT details FROM test_case_results WHERE evidence_id=? AND bundle_hash=?',
                                   (run['evidence_id'],body['bundleHash'])).fetchone()
                mapped=mapped_criteria({'acceptance_criteria':criteria},run['evidence_id'],run['exit_code'],
                                       json.loads(details[0]) if details else None)
                if any(c['verdict']!='pass' for c in mapped):
                    raise Fault(409,'integration_coverage_not_verified')
                matched=matched or run['evidence_id']==primary['evidence_id']
                if ({c['id'] for c in verdicts}!=expected or len(verdicts)!=len(expected) or
                        any(c.get('verdict')!='pass' or c.get('evidence_id')!=run['evidence_id'] for c in verdicts)):
                    raise Fault(409,'integration_criteria_not_accepted')
            if not matched:
                raise Fault(409,'integration_test_evidence_not_linked')
        return {'verified':True,'reference':bundle['artifact_id'],'sha':body['sha'],'reports':reports,
                'testOutputId':primary['evidence_id'],'logHash':primary['log_hash']}
    except (KeyError,ValueError,TypeError) as exc:
        raise Fault(409,'integration_evidence_requires_review') from exc
