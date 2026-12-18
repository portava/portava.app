#!/usr/bin/env node
// check-suites.mjs --dir <results> --tree <release|pr827> --order <order> --required <run-tests.sh>
// Decides whether one suite job passes. It fails when a suite file is missing or
// reported nothing, when any test was skipped, when the runner stopped without naming
// a failed test, and on every failed test that known-suite-failures.csv does not list
// for this order. A listed failure that no longer happens fails too.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownFailures, readResults } from './suite-results.mjs';
const opt = (n) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const [dir, tree, order] = [resolve(opt('dir')), opt('tree'), opt('order')];
const expected = readFileSync(join(dir, 'expected-files.txt'), 'utf8').split('\n').filter(Boolean);
const results = readResults(dir);
const problems = [];
if (!expected.length) problems.push('no suite file was selected');
// The release branch names the suites that may never go missing. Hold this run to the same list.
if (tree === 'release') for (const m of new Set(readFileSync(resolve(opt('required')), 'utf8').match(/src\/test\/db\/[\w.]+\.db\.test\.ts/g) ?? [])) if (!expected.includes(m.split('/').at(-1))) problems.push(`required suite is missing: ${m}`);
const reported = new Set([...results.values()].map((t) => t.file));
for (const f of expected) if (!reported.has(f)) problems.push(`no result from ${f}`);
for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
  const exit = existsSync(join(dir, f.replace('.jsonl', '.exit'))) ? readFileSync(join(dir, f.replace('.jsonl', '.exit')), 'utf8').trim() : 'never written';
  const failed = readFileSync(join(dir, f), 'utf8').split('\n').some((l) => l && JSON.parse(l).status === 'fail');
  if (exit !== '0' && !failed) problems.push(`the runner for ${f} ended with exit ${exit} and named no failed test`);
  if (exit === '0' && failed) problems.push(`the runner for ${f} ended with exit 0 although a test failed`);
}
const known = knownFailures(join(dirname(fileURLToPath(import.meta.url)), 'known-suite-failures.csv')).filter((k) => k.tree === tree && k.order === order);
const tally = {};
for (const [key, t] of results) {
  tally[t.status] = (tally[t.status] ?? 0) + 1;
  if (t.status === 'pass') continue;
  if (t.status === 'fail' && known.some((k) => k.key === key)) { tally['known failure'] = (tally['known failure'] ?? 0) + 1; continue; }
  problems.push(`${t.status}: ${key.replace('\t', ' > ')}${t.error ? ` :: ${t.error.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
}
for (const k of known) if (results.get(k.key)?.status !== 'fail') problems.push(`listed as a known failure but ${results.has(k.key) ? results.get(k.key).status : 'absent'}: ${k.key.replace('\t', ' > ')}`);
if (!tally.pass) problems.push('no test passed');
console.log(`${tree} suites on ${order}: ${expected.length} files expected, ${reported.size} reported, ${JSON.stringify(tally)}`);
for (const p of problems) console.log(`::error::${p}`);
process.exitCode = problems.length ? 1 : 0;
