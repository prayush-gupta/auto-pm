'use strict';

const { createHash } = require('node:crypto');
const { extname } = require('node:path').posix;
const { safe } = require('../project-prompts/runner-paths.cjs');

const MAX_FILES = 16;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const MEDIA_TYPES = Object.freeze({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
  '.excalidraw': 'application/vnd.excalidraw+json',
  '.drawio': 'application/vnd.jgraph.mxfile', '.penpot': 'application/vnd.penpot',
});
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const SECRET = /-----BEGIN [^\n]*PRIVATE KEY-----|(?:ghp_|sk-)[A-Za-z0-9_-]{20,}/;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const safePath = path => safe(path) && !/[\r\n]/.test(path);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

class DesignReferenceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function invalid(message) {
  throw new DesignReferenceError('REFERENCE_INVALID', message);
}

function record(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function fields(value, required, optional = []) {
  return record(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value) && !/[\r\n]/.test(value);
}

function canonicalBytes(value) {
  function serialize(item) {
    if (typeof item === 'string') {
      if (/[\uD800-\uDFFF]/u.test(item)) invalid('Invalid Unicode in design manifest.');
      return JSON.stringify(item);
    }
    if (item === null || typeof item === 'boolean' || Number.isSafeInteger(item)) return JSON.stringify(item);
    if (Array.isArray(item)) return '[' + Array.from(item, serialize).join(',') + ']';
    if (record(item)) {
      return '{' + Object.keys(item).sort().map(key => serialize(key) + ':' + serialize(item[key])).join(',') + '}';
    }
    invalid('Unsupported value in design manifest.');
  }
  return Buffer.from(serialize(value), 'utf8');
}

function ids(values, pattern) {
  if (!Array.isArray(values) || values.length > 100 || !Array.from(values).every(value => matches(pattern, value))) {
    invalid('Invalid design scope IDs.');
  }
  return [...new Set(values)].sort();
}

function normalizeManifest(manifest) {
  if (!fields(manifest, ['version', 'projectId', 'scope', 'source', 'notes', 'files'], ['prototypeCommit'])
      || manifest.version !== 1 || !matches(UUID, manifest.projectId)) invalid('Invalid design manifest or project ID.');
  const { projectId, source, scope, notes, files, prototypeCommit } = manifest;
  if (!fields(source, ['tool'], ['resourceId']) || !['import', 'penpot', 'storybook'].includes(source.tool)
      || (Object.hasOwn(source, 'resourceId') && (!matches(IDENTIFIER, source.resourceId) || SECRET.test(source.resourceId)))) {
    invalid('Use a non-secret design resource ID.');
  }
  if (!fields(scope, ['storyIds', 'featureIds'])) invalid('Invalid design scope.');
  if (typeof notes !== 'string' || Buffer.byteLength(notes) > 8192 || SECRET.test(notes)) invalid('Invalid design notes.');
  if (Object.hasOwn(manifest, 'prototypeCommit') && !matches(COMMIT, prototypeCommit)) {
    invalid('Use an exact prototype commit.');
  }
  if (!Array.isArray(files) || files.length > MAX_FILES || (!files.length && !prototypeCommit && !notes)) {
    invalid('Design bundles require files, notes or an exact prototype commit.');
  }
  const paths = new Set();
  const normalizedFiles = Array.from(files, file => {
    if (!fields(file, ['path', 'mediaType', 'sha256']) || !safePath(file.path)
        || !matches(HASH, file.sha256) || !Object.values(MEDIA_TYPES).includes(file.mediaType)
        || MEDIA_TYPES[extname(file.path).toLowerCase()] !== file.mediaType) invalid('Unsafe path or unsupported design file type.');
    const folded = file.path.toLowerCase();
    if (paths.has(folded)) invalid('Duplicate design file path.');
    paths.add(folded);
    return { ...file };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if ([...paths].some(path => path.split('/').slice(0, -1).some((_, index, parts) => paths.has(parts.slice(0, index + 1).join('/'))))) {
    invalid('A design file path conflicts with a directory.');
  }
  return {
    version: 1, projectId, scope: { storyIds: ids(scope.storyIds, /^[1-9][0-9]{0,19}$/), featureIds: ids(scope.featureIds, IDENTIFIER) },
    source: { ...source }, notes, files: normalizedFiles, ...(prototypeCommit ? { prototypeCommit } : {}),
  };
}

function validateBytes(file, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_FILE_BYTES || !bytes.length) {
    invalid('Design files must contain 1 byte to 4 MiB.');
  }
  let plausible = true;
  switch (file.mediaType) {
    case 'image/png':
      plausible = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
      break;
    case 'image/jpeg':
      plausible = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
      break;
    case 'image/webp':
      plausible = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
      break;
    case 'application/pdf':
      plausible = bytes.toString('ascii', 0, 5) === '%PDF-';
      break;
    case 'application/vnd.penpot':
      plausible = bytes.toString('hex', 0, 4) === '504b0304';
      break;
    default: {
      let content;
      try {
        content = utf8.decode(bytes);
      } catch {
        invalid('Design notes and structured exports must use UTF-8.');
      }
      if (file.mediaType === 'image/svg+xml') plausible = /<svg(?:\s|\/?>)/i.test(content);
      if (SECRET.test(content) || content.includes('\0')) invalid('Unexpected text or possible credential in design file.');
    }
  }
  if (!plausible) invalid('Design file bytes do not match the declared format.');
}

function verifyManifest(manifest, bundleHash, { projectId, storyId }) {
  const normalized = normalizeManifest(manifest);
  if (projectId !== undefined && normalized.projectId !== projectId
      || storyId !== undefined && normalized.scope.storyIds.length && !normalized.scope.storyIds.includes(storyId)) {
    throw new DesignReferenceError('REFERENCE_MISSING', 'No approved design reference for this project and story.');
  }
  const actual = sha256(canonicalBytes(normalized));
  if (bundleHash !== actual) throw new DesignReferenceError('REFERENCE_STALE', 'Approved design manifest hash changed.');
  return normalized;
}

function verifyBundle({ manifest, bundleHash, files }, scope = {}) {
  const normalized = verifyManifest(manifest, bundleHash, scope);
  if (!(files instanceof Map)) invalid('Expected design file bytes by path.');
  let total = 0;
  for (const file of normalized.files) {
    const bytes = files.get(file.path);
    if (bytes === undefined) throw new DesignReferenceError('REFERENCE_MISSING', 'Missing design reference file: ' + file.path);
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_FILE_BYTES) invalid('Design file exceeds the byte limit.');
    if (sha256(bytes) !== file.sha256) throw new DesignReferenceError('REFERENCE_STALE', 'Design reference file changed: ' + file.path);
    validateBytes(file, bytes);
    total += bytes.length;
    if (total > MAX_BUNDLE_BYTES) invalid('Design bundle exceeds 16 MiB.');
  }
  if (files.size !== normalized.files.length) invalid('Unexpected files in design bundle.');
  return { manifest: normalized, bundleHash, files };
}

function createBundle({ projectId, scope, source = { tool: 'import' }, notes = '', files = [], prototypeCommit }) {
  if (!Array.isArray(files) || files.length > MAX_FILES) invalid('Design bundle exceeds the file count limit.');
  const blobs = new Map();
  const entries = Array.from(files, file => {
    if (!fields(file, ['path', 'bytes'], ['mediaType']) || !safePath(file.path) || !Buffer.isBuffer(file.bytes)
        || file.bytes.length > MAX_FILE_BYTES) invalid('Unsafe design file path or invalid file bytes.');
    const mediaType = MEDIA_TYPES[extname(file.path).toLowerCase()];
    if (!mediaType || (file.mediaType !== undefined && file.mediaType !== mediaType)) {
      invalid('Unsupported design file. Import a supported image, SVG, PDF, notes or editable export.');
    }
    const bytes = Buffer.from(file.bytes);
    blobs.set(file.path, bytes);
    return { path: file.path, mediaType, sha256: sha256(bytes) };
  });
  const manifest = normalizeManifest({
    version: 1, projectId, scope, source, notes, files: entries,
    ...(prototypeCommit === undefined ? {} : { prototypeCommit }),
  });
  return verifyBundle({ manifest, bundleHash: sha256(canonicalBytes(manifest)), files: blobs });
}

// Hooks use the existing project artifact store and approval records. The caller
// rechecks authority and obtains a consistent approval/bytes view within its transaction.
async function resolveApprovedBundle({ projectId, storyId, reference }, { readApproval, readObject }) {
  if (!matches(UUID, projectId) || !matches(/^[1-9][0-9]{0,19}$/, storyId)
      || !fields(reference, ['bundleHash', 'manifestReference'])
      || !matches(HASH, reference.bundleHash) || !matches(IDENTIFIER, reference.manifestReference)) {
    invalid('Use a project, story and internal design manifest reference.');
  }
  const { bundleHash, manifestReference } = reference;
  const approval = await readApproval({ projectId, storyId, manifestReference });
  if (!approval) throw new DesignReferenceError('REFERENCE_MISSING', 'No approved design reference for this project and story.');
  if (approval.approvedBundleHash !== bundleHash) {
    throw new DesignReferenceError('REFERENCE_STALE', 'The approved design reference changed. Refresh the job.');
  }
  const manifest = verifyManifest(approval.manifest, bundleHash, { projectId, storyId });
  const files = new Map();
  let remaining = MAX_BUNDLE_BYTES;
  for (const { path, sha256 } of manifest.files) {
    const maxBytes = Math.min(MAX_FILE_BYTES, remaining);
    const bytes = await readObject({ projectId, manifestReference, path, sha256, maxBytes });
    if (bytes == null) throw new DesignReferenceError('REFERENCE_MISSING', 'Missing design reference file: ' + path);
    if (!Buffer.isBuffer(bytes) || bytes.length > maxBytes) invalid('Design bundle exceeds its byte limit.');
    files.set(path, bytes);
    remaining -= bytes.length;
  }
  return verifyBundle({ manifest, bundleHash, files }, { projectId, storyId });
}

module.exports = { canonicalBytes, createBundle, verifyBundle, resolveApprovedBundle, DesignReferenceError, UUID, MAX_FILE_BYTES };
