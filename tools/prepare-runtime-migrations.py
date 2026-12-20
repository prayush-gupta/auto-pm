"""Validate ordered upgrade inputs and emit an atomic psql migration script.

Does not connect to any database. Review recovery evidence before executing output.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def literal(value):
    return "'"+value.replace("'", "''")+"'"


def prepare(root=ROOT):
    root = root.resolve()
    path = root/'infra/runtime-migrations/manifest.json'
    manifest = json.loads(path.read_text())
    if manifest['formatVersion'] != 1 or manifest['upgradeOnly'] is not True:
        raise ValueError('Unsupported migration manifest/baseline')
    seen = set()
    files = []
    for entry in manifest['migrations']:
        identity = entry['id']
        if not re.fullmatch(r'[a-z0-9-]+', identity) or identity in seen or not set(entry['dependsOn']).issubset(seen):
            raise ValueError('Invalid migration identity or dependency order')
        source = (root/entry['path']).resolve()
        if not source.is_relative_to(root):
            raise ValueError('Migration escapes release root')
        raw = source.read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry['sha256']:
            raise ValueError('Migration checksum changed: '+identity)
        sql = raw.decode()
        if re.search(r'^\s*(?:BEGIN\s*;|COMMIT\s*;|ROLLBACK\s*;|\\)', sql, re.M|re.I):
            raise ValueError('Migration owns transaction or psql control: '+identity)
        files.append((entry, sql))
        seen.add(identity)
    if not seen:
        raise ValueError('Empty migration manifest')
    lines = ['\\set ON_ERROR_STOP on', 'BEGIN;', "SET LOCAL lock_timeout='5s';", "SET LOCAL statement_timeout='60s';",
             "SELECT pg_advisory_xact_lock(hashtextextended('autopm.runtime-migrations',0));"]
    for relation in manifest['requiredRelations']:
        if not re.fullmatch(r'[a-z_]+\.[a-z_]+', relation):
            raise ValueError('Invalid prerequisite relation')
        lines.append("DO $$ BEGIN IF to_regclass("+literal(relation)+") IS NULL THEN RAISE EXCEPTION 'Missing runtime migration prerequisite: "+relation+"'; END IF; END $$;")
    lines += ['CREATE SCHEMA IF NOT EXISTS autopm_runtime;', 'REVOKE ALL ON SCHEMA autopm_runtime FROM PUBLIC;',
              'CREATE TABLE IF NOT EXISTS autopm_runtime.migrations(id text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp());',
              'REVOKE ALL ON autopm_runtime.migrations FROM PUBLIC;']
    identities = ','.join(literal(entry['id']) for entry, _ in files)
    lines.append("DO $$ BEGIN IF EXISTS(SELECT 1 FROM autopm_runtime.migrations WHERE id NOT IN ("+identities+")) THEN RAISE EXCEPTION 'Database has unknown runtime migrations; downgrade refused'; END IF; END $$;")
    # Check the whole known ledger before any migration, including already-applied entries.
    for entry, _ in files:
        identity, checksum = literal(entry['id']), literal(entry['sha256'])
        lines.append(f"DO $$ BEGIN IF EXISTS(SELECT 1 FROM autopm_runtime.migrations WHERE id={identity} AND sha256<>{checksum}) THEN RAISE EXCEPTION 'Runtime migration checksum mismatch'; END IF; END $$;")
    for entry, sql in files:
        identity, checksum = literal(entry['id']), literal(entry['sha256'])
        lines += [f'SELECT NOT EXISTS(SELECT 1 FROM autopm_runtime.migrations WHERE id={identity}) AS migration_pending \\gset',
                  '\\if :migration_pending', sql, f'INSERT INTO autopm_runtime.migrations(id,sha256) VALUES({identity},{checksum});', '\\endif']
    lines += ['COMMIT;', '']
    return {'manifestSha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'upgradeOnly': True,
            'migrations': [entry for entry, _ in files], 'liveApplied': False}, '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    manifest, sql = prepare()
    args.output.write_text(sql)
    print(json.dumps({**manifest, 'script': str(args.output)}))


if __name__ == '__main__':
    main()
