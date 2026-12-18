#!/usr/bin/env node
// plan-merged-tree.mjs --pr827 <dir> --replays <crosswalk-out> [--out <file>]
//
// Asks the repository's own planner what it would do with a tree that holds both
// histories, for each ledger a target can have. It connects to nothing: ledgers
// come from the disposable replays. Exits 1 if an answer changes from the recorded one.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MIGRATIONS_DIR, assertUnambiguousOrder, listMigrationFiles, planApply, readOrderOverrides } from '../../../scripts/src/apply-migrations.ts';

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i < 0 ? null : resolve(argv[i + 1]); };
const replays = opt('replays');
const load = (dir) => listMigrationFiles(dir).map((filename) => ({ filename, sql: readFileSync(join(dir, filename), 'utf8') }));
const release = load(MIGRATIONS_DIR);
const have = new Set(release.map((f) => f.filename));
const merged = [...release, ...load(opt('pr827')).filter((f) => !have.has(f.filename))].sort((a, b) => (a.filename < b.filename ? -1 : 1));
const overrides = readOrderOverrides(MIGRATIONS_DIR);
const ledger = (arm, label) => JSON.parse(readFileSync(join(replays, arm, `ledger-${label}.json`), 'utf8'));

const cases = [
  ['neither history applied', ledger('release', 'base'), 236, ['4075', '4076']],
  ['PR 827 applied, release pending', ledger('pr827-first', '1-pr827'), 183, []],
  ['release applied, PR 827 pending', ledger('release', '1-release'), 53, []],
  ['shared CI on 2026-12-18', ledger('shared-ci', '2-pr827'), 65, []],
  ['both applied', ledger('shared-ci', '3-release'), 0, []],
];
const rows = cases.map(([target, rowsInLedger, pending, refused]) => {
  const plan = planApply(merged, rowsInLedger, [], overrides);
  const ambiguous = assertUnambiguousOrder(plan.pending);
  const prefixes = ambiguous.map((problem) => /^prefix (\d+)/.exec(problem)?.[1] ?? problem).sort();
  return { target, pending: plan.pending.length, orphaned: plan.orphaned.length, drifted: plan.drifted.length, refusedPrefixes: prefixes, first: plan.pending.slice(0, 3), asRecorded: plan.pending.length === pending && JSON.stringify(prefixes) === JSON.stringify(refused) && !plan.orphaned.length && !plan.drifted.length };
});
const text = JSON.stringify(rows, null, 1);
if (opt('out')) writeFileSync(opt('out'), `${text}\n`);
for (const r of rows) console.log(`${r.target}\tpending ${r.pending}\torphaned ${r.orphaned}\tdrifted ${r.drifted}\t${r.refusedPrefixes.length ? `REFUSED: two pending files each for ${r.refusedPrefixes.join(', ')}` : 'plan accepted'}`);
if (rows.some((r) => !r.asRecorded)) { console.error('::error::the planner answers differ from the recorded ones'); process.exitCode = 1; }
