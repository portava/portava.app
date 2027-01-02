#!/usr/bin/env node
// check-suites.mjs --dir <results> --tree <release|pr827> --order <order> --required <run-tests.sh> [--known <csv>]
// Judges one suite job. Exit 0: every test passed. Exit 3: the only failures are the ones
// known-suite-failures.csv explains, which is still not a pass. Exit 1: a suite file is
// missing or reported nothing, a test was skipped or is marked todo without being listed, the runner was cut short or named no
// failed test, a failure nobody explained, a listed test that fails with another error, or a
// listed failure that no longer happens. A test that silently never ran inside a file is found
// only by compare-suites.mjs, which knows the tests of the clean order.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LIST, exitCode, judge } from './suite-results.mjs';
const opt = (n, otherwise) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? otherwise : process.argv[i + 1]; };
const [dir, tree, order] = [resolve(opt('dir')), opt('tree'), opt('order')];
const verdict = judge(dir, tree, order, process.env.CROSSWALK_CANDIDATE === 'yes' ? null : opt('known', LIST));
const { expected, problems, known, unfinished, tally } = verdict;
// The release branch names the suites that may never go missing. Hold this run to the same list.
if (tree === 'release') for (const m of new Set(readFileSync(resolve(opt('required')), 'utf8').match(/src\/test\/db\/[\w.]+\.db\.test\.ts/g) ?? [])) if (!expected.includes(m.split('/').at(-1))) problems.push(`required suite is missing: ${m}`);
console.log(`${tree} suites on ${order}: ${expected.length} files expected, ${JSON.stringify(tally)}, ${known.length} known failures, ${problems.length} unexplained problems`);
for (const k of known) console.log(`known failure: ${k}`);
for (const u of unfinished) console.log(`still marked todo, not counted as a pass: ${u}`);
for (const p of problems) console.log(`::error::${p}`);
process.exitCode = exitCode(verdict);
if (process.exitCode === 3) console.log('Not a pass. Every failure reported is a listed one, and each waits for the finding or decision named beside it. Only the final comparison shows that every test of the clean order also ran here.');
