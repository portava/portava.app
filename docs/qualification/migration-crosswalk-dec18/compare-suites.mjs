#!/usr/bin/env node
// compare-suites.mjs --in <dir>: which tests pass on the control but not on a hybrid.
// A test that did not run is listed too; it is never counted as a pass. Exits 1 when a
// job left no results, or when a test passes on the control only and is not already in
// known-suite-failures.csv.
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownFailures, readResults } from './suite-results.mjs';
const i = process.argv.indexOf('--in');
const root = resolve(process.argv[i + 1]);
const load = (tree, arm) => readResults(join(root, 'suites', tree, arm));
const known = knownFailures(join(dirname(fileURLToPath(import.meta.url)), 'known-suite-failures.csv'));
const problems = [];
const report = {}; const rows = [['suites', 'hybrid order', 'file', 'test', 'control', 'hybrid', 'error']];
for (const [tree, control] of [['release', 'release'], ['pr827', 'pr827']]) {
  const base = load(tree, control); if (!base?.size) { problems.push(`no results for the ${tree} suites on ${control}`); continue; }
  const tally = (m) => [...m.values()].reduce((c, t) => ({ ...c, [t.status]: (c[t.status] ?? 0) + 1 }), {});
  report[tree] = { control: tally(base) };
  for (const arm of ['shared-ci', 'pr827-first', 'shared-ci+acdef']) {
    const h = load(tree, arm); if (!h?.size) { problems.push(`no results for the ${tree} suites on ${arm}`); continue; }
    const worse = [];
    for (const [k, t] of base) { const s = h.get(k)?.status ?? 'did not run'; if (t.status !== 'pass' || s === 'pass') continue; worse.push([tree, arm, t.file, t.name, t.status, s, h.get(k)?.error ?? '']); if (!known.some((x) => x.tree === tree && x.order === arm && x.key === k)) problems.push(`${tree} suites on ${arm}: passes on the control, ${s} here, not explained: ${k.replace('\t', ' > ')}`); }
    const better = [...h].filter(([k, t]) => t.status === 'pass' && base.get(k)?.status !== 'pass').length;
    report[tree][arm] = { ...tally(h), passOnControlOnly: worse.length, passOnHybridOnly: better };
    rows.push(...worse);
  }
  for (const t of base.values()) if (t.status === 'fail') rows.push([tree, '(control)', t.file, t.name, 'fail', '', t.error]);
}
const csv = rows.map((r) => r.map((v) => { const s = String(v).replace(/\s+/g, ' '); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n') + '\n';
writeFileSync(join(root, 'suites', 'comparison.csv'), csv);
writeFileSync(join(root, 'suites', 'comparison.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1)); console.log(csv.slice(0, 30000));
for (const p of problems) console.log(`::error::${p}`);
process.exitCode = problems.length ? 1 : 0;
