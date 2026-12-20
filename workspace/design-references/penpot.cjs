'use strict';

const { createBundle, DesignReferenceError, UUID, MAX_FILE_BYTES } = require('./bundle.cjs');

const PENPOT_VERSION = '2.20.0';
const RECONNECT = 'Reconnect the configured Penpot tab and session, or import exported files.';

function fail(code, message) {
  throw new DesignReferenceError(code, message);
}

function uuid(value) {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

// callTool is the configured, authenticated MCP client's callTool({ name, arguments }).
// Its endpoint/credentials and response timeout belong to Workspace configuration.
function createPenpotAdapter({ projectId, fileId, sessionId, version, listTools, callTool }) {
  if (version !== PENPOT_VERSION || !uuid(projectId) || !uuid(fileId)
      || typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
      || /[\r\n]/.test(sessionId) || typeof listTools !== 'function' || typeof callTool !== 'function') {
    fail('PENPOT_CONFIGURATION_REQUIRED', 'Select a Penpot ' + PENPOT_VERSION + ' file and session, or import exported files.');
  }

  async function read(expectedProjectId, operation) {
    if (expectedProjectId !== projectId) fail('REFERENCE_MISSING', 'No Penpot file is configured for this project.');
    let tools;
    try {
      ({ tools } = await listTools());
    } catch (error) {
      if (error.safe) throw error;
      fail('PENPOT_SESSION_UNAVAILABLE', RECONNECT);
    }
    const execute = Array.isArray(tools) && tools.find(tool => tool?.name === 'execute_code');
    if (execute?.inputSchema?.properties?.sessionId?.type !== 'string') {
      fail('PENPOT_CONFIGURATION_REQUIRED', 'This Penpot MCP server cannot select a session. Use Penpot ' + PENPOT_VERSION + ' or import exported files.');
    }
    const code = `
      const file = penpot.currentFile;
      if (!file || file.id !== ${JSON.stringify(fileId)}) return { error: "file" };
      ${operation}
    `;
    let response;
    try {
      response = await callTool({ name: 'execute_code', arguments: { sessionId, code } });
    } catch (error) {
      if (error.safe) throw error;
      fail('PENPOT_SESSION_UNAVAILABLE', RECONNECT);
    }
    const content = response?.content;
    const text = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && content[0].text;
    if (response?.isError || typeof text !== 'string' || text.startsWith('Tool execution failed:')) {
      fail('PENPOT_SESSION_UNAVAILABLE', RECONNECT);
    }
    if (text.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4096) fail('PENPOT_EXPORT_INVALID', 'Penpot returned an oversized export.');
    let result;
    try {
      result = JSON.parse(text)?.result;
    } catch {
      fail('PENPOT_EXPORT_INVALID', 'Penpot returned an unreadable response. Import exported files.');
    }
    if (result?.error === 'file') fail('PENPOT_FILE_MISMATCH', 'Open the configured Penpot file in the selected tab, or import exported files.');
    if (result?.error === 'shape') fail('PENPOT_SHAPE_MISSING', 'Select a page and shape in the configured Penpot file.');
    if (result?.error === 'size') fail('PENPOT_EXPORT_INVALID', 'Penpot export exceeds 4 MiB. Export a smaller shape or import a smaller file.');
    if (result?.error === 'changed') fail('REFERENCE_STALE', 'The Penpot file changed during export. Retry the export.');
    if (result?.fileId !== fileId) fail('PENPOT_EXPORT_INVALID', 'Penpot did not return the configured file.');
    return result;
  }

  return {
    async inspect(expectedProjectId) {
      const { name, revision, pages } = await read(expectedProjectId, `
        return { fileId: file.id, name: file.name, revision: file.revn,
          pages: file.pages.slice(0, 100).map(({ id, name }) => ({ id, name })) };
      `);
      if (typeof name !== 'string' || !Number.isSafeInteger(revision) || !Array.isArray(pages) || pages.length > 100
          || pages.some(page => !uuid(page?.id) || typeof page.name !== 'string')) {
        fail('PENPOT_EXPORT_INVALID', 'Penpot returned invalid file metadata.');
      }
      return { fileId, name, revision, pages: pages.map(({ id, name }) => ({ id, name })) };
    },

    async exportBundle({ projectId: expectedProjectId, scope, notes, path, pageId, shapeId, format = 'png' }) {
      if (!uuid(pageId) || !uuid(shapeId) || !['png', 'svg'].includes(format)) {
        fail('PENPOT_SHAPE_MISSING', 'Select an explicit Penpot page and shape and export as PNG or SVG.');
      }
      // The file, page, shape and revision are checked in the export call itself.
      // No mutable selection, arbitrary script, storage or external file path is accepted.
      const result = await read(expectedProjectId, `
        const page = file.pages.find(page => page.id === ${JSON.stringify(pageId)});
        const shape = page?.getShapeById(${JSON.stringify(shapeId)});
        if (!shape) return { error: "shape" };
        const revision = file.revn;
        const bytes = await shape.export({ type: ${JSON.stringify(format)}, scale: 1 });
        if (penpot.currentFile?.id !== file.id || file.revn !== revision) return { error: "changed" };
        if (!bytes?.length || bytes.length > ${MAX_FILE_BYTES}) return { error: "size" };
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 8192) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        }
        return { fileId: file.id, revision, data: btoa(binary) };
      `);
      if (!Number.isSafeInteger(result.revision) || typeof result.data !== 'string') {
        fail('PENPOT_EXPORT_INVALID', 'Penpot returned invalid export data.');
      }
      const bytes = Buffer.from(result.data, 'base64');
      if (!bytes.length || bytes.length > MAX_FILE_BYTES || bytes.toString('base64') !== result.data) {
        fail('PENPOT_EXPORT_INVALID', 'Penpot returned invalid export bytes.');
      }
      return createBundle({
        projectId, scope, notes, source: { tool: 'penpot', resourceId: fileId },
        files: [{ path, mediaType: format === 'png' ? 'image/png' : 'image/svg+xml', bytes }],
      });
    },
  };
}

module.exports = { createPenpotAdapter, PENPOT_VERSION };
