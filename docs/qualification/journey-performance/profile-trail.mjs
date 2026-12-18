// Trail visibility fixture (parameterised successor of performance-4140/profile-trail.mjs).
// Exercises the real servableMembers resolver of the tree it is run from (cwd = <tree>/artifacts/api-server).
// Fixed fixture, eight concurrent gateway slots, deterministic 4 ms per read. No network, no database.
//
// usage: node --import tsx/esm profile-trail.mjs --out FILE --meta JSON [--samples 8] [--sizes 64,63,65,128,129]
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { appendFileSync } from 'node:fs';
import os from 'node:os';

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const OUT = arg('out');
const META = JSON.parse(arg('meta', '{}'));
const SAMPLES = Number(arg('samples', '8'));
const SIZES = arg('sizes', '64,63,65,128,129').split(',').map(Number);
const LATENCY = Number(arg('latency', '4'));
const SLOTS = Number(arg('slots', '8'));

const importStart = performance.now();
const { servableMembers } = await import(pathToFileURL(process.cwd() + '/src/services/trails/TrailService.ts'));
const importMs = performance.now() - importStart;

function fixture(n) {
  // Same shape as the Dec 12 fixture, generalised to n routes in n distinct trips:
  // i%4==0 accepted member, i%4==1 invited member, i%4==2 legacy owner, i%4==3 no relation.
  const routes = Array.from({ length: n }, (_, i) => ({ id: 'r' + i, trip_id: 't' + i, owner_user_id: 'host', status: 'active' }));
  const members = routes.map(r => ({ id: r.id, source_type: 'route', source_id: r.id, contributor_id: 'host' }));
  const tables = {
    route_plans: routes,
    trip_members: routes.filter((_, i) => i % 4 < 2).map((r, i) => ({ trip_id: r.trip_id, user_id: 'v', role: 'member', status: i % 2 ? 'invited' : 'accepted' })),
    trips: routes.map((r, i) => ({ id: r.trip_id, owner_id: i % 4 === 2 ? 'v' : 'host' })),
  };
  const expected = routes.filter((_, i) => i % 2 === 0).map(r => r.id);
  return { members, tables, expected };
}

async function profile(n) {
  const { members, tables, expected } = fixture(n);
  const queries = {}; const unknownMethods = new Set(); const reads = [];
  let active = 0; const wait = []; const spans = [];
  function from(table) {
    const filters = []; let single = false; let limit = Infinity; let columns = null;
    const q = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') return (ok, no) => execute().then(ok, no);
        if (prop === 'select') return (cols) => { columns = cols; return q; };
        if (prop === 'eq') return (k, v) => { filters.push(x => x[k] === v); return q; };
        if (prop === 'in') return (k, vs) => { filters.push(x => vs.includes(x[k])); return q; };
        if (prop === 'limit') return (k) => { limit = k; return q; };
        if (prop === 'maybeSingle' || prop === 'single') return () => { single = true; return q; };
        return () => { unknownMethods.add(table + '.' + String(prop)); return q; };
      },
    });
    async function execute() {
      queries[table] = (queries[table] || 0) + 1;
      if (active >= SLOTS) await new Promise(r => wait.push(r)); else active++;
      const w0 = performance.now();
      await new Promise(r => setTimeout(r, LATENCY));
      spans.push([w0, performance.now()]);
      if (wait.length) wait.shift()(); else active--;
      const all = (tables[table] || []).filter(x => filters.every(f => f(x)));
      const rows = all.slice(0, limit);
      reads.push({ table, columns, rows: rows.length, count: all.length });
      return { data: single ? (rows[0] ?? null) : rows, error: null, count: all.length };
    }
    return q;
  }
  const unread = new Set();
  const cpu0 = process.cpuUsage();
  const start = performance.now();
  const visible = await servableMembers({ from }, members, 'v', Date.now(), unread);
  const elapsedMs = performance.now() - start;
  const cpu = process.cpuUsage(cpu0);
  const ids = visible.map(x => x.id);
  // Fixture accounting: union of time with at least one read inside its 4 ms fixture wait, and how late
  // each wait fired. elapsed - union = resolver work plus promise scheduling between reads.
  spans.sort((a, b) => a[0] - b[0]);
  let fixtureUnionMs = 0, curS = -1, curE = -1;
  for (const [s0, e0] of spans) {
    if (s0 > curE) { if (curE > curS) fixtureUnionMs += curE - curS; curS = s0; curE = e0; } else if (e0 > curE) curE = e0;
  }
  if (curE > curS) fixtureUnionMs += curE - curS;
  const lateMs = spans.map(([s0, e0]) => e0 - s0 - LATENCY);
  const readTimeline = spans.map(([s0, e0]) => [+(s0 - start).toFixed(3), +(e0 - start).toFixed(3)]);
  const orderedMatch = JSON.stringify(ids) === JSON.stringify(expected);
  return { size: n, elapsedMs, cpuMs: (cpu.user + cpu.system) / 1000, fixtureUnionMs, outsideFixtureMs: elapsedMs - fixtureUnionMs,
    fixtureLateMsMax: Math.max(...lateMs), fixtureLateMsSum: lateMs.reduce((a, b) => a + b, 0), readTimeline, queries, reads: reads.length, readLog: reads, visible: ids.length,
    expectedVisible: expected.length, orderedMatch, unread: [...unread], unknownMethods: [...unknownMethods] };
}

const out = (r) => appendFileSync(OUT, JSON.stringify({ ...META, ...r, load1: os.loadavg()[0] }) + '\n');
// Cold: the first resolution in a fresh process, right after import.
out({ case: 'trail', state: 'cold', sample: 0, importMs, ...(await profile(64)) });
for (const n of SIZES) {
  for (let i = 1; i <= SAMPLES; i++) {
    const r = await profile(n);
    if (n === 64) assert.ok(r.orderedMatch, 'ordered 32 visible routes');
    out({ case: 'trail', state: i === 1 ? 'warm-up' : 'warm', sample: i, ...r });
  }
}
