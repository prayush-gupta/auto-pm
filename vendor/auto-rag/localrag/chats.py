"""Saved chat conversations for the browser UI: one JSON file per chat.

Chats live in ``chats/`` next to ``settings.json`` (override the folder with
LOCALRAG_CHATS). Each file holds the title, the documents folder and chat model
the conversation used, and every message with the sources behind each answer,
so a chat can be reopened later and continued exactly where it stopped.
"""
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

from . import settings

_lock = threading.RLock()
_ID = re.compile(r"[0-9a-f]{32}")
EDITABLE = ("title", "folder", "model")


def chat_dir():
    path = Path(os.environ.get("LOCALRAG_CHATS") or settings.SETTINGS_FILE.parent / "chats")
    path.mkdir(parents=True, exist_ok=True)
    return path


def _path(chat_id):
    if not isinstance(chat_id, str) or not _ID.fullmatch(chat_id):
        return None  # also blocks path tricks like "../x"
    return chat_dir() / f"{chat_id}.json"


def _write(chat):
    path = _path(chat["id"])
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(chat, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)  # atomic: a crash never leaves a half-written chat


def create(folder="", model=""):
    now = time.time()
    chat = {"id": uuid.uuid4().hex, "title": "", "folder": str(folder or ""),
            "model": str(model or ""), "created": now, "updated": now, "messages": []}
    with _lock:
        _write(chat)
    return chat


def get(chat_id):
    path = _path(chat_id)
    if path is None or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def list_chats():
    """Newest first, without the message bodies."""
    out = []
    with _lock:
        for path in chat_dir().glob("*.json"):
            chat = get(path.stem)
            if chat:
                out.append({"id": chat["id"], "title": chat.get("title") or "New chat",
                            "folder": chat.get("folder", ""), "model": chat.get("model", ""),
                            "updated": chat.get("updated", 0),
                            "messages": len(chat.get("messages", []))})
    return sorted(out, key=lambda c: -c["updated"])


def update(chat_id, **fields):
    """Change title, folder or model. Returns the chat, or None if it doesn't exist."""
    with _lock:
        chat = get(chat_id)
        if chat is None:
            return None
        for key in EDITABLE:
            if key in fields and fields[key] is not None:
                chat[key] = str(fields[key]).strip()[:200 if key == "title" else 1000]
        _write(chat)
        return chat


def append_turn(chat_id, question, answer, sources=None, interrupted=False):
    """Save one question and its answer. The first question becomes the title."""
    with _lock:
        chat = get(chat_id)
        if chat is None:
            return None
        now = time.time()
        chat["messages"].append({"role": "user", "content": question, "time": now})
        reply = {"role": "assistant", "content": answer, "sources": sources or [], "time": now}
        if interrupted:
            reply["interrupted"] = True
        chat["messages"].append(reply)
        if not chat.get("title"):
            chat["title"] = " ".join(question.split())[:60]
        chat["updated"] = now
        _write(chat)
        return chat


def delete(chat_id):
    path = _path(chat_id)
    with _lock:
        if path is None or not path.is_file():
            return False
        path.unlink()
        return True
