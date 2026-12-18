'use strict';
/**
 * A MODEL of the part of pino that decides which error fields reach the line.
 * The pino package is not in the frozen snapshot, so this is not proof of the
 * deployed serializer. It is driven by the real options object that
 * lib/logger.ts passes to pino(), and models three documented behaviours:
 *   1. only the `err` key gets the standard error serializer, which copies
 *      type, message, stack and every other enumerable property;
 *   2. any other key is stringified as JSON, where an Error keeps only its
 *      enumerable own properties;
 *   3. `redact` paths are applied to the serialized value.
 */
const { load } = require('./harness.cjs');

function loggerOptions(root) {
  let options;
  const pino = (o) => { options = o; return { child: () => pino(o) }; };
  const exportsOf = load('lib/logger.ts', { root, side: 'server', stubs: { pino: { __esModule: true, default: pino } } });
  return { options, requestLogPath: exportsOf.requestLogPath };
}
const errorLike = (e) => !!e && typeof e === 'object' && typeof e.message === 'string';
function errSerializer(e, seen = new Set()) {
  if (!errorLike(e) || seen.has(e)) return e;
  seen.add(e);
  const out = { type: e.constructor && e.constructor.name !== 'Object' ? e.constructor.name : e.name, message: e.message, stack: e.stack };
  if (errorLike(e.cause)) { out.message += `: ${e.cause.message}`; out.stack = `${out.stack || ''}\ncaused by: ${e.cause.stack || ''}`; }
  if (Array.isArray(e.errors)) out.aggregateErrors = e.errors.map((x) => errSerializer(x, seen));
  for (const k in e) if (out[k] === undefined) { if (errorLike(e[k])) { if (k !== 'cause') out[k] = errSerializer(e[k], seen); } else out[k] = e[k]; }
  return out;
}
const parsePath = (p) => [...p.matchAll(/\[(?:'([^']+)'|"([^"]+)"|(\*|\d+))\]|([^.[\]]+)/g)].map((m) => m[1] || m[2] || m[3] || m[4]);
function redactAt(node, parts) {
  if (node == null || typeof node !== 'object') return;
  const [head, ...rest] = parts;
  for (const k of head === '*' ? Object.keys(node) : [head]) {
    if (!(k in node) || node[k] == null) continue;
    if (rest.length) redactAt(node[k], rest); else node[k] = '[Redacted]';
  }
}
function serialize(line, options) {
  const fields = {};
  for (const [k, v] of Object.entries(line.fields)) if (v !== undefined) fields[k] = k === 'err' ? errSerializer(v) : v;
  const plain = JSON.parse(JSON.stringify(fields));
  for (const p of (options && options.redact) || []) redactAt(plain, parsePath(p));
  return JSON.stringify({ level: line.level, ...plain, msg: line.msg });
}
module.exports = { loggerOptions, serialize, errSerializer };
