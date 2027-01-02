#!/usr/bin/env node
// run-again-and-return.mjs --arm <order> --pr827 <migrations dir> --out <dir> [--from 4395] [--again 4263]
//   (LOCAL_DB_URL: the finished replay of that order, started with cron.database_name=postgres, or the copies below are refused)
// Works on throwaway copies of the replayed database and leaves the replay itself as it was. Three questions:
//   1. What does each release file from --from on (and those named in --again) do when somebody runs it a second time?
//   2. Do the written rollbacks take these files back, newest first, and does the planner put them back to the same end?
//      What does each one leave behind: objects its file had added, and objects its file had changed or removed,
//      and what the script itself did to objects that its file never touched?
//   3. Do the two orders that guides write down run, with the scripts before and after the planner, and is the end the same?
// Writes <out>/<arm>/run-again.json, <out>/comparison/run-again-<arm>.csv and <out>/comparison/written-orders-<arm>.csv.
// Ends 1 when a return is not exact or a step of a written order does not run.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyMigration, planApply, runPlan } from '../../../scripts/src/apply-migrations.ts';
import { dataSnapshot } from './data-snapshot.mjs';
import { localDatabase } from './local-database.mjs';
import { pausesFor, readRollback, ROAM_OFF, rollbackOf, WRITTEN_ORDERS } from './rollback-files.mjs';
import { overrides, overridesFor, readTrees } from './trees.mjs';

const opt = (name, otherwise) => { const i = process.argv.indexOf(`--${name}`); if (i < 0 && otherwise === undefined) throw new Error(`--${name} is required`); return i < 0 ? otherwise : process.argv[i + 1]; };
const HERE = dirname(fileURLToPath(import.meta.url));
const { url, database } = localDatabase();
const arm = opt('arm'), OUT = join(resolve(opt('out')), arm), from = opt('from', '4395'), again = opt('again', '4263').split(',').filter(Boolean);
const COPY = 'crosswalk_again';
const at = (name) => url.replace(/\w+$/, name);
const run = (target, sql, flags = []) => {
  const r = spawnSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...flags, target, '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(r.stderr.split('\n').filter((l) => /ERROR|FATAL|DETAIL|HINT/.test(l)).join(' | ').replace(/psql:<stdin>:/g, 'line ') || `psql exited ${r.status}`);
  return r.stdout;
};
const psql = (sql, flags) => run(at(COPY), sql, flags);
const admin = (sql) => { for (const s of sql) run(at('postgres'), s); };
const fresh = () => admin([`DROP DATABASE IF EXISTS ${COPY} WITH (FORCE);`, `CREATE DATABASE ${COPY} TEMPLATE ${database} STRATEGY FILE_COPY;`, `ALTER DATABASE ${COPY} SET search_path = "$user", public, extensions;`]);
const CATALOG = readFileSync(join(HERE, 'catalog.sql'), 'utf8');
const catalog = (full = true) => new Map(psql(CATALOG, ['-v', `full=${full}`]).split('\n').filter(Boolean).map((l) => { const [k, key, def] = l.split('\t'); return [`${k}\t${key}`, def]; }));
const json = (sql) => JSON.parse(psql(`SELECT coalesce(json_agg(x), '[]') FROM (${sql}) x;`));
const rows = (sql) => psql(sql).split('\n').filter(Boolean).map((l) => l.split('\t'));
const data = () => dataSnapshot({ rows, json });
const ledger = () => json(`SELECT filename, checksum, applied_by, notes FROM public.schema_migration_ledger ORDER BY filename COLLATE "C"`);
const differing = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
const tables = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((t) => JSON.stringify(a[t]) !== JSON.stringify(b[t])).sort();
const short = (e) => e.message.replace(/\s+/g, ' ').trim();

const trees = readTrees(resolve(opt('pr827')));
const mine = trees.ownRelease.filter((f) => f >= from || again.includes(f.slice(0, 4)));
const result = { arm, server: run(url, 'SHOW server_version;').trim(), from, files: {} };

fresh();
const end = catalog(), endData = data(), endLedger = ledger();
const installed = new Set(endLedger.filter((r) => r.checksum !== 'backfill').map((r) => r.filename));
const files = mine.filter((f) => installed.has(f));
if (!files.length) throw new Error('none of the files is installed here');

// 1. A second run by hand, with the receipt in place. A file without BEGIN gets the one transaction the planner gives it.
for (const file of files) {
  const sql = trees.read(file), bare = classifyMigration(sql, file).kind === 'bare';
  const seen = result.files[file] = {};
  try { psql(sql, bare ? ['-1'] : []); seen.again = 'runs'; } catch (e) { seen.again = short(e); }
  // Compared after a refusal too: nothing of the file may stay behind.
  seen.facts = differing(end, catalog()); seen.tables = tables(endData, data());
  if (seen.facts.length || seen.tables.length) fresh();
}

// 2. Newest first, and then back through the planner.
fresh();
psql(ROAM_OFF);
const pausedData = data();
const PATCH = '4387_notification_cutover.sql', OWNER = '4362_notification_atomic_delivery.sql'; // one script takes both back
const receiptOf = (file) => ledger().some((r) => r.filename === file);
// What each file did, according to the replay. `was` is the fingerprint of a fact just before the file ran.
const touched = new Map(JSON.parse(readFileSync(join(OUT, 'files.json'), 'utf8')).map((f) => [f.filename, f.changes]));
for (const c of [...touched.values()].flat()) if (c.op !== 'add' && !c.was) throw new Error('this replay does not say what each file changed; run it again');
/** Asked right after the script of a file, when every newer file is off and the older ones are still there. */
const leftBy = (file, was, now) => {
  const all = touched.get(file) ?? [], fact = (c) => `${c.kind} ${c.key}`;
  // Whatever moved although the file never touched it: a guard that the script itself puts there, for example.
  const known = new Set((file === OWNER ? [...all, ...(touched.get(PATCH) ?? [])] : all).map((c) => `${c.kind}\t${c.key}`));
  const ownWork = [...new Set([...was.keys(), ...now.keys()])].filter((k) => was.get(k) !== now.get(k) && !known.has(k)).map((k) => k.replace('\t', ' '));
  return { ownWork, stayed: all.filter((c) => c.op === 'add' && now.has(`${c.kind}\t${c.key}`)).map(fact), notBack: all.filter((c) => c.op !== 'add' && now.get(`${c.kind}\t${c.key}`) !== c.was).map(fact) };
};
let was = catalog(false);
for (const file of files.filter((f) => f >= from).reverse()) {
  const seen = result.files[file];
  if (file === PATCH) continue;
  const script = rollbackOf(file);
  seen.script = script ?? 'none';
  if (script) { try { psql(pausesFor(script) + readRollback(script)); seen.back = 'ran'; } catch (e) { seen.back = short(e); } } else seen.back = 'no rollback file';
  const now = catalog(false);
  Object.assign(seen, { receiptKept: receiptOf(file) }, leftBy(file, was, now));
  if (file === OWNER && result.files[PATCH]) Object.assign(result.files[PATCH], { script, back: seen.back, receiptKept: receiptOf(PATCH) }, leftBy(PATCH, now, now));
  was = now;
}
writeFileSync(join(OUT, 'catalog-taken-back.tsv'), [...catalog()].map(([k, d]) => `${k}\t${d}`).join('\n') + '\n');
const onDisk = trees.merged.map((filename) => ({ filename, sql: trees.read(filename) }));
const byName = new Map(onDisk.map((m) => [m.filename, m.sql]));
const receipts = (l) => JSON.stringify(l.map((r) => [r.filename, r.checksum, r.applied_by]));
const forward = async (afterwards = () => []) => {
  const plan = planApply(onDisk, ledger(), [], overridesFor(trees.merged, overrides));
  const outcomes = await runPlan(plan.pending, (f) => byName.get(f), async (f, sql) => { psql(sql); }, { appliedBy: 'ci', notes: 'disposable crosswalk return' });
  const last = afterwards();
  return {
    last,
    pending: plan.pending, applied: outcomes.filter((o) => o.status === 'applied').length, stoppedAt: outcomes.find((o) => o.status !== 'applied') ?? null,
    facts: differing(end, catalog()), tables: tables(pausedData, data()), receiptsSame: receipts(endLedger) === receipts(ledger()),
  };
};
const exact = (r, differs = []) => !r.stoppedAt && JSON.stringify(r.facts) === JSON.stringify(differs) && !r.tables.length && r.receiptsSame;
result.return = await forward();

// 3. The orders that guides write down, each on a copy of its own with every other file still installed.
result.writtenOrders = [];
for (const order of WRITTEN_ORDERS) {
  fresh();
  psql(ROAM_OFF);
  const step = (name) => {
    const script = /^\d{4}$/.test(name) ? rollbackOf(files.find((f) => f.startsWith(name)) ?? trees.ownRelease.find((f) => f.startsWith(name))) : name;
    try { psql(pausesFor(script) + readRollback(script)); return { script, result: 'ran' }; } catch (e) { return { script, result: short(e) }; }
  };
  const back = order.steps.map(step), below = ledger().length, first = order.forward.map(step);
  const { last, ...outcome } = await forward(() => order.afterwards.map(step));
  result.writtenOrders.push({ ...order, back, first, last, receiptsTaken: endLedger.length - below, return: outcome });
}
admin([`DROP DATABASE IF EXISTS ${COPY} WITH (FORCE);`]);
writeFileSync(join(OUT, 'run-again.json'), JSON.stringify(result, null, 1));
// 4399 alone closed more than a thousand rights. A long list becomes its counts; run-again.json names every one.
const list = (l = []) => l.length <= 100 ? l.join('; ') : [...Map.groupBy(l, (k) => k.split(' ')[0])].map(([kind, all]) => `${all.length} ${kind}`).join('; ');
const table = (all) => all.map((r) => r.map((v) => { const t = String(v).replace(/\s+/g, ' '); return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join(',')).join('\n') + '\n';
const csv = [['migration', 'run a second time', 'facts and tables that differ then', 'rollback file', 'newest first', 'receipt still recorded', 'additions that stay', 'changes and removals that stay', 'what the rollback did beyond its file'],
  ...files.map((f) => { const s = result.files[f]; return [f, s.again, [...s.facts.map((k) => k.replace('\t', ' ')), ...s.tables.map((t) => `rows of ${t}`)].join('; '), s.script ?? '', s.back ?? '', s.receiptKept === undefined ? '' : s.receiptKept ? 'yes' : 'no', list(s.stayed), list(s.notBack), list(s.ownWork)]; }),
  ['afterwards', `the planner applied ${result.return.applied} of ${result.return.pending.length} files again`, [...result.return.facts.map((k) => k.replace('\t', ' ')), ...result.return.tables.map((t) => `rows of ${t}`)].join('; '), '', '', '', '', '', '']];
mkdirSync(join(OUT, '../comparison'), { recursive: true });
writeFileSync(join(OUT, '../comparison', `run-again-${arm}.csv`), table(csv));
const said = (o) => exact(o.return, o.differs) ? `${o.return.applied} files applied again, same end${o.differs.length ? ` apart from ${o.differs.join(', ').replaceAll('\t', ' ')}` : ''}` : `NOT THE SAME END: ${JSON.stringify({ ...o.return, pending: undefined })}`;
writeFileSync(join(OUT, '../comparison', `written-orders-${arm}.csv`), table([['order', 'guide', 'step', 'script', 'result'],
  ...result.writtenOrders.flatMap((o) => [...o.back, ...o.first, { script: 'the planner', result: said(o) }, ...o.last].map((s, i) => [o.name, o.guide, i + 1, s.script, s.result]))]));
const all = Object.values(result.files), back = all.filter((s) => s.back);
console.log(`${arm}, PostgreSQL ${result.server}: ${files.length} files run again, ${all.filter((s) => s.again === 'runs').length} ran, ${all.filter((s) => s.again !== 'runs').length} refused, ${all.filter((s) => s.facts.length || s.tables.length).length} changed something`);
console.log(`${arm}: ${back.filter((s) => s.back === 'ran').length} of ${back.length} rollbacks ran; ${result.return.applied} of ${result.return.pending.length} files applied again; ${result.return.facts.length} facts and ${result.return.tables.length} tables differ from the end of the replay, receipts ${result.return.receiptsSame ? 'the same' : 'DIFFER'}`);
for (const [f, s] of Object.entries(result.files)) {
  if (s.back && s.back !== 'ran') console.log(`not taken back\t${f}\t${s.back}`);
  if (s.stayed?.length || s.notBack?.length || s.ownWork?.length) console.log(`leaves something\t${f}\t${s.stayed.length} added, ${s.notBack.length} changed or removed, ${s.ownWork.length} by the rollback itself`);
}
const fail = (m) => { console.error(`::error::${arm}: ${m}`); process.exitCode = 1; };
if (!exact(result.return)) fail(`the return is not exact: ${JSON.stringify({ ...result.return, pending: undefined }).slice(0, 1500)}`);
for (const o of result.writtenOrders) {
  const ran = [...o.back, ...o.first, ...o.last], stopped = ran.filter((s) => s.result !== 'ran');
  console.log(`${arm}: ${o.name}: ${ran.length - stopped.length} of ${ran.length} scripts ran, ${o.receiptsTaken} receipts taken back, ${said(o).slice(0, 1500)}`);
  for (const s of stopped) fail(`${o.name}: ${s.script}: ${s.result}`);
  if (!exact(o.return, o.differs)) fail(`${o.name}: the return is not exact`);
}
