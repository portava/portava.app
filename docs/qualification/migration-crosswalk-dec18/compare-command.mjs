#!/usr/bin/env node
// compare-command.mjs --in <crosswalk-out>
//
// The `merged` order calls the planner's functions, six stages, one file at a time. The
// `planner-command` order starts the planner's own program once. Both must end in the same place.
// Exits 1 on any difference.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { portless } from './evidence-rows.mjs';

const IN = resolve(process.argv[process.argv.indexOf('--in') + 1]);
const A = 'merged', B = 'planner-command';
const read = (arm, f) => readFileSync(join(IN, arm, f), 'utf8');
const json = (arm, f) => JSON.parse(read(arm, f));
const end = Object.fromEntries([A, B].map((a) => [a, json(a, 'result.json').stages.at(-1).stage]));
const problems = [], facts = [];
const check = (what, a, b, size) => {
  if (isDeepStrictEqual(a, b)) return void facts.push(`${what}: ${size} the same`);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !isDeepStrictEqual(a[k], b[k]));
  problems.push(`${what}: ${keys.length} differ, for example ${keys.slice(0, 5).join(' // ').replace(/\t/g, ' ')}`);
};
for (const a of [A, B]) if (!json(a, 'result.json').completed) problems.push(`${a} did not finish`);
const catalog = (arm, label) => Object.fromEntries(read(arm, `catalog-${label}.tsv`).split('\n').filter(Boolean).map((l) => { const [kind, key, def] = l.split('\t'); return [`${kind}\t${key}`, def]; }));
for (const [when, a, b] of [['catalog facts before', 'base', 'base'], ['catalog facts after', end[A], end[B]]]) { const x = catalog(A, a); check(when, x, catalog(B, b), Object.keys(x).length); }
const rows = portless(json(A, `data-${end[A]}.json`));
check('populated tables, row by row', rows, portless(json(B, `data-${end[B]}.json`)), Object.keys(rows).length);
// Run notes and clock times differ. Everything else a receipt says must not.
const ledger = (arm) => Object.fromEntries(json(arm, `ledger-${end[arm]}.json`).map((r) => [r.filename, [r.checksum, r.applied_by]]));
check('receipts', ledger(A), ledger(B), Object.keys(ledger(A)).length);
const probes = json(A, `probes-${end[A]}.json`);
check('readiness answers', probes, json(B, `probes-${end[B]}.json`), Object.keys(probes).length);
const behaviour = json(A, 'scenarios.json');
check('behaviour checks', behaviour, json(B, 'scenarios.json'), Object.keys(behaviour).length);
const order = (arm) => json(arm, 'files.json').filter((f) => f.status === 'applied').map((f) => f.filename);
check('files, in the order they ran', order(A), order(B), order(A).length);
for (const f of facts) console.log(f);
for (const p of problems) { console.error(`::error::the planner's own command and the merged replay disagree. ${p}`); process.exitCode = 1; }
