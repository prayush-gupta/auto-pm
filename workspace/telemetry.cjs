'use strict';

const {fetch}=require('./http-client.cjs');

// OTLP/HTTP JSON exporter for the Auto-PM workspace.
// Exports metadata only: never prompts, model responses, headers or credentials.
const { randomBytes } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const context = new AsyncLocalStorage();
const serviceName = process.env.OTEL_SERVICE_NAME || 'autopm-workspace';
const endpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '').replace(/\/$/, '');
const scopeName = 'autopm.workspace';

function hex(bytes) { return randomBytes(bytes).toString('hex'); }
function nowNs() { return (BigInt(Date.now()) * 1000000n).toString(); }
function attr(key, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return { key, value: { boolValue: value } };
  if (typeof value === 'number' && Number.isFinite(value)) return { key, value: { intValue: String(Math.trunc(value)) } };
  return { key, value: { stringValue: String(value).slice(0, 256) } };
}
function safeAttrs(values) { return Object.entries(values || {}).map(([k,v]) => attr(k,v)).filter(Boolean); }

async function exportSpan(span) {
  if (!endpoint) return;
  const payload = {
    resourceSpans: [{
      resource: { attributes: safeAttrs({ 'service.name': serviceName, 'deployment.environment.name': process.env.DEPLOYMENT_ENV || 'local' }) },
      scopeSpans: [{ scope: { name: scopeName }, spans: [span] }]
    }]
  };
  try {
    await fetch(endpoint + '/v1/traces', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    // Telemetry must never break or delay the application workflow.
    if (process.env.OTEL_DEBUG === 'true') console.warn('[otel] export failed:', error.name);
  }
}

async function withSpan(name, attributes, fn) {
  if (typeof fn !== 'function') throw new TypeError('withSpan requires a callback');
  const parent = context.getStore();
  const traceId = parent?.traceId || hex(16);
  const spanId = hex(8);
  const start = nowNs();
  const span = {
    traceId, spanId, parentSpanId: parent?.spanId || undefined,
    name: String(name).slice(0, 128), kind: 1,
    startTimeUnixNano: start, endTimeUnixNano: start,
    attributes: safeAttrs(attributes), status: { code: 1 }
  };
  return context.run({ traceId, spanId }, async () => {
    try {
      return await fn({
        setAttribute(key, value) {
          const item = attr(key, value);
          if (item) {
            const old = span.attributes.findIndex(a => a.key === key);
            if (old >= 0) span.attributes[old] = item;
            else span.attributes.push(item);
          }
        }
      });
    } catch (error) {
      span.status = { code: 2, message: error?.name || 'Error' };
      const item = attr('error.type', error?.name || 'Error');
      if (item) span.attributes.push(item);
      throw error;
    } finally {
      span.endTimeUnixNano = nowNs();
      void exportSpan(span);
    }
  });
}

module.exports = { withSpan };
