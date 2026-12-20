"""Verify the design input resolved by Workspace against the frozen job reference."""
import base64
from collections.abc import Mapping
from dataclasses import dataclass
import hashlib
import json
from pathlib import PurePosixPath
import re

from .development_paths import safe_reference_path
from .evidence import screen
from .store import encode

ROOT = "design-references"
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_BUNDLE_BYTES = 16 * 1024 * 1024
MAX_TEXT_BYTES = 32 * 1024
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
IDENTIFIER = r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"
HASH = r"[0-9a-f]{64}"
MEDIA_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".svg": "image/svg+xml", ".pdf": "application/pdf",
    ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json",
    ".excalidraw": "application/vnd.excalidraw+json",
    ".drawio": "application/vnd.jgraph.mxfile", ".penpot": "application/vnd.penpot",
}
OLLAMA_IMAGES = frozenset({"image/png", "image/jpeg"})
VISUAL_MEDIA = OLLAMA_IMAGES | {"image/webp", "image/svg+xml", "application/pdf"}
TEXT_MEDIA = frozenset({"text/plain", "text/markdown", "application/json"})


class DesignReferenceError(ValueError):
    def __init__(self, code, reason):
        super().__init__(reason)
        self.code = code
        self.detail = reason


@dataclass(frozen=True)
class ApprovedDesignReference:
    """Construct only from authoritative project/story approval and retained artifact bytes."""
    project_id: str
    manifest_reference: str
    approved_bundle_hash: str
    manifest: dict
    files: Mapping[str, bytes]


def _invalid(reason):
    raise DesignReferenceError("REFERENCE_INVALID", reason)


def _matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _fields(value, required, optional=()):
    return isinstance(value, dict) and set(required) <= value.keys() <= set(required) | set(optional)


def _ids(values, pattern):
    if not isinstance(values, list) or len(values) > 100 or not all(_matches(pattern, value) for value in values):
        _invalid("Invalid design scope IDs.")
    return sorted(set(values))


def _normalize_manifest(manifest):
    if (not _fields(manifest, ("version", "projectId", "scope", "source", "notes", "files"), ("prototypeCommit",))
            or type(manifest["version"]) is not int or manifest["version"] != 1
            or not _matches(UUID, manifest["projectId"])):
        _invalid("Invalid design manifest or project ID.")
    source, scope, notes, files = (manifest[key] for key in ("source", "scope", "notes", "files"))
    if (not _fields(source, ("tool",), ("resourceId",)) or source["tool"] not in ("import", "penpot", "storybook")
            or ("resourceId" in source and not _matches(IDENTIFIER, source["resourceId"]))):
        _invalid("Use a non-secret design resource ID.")
    if not _fields(scope, ("storyIds", "featureIds")):
        _invalid("Invalid design scope.")
    if not isinstance(notes, str):
        _invalid("Invalid design notes.")
    try:
        if len(notes.encode("utf-8")) > 8192:
            _invalid("Invalid design notes.")
        screen(notes.encode("utf-8"))
        screen(source.get("resourceId", "").encode("ascii"))
    except (ValueError, UnicodeError):
        _invalid("Invalid design notes or possible credential.")
    commit = manifest.get("prototypeCommit")
    if "prototypeCommit" in manifest and not _matches(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", commit):
        _invalid("Use an exact prototype commit.")
    if not isinstance(files, list) or len(files) > 16 or not (files or commit or notes):
        _invalid("Design bundles require files, notes or an exact prototype commit.")
    paths = set()
    for file in files:
        if not _fields(file, ("path", "mediaType", "sha256")) or not safe_reference_path(file["path"]):
            _invalid("Unsafe design file path.")
        path = file["path"]
        media_type = MEDIA_TYPES.get(PurePosixPath(path).suffix.lower())
        if not media_type or media_type != file["mediaType"] or not _matches(HASH, file["sha256"]):
            _invalid("Unsupported design file type or invalid file hash.")
        if path.lower() in paths:
            _invalid("Duplicate design file path.")
        paths.add(path.lower())
    if any(str(parent) in paths for path in paths for parent in PurePosixPath(path).parents):
        _invalid("A design file path conflicts with a directory.")
    return {
        **manifest,
        "scope": {"storyIds": _ids(scope["storyIds"], r"[1-9][0-9]{0,19}"),
                  "featureIds": _ids(scope["featureIds"], IDENTIFIER)},
        "files": sorted(files, key=lambda file: file["path"]),
    }


def canonical_manifest_bytes(manifest):
    return encode(_normalize_manifest(manifest)).encode("utf-8")


def verify_reference(reference, approved, *, story_id):
    if (not _fields(reference, ("bundleHash", "manifestReference"))
            or not _matches(HASH, reference["bundleHash"])
            or not _matches(IDENTIFIER, reference["manifestReference"])):
        _invalid("Use a hash and an internal design manifest reference.")
    if not isinstance(approved, ApprovedDesignReference) or approved.manifest_reference != reference["manifestReference"]:
        raise DesignReferenceError("REFERENCE_MISSING", "Resolve the approved design artifact for this job.")
    manifest = _normalize_manifest(approved.manifest)
    stories = manifest["scope"]["storyIds"]
    if manifest["projectId"] != approved.project_id or (stories and str(story_id) not in stories):
        raise DesignReferenceError("REFERENCE_MISSING", "No approved design reference for this project and story.")
    bundle_hash = hashlib.sha256(canonical_manifest_bytes(manifest)).hexdigest()
    if bundle_hash != reference["bundleHash"] or bundle_hash != approved.approved_bundle_hash:
        raise DesignReferenceError("REFERENCE_STALE", "Approved design manifest hash changed.")
    if not isinstance(approved.files, Mapping):
        _invalid("Expected design file bytes by path.")
    total = 0
    blobs = {}
    for file in manifest["files"]:
        path = file["path"]
        data = approved.files.get(path)
        if data is None:
            raise DesignReferenceError("REFERENCE_MISSING", f"Missing design reference file: {path}")
        if not isinstance(data, bytes) or not 0 < len(data) <= MAX_FILE_BYTES:
            _invalid(f"Design reference exceeds the file limit: {path}")
        if hashlib.sha256(data).hexdigest() != file["sha256"]:
            raise DesignReferenceError("REFERENCE_STALE", f"Design reference file changed: {path}")
        total += len(data)
        if total > MAX_BUNDLE_BYTES:
            _invalid("Design bundle exceeds 16 MiB.")
        blobs[path] = data
    if len(approved.files) != len(blobs):
        _invalid("Unexpected files in design bundle.")
    return manifest, blobs


def prepare_reference(reference, approved, job_root, *, story_id, criteria=()):
    """Materialize inside a fresh private job directory and build local author context."""
    manifest, blobs = verify_reference(reference, approved, story_id=story_id)
    context = {"bundleHash": reference["bundleHash"], "notes": manifest["notes"], "files": []}
    if "prototypeCommit" in manifest:
        context["prototypeCommit"] = manifest["prototypeCommit"]
    images = []
    text_budget = MAX_TEXT_BYTES
    selected = None
    if "inventory.json" in blobs and "approved-ux.md" in blobs and manifest["source"]["tool"] == "penpot":
        inventory = json.loads(blobs["inventory.json"])
        ids = {row["id"] for row in criteria if isinstance(row, dict) and row.get("id")}
        if any(row.get("spec", {}).get("requirements") for row in inventory):
            views = [row for row in inventory if ids.intersection(row.get("spec", {}).get("requirements", []))]
            if not views:
                _invalid("Match this story to the approved design criteria before execution.")
            encoded = encode(views).encode()
            screen(encoded)
            if len(encoded) > MAX_TEXT_BYTES:
                _invalid("Split this story into smaller design scopes.")
            context["approvedViews"] = views
            selected = {row["path"] for row in views}
            blobs = {path: data for path, data in blobs.items() if path in selected}
            if not blobs:
                _invalid("Missing selected design images.")
    for file in manifest["files"]:
        path, media_type = file["path"], file["mediaType"]
        if selected is not None and path not in selected:
            continue
        data = blobs[path]
        entry = {**file, "path": f"{ROOT}/{path}"}
        if media_type in VISUAL_MEDIA:
            if media_type not in OLLAMA_IMAGES:
                raise DesignReferenceError("VISUAL_FORMAT_UNSUPPORTED",
                                           f"Re-export {path} as PNG or JPEG and approve the updated bundle.")
            images.append(base64.b64encode(data).decode("ascii"))
            entry["imageIndex"] = len(images) - 1
        elif media_type in TEXT_MEDIA:
            text_budget -= len(data)
            if text_budget < 0:
                _invalid("Design notes exceed the 32 KiB worker text limit.")
            try:
                screen(data)
                entry["text"] = data.decode("utf-8")
            except ValueError:
                _invalid(f"Invalid text or possible credential in design file: {path}")
        context["files"].append(entry)

    root = job_root / ROOT
    root.mkdir(mode=0o700)
    directories = {root}
    for path, data in blobs.items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        directories.update(root / parent for parent in PurePosixPath(path).parents)
        with target.open("xb") as stream:
            stream.write(data)
        target.chmod(0o444)
    for directory in sorted(directories, key=lambda path: len(path.parts), reverse=True):
        directory.chmod(0o555)
    return context, images


def require_ollama_vision(metadata):
    capabilities = metadata.get("capabilities")
    if not isinstance(capabilities, list) or "vision" not in capabilities:
        raise DesignReferenceError("VISUAL_CAPABILITY_REQUIRED",
                                   "Select a local Ollama model whose live model metadata advertises vision.")
