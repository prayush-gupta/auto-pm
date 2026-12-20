"""Index Auto-PM documentation and OpenProject exports with Auto-RAG.

Run on the host that has the Auto-RAG checkout and Ollama:

    python tools/rag_index.py --serve
    python tools/rag_index.py --force
"""
from __future__ import annotations

import json
import hmac
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def corpus_root() -> Path:
    return Path(os.environ.get("AUTO_PM_RAG_CORPUS", ROOT / ".state" / "rag-corpus")).expanduser().resolve()


def auto_rag_root() -> Path:
    configured = os.environ.get("AUTO_RAG_ROOT")
    if configured:
        return Path(configured).expanduser().resolve()
    sibling = ROOT.parent / "Auto-RAG"
    return sibling.resolve()


def load_localrag():
    rag = auto_rag_root()
    if not (rag / "localrag").is_dir():
        raise FileNotFoundError(f"Auto-RAG not found at {rag}. Set AUTO_RAG_ROOT.")
    if str(rag) not in sys.path:
        sys.path.insert(0, str(rag))
    from localrag import build_store, store_path
    from localrag import settings as rag_settings
    return build_store, store_path, rag_settings


_lock = threading.Lock()
_job = {"state": "idle", "error": None, "started": None, "finished": None, "force": False, "files": 0}


def build(force: bool = False) -> dict:
    if os.getenv("AUTO_PM_IAM_MODE") == "enforce":
        raise ValueError("Global Auto-RAG indexing is disabled; use scoped IAM ingestion")
    folder = corpus_root()
    folder.mkdir(parents=True, exist_ok=True)
    files = [p for p in folder.rglob("*") if p.is_file() and ".autorag" not in p.parts]
    if not files:
        raise ValueError("Corpus is empty. Export documentation and OpenProject snapshots first.")
    build_store, store_path, _settings = load_localrag()
    with _lock:
        _job.update(state="running", error=None, started=_job.get("started") or time.time(), finished=None, force=force, files=len(files))
    try:
        build_store(folder, force=force)
        info = {"store": str(store_path(folder)), "files": len(files), "force": force}
        with _lock:
            _job.update(state="done", finished=time.time())
        return info
    except Exception as exc:
        with _lock:
            _job.update(state="error", error=str(exc), finished=time.time())
        raise


def snapshot() -> dict:
    with _lock:
        return dict(_job)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), format % args))

    def _host_ok(self) -> bool:
        host = (urlsplit("//" + self.headers.get("Host", "")).hostname or "").lower()
        return host in {"127.0.0.1", "localhost", "host.docker.internal", "::1"} or (
            host == "indexer" and os.getenv("AUTO_PM_RAG_CONTAINER") == "1"
            and bool(os.getenv("AUTO_PM_RAG_KEY")) and self._authorized()
        )

    def _authorized(self) -> bool:
        expected = os.environ.get("WORKSPACE_BRIDGE_KEY") or os.environ.get("AUTO_PM_RAG_KEY")
        if not expected:
            return True
        presented = self.headers.get("X-AutoPM-Key") or (self.headers.get("Authorization") or "").replace("Bearer ", "", 1)
        return hmac.compare_digest(presented, expected)

    def _send(self, code: int, payload: dict):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self, limit=65536):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            self._send(400, {"error": "Invalid Content-Length"})
            return None
        if length < 0:
            self._send(400, {"error": "Invalid Content-Length"})
            return None
        if length > limit:
            self._send(413, {"error": "Request too large"})
            return None
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode() or "{}")
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._send(400, {"error": "JSON body required"})
            return None
        if not isinstance(payload, dict):
            self._send(400, {"error": "JSON object required"})
            return None
        return payload

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, {"error": "Local Auto-RAG indexer only"})
        path = self.path.rstrip("/") or "/"
        if path == "/scoped/readiness" and os.getenv("AUTO_PM_RAG_CONTAINER") == "1":
            if not self._authorized():
                return self._send(401, {"error": "Indexer key required"})
            return self._send(200, {"ready": True})
        if path in {"/health", "/"}:
            job = snapshot()
            folder = corpus_root()
            store = folder / ".autorag" / "store.db"
            return self._send(200, {
                "ok": True,
                "corpus": str(folder),
                "auto_rag": str(auto_rag_root()),
                "store": store.is_file(),
                "job": job,
            })
        if os.getenv("AUTO_PM_IAM_MODE") == "enforce":
            return self._send(403, {"error": "Use scoped IAM knowledge operations"})
        if not self._authorized():
            return self._send(401, {"error": "Indexer key required"})
        if path == "/settings":
            try:
                _build, _store, rag_settings = load_localrag()
                return self._send(200, {"schema": rag_settings.SCHEMA, "values": rag_settings.all_values()})
            except Exception as exc:
                return self._send(503, {"error": str(exc)})
        return self._send(404, {"error": "Unknown route"})

    def do_POST(self):
        if not self._host_ok():
            return self._send(403, {"error": "Local Auto-RAG indexer only"})
        if not self._authorized():
            return self._send(401, {"error": "Indexer key required"})
        if self.path in {"/scoped/index", "/scoped/search", "/scoped/answer"}:
            # Scoped operations require a backend credential even on loopback.
            if not (os.getenv("WORKSPACE_BRIDGE_KEY") or os.getenv("AUTO_PM_RAG_KEY")):
                return self._send(503, {"error": "Scoped backend key required"})
            payload = self._read_json(2_000_000)
            if payload is None:
                return
            try:
                from folder_rag import handle
                return self._send(200, handle(self.path, payload))
            except Exception as exc:
                return self._send(503, {"error": type(exc).__name__ + ": scoped RAG operation failed"})
        if os.getenv("AUTO_PM_IAM_MODE") == "enforce":
            return self._send(403, {"error": "Use scoped IAM knowledge operations"})
        path = self.path.rstrip("/")
        if path == "/config":
            payload = self._read_json()
            if payload is None:
                return
            if payload.get("corpus"):
                os.environ["AUTO_PM_RAG_CORPUS"] = str(payload["corpus"])
            if payload.get("auto_rag_root"):
                os.environ["AUTO_RAG_ROOT"] = str(payload["auto_rag_root"])
            return self._send(200, {"ok": True, "corpus": str(corpus_root()), "auto_rag": str(auto_rag_root())})
        if path == "/settings":
            payload = self._read_json()
            if payload is None:
                return
            try:
                _build, _store, rag_settings = load_localrag()
                values, errors = rag_settings.update(payload.get("values") or {})
                if errors:
                    return self._send(400, {"error": "Invalid Auto-RAG settings", "errors": errors, "values": values})
                return self._send(200, {"values": values})
            except Exception as exc:
                return self._send(400, {"error": str(exc)})
        if path != "/index":
            return self._send(404, {"error": "Unknown route"})
        payload = self._read_json(4096)
        if payload is None:
            return
        force = payload.get("force") is True
        with _lock:
            if _job["state"] == "running":
                return self._send(409, {"error": "An Auto-RAG build is already running.", "job": dict(_job)})
            _job.update(state="running", error=None, started=time.time(), finished=None, force=force)
        threading.Thread(target=self._run, kwargs={"force": force, "memory_model": (payload.get("memory_model") or "").strip() or None}, daemon=True).start()
        return self._send(202, {"state": "queued", "force": force, "job": snapshot()})

    def _run(self, force=False, memory_model=None):
        try:
            build(force=force)
        except Exception as exc:
            # Failures before build_store (missing checkout, empty corpus) must
            # also release admission and remain visible to health checks.
            with _lock:
                _job.update(state="error", error=str(exc), finished=time.time())


def serve(host="127.0.0.1", port=None):
    port = int(port or os.environ.get("AUTO_PM_RAG_PORT") or 8790)
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f"Auto-PM Auto-RAG indexer on http://{host}:{port}", flush=True)
    httpd.serve_forever()


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    if "--serve" in args:
        serve()
        return 0
    force = "--force" in args
    info = build(force=force)
    print(json.dumps(info))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
