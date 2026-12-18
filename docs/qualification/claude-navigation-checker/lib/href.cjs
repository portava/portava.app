'use strict';
const { ts, propName, unwrap } = require('./common.cjs');

/**
 * Turn an evaluated value into destinations the way Expo Router does:
 * strings are split into path and query; { pathname, params } substitutes [name]
 * from params and sends the rest as query parameters.
 */
function toHrefs(values, ev) {
  const out = [];
  for (const v of values) {
    if (v.k === 'str' && v.parts.every((p) => p.lit === '')) out.push({ kind: 'none', empty: true });
    else if (v.k === 'str') out.push(fromString(v));
    else if (v.k === 'obj') out.push(...fromObject(v, ev));
    else if (v.k === 'un') out.push({ kind: 'unresolved', reason: v.reason, node: v.node, via: v.viaProducer });
    else if (v.k === 'null') out.push({ kind: 'none' });
    else out.push({ kind: 'unresolved', reason: 'not-a-destination', node: v.node });
  }
  return out;
}

const textOf = (parts) => parts.map((p) => (p.lit !== undefined ? p.lit : `\${${p.expr}}`)).join('');

function splitUrl(parts) {
  const pathParts = []; const queryParts = []; let where = 'path';
  for (const p of parts) {
    if (p.lit === undefined) { if (where === 'path') pathParts.push(p); else if (where === 'query') queryParts.push(p); continue; }
    let s = p.lit;
    if (where === 'path') { const i = s.search(/[?#]/); if (i < 0) { pathParts.push({ ...p, lit: s }); continue; } if (i > 0) pathParts.push({ lit: s.slice(0, i) }); where = s[i] === '?' ? 'query' : 'hash'; s = s.slice(i + 1); }
    if (where === 'query') { const h = s.indexOf('#'); queryParts.push({ lit: h < 0 ? s : s.slice(0, h) }); if (h >= 0) where = 'hash'; }
  }
  return { pathParts, queryParts };
}

function toSegments(pathParts) {
  const segs = []; let cur = [];
  const flush = () => {
    if (cur.length) {
      if (cur.every((p) => p.lit !== undefined)) { const lit = cur.map((p) => p.lit).join(''); if (lit) segs.push({ lit: safeDecode(lit) }); } else segs.push({ hole: true, parts: cur });
    }
    cur = [];
  };
  for (const p of pathParts) {
    if (p.lit === undefined) { cur.push(p); continue; }
    p.lit.split('/').forEach((t, i) => { if (i) flush(); if (t) cur.push({ lit: t }); });
  }
  flush();
  return segs;
}
function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }

function parseQuery(queryParts) {
  const params = new Map(); let open = false; const dup = []; let piece = [];
  const flush = () => {
    if (!piece.length) return;
    const first = piece[0]; const eq = first.lit !== undefined ? first.lit.indexOf('=') : -1;
    if (eq < 0) { if (first.lit === undefined || piece.length > 1) open = true; else if (first.lit) params.set(first.lit, { parts: [] }); } else {
      const key = safeDecode(first.lit.slice(0, eq)); const parts = [{ lit: first.lit.slice(eq + 1) }, ...piece.slice(1)].filter((x) => x.lit !== '');
      if (params.has(key)) dup.push({ key, a: params.get(key).parts, b: parts });
      params.set(key, { parts });
    }
    piece = [];
  };
  for (const p of queryParts) {
    if (p.lit === undefined) { piece.push(p); continue; }
    p.lit.split('&').forEach((t, i) => { if (i) flush(); if (t) piece.push({ lit: t }); });
  }
  flush();
  return { params, open, dup };
}

function fromString(v) {
  const text = textOf(v.parts); const lead = v.parts[0] && v.parts[0].lit !== undefined ? v.parts[0].lit : '';
  const base = { kind: 'path', text, origin: v.origin, emptyAlternative: v.emptyAlternative, fallback: v.fallback, via: v.viaProducer };
  if (/^[a-z][a-z0-9+.-]*:/i.test(lead) || lead.startsWith('//')) return { ...base, kind: 'url', parts: v.parts };
  const { pathParts, queryParts } = splitUrl(v.parts);
  const q = parseQuery(queryParts);
  return { ...base, segs: toSegments(pathParts), relative: /^\.\.?(\/|$)/.test(lead), absolute: lead.startsWith('/'), leadingHole: !!(v.parts[0] && v.parts[0].lit === undefined), query: q.params, openQuery: q.open, dup: q.dup, objectForm: false };
}

/** Read object-literal params, following spreads; anything unreadable makes the set open. */
function readParams(values, ev) {
  const params = new Map(); let open = false;
  const readObj = (o, optional) => {
    for (const p of o.node.properties) {
      if (ts.isSpreadAssignment(p)) {
        const s = ev.evaluate(p.expression, o.env); const objs = s.filter((x) => x.k === 'obj');
        if (s.some((x) => x.k === 'un')) open = true;
        for (const x of objs) readObj(x, optional || s.length > 1);
        continue;
      }
      const name = propName(p.name); if (name === null) { open = true; continue; }
      const expr = ts.isPropertyAssignment(p) ? p.initializer : p.name;
      const vals = ts.isPropertyAssignment(p) ? ev.evaluate(expr, o.env, { depth: 0, stack: new Set(), shallow: true }) : ev.identifier(p.name, o.env, { depth: 0, stack: new Set([p]), shallow: true });
      const usable = vals.filter((x) => x.k !== 'null');
      const parts = usable.length ? ev.toParts(usable[0], unwrap(expr), usable.length) : null;
      params.set(name, { parts, optional: optional || usable.length < vals.length, alwaysMissing: !usable.length, node: expr });
    }
  };
  for (const v of values) { if (v.k === 'obj') readObj(v, values.length > 1); else if (v.k !== 'null') open = true; }
  return { params, open };
}

function fromObject(v, ev) {
  const path = ev.getProp(v, 'pathname', v.node, { depth: 0, stack: new Set(), shallow: false });
  if (path.every((p) => p.k === 'null')) return [{ kind: 'unresolved', reason: 'object-without-pathname', node: v.node }];
  const { params, open } = readParams(ev.getProp(v, 'params', v.node, { depth: 0, stack: new Set(), shallow: false }), ev);
  return path.filter((p) => p.k !== 'null').map((p) => {
    if (p.k !== 'str') return { kind: 'unresolved', reason: p.reason || 'runtime-value', node: p.node };
    const h = fromString(p); if (h.kind !== 'path') return h;
    const rest = new Map(params); const missing = []; const conflicts = [];
    const segs = h.segs.map((s) => {
      const m = s.lit !== undefined && /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(s.lit); if (!m) return s;
      const given = rest.get(m[1]); rest.delete(m[1]);
      if (!given || given.alwaysMissing) { missing.push({ name: m[1], certain: !open || (given && given.alwaysMissing) }); return { hole: true, parts: [{ hole: true, expr: `[${m[1]}] (not supplied)`, notSupplied: true }] }; }
      const parts = given.parts.map((x) => ({ ...x, optional: given.optional, fromParams: true }));
      return parts.every((x) => x.lit !== undefined) ? { lit: parts.map((x) => x.lit).join('') } : { hole: true, parts };
    });
    for (const [k, q] of h.query) { if (rest.has(k)) conflicts.push({ key: k, a: q.parts, b: rest.get(k).parts || [] }); else rest.set(k, q); }
    const keys = [...params.keys()];
    const text = `${h.text}${keys.length ? ` {${keys.join(', ')}}` : ''}${open ? ' {…}' : ''}`;
    return { ...h, text, segs, missing, query: rest, openQuery: h.openQuery || open, dup: [...h.dup, ...conflicts], objectForm: true, templated: h.segs.some((s) => s.lit && /^\[.+\]$/.test(s.lit)) };
  });
}

module.exports = { toHrefs, textOf, toSegments, splitUrl };
