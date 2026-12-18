'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cli, FIX, WORK, fs, path } = require('./support.cjs');
const app = (n) => path.join(FIX, n); const TMP = path.join(__dirname, '.tmp');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('report mode exits 0 even when defects are confirmed', () => { const r = cli('--root', app('broken'), '--no-reviews'); assert.equal(r.code, 0, r.err); assert.match(r.out, /CONFIRMED src\/cases\/missing-screen\.tsx:2 .*NAV001/); });
test('enforce mode exits 1 on confirmed defects', () => assert.equal(cli('--root', app('broken'), '--no-reviews', '--mode', 'enforce').code, 1));
test('enforce mode exits 1 on a redirect cycle', () => assert.equal(cli('--root', app('cycle'), '--no-reviews', '--mode', 'enforce').code, 1));
test('enforce mode exits 0 on a clean app', () => assert.equal(cli('--root', app('good'), '--no-reviews', '--mode', 'enforce').code, 0));
test('a run that cannot start exits 2 with one plain line', () => {
  for (const [args, why] of [[[], /--root is required/], [['--root', path.join(FIX, 'none')], /has no app\/ folder/], [['--root', app('good'), '--mode', 'x'], /--mode must be/], [['--nope'], /unknown option --nope/], [['--root'], /needs a value/]]) {
    const r = cli(...args); assert.equal(r.code, 2); assert.match(r.err, why); assert.equal(r.err.trim().split('\n').length, 1);
  }
});
test('output is refused inside the app being checked', () => {
  for (const out of [app('good'), path.join(app('good'), 'out')]) { const r = cli('--root', app('good'), '--out', out); assert.equal(r.code, 2); assert.match(r.err, /outside the app/); }
  assert.equal(fs.existsSync(path.join(app('good'), 'out')), false);
});
test('--out writes JSON and Markdown that agree with each other, and repeats exactly', () => {
  const go = (n) => { const r = cli('--root', app('broken'), '--reviews', path.join(FIX, 'reviews.json'), '--out', path.join(TMP, n), '--revision', 'abc123'); assert.equal(r.code, 0, r.err); return ['results.json', 'report.md'].map((f) => fs.readFileSync(path.join(TMP, n, f), 'utf8')); };
  const [json, md] = go('one'); assert.deepEqual(go('two'), [json, md]);
  const j = JSON.parse(json); assert.equal(j.revision, 'abc123'); assert.match(md, /revision: `abc123`/);
  for (const [k, v] of Object.entries(j.reconciliation.callSites.byStatus)) assert.ok(md.includes(`| ${k} | ${v} |`), k);
  for (const h of ['## Confirmed', '## Suspected', '## Runtime-only', '## Intentional', '## Excluded destinations', '## Stale reviews']) assert.ok(md.includes(h), h);
});
test('the checker does not write to its input', () => {
  const stamp = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const p = path.join(e.parentPath, e.name); return `${p} ${fs.statSync(p).mtimeMs} ${fs.statSync(p).size}`; }).sort();
  const before = stamp(app('broken')); cli('--root', app('broken')); assert.deepEqual(stamp(app('broken')), before);
});

const snapshot = process.env.NAVCHECK_SNAPSHOT || path.join(WORK, '..', 'snapshot', 'travel-buddy-standalone');
test('the supplied app: totals balance and no review is stale', { skip: !fs.existsSync(snapshot) && 'snapshot not present' }, () => {
  const r = cli('--root', snapshot, '--out', path.join(TMP, 'app'), '--quiet'); assert.equal(r.code, 0, r.err);
  const j = JSON.parse(fs.readFileSync(path.join(TMP, 'app', 'results.json'), 'utf8')); const c = j.reconciliation;
  assert.ok(c.files.balanced && c.callSites.balanced); assert.equal(j.missingFromProgram.length, 0); assert.equal(j.parseErrors.length, 0);
  assert.deepEqual(j.staleReviews, []); assert.deepEqual([j.registry.filesMissingFromRegistry, j.registry.registryWithoutFile], [[], []]);
});
