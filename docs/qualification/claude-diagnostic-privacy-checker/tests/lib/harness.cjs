'use strict';
/**
 * Runs REAL application source, transpiled in memory with the local TypeScript
 * parser, against in-memory collectors. Nothing here opens a socket: `fetch`
 * is always a stub, and an import that was neither stubbed nor listed as real
 * is replaced by an inert proxy whose use is recorded.
 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../../baseline/typescript.js');

const FROZEN = path.resolve(__dirname, '../../../snapshot');
const API = 'artifacts/api-server/src';
const APP = 'travel-buddy-standalone';

/** A value that can be called, constructed, awaited, iterated and read forever. */
function inert(name, used) {
  const fn = function () {};
  return new Proxy(fn, {
    get(_t, k) {
      if (k === 'then' || k === Symbol.toStringTag) return undefined;
      if (k === Symbol.toPrimitive) return () => `[inert ${name}]`;
      if (k === Symbol.iterator) return function* () {};
      if (k === '__esModule') return true;
      return inert(`${name}.${String(k)}`, used);
    },
    apply() { used.add(name); return inert(`${name}()`, used); },
    construct() { used.add(`new ${name}`); return inert(`new ${name}`, used); },
  });
}

/** Just enough zod for a route to run: defaults are applied, input is trusted. */
function zodStub() {
  const make = (def) => new Proxy(function () {}, {
    get(_t, k) {
      if (k === '__def') return def;
      if (k === 'then') return undefined;
      if (k === 'default') return (v) => make({ ...def, default: v });
      if (k === 'safeParse') return (v) => ({ success: true, data: apply(def, v) });
      if (k === 'parse') return (v) => apply(def, v);
      return (...a) => make(k === 'object' ? { shape: a[0] } : def);
    },
    apply: () => make(def),
  });
  const apply = (def, v) => {
    if (v === undefined) return def.default;
    if (!def.shape || typeof v !== 'object' || v === null) return v;
    const out = {};
    for (const [k, s] of Object.entries(def.shape)) { const x = apply(s.__def, v[k]); if (x !== undefined) out[k] = x; }
    return out;
  };
  return { z: make({}) };
}

function routerStub() {
  const routes = [];
  const router = new Proxy({}, { get: (_t, m) => (m === 'then' ? undefined : m === 'routes' ? routes : (p, ...h) => { routes.push({ method: String(m), path: p, handler: h[h.length - 1] }); return router; }) });
  return { module: { Router: () => router }, routes, find: (m, p) => { const r = routes.find((x) => x.method === m && x.path === p); if (!r) throw new Error(`route ${m} ${p} not registered`); return r.handler; } };
}

/** Collects what a logger was given, with child bindings merged as pino does. */
function collectLogger() {
  const lines = [];
  const make = (bindings) => {
    const l = {};
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
      l[level] = (a, b) => lines.push(typeof a === 'string' ? { level, fields: { ...bindings }, msg: a } : { level, fields: { ...bindings, ...a }, msg: b });
    }
    l.child = (b) => make({ ...bindings, ...b });
    return l;
  };
  return { logger: make({}), lines };
}

function responseStub() {
  const r = { statusCode: 200, body: undefined, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.end = () => r;
  return r;
}

/**
 * load('lib/push.ts', { root, side: 'server', stubs, real, globals })
 * stubs: keys are matched against the import text and its resolved path.
 */
function load(file, o) {
  const base = path.join(o.root || FROZEN, o.side === 'mobile' ? APP : API);
  const used = o.used || (o.used = new Set());
  const cache = o.cache || (o.cache = new Map());
  const abs = path.isAbsolute(file) ? file : path.join(base, file);
  if (cache.has(abs)) return cache.get(abs);
  const rel = (p) => path.relative(base, p).split(path.sep).join('/');
  const locate = (p) => [p, `${p}.ts`, `${p}.tsx`, p.replace(/\.js$/, '.ts'), p.replace(/\.js$/, '.tsx'), path.join(p, 'index.ts')].find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
  const req = (spec) => {
    const found = spec.startsWith('.') ? locate(path.resolve(path.dirname(abs), spec)) : null;
    const name = found ? rel(found) : spec;
    if (o.stubs && Object.hasOwn(o.stubs, name)) return o.stubs[name];
    if (found && (o.real === 'all' || (o.real || []).includes(name))) return load(found, o);
    return inert(name, used);
  };
  const js = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
    fileName: abs,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText.replace(/\bimport\.meta\.url\b/g, '"file:///synthetic"');
  const exports = {};
  cache.set(abs, exports);
  const globals = { console: quietConsole(), fetch: noNetwork, ...o.globals };
  new Function('exports', 'require', 'module', ...Object.keys(globals), js)(exports, req, { exports }, ...Object.values(globals));
  return exports;
}

/**
 * Evaluates ONE expression or statement cut from the real file by the syntax
 * tree, with its closure supplied. For code that only exists inside a component
 * or a very large handler.
 */
function extract(file, o, pick) {
  const base = path.join(o.root || FROZEN, o.side === 'mobile' ? APP : API);
  const text = fs.readFileSync(path.join(base, file), 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let hit = null;
  (function visit(n) { if (hit) return; const p = pick(ts, n, sf); if (p) { hit = p; return; } ts.forEachChild(n, visit); })(sf);
  if (!hit) throw new Error(`nothing matched in ${file}`);
  const src = hit.getText(sf);
  const asFunction = ts.isStatement(hit) ? `(async () => { ${src} })` : `(${src})`;
  const js = ts.transpileModule(`module.exports = ${asFunction};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', ...Object.keys(o.closure), js)(mod, mod.exports, ...Object.values(o.closure));
  return mod.exports;
}

const noNetwork = async () => { throw new Error('network is not available in this lab'); };
function quietConsole() { return { log() {}, info() {}, warn() {}, error() {}, debug() {} }; }
function collectConsole() {
  const lines = [];
  const c = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) c[m] = (...args) => lines.push({ method: m, args });
  return { console: c, lines };
}
/** Console output as a device or terminal would show it. */
const printed = (lines) => lines.map((l) => `${l.method} ${require('node:util').formatWithOptions({ depth: 6, colors: false }, ...l.args)}`);

module.exports = { FROZEN, API, APP, ts, load, extract, inert, zodStub, routerStub, collectLogger, responseStub, collectConsole, printed, noNetwork };
