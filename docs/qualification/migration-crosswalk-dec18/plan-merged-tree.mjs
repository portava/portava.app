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
import { FOLLOWUPS, overrides, overridesWith4383, readTrees, REPAIR, shared, WITHDRAWALS } from './trees.mjs';

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i < 0 ? null : resolve(argv[i + 1]); };
const replays = opt('replays');
// own827 and ownRelease are each side's files after 4043.
const { merged: names, own827, ownRelease, read } = readTrees(opt('pr827'));
const merged = names.map((filename) => ({ filename, sql: read(filename) }));
const ledger = (arm, label) => JSON.parse(readFileSync(join(replays, arm, `ledger-${label}.json`), 'utf8'));

const onSharedCi = (f) => f < '4318' && !/^407[56]_/.test(f); // as in replay.mjs
const twice = (names) => { const n = new Map(); for (const f of names) { const p = f.slice(0, 4); n.set(p, (n.get(p) ?? 0) + 1); } return [...n].filter(([, c]) => c > 1).map(([p]) => p).sort(); };
const cases = [
  ['neither history applied', ledger('release', 'base'), [...own827, ...ownRelease]],
  ['PR 827 applied, release pending', ledger('pr827-first', '1-pr827'), ownRelease],
  ['release applied, PR 827 pending', ledger('release', '1-release'), [...own827, ...ownRelease.filter((f) => f >= FOLLOWUPS)]], // the release order ends before these: they need both histories
  ['shared CI on 2026-12-18', ledger('shared-ci', '2-pr827'), ownRelease.filter((f) => !onSharedCi(f))],
  ['both applied', ledger('shared-ci', '3-release'), []],
].map(([target, rowsInLedger, names]) => { const chain = names.filter((f) => f !== REPAIR); return [target, rowsInLedger, chain, twice(chain)]; });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rows = cases.map(([target, rowsInLedger, expected, pairs]) => {
  const plan = planApply(merged, rowsInLedger, [], overrides);
  // Decision D2: both pairs pass. Without the list that names them the planner refuses each pair that is pending.
  const known = [...names, ...rowsInLedger.map((r) => r.filename)];
  const prefixesOf = (problems) => problems.map((problem) => /^prefix (\d+)/.exec(problem)?.[1] ?? problem).sort();
  const refused = prefixesOf(assertUnambiguousOrder(plan.pending, known, shared));
  const withoutTheList = prefixesOf(assertUnambiguousOrder(plan.pending, known));
  const withdrawn = serviceGrantConflicts(plan.pending, rowsInLedger).map((f) => f.slice(0, 4));
  // The same target if someone removed the entry that leaves 4383 out: the planner still refuses,
  // unless it already recorded 4383, and then 4383 is not pending.
  const without = planApply(merged, rowsInLedger, [], overridesWith4383);
  const guarded = serviceGrantConflicts(without.pending, rowsInLedger);
  const recorded = rowsInLedger.some((r) => r.filename === REPAIR);
  return { target, pending: plan.pending.length, orphaned: plan.orphaned.length, drifted: plan.drifted.length, refusedPrefixes: refused, pairsPending: withoutTheList, refusedFor4383: withdrawn, refusedWithoutTheEntry: guarded.map((f) => f.slice(0, 4)), first: plan.pending.slice(0, 3),
    asExpected: same([...plan.pending].sort(), [...expected].sort()) && !refused.length && same(withoutTheList, pairs) && !plan.orphaned.length && !plan.drifted.length && !withdrawn.length && same(guarded, recorded ? [] : WITHDRAWALS) };
});
const text = JSON.stringify(rows, null, 1);
if (opt('out')) writeFileSync(opt('out'), `${text}\n`);
for (const r of rows) console.log(`${r.target}\tpending ${r.pending}\torphaned ${r.orphaned}\tdrifted ${r.drifted}\t${[r.refusedPrefixes.length && `REFUSED: two pending files each for ${r.refusedPrefixes.join(', ')}`, r.refusedFor4383.length && `REFUSED: 4383 would undo ${r.refusedFor4383.join(', ')}`].filter(Boolean).join('; ') || 'plan accepted'}\tif 4383 were put back: ${r.refusedWithoutTheEntry.length ? `refused for ${r.refusedWithoutTheEntry.join(', ')}` : 'already recorded, so it stays out'}`);
if (rows.some((r) => !r.asExpected)) { console.error('::error::the planner disagrees with what the two directories imply'); process.exitCode = 1; }
