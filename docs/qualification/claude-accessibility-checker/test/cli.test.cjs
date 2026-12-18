'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { broken, cleanup, WORK, FIX } = require('./helpers.cjs');
test.after(cleanup);

const cli = (...a) => { const r = spawnSync(process.execPath, [path.join(WORK, 'a11y-check.cjs'), ...a], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const APP = path.join(FIX, 'app1');
const outDir = () => broken('app1', []);
const book = (dir, targets) => { const p = path.join(dir, 'book.json'); fs.writeFileSync(p, JSON.stringify({ revision: 'fixture', findings: [{ id: 'T-1', rank: 1, severity: 'high', verdict: 'confirmed', title: 'Back has no name', action: 'a', impact: 'i', expected: 'e', observed: 'o', repair: 'r', regressionTest: 't', evidence: [], targets }] })); return p; };
const BACK = { file: 'src/components/names.tsx', quote: 'onPress={() => router.back()}', rule: 'unnamed' };

test('report-only mode exits 0 with open findings', () => { const d = outDir(); const r = cli(APP, '--reviews', book(d, [BACK])); assert.equal(r.code, 0, r.err); assert.match(r.out, /T-1 open/); });
test('--fail-on-confirmed exits 1 while a confirmed finding is open', () => { const d = outDir(); const r = cli(APP, '--reviews', book(d, [BACK]), '--fail-on-confirmed'); assert.equal(r.code, 1); assert.match(r.out, /FAIL: 1/); });
test('--fail-on-confirmed ignores unreviewed rule hits', () => assert.equal(cli(APP, '--reviews', 'none', '--fail-on-confirmed').code, 0));
test('--fail-on-confirmed does not fail on a finding that needs a new review, but says so', () => {
  const d = outDir(); const r = cli(APP, '--reviews', book(d, [{ ...BACK, quote: 'gone' }]), '--fail-on-confirmed');
  assert.equal(r.code, 0); assert.match(r.out, /1 need a new review/); assert.match(r.out, /changed: .*quoted source is gone/);
});
test('mistakes exit 2', () => {
  assert.equal(cli().code, 2); assert.equal(cli(path.join(FIX, 'nowhere')).code, 2); assert.equal(cli(APP, '--nope').code, 2);
  assert.equal(cli(APP, '--reviews').code, 2); assert.equal(cli(APP, '--reviews', path.join(FIX, 'none.json')).code, 2);
});
test('output is the same on every run and holds no absolute paths', () => {
  const a = outDir(), b = outDir();
  for (const d of [a, b]) assert.equal(cli(APP, '--reviews', book(d, [BACK]), '--out', path.join(d, 'out')).code, 0);
  for (const f of ['inventory.json', 'REPORT.md']) {
    const x = fs.readFileSync(path.join(a, 'out', f), 'utf8');
    assert.equal(x, fs.readFileSync(path.join(b, 'out', f), 'utf8'), f);
    assert.ok(!x.includes(WORK), f);
  }
  const inv = JSON.parse(fs.readFileSync(path.join(a, 'out', 'inventory.json'), 'utf8'));
  assert.equal(inv.controls.length, inv.totals.controls);
});
