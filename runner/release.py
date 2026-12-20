"""Report packaged release identity without consulting Git or project data."""
import hashlib
import json
import os
from pathlib import Path


def identity(root=None, file=Path('/app/runtime-release.json')):
    if os.getenv('AUTO_PM_SOURCE_MODE') == 'development':
        return {'mode':'development-mount','revision':None,'sourceMatchesManifest':False}
    root = (root or Path(__file__).resolve().parents[1]).resolve()
    try:
        saved = json.loads(Path(file).read_text())
        if saved['formatVersion'] != 1 or not saved['files']:
            raise ValueError('Invalid identity')
        matches = True
        for name, expected in saved['files'].items():
            target = root/name
            if not target.resolve().is_relative_to(root) or target.is_symlink() or not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest() != expected:
                matches = False
        return {'mode':'packaged' if saved['revision'] else 'local-build','revision':saved['revision'],
                'sourceSha256':saved['sourceSha256'],'sourceMatchesManifest':matches,'checkedFiles':len(saved['files'])}
    except FileNotFoundError:
        return {'mode':'development','revision':None,'sourceMatchesManifest':False}
    except (OSError, ValueError, KeyError, TypeError):
        return {'mode':'unverified','revision':None,'sourceMatchesManifest':False}
