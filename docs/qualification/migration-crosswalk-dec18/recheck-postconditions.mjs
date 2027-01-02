#!/usr/bin/env node
// recheck-postconditions.mjs --arm <order> --pr827 <checkout> --out <dir> [--release <checkout>]
//   (LOCAL_DB_URL: the finished replay of that order)
// Runs every migration's own final check again at the end of the chain, as stage 4 of
// certify:migrations does with --all-ledger, and with that stage's own planner. Each branch
// keeps a list of checks that a later migration replaced on purpose
// (src/scripts/lib/postconditionAmendments.ts), so the checks run three times: with
// release's list, with PR 827's, and with release's plus the entries only PR 827 has.
// It then repeats the run certification makes right after an apply, which covers only the
// files that one apply recorded: here, the files of the last step of the order.
// Every check runs in a transaction that is rolled back. It reports failures and ends 0:
// compare.mjs holds them against evidence/final-checks.csv.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { localDatabase } from './local-database.mjs';
import { readTrees } from './trees.mjs';

const opt = (name, otherwise) => { const i = process.argv.indexOf(`--${name}`); if (i < 0 && otherwise === undefined) throw new Error(`--${name} is required`); return i < 0 ? otherwise : process.argv[i + 1]; };
const HERE = dirname(fileURLToPath(import.meta.url));
const { url } = localDatabase();
const arm = opt('arm'), pr827 = resolve(opt('pr827')), release = resolve(opt('release', join(HERE, '../../..')));
const lib = (root, file) => import(pathToFileURL(join(root, 'artifacts/api-server/src/scripts/lib', file)));
const { isAssertionOnlyDoBlock, planPostconditionAmendments, planPostconditionRerun, postconditionBlocks, supersededPostconditionFiles } = await lib(release, 'migrationSqlBlocks.ts');
const ofRelease = (await lib(release, 'postconditionAmendments.ts')).POSTCONDITION_AMENDMENTS;
const of827 = (await lib(pr827, 'postconditionAmendments.ts')).POSTCONDITION_AMENDMENTS;
const block = (a) => `${a.file}:${a.blockLine}`;
const only827 = of827.filter((a) => !ofRelease.some((b) => block(a) === block(b)));

const psql = (input) => {
  const r = spawnSync('psql', ['-X', '-q', '-At', url, '-f', '-'], { input, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(r.stderr.slice(0, 600));
  return r.stdout;
};
const trees = readTrees(join(pr827, 'artifacts/api-server/src/migrations'));
const onDisk = new Set(trees.merged);
// A 'backfill' receipt for an own file means it was left out, not applied.
const applied = new Set(psql(`SELECT filename FROM public.schema_migration_ledger WHERE filename < '4044' OR checksum <> 'backfill';`).split('\n').filter(Boolean));
// up.sh cannot run 2490 before PostgreSQL 17, which added the privilege it names. The replay
// still gives it a receipt, so its check would fail there for that reason alone.
if (Number(psql('SHOW server_version_num;')) < 170000) applied.delete('2490_destructive_privilege_boundary.sql');
const scope = trees.merged.filter((f) => applied.has(f));
const sqlOf = (f) => (onDisk.has(f) ? trees.read(f) : null);
const declarations = new Map(trees.merged.map((f) => [f, supersededPostconditionFiles(sqlOf(f))]).filter(([, named]) => named.length));
const hasOne = (f) => onDisk.has(f) && postconditionBlocks(sqlOf(f)).length > 0;
const rerun = (files) => planPostconditionRerun(files, applied, declarations, hasOne);

// The restore rehearsal preserves the first two stages and records the
// reapplication under its own note. Otherwise this check selects stage two.
const restored = 'disposable reapply after restore';
const steps = psql(`SELECT notes, filename FROM public.schema_migration_ledger WHERE notes LIKE 'disposable crosswalk replay %' OR notes = '${restored}' ORDER BY filename COLLATE "C";`).split('\n').filter(Boolean).map((l) => l.split('|'));
const lastStep = steps.some(([notes]) => notes === restored) ? restored : steps.map(([notes]) => notes).sort().at(-1);
const lastApply = steps.filter(([notes, f]) => notes === lastStep && applied.has(f)).map(([, f]) => f);
if (!lastApply.length) throw new Error('the ledger names no file applied by the last step');

function recheck(amendments, files = scope) {
  const plan = rerun(files);
  const amended = planPostconditionAmendments({ files: plan.run, applied, amendments, sqlOf, resolveSuperseded: (f) => rerun([f]).run[0] ?? f });
  const blocks = amended.blocks.filter((b) => isAssertionOnlyDoBlock(b.text));
  const out = psql(blocks.map((b, i) => `BEGIN;\n${b.text}\n\\echo @@${i} :ERROR :LAST_ERROR_MESSAGE\nROLLBACK;\n\\set LAST_ERROR_MESSAGE ''`).join('\n'));
  const answers = new Map(out.split(/^@@/m).slice(1).map((a) => { const m = /^(\d+) (true|false) ?([\s\S]*)$/.exec(a); return [Number(m[1]), { failed: m[2] === 'true', message: m[3].replace(/\s+/g, ' ').trim() }]; }));
  if (answers.size !== blocks.length) throw new Error(`${blocks.length} checks were sent and ${answers.size} answered`);
  const failed = blocks.map((b, i) => ({ check: `${b.file}:${b.line}`, ...answers.get(i) })).filter((r) => r.failed);
  return { checks: blocks.map((b) => `${b.file}:${b.line}`), refused: [...amended.refused, ...plan.refused.map((r) => `${r.by} supersedes ${r.file} without a check of its own`)], failed: failed.map(({ check, message }) => ({ check, message })) };
}

const report = { arm, files: scope.length, onlyInPr827List: only827.map(block), lists: { release: recheck(ofRelease), pr827: recheck(of827), both: recheck([...ofRelease, ...only827]) }, lastApply: { files: lastApply.length, ...recheck(ofRelease, lastApply) } };
const out = join(resolve(opt('out')), arm);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'postconditions.json'), JSON.stringify(report, null, 1));
for (const [list, r] of [...Object.entries(report.lists), [`release, last ${lastApply.length} files`, report.lastApply]]) {
  console.log(`${arm}, ${list} list: ${r.checks.length} checks, ${r.failed.length} failed, ${r.refused.length} refused`);
  for (const f of r.failed) console.log(`  ${f.check}  ${f.message.slice(0, 260)}`);
  for (const f of r.refused) console.log(`  refused: ${f.slice(0, 260)}`);
}
