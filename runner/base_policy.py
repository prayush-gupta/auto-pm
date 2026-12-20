"""Deterministic Phase 1 base proofs; Git failures never satisfy predicates."""
from .timeout_policy import seconds as platform_timeout
import hashlib
import json
import subprocess
from pathlib import PurePosixPath


def git(repo, *args):
    return subprocess.check_output(['git', '-C', str(repo), *args], stderr=subprocess.PIPE, timeout=platform_timeout('runner.base_policy.io.1', 30))


def exact(repo, sha):
    if len(sha) not in (40, 64) or any(c not in '0123456789abcdef' for c in sha):
        raise ValueError('full immutable SHA required')
    if git(repo, 'rev-parse', '--verify', sha+'^{commit}').decode().strip() != sha:
        raise ValueError('commit unavailable')


def ancestor(repo, required, selected):
    exact(repo, required)
    exact(repo, selected)
    code = subprocess.run(['git','-C',str(repo),'merge-base','--is-ancestor',required,selected],
                          capture_output=True, timeout=platform_timeout('runner.base_policy.io.2', 30)).returncode
    if code not in (0, 1):
        raise ValueError('ancestry unavailable')
    return code == 0


def bounded(path):
    if (not isinstance(path, str) or not path or '\\' in path or ':' in path or
            path.startswith('/') or any(p in ('', '.', '..') for p in path.split('/'))):
        raise ValueError('repository-relative path required')
    return path


def contract_hash(repo, sha, contract):
    path = bounded(contract['path'])
    data = git(repo, 'show', sha+':'+path)
    if contract.get('canonicalizer') == 'json-v1' and contract.get('type') == 'json':
        def pairs(values):
            result = {}
            for key, value in values:
                if key in result:
                    raise ValueError('duplicate JSON contract key')
                result[key] = value
            return result
        value = json.loads(data, object_pairs_hook=pairs,
                           parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite JSON')))
        data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()
    elif contract.get('canonicalizer') == 'bytes-v1' and contract.get('type') == 'file':
        pass
    else:
        raise ValueError('untyped or unsupported contract')
    return hashlib.sha256(data).hexdigest()


def compatible(repo, policy, selected):
    """Proof, not an LLM/clean-merge approximation. Rename source and target count."""
    reference = policy['reference']
    exact(repo, reference)
    exact(repo, selected)
    if not policy.get('scope_complete') or not policy.get('contracts_complete'):
        raise ValueError('unknown declared scope/contracts require human review')
    for receipt in policy.get('prerequisites', []):
        if (receipt.get('repository_id') != policy['repository_id'] or not receipt.get('accepted') or
                not receipt.get('qa') or not receipt.get('approval') or receipt.get('invalidated') or
                not ancestor(repo, receipt['integration_sha'], selected)):
            raise ValueError('integrated prerequisite unsatisfied')
    declared = [bounded(p) for p in policy['read_paths']+policy['write_paths']]
    if not declared:
        raise ValueError('declared scope required')
    # --no-renames represents renames as deletion + addition, preserving both paths.
    changed = [p.decode('utf-8', errors='strict') for p in git(repo,'diff','--no-renames','--name-only','-z',reference,selected,'--').split(b'\0') if p]
    def overlap(changed_path, declaration):
        # Conservative globs: wildcard prefix claims the whole containing subtree.
        root = declaration.split('*',1)[0].split('?',1)[0].rstrip('/')
        return (not root or changed_path == root or changed_path.startswith(root+'/') or
                root.startswith(changed_path+'/') or PurePosixPath(changed_path).match(declaration))
    if any(overlap(p, d) for p in changed for d in declared):
        raise ValueError('changed paths overlap declared scope; human review required')
    hashes = []
    for contract in policy['contracts']:
        before = contract_hash(repo, reference, contract)
        after = contract_hash(repo, selected, contract)
        if before != after or before != contract.get('approved_hash'):
            raise ValueError('changed or unapproved typed contract requires review')
        hashes.append({'path':contract['path'],'hash':after,'canonicalizer':contract['canonicalizer']})
    return {'reference':reference,'selected':selected,'changed_paths':changed,'contracts':hashes,'compatible':True}
