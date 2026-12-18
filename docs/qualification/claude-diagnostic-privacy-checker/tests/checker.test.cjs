'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { spawnSync } = require('node:child_process');
const work = path.resolve(__dirname, '..');
const cli = path.join(work, 'checker/diagnostic-inventory.cjs');
const tree = path.join(work, 'fixtures/checker-tree');
const root = path.resolve(work, '../snapshot');
const { runInventory } = require(cli);
const S = 'artifacts/api-server/src/'; const M = 'travel-buddy-standalone/src/';

const inv = runInventory({ root: tree });
const find = (message, file) => inv.records.find((r) => r.message === message && (!file || r.file === file));
const copyOf = (name, edit) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); fs.cpSync(tree, d, { recursive: true }); edit(d); return d; };
const append = (d, f, text) => fs.appendFileSync(path.join(d, f), text);
const run = (dir, ...a) => spawnSync(process.execPath, [cli, '--root', dir, '--quiet', ...a], { encoding: 'utf8' });

test('follows renamed imports, child loggers and destructuring back to the request', () => {
  const v = find('renamed and destructured').leaves[0];
  assert.equal(v.category, 'free_text'); assert.match(v.origin, /request:req\.query\.q/); assert.equal(v.disposition, 'needs_review');
  assert.equal(find('destructured method').leaves[0].category, 'coordinates');
});
test('follows a logger and a value through an options object', () => {
  const r = find('options'); assert.ok(r); const v = r.leaves[0];
  assert.equal(v.category, 'free_text'); assert.equal(v.callers.length, 1); assert.equal(v.callers[0].file, `${S}routes/places.ts`); assert.match(v.callers[0].origin, /request:req\.body\.note/);
});
test('keeps the callers of a shared wrapper on one record', () => {
  const v = find('wrapper').leaves[0]; assert.equal(v.callers.length, 1); assert.match(v.callers[0].origin, /request:req\.query\.q/);
});
test('sees .call() and spread objects', () => {
  assert.equal(find('call').leaves[0].category, 'free_text'); assert.equal(find('spread').leaves[0].disposition, 'needs_review');
});
test('marks an unresolved or injected logger instead of dropping it', () => assert.match(find('unresolved holder').resolution, /injected|unresolved/));
test('separates sanitized values and aggregates from raw ones', () => {
  assert.equal(find('sanitized').leaves[0].disposition, 'mitigated'); assert.equal(find('aggregate only').leaves[0].category, 'aggregate');
});
test('separates development, release and every-build calls, and the surfaces', () => {
  const got = inv.records.filter((r) => r.file === `${M}lib/report.ts` && r.function === 'tell').map((r) => `${r.surface}/${r.config}`).sort();
  assert.deepEqual(got, ['breadcrumb/all', 'crash_event/all', 'device_log/all', 'device_log/development', 'device_log/release']);
});
test('code after an early release return counts as development only', () => {
  assert.equal(find('[early release]').config, 'release'); assert.equal(find('[early development]').config, 'development');
});
test('a name match alone produces nothing, and test files are skipped', () => {
  assert.equal(inv.records.some((r) => /clean\.ts|ignored/.test(r.file)), false);
});
test('the same tree gives the same bytes', () => {
  const read = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-')); run(tree, '--out', d); return fs.readFileSync(path.join(d, 'inventory.json'), 'utf8') + fs.readFileSync(path.join(d, 'inventory-summary.json'), 'utf8'); };
  const a = read(); assert.equal(a, read()); assert.equal(a.includes(work), false, 'no machine path in the output');
});

// ── review gate, with deliberately corrupted copies ──
const review = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rev-')), 'd.json');
fs.writeFileSync(review, JSON.stringify({ groups: { ok: { disposition: 'accepted', why: 'fixture' } }, leaves: Object.fromEntries(inv.records.flatMap((r) => r.leaves).filter((l) => l.disposition === 'needs_review').map((l) => [l.leafId, 'ok'])) }));
const check = (d) => run(d, '--dispositions', review, '--check').status;
test('a fully reviewed tree passes', () => assert.equal(check(tree), 0));
test('unrelated lines above a call do not disturb its review', () => assert.equal(check(copyOf('shift', (d) => { const f = path.join(d, `${S}routes/places.ts`); fs.writeFileSync(f, `// one\n// two\n${fs.readFileSync(f, 'utf8')}`); })), 0));
test('corrupted copy: a new raw value fails', () => assert.equal(check(copyOf('new', (d) => append(d, `${S}routes/places.ts`, 'export function h(req: any) { req.log.warn({ phone: req.body.phone }, "added"); }\n'))), 1));
test('corrupted copy: removing the sanitizer fails', () => assert.equal(check(copyOf('raw', (d) => { const f = path.join(d, `${S}routes/places.ts`); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('requestLogPath(req.url)', 'req.url')); })), 1));
test('corrupted copy: a review left behind by a deleted call fails', () => assert.equal(check(copyOf('gone', (d) => fs.rmSync(path.join(d, `${M}lib/report.ts`)))), 1));

// ── the real source ──
const real = runInventory({ root, dispositions: path.join(work, 'checker/dispositions.json') });
test('frozen snapshot: every value is reviewed and no review is stale', () => {
  assert.deepEqual(real.records.flatMap((r) => r.leaves).filter((l) => l.disposition === 'needs_review'), []); assert.deepEqual(real.stale, []);
});
test('frozen snapshot: an independent text scan finds no call the inventory lacks', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(work, 'checker/config.json'), 'utf8'));
  const skip = [...cfg.testPatterns, ...cfg.excluded.map((e) => e.pattern)].map((p) => new RegExp(p));
  const seen = new Set(real.records.map((r) => `${r.file}:${r.line}`));
  const call = /(?:\bconsole\.(?:log|info|warn|error|debug|trace)|\b[A-Za-z_]*[lL]og(?:ger)?\??\.(?:trace|debug|info|warn|error|fatal)|\b(?:[sS]entry|scope)\??\.(?:capture\w+|addBreadcrumb|set(?:User|Extra|Tag|Context)s?))(?:\?\.)?\s*\(/g;
  let total = 0; const missing = [];
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.tsx?$/.test(e.name) || e.name.endsWith('.d.ts')) continue;
    const rel = path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/');
    if (!cfg.surfaces.some((s) => rel.startsWith(s.prefix)) || skip.some((p) => p.test(rel) || p.test(`/${rel}`))) continue;
    fs.readFileSync(path.join(root, rel), 'utf8').split('\n').forEach((line, i) => {
      const code = line.replace(/^\s*(\*|\/\/|\/\*).*/, '').replace(/\s\/\/.*/, '');
      for (const _ of code.matchAll(call)) { total += 1; if (!seen.has(`${rel}:${i + 1}`)) missing.push(`${rel}:${i + 1}`); }
    });
  }
  assert.ok(total > 3900, `scan looks broken: ${total}`); assert.deepEqual(missing, []);
});
