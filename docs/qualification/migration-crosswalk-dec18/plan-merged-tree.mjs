#!/usr/bin/env node
// plan-merged-tree.mjs --pr827 <dir> --replays <crosswalk-out> [--out <file>]
//
// Asks the repository's own planner what it would do with a tree that holds both
// histories, for each ledger a target can have. It connects to nothing: ledgers
// come from the disposable replays. What it should answer is worked out from the two
// directories alone, without the planner. Exits 1 if the planner disagrees.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertUnambiguousOrder, planApply, serviceGrantConflicts } from '../../../scripts/src/apply-migrations.ts';
import { overrides, overridesWithG as leaveOut, readTrees } from './trees.mjs';

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i < 0 ? null : resolve(argv[i + 1]); };
const replays = opt('replays');
// own827 and ownRelease are each side's files after 4043.
const { merged: names, own827, ownRelease, read } = readTrees(opt('pr827'));
const merged = names.map((filename) => ({ filename, sql: read(filename) }));
const REPAIR = '4383_restore_service_grants.sql', WITHDRAWALS = ['4053', '4059', '4075', '4076'];
const ledger = (arm, label) => JSON.parse(readFileSync(join(replays, arm, `ledger-${label}.json`), 'utf8'));

const onSharedCi = (f) => f < '4318' && !/^407[56]_/.test(f); // as in replay.mjs
const twice = (names) => { const n = new Map(); for (const f of names) { const p = f.slice(0, 4); n.set(p, (n.get(p) ?? 0) + 1); } return [...n].filter(([, c]) => c > 1).map(([p]) => p).sort(); };
const cases = [
  ['neither history applied', ledger('release', 'base'), [...own827, ...ownRelease]],
  ['PR 827 applied, release pending', ledger('pr827-first', '1-pr827'), ownRelease],
  ['release applied, PR 827 pending', ledger('release', '1-release'), own827],
  ['shared CI on 2026-12-18', ledger('shared-ci', '2-pr827'), ownRelease.filter((f) => !onSharedCi(f))],
  ['both applied', ledger('shared-ci', '3-release'), []],
].map(([target, rowsInLedger, names]) => [target, rowsInLedger, names.length, twice(names)]);
const rows = cases.map(([target, rowsInLedger, pending, refused]) => {
  const plan = planApply(merged, rowsInLedger, [], overrides);
  const ambiguous = assertUnambiguousOrder(plan.pending);
  const withdrawn = serviceGrantConflicts(plan.pending, rowsInLedger).map((f) => f.slice(0, 4));
  const g = planApply(merged, rowsInLedger, [], leaveOut);
  const expectWithdrawn = plan.pending.includes(REPAIR) ? WITHDRAWALS.filter((p) => own827.some((f) => f.startsWith(p) && (plan.pending.includes(f) || rowsInLedger.some((r) => r.filename === f)))) : [];
  const gClears = !serviceGrantConflicts(g.pending, rowsInLedger).length && JSON.stringify(g.pending) === JSON.stringify(plan.pending.filter((f) => f !== REPAIR));
  const prefixes = ambiguous.map((problem) => /^prefix (\d+)/.exec(problem)?.[1] ?? problem).sort();
  return { target, pending: plan.pending.length, orphaned: plan.orphaned.length, drifted: plan.drifted.length, refusedPrefixes: prefixes, refusedFor4383: withdrawn, pendingWithProposalG: g.pending.length, first: plan.pending.slice(0, 3), asExpected: plan.pending.length === pending && JSON.stringify(prefixes) === JSON.stringify(refused) && !plan.orphaned.length && !plan.drifted.length && JSON.stringify(withdrawn) === JSON.stringify(expectWithdrawn) && gClears };
});
const text = JSON.stringify(rows, null, 1);
if (opt('out')) writeFileSync(opt('out'), `${text}\n`);
for (const r of rows) console.log(`${r.target}\tpending ${r.pending}\torphaned ${r.orphaned}\tdrifted ${r.drifted}\t${[r.refusedPrefixes.length && `REFUSED: two pending files each for ${r.refusedPrefixes.join(', ')}`, r.refusedFor4383.length && `REFUSED: 4383 would undo ${r.refusedFor4383.join(', ')}`].filter(Boolean).join('; ') || 'plan accepted'}\twith proposal G ${r.pendingWithProposalG} pending`);
if (rows.some((r) => !r.asExpected)) { console.error('::error::the planner disagrees with what the two directories imply'); process.exitCode = 1; }
