#!/usr/bin/env node
// check-suites.mjs --dir <results> --tree <release|pr827> --order <order> --required <run-tests.sh>
// Judges one suite job. Exit 0: every test passed. Exit 3: the only failures are the ones
// known-suite-failures.csv explains, which is still not a pass. Exit 1: a suite file is
// missing or reported nothing, a test was skipped, the runner stopped without naming a
// failed test, a failure nobody explained, or a listed failure that no longer happens.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exitCode, judge } from './suite-results.mjs';
const opt = (n) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const [dir, tree, order] = [resolve(opt('dir')), opt('tree'), opt('order')];
const verdict = judge(dir, tree, order);
const { expected, problems, known, tally } = verdict;
// The release branch names the suites that may never go missing. Hold this run to the same list.
if (tree === 'release') for (const m of new Set(readFileSync(resolve(opt('required')), 'utf8').match(/src\/test\/db\/[\w.]+\.db\.test\.ts/g) ?? [])) if (!expected.includes(m.split('/').at(-1))) problems.push(`required suite is missing: ${m}`);
for (const f of existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')) : []) {
  const exit = existsSync(join(dir, f.replace('.jsonl', '.exit'))) ? readFileSync(join(dir, f.replace('.jsonl', '.exit')), 'utf8').trim() : 'never written';
  const failed = readFileSync(join(dir, f), 'utf8').split('\n').some((l) => l && JSON.parse(l).status === 'fail');
  if (exit !== '0' && !failed) problems.push(`the runner for ${f} ended with exit ${exit} and named no failed test`);
  if (exit === '0' && failed) problems.push(`the runner for ${f} ended with exit 0 although a test failed`);
}
console.log(`${tree} suites on ${order}: ${expected.length} files expected, ${JSON.stringify(tally)}, ${known.length} known failures, ${problems.length} unexplained problems`);
for (const k of known) console.log(`known failure: ${k}`);
for (const p of problems) console.log(`::error::${p}`);
process.exitCode = exitCode(verdict);
if (process.exitCode === 3) console.log('Not a pass. Only the listed failures remain, and each waits for the finding or decision named beside it.');
