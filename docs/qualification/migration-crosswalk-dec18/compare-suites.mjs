#!/usr/bin/env node
// compare-suites.mjs --in <dir> [--known <csv>] [--control merged]: which tests pass on the control but not on
// a mixed order. Every job is judged as check-suites.mjs judges it, against the same list,
// and the exit codes are the same: 0 all passed, 3 only listed failures remain, 1 anything else.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LIST, exitCode, judge } from './suite-results.mjs';
const opt = (n, otherwise) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? otherwise : process.argv[i + 1]; };
const root = resolve(opt('in'));
const candidate = process.env.CROSSWALK_CANDIDATE === 'yes';
const problems = [], known = [], unfinished = [];
const load = (tree, arm) => {
  const v = judge(join(root, 'suites', tree, arm), tree, arm, candidate ? null : opt('known', LIST));
  problems.push(...v.problems.map((p) => `${tree}/${arm}: ${p}`));
  known.push(...v.known.map((k) => `${tree}/${arm}: ${k}`));
  unfinished.push(...v.unfinished.map((u) => `${tree}/${arm}: ${u}`));
  return v;
};
const report = {}; const rows = [['suites', 'mixed order', 'file', 'test', 'control', 'mixed', 'error']];
// The clean order "release" ends at 4406, because 4407 needs both histories. "merged" is the clean
// order of the whole tree, the one scripts/local-db/up.sh builds, and can be the control instead.
const clean = opt('control', 'release');
if (!['release', 'merged'].includes(clean)) throw new Error(`--control is release or merged, not ${clean}`);
for (const [tree, control] of [['release', clean], ['pr827', 'pr827']]) {
  const base = load(tree, control);
  report[tree] = { control: base.tally };
  for (const arm of candidate ? ['shared-ci', 'pr827-first'] : ['shared-ci', 'pr827-first', 'shared-ci+cdef']) {
    const mixed = load(tree, arm);
    // Decision D1 withholds four privileges from the server role. This order is shared-ci with the
    // four given back, and nothing else changed, so a test that passes only here needs one of them.
    if (!candidate && tree === 'release' && arm === 'shared-ci') {
      const granted = load(tree, 'shared-ci-4383');
      const needs = [...granted.results].filter(([k, t]) => t.status === 'pass' && mixed.results.get(k)?.status === 'fail');
      for (const [, t] of needs) problems.push(`release depends on a privilege that decision D1 withholds: ${t.file} > ${t.name}`);
      for (const [k, t] of base.results) if (t.status === 'pass' && !granted.results.has(k)) problems.push(`release/shared-ci-4383: passed on the control and did not run here: ${t.file} > ${t.name}`);
      report[tree]['shared-ci-4383'] = { ...granted.tally, needAWithheldPrivilege: needs.length };
    }
    const worse = [];
    for (const [k, t] of base.results) { const m = mixed.results.get(k); if (t.status === 'pass' && m?.status !== 'pass') worse.push([tree, arm, t.file, t.name, t.status, m?.status ?? 'did not run', m?.error ?? '']); }
    for (const [tr, , file, name, , status] of worse) if (status === 'did not run') problems.push(`${tr}/${arm}: passed on the control and did not run here: ${file} > ${name}`);
    const better = [...mixed.results].filter(([k, t]) => t.status === 'pass' && base.results.get(k)?.status !== 'pass');
    for (const [k] of better) problems.push(`${tree}/${arm}: passes here but not on the control: ${k.replace('\t', ' > ')}`);
    report[tree][arm] = { ...mixed.tally, passOnControlOnly: worse.length, passOnMixedOnly: better.length };
    rows.push(...worse);
  }
  for (const t of base.results.values()) if (t.status === 'fail') rows.push([tree, '(control)', t.file, t.name, 'fail', '', t.error]);
}
const csv = rows.map((r) => r.map((v) => { const s = String(v).replace(/\s+/g, ' '); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n') + '\n';
writeFileSync(join(root, 'suites', 'comparison.csv'), csv);
report.findings = problems; report.knownFailures = known; report.stillTodo = unfinished;
writeFileSync(join(root, 'suites', 'comparison.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1)); console.log(csv.slice(0, 30000));
for (const p of problems) console.log(`::error::${p}`);
process.exitCode = exitCode({ problems, known });
if (process.exitCode === 3) console.log(`Not a pass. Only the ${known.length} listed failures remain, and each waits for the finding or decision named beside it.`);
