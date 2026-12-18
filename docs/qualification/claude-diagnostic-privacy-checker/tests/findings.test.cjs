'use strict';
/** findings.json must match the frozen source, the patches and the inventory. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const work = path.resolve(__dirname, '..'); const root = path.resolve(work, '../snapshot');
const { findings } = JSON.parse(fs.readFileSync(path.join(work, 'findings.json'), 'utf8'));
const line = (f, n) => fs.readFileSync(path.join(root, f), 'utf8').split('\n')[n - 1] || '';
for (const f of findings) test(`${f.id} evidence lines, callers and patch exist`, () => {
  for (const e of f.evidence) assert.ok(line(e.file, e.line).includes(e.contains), `${e.file}:${e.line} lacks ${e.contains}`);
  for (const c of Array.isArray(f.callers) ? f.callers : []) { const [p, n] = c.split(/:(?=\d+$)/); assert.match(line(p, Number(n)), /\(/, c); }
  if (f.repair) assert.ok(fs.existsSync(path.join(work, f.repair)), f.repair);
});
test('DP-01: no screen in the snapshot calls either client function', () => {
  const uses = [];
  for (const e of fs.readdirSync(path.join(root, 'travel-buddy-standalone'), { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.tsx?$/.test(e.name)) continue;
    const p = path.join(e.parentPath, e.name);
    if (/__tests__|\.test\./.test(p)) continue;
    for (const l of fs.readFileSync(p, 'utf8').split('\n')) if (/getActivityRecommendations|getForYouRecommendations/.test(l) && !/export async function/.test(l)) uses.push(p);
  }
  assert.deepEqual(uses, []);
});
test('every finding the inventory names is described, and every patch belongs to one', () => {
  const ids = new Set(findings.map((f) => f.id));
  const { valuesByFinding } = JSON.parse(fs.readFileSync(path.join(work, 'inventory/inventory-summary.json'), 'utf8'));
  for (const id of Object.keys(valuesByFinding)) assert.ok(ids.has(id), id);
  assert.deepEqual(fs.readdirSync(path.join(work, 'patches')).map((p) => `patches/${p}`).sort(), findings.map((f) => f.repair).filter(Boolean).sort());
});
