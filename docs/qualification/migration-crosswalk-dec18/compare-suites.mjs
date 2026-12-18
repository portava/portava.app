#!/usr/bin/env node
// compare-suites.mjs --in <dir>: which tests pass on the control but not on a hybrid.
// A test that did not run is listed too; it is never counted as a pass.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
const i = process.argv.indexOf('--in');
const root = resolve(process.argv[i + 1]);
const problems = [];
const load = (tree, arm) => {
  const dir = join(root, 'suites', tree, arm);
  if (!existsSync(dir)) {
    problems.push(`${tree}/${arm}: missing results`);
    return new Map();
  }
  const manifest = join(dir, 'expected-files.txt');
  const expected = existsSync(manifest) ? readFileSync(manifest, 'utf8').split('\n').filter(Boolean) : [];
  const missing = new Set(expected);
  if (!expected.length || missing.size !== expected.length) problems.push(`${tree}/${arm}: invalid or missing inventory`);
  const m = new Map();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
    if (!line) continue; const t = JSON.parse(line); if (t.kind === 'suite') {
      if (t.status !== 'pass') problems.push(`${tree}/${arm}: ${t.file} suite ${t.status}`);
      continue;
    }
    if (!expected.includes(t.file) || !t.name || t.kind !== 'test') problems.push(`${tree}/${arm}: unexpected record in ${f}`);
    missing.delete(t.file);
    let k = `${t.file}\t${t.name}`; while (m.has(k)) k += ' (again)'; m.set(k, t);
  }
  for (const file of missing) problems.push(`${tree}/${arm}: ${file} did not run`);
  if (!m.size) problems.push(`${tree}/${arm}: zero completed tests`);
  for (const test of m.values()) {
    if (test.status !== 'pass') problems.push(`${tree}/${arm}: ${test.file} ${test.status}`);
  }
  return m;
};
const report = {}; const rows = [['suites', 'hybrid order', 'file', 'test', 'control', 'hybrid', 'error']];
for (const [tree, control] of [['release', 'release'], ['pr827', 'pr827']]) {
  const base = load(tree, control);
  const tally = (m) => [...m.values()].reduce((c, t) => ({ ...c, [t.status]: (c[t.status] ?? 0) + 1 }), {});
  report[tree] = { control: tally(base) };
  for (const arm of ['shared-ci', 'pr827-first', 'shared-ci+acdef']) {
    const h = load(tree, arm);
    const worse = [];
    for (const [k, t] of base) { const s = h.get(k)?.status ?? 'did not run'; if (t.status === 'pass' && s !== 'pass') worse.push([tree, arm, t.file, t.name, t.status, s, h.get(k)?.error ?? '']); }
    const better = [...h].filter(([k, t]) => t.status === 'pass' && base.get(k)?.status !== 'pass').length;
    if (better) problems.push(`${tree}/${arm}: ${better} hybrid passes missing or failing on control`);
    if (worse.length) problems.push(`${tree}/${arm}: ${worse.length} control passes missing or failing`);
    report[tree][arm] = { ...tally(h), passOnControlOnly: worse.length, passOnHybridOnly: better };
    rows.push(...worse);
  }
  for (const t of base.values()) if (t.status === 'fail') rows.push([tree, '(control)', t.file, t.name, 'fail', '', t.error]);
}
const csv = rows.map((r) => r.map((v) => { const s = String(v).replace(/\s+/g, ' '); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n') + '\n';
writeFileSync(join(root, 'suites', 'comparison.csv'), csv);
report.findings = problems;
writeFileSync(join(root, 'suites', 'comparison.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1)); console.log(csv.slice(0, 30000));
if (problems.length) {
  console.error(`Suite comparison incomplete or failing (${problems.length} findings)`, problems.slice(0, 20));
  process.exitCode = 1;
}
