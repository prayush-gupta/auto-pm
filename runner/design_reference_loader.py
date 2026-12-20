"""Resolve an exact job pin through the existing authenticated Workspace boundary."""
import base64
import json
import os
from urllib.request import Request, build_opener
from .foundation import NoRedirect, network_target
from .design_references import ApprovedDesignReference


def loader(store):
    def load(job_id):
        with store.transaction() as db:
            request = json.loads(store.job_row(db, job_id)['request'])
        pin = request.get('design_reference')
        if not pin:
            raise ValueError('Job has no approved design reference')
        wp = request['work_package']
        base = network_target(os.environ['AUTO_PM_WORKSPACE_URL']).rstrip('/')
        token = os.environ['AUTO_PM_TOKEN']
        body = json.dumps({**pin, 'project_id': int(wp['project_id']),
                           'work_package_id': int(wp['id']), 'job_id': job_id}).encode()
        req = Request(base + '/api/internal/design-reference', data=body,
                      headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        with build_opener(NoRedirect).open(req, timeout=30) as response:
            raw = response.read(24 * 1024 * 1024 + 1)
        if len(raw) > 24 * 1024 * 1024:
            raise ValueError('Design response exceeds size limit')
        resolved = json.loads(raw)
        return ApprovedDesignReference(resolved['project_id'], resolved['manifest_reference'],
                                       resolved['approved_bundle_hash'], resolved['manifest'],
                                       {path: base64.b64decode(data, validate=True)
                                        for path, data in resolved['files'].items()})
    return load
