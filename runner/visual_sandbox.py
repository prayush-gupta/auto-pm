"""Optional visual pass inside the existing owned, fenced QA sandbox."""
import base64
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import tempfile
from .execution_profiles import NODE
from .sandbox import require_test_image, snapshot, execute_sandbox, assert_owner
from .job_leases import current_ownership


def run_visual(store, repo, request):
    image = os.getenv('AUTO_PM_VISUAL_QA_IMAGE')
    if not image:
        return {'status': 'unavailable', 'error': 'Install and configure the shared digest-pinned visual QA image.'}
    require_test_image(image)
    pin = request['design_reference']
    config = request.get('visual_qa', {})
    root = config.get('staticRoot', '')
    if root and (not isinstance(root, str) or any(p in ('', '.', '..') for p in root.split('/')) or '\\' in root):
        raise ValueError('Invalid static preview root')
    sha = request['inputs']['commit_sha']
    payload = {'bundleHash': pin['bundleHash'], 'implementationRevision': sha, 'staticRoot': root,
               'scenarios': config.get('scenarios') or [{'path': '/index.html', 'state': 'default',
                                                        'viewport': {'width': 800, 'height': 600}}]}
    with tempfile.TemporaryDirectory() as temp:
        base = Path(temp) / 'inputs'
        base.mkdir()
        snapshot(repo, sha, base / 'src')
        (base / 'visual-input.json').write_text(json.dumps(payload), encoding='utf-8')
        profile = replace(NODE, harness='visual_preview.mjs', options=())
        code, log, timed_out, confirmed, _ = execute_sandbox(
            store, base, profile, image, request['work_package']['project_id'],
            request['work_package']['id'], sha, '/qa/src', 'visual',
            resources={'memory': '1g', 'pids': '256', 'tmp': '256m'})
    if code or timed_out or not confirmed:
        return {'status': 'failed', 'error': 'Visual sandbox failed, timed out or could not confirm cleanup.'}
    result = json.loads(log.decode('utf-8'))
    if result.get('bundleHash') != pin['bundleHash'] or result.get('implementationRevision') != sha:
        raise ValueError('Visual evidence identity mismatch')
    result['usage']={'provider':'openai_compatible' if request.get('key_id') else 'ollama', 'model':request.get('model'), 'cost':{'status':'unknown'}}
    result['sandbox']={'cleanupConfirmed':confirmed,'image':image}
    with store.transaction() as db:
        assert_owner(store, db, current_ownership())
        for shot in result.get('screenshots', []):
            data = base64.b64decode(shot.pop('base64'), validate=True)
            if len(data) > 4 * 1024 * 1024 or not data.startswith(b'\x89PNG\r\n\x1a\n'):
                raise ValueError('Invalid visual screenshot')
            digest = hashlib.sha256(data).hexdigest()
            db.execute('INSERT OR IGNORE INTO objects VALUES(?,?)', (digest, data))
            shot['artifactHash'] = digest
    return result
