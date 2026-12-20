"""Optional Outline projection of a signed-in owner's locally approved plan."""
import json
import os
import re
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID, uuid4

from .evidence import screen
from .personal import expires, owner, work_row
from .store import Fault, digest, encode, now
from .timeout_policy import seconds

KIND = 'local_outline_publication'


def configuration(origin, collection, token_env):
    url = urlsplit(origin)
    if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password
            or url.path not in ('', '/') or url.query or url.fragment
            or url.scheme == 'http' and url.hostname not in ('localhost', '127.0.0.1', '::1')
            or not re.fullmatch(r'[A-Z][A-Z0-9_]{2,120}', token_env)):
        raise ValueError('Configure a trusted Outline origin, collection UUID and token environment variable')
    return {'origin': origin.rstrip('/'), 'collection': str(UUID(collection)), 'token_env': token_env}


def view(db, job):
    rows = db.execute('''SELECT payload FROM outbox WHERE job_id=? AND json_extract(payload,'$.kind')=?
                      ORDER BY created_at''', (job, KIND)).fetchall()
    public = []
    for row in rows:
        data = json.loads(row['payload'])
        status = data['status']
        if status == 'sending' and data['lease_until'] <= now():
            status = 'reconciliation_required'
        public.append({**{k: data[k] for k in ('id','input_hash','destination','requested_by','receipt','error')},
                       'status': status})
    return public


def current_approval(db, policy, work, approval_id):
    approval = db.execute('SELECT * FROM local_approvals WHERE id=? AND work_id=?', (approval_id, work['id'])).fetchone()
    if (not approval or approval['revision'] != work['revision'] or approval['input_hash'] != work['input_hash']
            or approval['policy_epoch'] != policy['epoch']):
        raise Fault(409, 'local_publication_requires_current_approval')
    return approval


def queue(db, policy, work_id, approval_id, expected_destination, input_hash):
    work = work_row(db, policy['project_id'], work_id)
    approval = current_approval(db, policy, work, approval_id)
    config = json.loads(policy['outline_settings'] or 'null')
    if not config:
        raise Fault(409, 'outline_destination_unconfigured')
    destination = {k: config[k] for k in ('origin','collection')}
    if expected_destination != destination or input_hash != approval['input_hash']:
        raise Fault(409, 'local_publication_review_changed')
    plan = json.loads(approval['input'])
    screen(encode(plan).encode())
    identifier = str(UUID(hex=digest([work_id, work['revision'], input_hash, destination])[:32]))
    existing = db.execute('SELECT job_id FROM outbox WHERE delivery_id=?', (identifier,)).fetchone()
    if not existing:
        data = {'kind': KIND, 'id': identifier, 'document_id': identifier, 'work_id': work_id,
                'project': policy['public_id'], 'approval': approval_id, 'input_hash': input_hash,
                'destination': destination, 'requested_by': policy['owner'], 'policy_epoch': policy['epoch'],
                'status': 'pending', 'owner': None, 'lease_until': '', 'receipt': None, 'error': None}
        db.execute('INSERT INTO outbox VALUES (?,?,0,?,NULL,?)', (identifier, approval['develop_job'], encode(data), now()))
    return view(db, existing['job_id'] if existing else approval['develop_job'])


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def outline(config, action, body, token):
    # Kept separate from the approval transaction. Never follow a redirect with a credential.
    req = Request(config['origin'] + '/api/' + action, data=encode(body).encode(), method='POST',
                  headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    try:
        with build_opener(NoRedirect).open(req, timeout=seconds('workspace.reporting.publication.request.1')) as response:
            raw = response.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                raise ValueError('Outline response too large')
            return json.loads(raw)['data']
    except HTTPError as error:
        if error.code == 404 and action == 'documents.info':
            return None
        raise


def document_body(plan, record):
    return (f"{plan['scope']}\n\n## Acceptance checks\n\n"
            + '\n'.join('- ' + check for check in plan['checks'])
            + f"\n\nLocally approved by {record['approved_by']}.\n"
            + f"Execution profile `{plan['profile']}`. Base `{plan['base_sha']}`.\n"
            + f"\nAuto-PM approval {record['approval']} / {record['input_hash']}\n")


def settle(db, identifier, attempt, *, status, error=None, receipt=None, clear_owner=True):
    row = db.execute('SELECT payload FROM outbox WHERE delivery_id=?', (identifier,)).fetchone()
    current = json.loads(row['payload']) if row else {}
    if current.get('owner') != attempt or current['lease_until'] <= now():
        raise Fault(409, 'local_publication_ownership_lost')
    current.update(status=status, error=error, receipt=receipt)
    if clear_owner:
        current.update(owner=None, lease_until='')
    db.execute('UPDATE outbox SET payload=?,delivered_at=? WHERE delivery_id=?',
               (encode(current), now() if status == 'published' else None, identifier))
    return current


def deliver(store, public_id, authorization, identifier, *, call=outline):
    attempt = str(uuid4())
    with store.transaction() as db:
        policy = owner(db, public_id, authorization)
        row = db.execute('SELECT job_id,payload FROM outbox WHERE delivery_id=?', (identifier,)).fetchone()
        data = json.loads(row['payload']) if row else {}
        if data.get('kind') != KIND or data.get('project') != policy['public_id']:
            raise Fault(404, 'local_publication_not_found')
        if data['status'] == 'published':
            return view(db, row['job_id'])
        if data['owner'] and data['lease_until'] > now():
            raise Fault(409, 'local_publication_in_progress')
        uncertain = data['status'] != 'pending'
        config = json.loads(policy['outline_settings'] or 'null')
        if not config or {k: config[k] for k in ('origin','collection')} != data['destination']:
            raise Fault(409, 'outline_destination_changed')
        token = os.getenv(config['token_env'])
        if not token:
            raise Fault(503, 'outline_publication_unavailable')
        work = work_row(db, policy['project_id'], data['work_id'])
        if uncertain:
            approval = db.execute('SELECT * FROM local_approvals WHERE id=? AND work_id=?',
                                  (data['approval'], work['id'])).fetchone()
        else:
            approval = current_approval(db, policy, work, data['approval'])
        data.update(owner=attempt, lease_until=expires('security.approval'))
        db.execute('UPDATE outbox SET payload=? WHERE delivery_id=?', (encode(data), identifier))
    plan = json.loads(approval['input'])
    text = document_body(plan, {**data,'approved_by':approval['actor']})
    status, failure, receipt = 'pending', None, None

    def verified(remote):
        return isinstance(remote, dict) and (remote.get('id'), remote.get('collectionId'), remote.get('title')) == (
            data['document_id'], config['collection'], plan['title']) and bool(remote.get('publishedAt')) and (
            isinstance(remote.get('text'), str) and remote['text'].strip() == text.strip())

    try:
        remote = call(config, 'documents.info', {'id': data['document_id']}, token)
        if not verified(remote) and remote is None and not uncertain:
            with store.transaction() as db:
                policy = owner(db, public_id, authorization)
                work = work_row(db, policy['project_id'], data['work_id'])
                current_approval(db, policy, work, data['approval'])
                if json.loads(policy['outline_settings'] or 'null') != config:
                    raise Fault(409, 'outline_destination_changed')
                settle(db, identifier, attempt, status='sending', clear_owner=False)
            # Once the intent crosses this fence, only a verified read-back
            # can settle an ambiguous outcome. A later 404 never replays it.
            uncertain = True
            remote = call(config, 'documents.create', {'id': data['document_id'], 'collectionId': config['collection'],
                                                       'title': plan['title'], 'text': text, 'publish': True}, token)
        if verified(remote):
            status = 'published'
            receipt = {'document_id': remote['id'], 'collection': remote['collectionId'],
                       'published_at': remote['publishedAt'], 'input_hash': data['input_hash'], 'confirmed_at': now()}
        elif uncertain or remote is not None:
            status, failure = 'reconciliation_required', 'Outline did not confirm this exact publication'
    except (OSError, ValueError, KeyError, Fault):
        status = 'reconciliation_required' if uncertain else 'pending'
        failure = 'Outline write needs reconciliation' if uncertain else 'Outline publication could not start'
    with store.transaction() as db:
        settle(db, identifier, attempt, status=status, error=failure, receipt=receipt)
        return view(db, row['job_id'])
