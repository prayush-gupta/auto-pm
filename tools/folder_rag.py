"""Scoped adapter over the existing sibling Auto-RAG engine; no new index engine."""
import json
import os
import shutil
import sqlite3
import tempfile
import threading
import uuid
import re
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_locks = {}
_guard = threading.Lock()


def root():
    return Path(os.environ.get('AUTO_PM_PROJECTS_ROOT', ROOT / 'projects')).resolve()


def project_folder(project_id):
    if str(uuid.UUID(project_id)) != project_id:
        raise ValueError('Invalid project ID')
    registry = json.loads((root() / '.registry.json').read_text(encoding='utf-8'))
    entry = registry[project_id]
    folder = root() / entry['folder']
    if folder.parent.resolve() != root() or not folder.name.endswith('--' + project_id):
        raise ValueError('Project mapping denied')
    if folder.is_symlink() or (folder / 'documents').is_symlink():
        raise ValueError('Project symlink denied')
    return folder


def config():
    defaults = dict(embeddingModel=os.getenv('EMBED_MODEL', 'nomic-embed-text:latest'),
                    answerModel=os.getenv('CHAT_MODEL', 'gemma4:12b-16k'), chunkSize=1200,
                    chunkOverlap=17, retrievalLimit=8, similarityThreshold=0.2)
    file = root() / '.config.json'
    if file.exists():
        defaults.update(json.loads(file.read_text(encoding='utf-8')))
    return defaults


def lock(project_id):
    with _guard:
        return _locks.setdefault(project_id, threading.RLock())


def engine():
    from rag_index import load_localrag
    load_localrag()
    from localrag import build_store, open_store, settings
    return build_store, open_store


def redact(text):
    """Keep credentials out of embeddings, including manually uploaded content."""
    try:
        obj = json.loads(text)
    except (ValueError, TypeError):
        pass
    else:
        def clean(value):
            if isinstance(value, dict):
                return {k: clean(v) for k, v in value.items() if not re.search(r'password|secret|token|api.?key|authorization|credential|private.?key|^(salt|hash)$', k, re.I)}
            if isinstance(value, list):
                return [clean(v) for v in value]
            return value
        text = json.dumps(clean(obj), ensure_ascii=False, indent=2)
    text = re.sub(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|$)', '[Private key excluded]', text)
    text = re.sub(r'\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b', '[Credential excluded]', text)
    text = re.sub(r'([a-z][a-z0-9+.-]*://)[^\s/:@]+:[^\s@]+@', r'\1[Credentials excluded]@', text, flags=re.I)
    return '\n'.join('[Sensitive line excluded]' if re.search(r'\b(?:[\w-]*(?:password|secret|token)|api[_-]?key|authorization)["\']?\s*[:=]\s*\S+|\bBearer\s+[\w.+/=-]{8,}', line, re.I) else line for line in text.splitlines())


def index(payload):
    pid = payload['projectId']
    base = project_folder(pid)
    if not lock(pid).acquire(blocking=False):
        raise ValueError('Project indexing already running')
    try:
        build_store, _ = engine()
        cfg = config()
        documents = base / 'documents'
        inspected = payload.get('inspectFile')
        inspect_files = payload.get('inspectFiles', [])
        if not isinstance(inspect_files, list) or len(inspect_files) > 100:
            raise ValueError('Invalid index inspection scope')
        requested = [inspected] if inspected else inspect_files
        indexed_files = []

        # Recover a crash between the two publication renames before staging.
        if not (documents / '.autorag').exists() and (base / '.previous-index').exists():
            (base / '.previous-index').rename(documents / '.autorag')
        # Work on a private copy, including the previous index for incremental updates.
        # A failed embed/build never touches the published index or source documents.
        with tempfile.TemporaryDirectory(prefix='.rag-build-', dir=base) as temp:
            stage = Path(temp) / 'documents'
            for file in documents.rglob('*'):
                if file.is_symlink():
                    raise ValueError('Symlink source denied')
            stage.mkdir()
            from localrag.loaders import load_docs
            loaded = load_docs(documents)
            if not loaded and requested:
                return {'files': 0, 'projectId': pid, **({'indexed': False} if inspected else {}),
                        **({'indexedFiles': []} if inspect_files else {})}
            for name, content in loaded.items():
                relative = Path(name)
                if relative.is_absolute() or '..' in relative.parts:
                    raise ValueError('Source path denied')
                target_file = stage / relative
                # The engine crawls readable, sanitised text even for binary uploads.
                if target_file.suffix.lower() not in {'.txt', '.md', '.rst', '.csv', '.log', '.yaml', '.yml', '.json'}:
                    target_file = target_file.with_name(target_file.name + '.txt')
                target_file.parent.mkdir(parents=True, exist_ok=True)
                target_file.write_text(redact(content), encoding='utf-8')
            if (documents / '.autorag').exists():
                shutil.copytree(documents / '.autorag', stage / '.autorag')
            build_store(stage, cfg={'embed_model': cfg['embeddingModel'], 'chunker': 'fixed',
                                    'chunk_size': cfg['chunkSize'], 'chunk_overlap_percent': cfg['chunkOverlap'],
                                    'retriever': 'dense'}, force=payload.get('force') is True, memory=False)
            db = stage / '.autorag' / 'store.db'
            with closing(sqlite3.connect(db)) as conn:
                for table in ('documents', 'chunks'):
                    columns = {r[1] for r in conn.execute('PRAGMA table_info(' + table + ')')}
                    if 'project_id' not in columns:
                        conn.execute('ALTER TABLE ' + table + ' ADD COLUMN project_id TEXT')
                    conn.execute('UPDATE ' + table + ' SET project_id=?', (pid,))
                count = conn.execute('SELECT count(*) FROM documents WHERE project_id=?', (pid,)).fetchone()[0]
                for name in requested:
                    if conn.execute('SELECT 1 FROM documents WHERE n_chunks > 0 AND path IN (?, ?)',
                                    (name, name + '.txt')).fetchone():
                        indexed_files.append(name)
                conn.commit()
                conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            target, backup = documents / '.autorag', base / '.previous-index'
            if backup.exists():
                shutil.rmtree(backup)
            if target.exists():
                target.rename(backup)
            try:
                (stage / '.autorag').rename(target)
            except Exception:
                if backup.exists():
                    backup.rename(target)
                raise
            if backup.exists():
                shutil.rmtree(backup)
        return {'files': count, 'projectId': pid, **({'indexed': bool(indexed_files)} if inspected else {}),
                **({'indexedFiles': indexed_files} if inspect_files else {})}
    finally:
        lock(pid).release()


def search(payload):
    # This endpoint is private to the authenticated Auto-PM backend, which supplies
    # freshly authorised IDs. There is deliberately no unscoped search fallback.
    ids = payload.get('projectIds')
    if not isinstance(ids, list) or len(ids) > 1000:
        raise ValueError('Mandatory project filter required')
    if not ids:
        return {'results': []}
    _, open_store = engine()
    cfg, results, unavailable = config(), [], []
    for pid in set(ids):
        try:
            base = project_folder(pid)
        except (FileNotFoundError, KeyError):
            unavailable.append(pid)
            continue
        with lock(pid):
            target = base / 'documents' / '.autorag'
            backup = base / '.previous-index'
            if not target.exists() and backup.exists():
                backup.rename(target)
            if not (target / 'store.db').exists():
                unavailable.append(pid)
                continue
            with open_store(base / 'documents') as store:
                # Validate partition identity before invoking vector retrieval.
                if store.conn.execute('SELECT count(*) FROM chunks WHERE project_id IS NULL OR project_id<>?', (pid,)).fetchone()[0]:
                    raise ValueError('Index partition mismatch')
                hits = store.search(payload['query'], k=cfg['retrievalLimit'], include_memories=False)
            for hit in hits:
                if hit['score'] < cfg['similarityThreshold']:
                    continue
                file = Path(hit['file'])
                if file.is_absolute() or '..' in file.parts:
                    raise ValueError('Invalid indexed reference')
                source = file.parts[0]
                manifest_file = base / ('.' + source + '-manifest.json')
                manifest = json.loads(manifest_file.read_text(encoding='utf-8')) if manifest_file.exists() else {}
                meta = manifest.get(file.name, {})
                results.append({'projectId': pid, 'source': source, 'file': str(file).replace('\\', '/'),
                                'title': meta.get('title', file.name), 'url': meta.get('url', ''),
                                'updatedAt': meta.get('updatedAt'), 'excerpt': hit['text'], 'score': float(hit['score'])})
    results.sort(key=lambda r: -r['score'])
    return {'results': results[:cfg['retrievalLimit']], 'unindexedProjects': unavailable}


def answer(payload):
    engine()
    from localrag.qa import build_messages, iter_chat
    hits = [{'file': r['projectId'] + '/' + r['file'], 'text': r['excerpt']} for r in payload['results']]
    if not hits:
        return {'answer': 'I could not find sufficient information in the indexed project documents.'}
    return {'answer': ''.join(iter_chat(config()['answerModel'], build_messages(hits, [], payload['query'])))}


def handle(route, payload):
    return {'/scoped/index': index, '/scoped/search': search, '/scoped/answer': answer}[route](payload)
