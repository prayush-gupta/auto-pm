"""Embed a deterministic source fingerprint while building a complete image."""
import argparse
import hashlib
import json
import re
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--root', type=Path, required=True)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--revision', required=True)
args = parser.parse_args()
root = args.root.resolve()
files = {}
for path in sorted(root.rglob('*')):
    if not path.is_file() or path.resolve() == args.output.resolve():
        continue
    relative = path.relative_to(root)
    if any(part in ('.git','.state','node_modules','__pycache__') for part in relative.parts):
        continue
    files[relative.as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
revision = args.revision if re.fullmatch(r'[a-f0-9]{40,64}', args.revision) else None
fingerprint = hashlib.sha256(json.dumps(files, sort_keys=True, separators=(',',':')).encode()).hexdigest()
args.output.write_text(json.dumps({'formatVersion':1,'revision':revision,'sourceSha256':fingerprint,'files':files},sort_keys=True)+'\n')
