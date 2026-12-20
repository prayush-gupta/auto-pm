"""Single-host coordination store. Every state change and its event commit together."""
import hashlib
import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4
from .timeout_policy import seconds as platform_timeout

RETRY_WINDOW = timedelta(hours=12)
# Published n8n workflows have a four-hour execution timeout. Allow their
# finalization requests to finish before releasing an abandoned serial slot.
GROOMING_CLAIM_WINDOW = timedelta(hours=4, minutes=5)

def retry_deadline(original):
    duration = platform_timeout('runner.retry.window')
    if duration is None:
        return None
    try:
        triggered = datetime.fromisoformat(original)
        return triggered + timedelta(seconds=duration) if triggered.tzinfo else None
    except (TypeError, ValueError, OverflowError):
        return None

def retry_window_elapsed(original):
    if platform_timeout('runner.retry.window') is None:
        return False
    deadline = retry_deadline(original)
    return deadline is None or datetime.fromisoformat(now()) >= deadline

RETRY_RECONCILIATION = {"outcome": "reconciliation_required", "reason": "retry_deadline_elapsed_or_unverifiable"}

def now():
    return datetime.now(timezone.utc).isoformat()


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


class Fault(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status = status
        self.code = code


SCHEMA = """
CREATE TABLE IF NOT EXISTS worker_health (
    worker_id TEXT PRIMARY KEY, state TEXT NOT NULL, heartbeat_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_repositories (
    project_id INTEGER PRIMARY KEY, repository_id TEXT UNIQUE NOT NULL,
    path TEXT UNIQUE NOT NULL, workspace_id TEXT NOT NULL, base_sha TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_execution_profiles (
    project_id INTEGER PRIMARY KEY REFERENCES project_repositories(project_id), profile TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_status_maps (
    project_id INTEGER PRIMARY KEY, mapping TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
    run_id TEXT PRIMARY KEY, scope TEXT NOT NULL, request_key TEXT NOT NULL,
    body_hash TEXT NOT NULL, state TEXT NOT NULL, attempt INTEGER NOT NULL,
    result TEXT, updated_at TEXT NOT NULL, UNIQUE(scope, request_key)
);
CREATE TABLE IF NOT EXISTS claim_events (
    event_no INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES claims(run_id),
    attempt INTEGER NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL, reason TEXT
);
CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY, run_id TEXT UNIQUE NOT NULL, request_key TEXT UNIQUE NOT NULL,
    body_hash TEXT NOT NULL, request TEXT NOT NULL, job_type TEXT NOT NULL,
    wp TEXT NOT NULL, state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0,
    fence INTEGER NOT NULL DEFAULT 0, result TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_dispatch_state ON jobs(state);
CREATE TABLE IF NOT EXISTS events (
    job_id TEXT NOT NULL REFERENCES jobs(job_id), sequence INTEGER NOT NULL,
    event_id TEXT UNIQUE NOT NULL, event_type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY(job_id, sequence)
);
CREATE TABLE IF NOT EXISTS execution_authority (
    project_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, enabled INTEGER NOT NULL,
    reason TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS effect_receipts (
    effect_key TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(job_id),
    epoch INTEGER, effect TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL,
    authorized_at TEXT, valid_until TEXT
);
"""


class Store:
    def set_authority(self, project_id, expected_epoch, enabled, reason):
        """Linearizes revocation with admission/start and the whole external effect.

        All effect adapters must use this same store. This is a single-host
        protocol; a remote readiness read is deliberately not a substitute.
        """
        if not reason or not isinstance(enabled, bool):
            raise Fault(400, "authority_reason_required")
        with self.transaction() as db:
            row = db.execute("SELECT * FROM execution_authority WHERE project_id=?", (str(project_id),)).fetchone()
            epoch = row["epoch"] if row else 0
            if epoch != expected_epoch:
                raise Fault(409, "authority_epoch_conflict")
            db.execute("INSERT INTO execution_authority VALUES(?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET epoch=excluded.epoch,enabled=excluded.enabled,reason=excluded.reason,updated_at=excluded.updated_at",
                       (str(project_id), epoch + 1, int(enabled), reason, now()))
            return {"project_id": str(project_id), "epoch": epoch + 1, "enabled": enabled}

    @staticmethod
    def authority_key(project, feature):
        return f'{project}:feature:{feature}' if feature else str(project)

    @staticmethod
    def enrolled(db, project):
        return db.execute("SELECT 1 FROM execution_authority WHERE project_id=? OR project_id GLOB ?",
                          (str(project), str(project)+':feature:*')).fetchone() is not None

    @staticmethod
    def check_authority(db, request):
        project = str(request["work_package"]["project_id"])
        from .personal import check_job, local_request
        if local_request(request):
            return check_job(db, request)
        feature = request.get('correlation', {}).get('feature_id')
        key = Store.authority_key(project, feature)
        row = db.execute("SELECT * FROM execution_authority WHERE project_id=?", (key,)).fetchone()
        # Never bypass a pre-existing legacy hold, or let an unscoped job
        # omit its Feature to escape a sibling's active fence.
        if feature:
            legacy = db.execute("SELECT * FROM execution_authority WHERE project_id=?", (project,)).fetchone()
            if legacy and row:
                raise Fault(409, 'foundation_authority_reconciliation_required')
            row = row or legacy
        elif not row and Store.enrolled(db, project):
            raise Fault(409, 'foundation_feature_identity_required')
        epoch = request.get("correlation", {}).get("foundation_epoch")
        # Once enrolled, removing a flag/token never restores legacy admission.
        if row or epoch is not None:
            if os.getenv('AUTO_PM_FOUNDATION_EXECUTION') != '1' or not row or not row["enabled"] or str(row["epoch"]) != epoch:
                raise Fault(409, "foundation_authority_held")
            deadline=request.get('correlation',{}).get('foundation_valid_until')
            if request.get('correlation',{}).get('foundation_kind')=='feature' and deadline is None and platform_timeout('foundation.retainedAge') is not None:
                raise Fault(409,'foundation_validity_missing')
            if deadline is not None:
                if not isinstance(deadline,str) or not deadline.isascii() or not deadline.isdecimal() or int(datetime.now(timezone.utc).timestamp()*1000)>int(deadline):
                    raise Fault(409,'foundation_authority_expired')
        return row["epoch"] if row else None

    def effect(self, job_id, fence, effect_key, effect, perform):
        """Hold the write lock through the effect, serializing cancel/revoke.

        A crash after the external effect but before its receipt is uncertain:
        adapters must reconcile the deterministic external identity before retry.
        Only verified Git branch creation and immutable Git push are supported.
        """
        if effect not in ("git_branch", "git_push"):
            raise Fault(409, "unsupported_effect_disabled")
        with self.transaction() as db:
            row = self.job_row(db, job_id)
            if row["state"] != "running" or row["fence"] != fence:
                raise Fault(409, "effect_fence_conflict")
            self.assert_job_lease(row)
            request=json.loads(row['request']);authorized_at=now()
            from .personal import local_request, validate_base
            epoch = self.check_authority(db, request)
            if local_request(request):
                if effect != 'git_branch':
                    raise Fault(409, 'local_approval_cannot_push')
                validate_base(db, request)
            prior = db.execute("SELECT * FROM effect_receipts WHERE effect_key=?", (effect_key,)).fetchone()
            if prior:
                if prior["job_id"] != job_id or prior["effect"] != effect:
                    raise Fault(409, "effect_identity_conflict")
                return json.loads(prior["result"])
            result = perform()
            deadline=request.get('correlation',{}).get('foundation_valid_until')
            db.execute("INSERT INTO effect_receipts(effect_key,job_id,epoch,effect,result,at,authorized_at,valid_until) VALUES(?,?,?,?,?,?,?,?)",
                       (effect_key, job_id, epoch, effect, encode(result), now(),authorized_at,deadline))
            self.event(db, job_id, "effect_committed", {"effect": effect, "key": effect_key, "epoch": epoch, "result": result,'authorized_at':authorized_at,'valid_until':deadline})
            return result

    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.transaction() as db:
            version=db.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, 1, 2):
                raise RuntimeError("Unsupported database version")
            from .personal import SCHEMA as LOCAL_SCHEMA
            for sql in (SCHEMA + LOCAL_SCHEMA).split(";"):
                if sql.strip():
                    db.execute(sql)
            effect_columns={row[1] for row in db.execute('PRAGMA table_info(effect_receipts)')}
            for column in ('authorized_at','valid_until'):
                if column not in effect_columns:db.execute('ALTER TABLE effect_receipts ADD COLUMN '+column+' TEXT')
            cols={row[1] for row in db.execute("PRAGMA table_info(jobs)")}
            for column in ("worker","lease_until","heartbeat_at"):
                if column not in cols:
                    db.execute(f"ALTER TABLE jobs ADD COLUMN {column} TEXT")
            db.execute("""CREATE TABLE IF NOT EXISTS outbox(
                delivery_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, sequence INTEGER NOT NULL,
                payload TEXT NOT NULL, delivered_at TEXT, created_at TEXT NOT NULL)""")
            db.execute("PRAGMA user_version=2")
            db.execute("""CREATE TABLE IF NOT EXISTS job_trace_context(
                job_id TEXT PRIMARY KEY REFERENCES jobs(job_id), traceparent TEXT NOT NULL)""")

    @contextmanager
    def transaction(self, *, read_only=False):
        db = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            if read_only:
                db.execute("PRAGMA query_only=ON")
                db.execute("BEGIN")
            else:
                db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    @staticmethod
    def claim_view(row, acquired=False):
        return dict(run_id=row["run_id"], acquired=acquired, state=row["state"],
                    attempt_number=row["attempt"], result=json.loads(row["result"] or "null"))

    @staticmethod
    def claim_event(db, run, reason=None):
        db.execute("""INSERT INTO claim_events(run_id,attempt,state,at,reason)
                      SELECT run_id,attempt,state,updated_at,? FROM claims WHERE run_id=?""",
                   (reason, run))

    def claim(self, scope, key, identity):
        with self.transaction() as db:
            self.reconcile_abandoned_grooming(db)
            body_hash = digest(identity)
            row = db.execute("SELECT * FROM claims WHERE scope=? AND request_key=?", (scope, key)).fetchone()
            if row:
                if row["body_hash"] != body_hash:
                    raise Fault(409, "idempotency_conflict")
                if row["state"] != "retry_authorized":
                    return self.claim_view(row)
                if self.claim_retry_expired(db, row["run_id"]):
                    return self.reconcile_claim(db, row["run_id"])
            if scope=="groom" and db.execute("SELECT 1 FROM claims WHERE scope='groom' AND state='started' LIMIT 1").fetchone():
                raise Fault(409,"grooming_busy")
            if row:
                run = row["run_id"]
                db.execute("UPDATE claims SET state='started',attempt=attempt+1,result=NULL,updated_at=? WHERE run_id=?",
                           (now(), run))
            else:
                run = "stage_" + uuid4().hex
                db.execute("INSERT INTO claims VALUES(?,?,?,?, 'started',1,NULL,?)",
                           (run, scope, key, body_hash, now()))
            self.claim_event(db, run)
            return self.claim_view(self._claim_row(db, run), True)

    def next_idea(self, project_id, ideas, statuses=None, types=None):
        # Selection is advisory. WF-04 acquires the serial slot transactionally in claim().
        with self.transaction() as db:
            self.reconcile_abandoned_grooming(db)
            if db.execute("SELECT 1 FROM claims WHERE scope='groom' AND state='started' LIMIT 1").fetchone():
                return {"state":"busy"}
            for wp,rev in sorted(ideas.items()):
                key=f"ORCH-{wp}:{rev}"
                row=db.execute("SELECT state,result FROM claims WHERE scope='groom' AND request_key=?",(key,)).fetchone()
                # Old failed receipts predate tracker-owned outcomes. Admit one
                # fresh attempt from the current OpenProject handoff, retaining history.
                if row and row["state"] == "failed" and not json.loads(row["result"] or "{}").get("tracker_lifecycle"):
                    key += ":tracker"
                    row=db.execute("SELECT state,result FROM claims WHERE scope='groom' AND request_key=?",(key,)).fetchone()
                if row and row["state"] not in ("retry_authorized", "failed"):
                    continue
                return {"state":"selected","work_package_id":wp,"project_id":project_id,"lock_version":rev,
                        "execution_id":key,"event_id":f"{wp}:{rev}","kind":"event","source":"poll",
                        "event_type":"work_package.backlog_scan","type":(types or {}).get(wp,"User Story"),"status":(statuses or {}).get(wp,"Idea")}
        return {"state":"idle"}

    def reconcile_abandoned_grooming(self, db):
        """Release timed-out owners without replaying potentially applied effects."""
        duration = platform_timeout('runner.grooming.claim')
        if duration is None:
            return
        for row in db.execute("SELECT * FROM claims WHERE scope='groom' AND state='started'").fetchall():
            try:
                started = datetime.fromisoformat(row['updated_at'])
                expired = started.tzinfo is None or datetime.fromisoformat(now()) >= started + timedelta(seconds=duration)
            except (TypeError, ValueError, OverflowError):
                expired = True
            if expired:
                db.execute("UPDATE claims SET state='reconciliation_required',result=?,updated_at=? WHERE run_id=?",
                           (encode({'outcome':'reconciliation_required','reason':'grooming_execution_timeout'}), now(), row['run_id']))
                self.claim_event(db, row['run_id'], 'grooming_execution_timeout')

    @staticmethod
    def _claim_row(db, run):
        row = db.execute("SELECT * FROM claims WHERE run_id=?", (run,)).fetchone()
        if not row:
            raise Fault(404, "claim_not_found")
        return row

    def finish_claim(self, run, attempt, state, result):
        with self.transaction() as db:
            row = self._claim_row(db, run)
            if row["attempt"] != attempt:
                raise Fault(409, "lease_conflict")
            if row["state"] == "started":
                db.execute("UPDATE claims SET state=?,result=?,updated_at=? WHERE run_id=?",
                           (state, encode(result), now(), run))
                self.claim_event(db, run)
            elif (row["state"], row["result"]) != (state, encode(result)):
                raise Fault(409, "invalid_state")
            return self.claim_view(self._claim_row(db, run))

    def authorize_retry(self, run, attempt, reason):
        with self.transaction() as db:
            row = self._claim_row(db, run)
            if row["attempt"] != attempt or row["state"] not in ("failed", "started") or attempt >= 3:
                raise Fault(409, "invalid_state")
            if self.claim_retry_expired(db, run):
                return self.reconcile_claim(db, run)
            db.execute("UPDATE claims SET state='retry_authorized',updated_at=? WHERE run_id=?", (now(), run))
            self.claim_event(db, run, reason)

    @staticmethod
    def claim_retry_expired(db, run):
        event = db.execute("SELECT at FROM claim_events WHERE run_id=? ORDER BY event_no LIMIT 1", (run,)).fetchone()
        return retry_window_elapsed(event["at"] if event else None)

    def reconcile_claim(self, db, run):
        db.execute("UPDATE claims SET state='reconciliation_required',result=?,updated_at=? WHERE run_id=?",
                   (encode(RETRY_RECONCILIATION), now(), run))
        self.claim_event(db, run, RETRY_RECONCILIATION["reason"])
        return self.claim_view(self._claim_row(db, run))

    @staticmethod
    def event(db, job, kind, data):
        seq = db.execute("SELECT COALESCE(MAX(sequence),0)+1 FROM events WHERE job_id=?", (job,)).fetchone()[0]
        db.execute("INSERT INTO events VALUES(?,?,?,?,?,?)",
                   (job, seq, "evt_" + uuid4().hex, kind, now(), encode(data)))

    @staticmethod
    def job_row(db, job):
        row = db.execute("SELECT * FROM jobs WHERE job_id=?", (job,)).fetchone()
        if not row:
            raise Fault(404, "job_not_found")
        return row

    @staticmethod
    def job_deadline(db, job):
        event = db.execute("SELECT at,data FROM events WHERE job_id=? AND event_type='accepted' ORDER BY sequence LIMIT 1",
                           (job,)).fetchone()
        if not event:
            return None
        accepted = retry_deadline(event["at"])
        source = json.loads(event["data"]).get("triggered_at")
        if source is None:
            return accepted
        triggered = retry_deadline(source)
        return min(accepted, triggered) if accepted and triggered else None

    @staticmethod
    def assert_job_lease(row):
        try:
            expiry = datetime.fromisoformat(row['lease_until'])
            valid = expiry.tzinfo is not None and expiry > datetime.fromisoformat(now())
        except (TypeError, ValueError):
            valid = False
        if not valid:
            raise Fault(409, 'job_lease_expired')

    def reconcile_abandoned_jobs(self):
        """Fence expired owners for review; never requeue uncertain effects."""
        recovered = []
        def expired(value):
            try:
                expiry = datetime.fromisoformat(value)
            except (TypeError, ValueError):
                return False  # Indefinite legacy leases need explicit adoption review.
            return expiry.tzinfo is not None and expiry <= datetime.fromisoformat(now())

        # Avoid reserving the writer on every idle poll. Re-read under the
        # writer lock so a heartbeat between discovery and recovery wins.
        with self.transaction(read_only=True) as db:
            leases = db.execute("SELECT lease_until FROM jobs WHERE state='running' AND lease_until IS NOT NULL")
            if not any(expired(row[0]) for row in leases):
                return recovered
        with self.transaction() as db:
            rows = db.execute("SELECT job_id,fence,result,lease_until FROM jobs WHERE state='running' AND lease_until IS NOT NULL").fetchall()
            for row in rows:
                if not expired(row['lease_until']):
                    continue
                result = {'outcome': 'reconciliation_required', 'reason': 'owner_lease_expired',
                          'execution_started': True, 'previous_result': json.loads(row['result'] or 'null')}
                db.execute("""UPDATE jobs SET state='reconciliation_required',fence=fence+1,result=?,updated_at=?,
                    worker=NULL,lease_until=NULL,heartbeat_at=NULL WHERE job_id=? AND fence=? AND state='running'""",
                    (encode(result), now(), row['job_id'], row['fence']))
                self.event(db, row['job_id'], 'reconciliation_required', result)
                recovered.append(row['job_id'])
        return recovered

    def reconcile_expired_job(self, db, row):
        if platform_timeout('runner.retry.window') is None:
            return None
        job = row["job_id"]
        deadline = self.job_deadline(db, job)
        if deadline is not None and datetime.fromisoformat(now()) < deadline:
            return None
        db.execute("""UPDATE jobs SET state='reconciliation_required',fence=fence+1,result=?,updated_at=?,
                      worker=NULL,lease_until=NULL,heartbeat_at=NULL WHERE job_id=?""",
                   (encode(RETRY_RECONCILIATION), now(), job))
        self.event(db, job, "reconciliation_required", RETRY_RECONCILIATION)
        return self.view(self.job_row(db, job))

    def freeze_execution_profile(self, db, body):
        from .execution_profiles import freeze
        freeze(db, body)

    def submit(self, body, verify=None, traceparent=None):
        with self.transaction() as db:
            return self.submit_in_transaction(db, body, verify, traceparent)

    def submit_in_transaction(self, db, body, verify=None, traceparent=None):
        key = body["idempotency_key"]
        hashed = digest(body)
        row = db.execute("SELECT * FROM jobs WHERE request_key=?", (key,)).fetchone()
        if row and row["body_hash"] != hashed:
            raise Fault(409, "idempotency_conflict")
        duplicate = row is not None
        if not duplicate:
            if verify:
                verify(db, body)
            self.check_authority(db, body)
            body = {**body}
            self.freeze_execution_profile(db, body)
            job = "job_" + uuid4().hex
            db.execute("""INSERT INTO jobs(job_id,run_id,request_key,body_hash,request,job_type,
                          wp,state,updated_at) VALUES(?,?,?,?,?,?,?,'queued',?)""",
                       (job, "run_" + uuid4().hex, key, hashed, encode(body), body["job_type"],
                        str(body["work_package"]["id"]), now()))
            triggered_at = body.get("correlation", {}).get("triggered_at")
            self.event(db, job, "accepted", {"state": "queued", **(
                {"triggered_at": triggered_at} if triggered_at is not None else {})})
            if traceparent:
                db.execute("INSERT INTO job_trace_context VALUES(?,?)",(job,traceparent))
            row = self.job_row(db, job)
        return dict(schema_version="1.0", job_id=row["job_id"], run_id=row["run_id"],
                    state=row["state"], duplicate=duplicate)

    def record_worker_health(self, worker_id, state="running"):
        if state not in ("running", "stopped"):
            raise ValueError("Invalid worker health state")
        with self.transaction() as db:
            db.execute("INSERT INTO worker_health VALUES(?,?,?) ON CONFLICT(worker_id) DO UPDATE SET state=excluded.state,heartbeat_at=excluded.heartbeat_at",
                       (worker_id, state, now()))
            db.execute("DELETE FROM worker_health WHERE heartbeat_at<?",
                       ((datetime.now(timezone.utc)-timedelta(days=1)).isoformat(),))

    def worker_health(self):
        with self.transaction() as db:
            row = db.execute("SELECT * FROM worker_health WHERE state='running' ORDER BY heartbeat_at DESC LIMIT 1").fetchone()
        if not row:
            return {"ready": False, "state": "unavailable", "heartbeat_at": None}
        age = (datetime.fromisoformat(now())-datetime.fromisoformat(row["heartbeat_at"])).total_seconds()
        ready = 0 <= age <= 30
        return {"ready": ready, "state": "running" if ready else "stale", "heartbeat_at": row["heartbeat_at"]}

    def interrupt_queued_job(self, job, fence, error_type, detail=None):
        """Record a pre-start failure without claiming execution or replaying effects."""
        result = {"outcome": "failed_unknown", "code": "worker_preflight_failed",
                  "execution_started": False, "error_type": error_type,
                  "error": detail or "Runner could not start this job. Check its model, repository and execution authority, then resume."}
        with self.transaction() as db:
            row = self.job_row(db, job)
            if row["state"] != "queued" or row["fence"] != fence:
                return None
            db.execute("UPDATE jobs SET state='interrupted',fence=fence+1,result=?,updated_at=? WHERE job_id=?",
                       (encode(result), now(), job))
            self.event(db, job, "interrupt", {"state": "interrupted", "attempt_number": row["attempt"], "result": result})
            payload = encode({"job_id": job, "action": "interrupt", "attempt": row["attempt"], "result": result})
            if not row['wp'].startswith('local-'):
                db.execute("INSERT INTO outbox VALUES(?,?,?,?,NULL,?)",
                           ("dlv_"+uuid4().hex, job, row["attempt"], payload, now()))
            return self.view(self.job_row(db, job))

    def transition(self, job, action, fence=0, result=None, *, require_resume_attestation=False):
        """The trusted worker stops each step before reporting pause/finish/interruption."""
        transitions = {
            "start": ({"queued"}, "running"), "pause": ({"running"}, "paused"),
            "interrupt": ({"running"}, "interrupted"), "finish": ({"running"}, "finished"),
            "resume": ({"paused","interrupted"}, "running"), "close": ({"paused","interrupted"}, "finished"),
            "cancel": ({"queued","paused","interrupted","cancelled","running"}, "cancelled")
        }
        allowed, target = transitions[action]
        with self.transaction() as db:
            row = self.job_row(db, job)
            if action == "cancel" and row["state"] == "cancelled":
                return self.view(row)
            if row["fence"] != fence:
                raise Fault(409, "lease_conflict")
            if row["state"] not in allowed:
                raise Fault(409, "invalid_state")
            if row['state'] == 'running' and action != 'cancel':
                self.assert_job_lease(row)
            from .personal import local_request
            request = json.loads(row["request"])
            if action in ("start", "resume") or action == "finish" and local_request(request):
                self.check_authority(db, request)
                expired = self.reconcile_expired_job(db, row)
                if expired:
                    return expired
            previous_result = json.loads(row["result"] or "null") or {}
            preflight_resume = (action == "resume" and row["state"] == "interrupted"
                                and row["attempt"] == 0
                                and previous_result.get("code") == "worker_preflight_failed"
                                and previous_result.get("execution_started") is False)
            if action == "resume" and require_resume_attestation and not preflight_resume:
                raise Fault(409, "worker_attestation_required")
            if action == "resume" and row["job_type"].startswith("qa_") and not preflight_resume:
                raise Fault(409, "qa_requires_fresh_submission")
            if action == "close":
                result = {"outcome": "failed_unknown"}
            if preflight_resume:
                target = "queued"
            attempt = row["attempt"] + int(action == "start" or (action == "resume" and row["state"] == "interrupted" and not preflight_resume))
            if attempt > json.loads(row["request"])["policy"]["max_attempts"]:
                raise Fault(409, "attempt_limit")
            from .job_leases import ownership, started
            scope = ownership(self, job)
            running = target == 'running'
            heartbeat = now() if running else None
            duration = platform_timeout('runner.worker.lease')
            if duration is None:
                raise RuntimeError('Runner ownership lease must be finite')
            lease = (datetime.fromisoformat(heartbeat)+timedelta(seconds=duration)).isoformat() if running else None
            worker = scope['worker'] if running and scope is not None else None
            db.execute("""UPDATE jobs SET state=?,attempt=?,fence=fence+1,result=?,updated_at=?,
                          heartbeat_at=?,lease_until=?,worker=? WHERE job_id=?""",
                       (target, attempt, encode(result), now(), heartbeat, lease, worker, job))
            if running:
                started(self, job, row['fence']+1)
            self.event(db, job, action, {"state": target, "attempt_number": attempt, "result": result})
            if action in ("finish","interrupt","cancel") and not local_request(request):
                payload=encode({"job_id":job,"action":action,"attempt":attempt,"result":result})
                db.execute("INSERT INTO outbox VALUES(?,?,?,?,NULL,?)",
                           ("dlv_"+uuid4().hex, job, attempt, payload, now()))
            return self.view(self.job_row(db, job))

    def heartbeat(self, job, worker, fence):
        with self.transaction() as db:
            row=self.job_row(db, job)
            if row["fence"]!=fence:
                raise Fault(409,"lease_conflict")
            if row["state"]!="running":
                raise Fault(409,"invalid_state")
            self.assert_job_lease(row)
            from .personal import local_request
            request = json.loads(row["request"])
            if local_request(request):
                self.check_authority(db, request)
            from .job_leases import ownership
            scope = ownership(self, job)
            if scope is not None and scope['fence'] == fence:
                worker = scope['worker']
            current=row["worker"] if "worker" in row.keys() else None
            if current and current!=worker:
                raise Fault(409,"lease_conflict")
            stamp=now()
            duration=platform_timeout('runner.worker.lease')
            lease=(datetime.fromisoformat(stamp)+timedelta(seconds=duration)).isoformat() if duration is not None else None
            db.execute("UPDATE jobs SET worker=?,heartbeat_at=?,lease_until=?,updated_at=? WHERE job_id=?",
                       (worker, stamp, lease, stamp, job))
            return self.view(self.job_row(db, job))

    def ack_delivery(self, delivery_id):
        with self.transaction() as db:
            row=db.execute("SELECT * FROM outbox WHERE delivery_id=?",(delivery_id,)).fetchone()
            if not row or json.loads(row["payload"]).get("kind") == "local_outline_publication":
                raise Fault(404,"delivery_not_found")
            if row["delivered_at"]:
                return {"delivery_id":delivery_id,"duplicate":True}
            db.execute("UPDATE outbox SET delivered_at=? WHERE delivery_id=?",(now(), delivery_id))
            return {"delivery_id":delivery_id,"duplicate":False}

    @staticmethod
    def view(row):
        request = json.loads(row["request"])
        return {"schema_version": "1.0", "job_id": row["job_id"], "run_id": row["run_id"],
                "tracker_project_id": request["work_package"]["project_id"],
                "feature_id": request.get("correlation", {}).get("feature_id"),
                "binding_revision": request.get("correlation", {}).get("binding_revision"),
                "repository_id": (request.get("repository") or {}).get("repository_id"),
                "job_type": row["job_type"], "state": row["state"], "work_package_id": row["wp"],
                "attempt_number": row["attempt"], "fencing_token": row["fence"],
                "result": json.loads(row["result"] or "null"), "updated_at": row["updated_at"]}
