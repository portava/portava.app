#!/usr/bin/env node
// rehearse-rollback.mjs --out <crosswalk-out>      (LOCAL_DB_URL: the finished shared-ci replay)
// Runs the repository's own rollback files for the files still pending on shared
// CI, newest first, on the disposable replay, and reports what does not return to
// the state before them. Then it restores the backup replay.mjs took before those
// files and compares that. It writes no new rollback and never touches a shared database.
import assert from "node:assert/strict";
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDistributionStampRollback } from './check-distribution-stamp-rollback.mjs';
import { checkGrantRollback } from './check-grant-rollback.mjs';
import { checkFareRollback } from './check-fare-rollback.mjs';
import { dataSnapshot } from './data-snapshot.mjs';
import { localDatabase } from './local-database.mjs';
import { evidenceFile } from './evidence-rows.mjs';
import { REPAIR } from './trees.mjs';
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(resolve(process.argv[process.argv.indexOf('--out') + 1]), 'shared-ci');
let url;
try { ({ url } = localDatabase()); } catch (e) { console.error(`::error::refusing: ${e.message}`); process.exit(2); }
const psql = (sql, flags = []) => { const r = spawnSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...flags, url, '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 30 }); if (r.status !== 0) throw new Error(r.stderr.split('\n').filter((l) => /ERROR|DETAIL|HINT/.test(l)).join(' | ').replace(/psql:<stdin>:/g, 'line ')); return r.stdout; };
const facts = (text) => new Map(text.split('\n').filter(Boolean).map((l) => { const [kind, key, def] = l.split('\t'); return [`${kind}\t${key}`, def]; }));
const catalog = () => facts(psql(readFileSync(join(HERE, 'catalog.sql'), 'utf8'), ['-v', 'full=true']));
const run = JSON.parse(readFileSync(join(OUT, 'result.json'), 'utf8'));
const pending = run.stages[2].pending;
const before = facts(readFileSync(join(OUT, 'catalog-2-pr827.tsv'), 'utf8'));
const dir = resolve(HERE, '../../../db/rollback');
const scripts = readdirSync(dir).filter((f) => f.endsWith('-rollback.sql'));
const steps = [];
// Several files refuse until their writers are paused. Pause them as an operator would:
// the Roam flag off, then explicit session confirmations on this isolated replay.
psql(`INSERT INTO public.feature_flags(flag, enabled) VALUES ('shared_moments_enabled', false) ON CONFLICT (flag) DO UPDATE SET enabled = false;`);
const PAUSED = [
  'discovery_writers', 'event_writers', 'memory_callers', 'postcard_writers', 'group_call_writers', 'fare_writers',
].map(group => `SET rumazi.${group}_paused = 'on';\n`).join('');
// PR 827 also uses 4075 and 4076. Never select a release rollback for
// those different migrations just because a numeric prefix matches.
const sharedPrefixes = new Set(['4075_distribution_stats_classify_enum.sql', '4076_place_contributor_stamp_tiers.sql']);
// 4387 extends 4362. The guarded rollback removes both receipts in one
// transaction and deliberately retains the gates and resolution history.
const patch = '4387_notification_cutover.sql';
const owner = '4362_notification_atomic_delivery.sql';
const paired = pending.includes(patch);
if (paired && !pending.includes(owner)) throw new Error('4387 cannot be rolled back independently of 4362');
// 4383 is not in this history (decision D1). Its rollback stays for a database that already ran it.
if (pending.includes(REPAIR)) throw new Error('4383 must not be pending');
checkGrantRollback(psql,
  readFileSync(join(dir, '2026-12-18-4383-service-grants-before.sql'), 'utf8'),
  readFileSync(resolve(HERE, '../../../artifacts/api-server/src/migrations', REPAIR), 'utf8'),
  readFileSync(join(dir, '2026-12-18-4383-service-grants-rollback.sql'), 'utf8'));
for (const file of [...pending].reverse()) {
  if (file === patch) continue;
  if (/^407[56]_/.test(file) && !sharedPrefixes.has(file)) throw new Error(`unrecognized rollback owner: ${file}`);
  const rollback = scripts.find((s) => s.includes(`-${file.slice(0, 4)}-`)) ?? null;
  if (file === '4320_trail_fare_disputes.sql') checkFareRollback(psql, readFileSync(join(dir, rollback), 'utf8'));
  let outcome = null;
  let setup = PAUSED;
  if (file === '4414_push_ended_sessions.sql') {
    if (!rollback) throw new Error('Missing session rollback');
    const sql = readFileSync(join(dir, rollback), 'utf8');
    assert.throws(() => psql(sql), /4414 rollback requires paused writers/);
    setup += "SET rumazi.notification_writers_paused = 'on';\n";
  }
  if (sharedPrefixes.has(file)) {
    const number = file.slice(0, 4);
    const snapshot = JSON.parse(readFileSync(join(OUT, `before-${number}.json`), 'utf8'));
    const quoted = JSON.stringify(snapshot).replace(/'/g, "''");
    setup += `SET rumazi.stamp_writers_paused='on';\nSET rumazi.before_${number}='${quoted}';\n`;
    checkDistributionStampRollback(psql, number, setup, readFileSync(join(dir, rollback), 'utf8'));
  }
  if (rollback) { try { psql(setup + readFileSync(join(dir, rollback), 'utf8')); outcome = 'ran'; } catch (e) { outcome = e.message; } }
  if (file === '4414_push_ended_sessions.sql' && outcome !== 'ran') throw new Error('4414 rollback failed: ' + outcome);
  steps.push({ file, rollback, outcome });
  if (file === owner && paired) {
    if (outcome !== 'ran') throw new Error('paired notification rollback failed: ' + outcome);
    if (psql(`SELECT count(*) FROM public.schema_migration_ledger WHERE filename IN ('${owner}', '${patch}');`).trim() !== '0')
      throw new Error('paired notification rollback retained a migration receipt');
    steps.push({ file: patch, rollback, outcome: 'paired with 4362', paired: true });
  }
}
const after = catalog();
const left = [];
for (const k of new Set([...before.keys(), ...after.keys()])) if (before.get(k) !== after.get(k)) left.push(`${!before.has(k) ? 'still present' : !after.has(k) ? 'missing' : 'different'}\t${k}`);
const receipts = new Set(psql('SELECT filename FROM public.schema_migration_ledger;').split('\n'));
// Which files each fact that did not return belongs to.
const touched = new Map(JSON.parse(readFileSync(join(OUT, 'files.json'), 'utf8')).filter((f) => f.stage === '3-release').map((f) => [f.filename, new Set(f.changes.map((c) => `${c.kind}\t${c.key}`))]));
for (const s of steps) {
  const sql = s.rollback ? readFileSync(join(dir, s.rollback), 'utf8').replace(/--[^\n]*/g, '') : '';
  s.left = left.filter((l) => touched.get(s.file)?.has(l.slice(l.indexOf('\t') + 1))).length;
  s.receiptKept = receipts.has(s.file);
  s.drops = [...sql.matchAll(/DROP (TABLE|COLUMN) (?:IF EXISTS )?([\w.]+)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`).join(' ');
}
const csv = [['order', 'migration', 'rollback file', 'result', 'facts it changed that did not return', 'receipt still recorded', 'drops'],
  ...steps.map((s, i) => [i + 1, s.file, s.rollback ?? 'none', s.outcome ?? 'no rollback file', s.left, s.receiptKept ? 'yes' : 'no', s.drops])]
  .map((r) => r.map((v) => { const t = String(v).replace(/\s+/g, ' '); return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join(',')).join('\n') + '\n';
mkdirSync(join(OUT, '../comparison'), { recursive: true });
writeFileSync(join(OUT, '../comparison/rollback.csv'), csv);
const fail = (m) => { console.error(`::error::${m}`); process.exitCode = 1; };
// The three Roam endpoints require migration receipts. A restored function
// body or dropped endpoint with a live receipt would incorrectly pass the gate.
for (const step of steps.filter(s => /^(4388|4389|4390)_roam_/.test(s.file))) {
  if (step.outcome !== 'ran' || step.receiptKept)
    fail('incomplete Roam rollback: ' + step.file);
}
const at = process.argv.indexOf('--recorded');
if (at > 0) {
  const { server } = run;
  const was = join(resolve(process.argv[at + 1]), evidenceFile('rollback.csv', server));
  if (!existsSync(was)) fail('evidence/rollback.csv is not recorded');
  else if (readFileSync(was, 'utf8') !== csv) { const old = new Set(readFileSync(was, 'utf8').split('\n')); fail(`evidence/rollback.csv disagrees: ${csv.split('\n').filter((l) => l && !old.has(l)).slice(0, 5).join(' // ')}`); }
}

// The restore: a second server on the backup, compared with what was there before the files.
const backup = join(process.env.RUNNER_TEMP ?? tmpdir(), 'crosswalk-backup');
const port = '54344';
const started = spawnSync('pg_ctl', ['-D', backup, '-l', join(backup, 'restore.log'), '-w', 'start', '-o', `-h 127.0.0.1 -p ${port} -k ${backup} -c shared_preload_libraries=pg_cron -c cron.database_name=crosswalk -c cron.launch_active_jobs=off -c max_locks_per_transaction=1024`], { stdio: 'ignore' });
let restore = null;
if (started.status !== 0) fail(`the backup taken before the pending files did not start: ${existsSync(join(backup, 'restore.log')) ? readFileSync(join(backup, 'restore.log'), 'utf8').trim().split('\n').slice(-5).join(' ') : 'no log'}`);
else {
  url = url.replace(/:\d+\//, `:${port}/`);
  const json = (sql) => JSON.parse(psql(`SELECT coalesce(json_agg(x), '[]') FROM (${sql}) x;`));
  const rows = (sql) => psql(sql).split('\n').filter(Boolean).map((l) => l.split('\t'));
  const now = catalog();
  const then = JSON.parse(readFileSync(join(OUT, 'data-2-pr827.json'), 'utf8')), data = dataSnapshot({ rows, json });
  const ledger = json('SELECT filename, checksum, applied_by, notes, applied_at::text AS applied_at FROM public.schema_migration_ledger ORDER BY filename COLLATE "C"');
  restore = {
    facts: [...new Set([...before.keys(), ...now.keys()])].filter((k) => before.get(k) !== now.get(k)).length, factsCompared: before.size,
    tables: [...new Set([...Object.keys(then), ...Object.keys(data)])].filter((t) => JSON.stringify(then[t]) !== JSON.stringify(data[t])).length, tablesCompared: Object.keys(then).length,
    receiptsSame: JSON.stringify(ledger) === JSON.stringify(JSON.parse(readFileSync(join(OUT, 'ledger-2-pr827.json'), 'utf8'))), receipts: ledger.length,
  };
  console.log(`restore: ${restore.facts} of ${restore.factsCompared} facts and ${restore.tables} of ${restore.tablesCompared} populated tables differ; ${restore.receipts} receipts ${restore.receiptsSame ? 'identical' : 'DIFFER'}`);
  if (restore.facts || restore.tables || !restore.receiptsSame) fail('the restored backup is not the state before the pending files');
}
const report = { ran: steps.filter((s) => s.outcome === 'ran').length, refused: steps.filter((s) => s.rollback && !s.paired && s.outcome !== 'ran').length, noScript: steps.filter((s) => !s.rollback).length, receiptsLeft: steps.filter((s) => s.receiptKept).length, restore, steps, factsThatDidNotReturn: left.sort() };
writeFileSync(join(OUT, 'rollback-rehearsal.json'), JSON.stringify(report, null, 1));
console.log(`rollback rehearsal: ${report.ran} ran, ${report.refused} refused, ${report.noScript} have no script, ${report.receiptsLeft} receipts left, ${left.length} facts did not return`);
// Refusals are results. No script running at all means the rehearsal tested nothing.
if (!report.ran) fail('no rollback file ran');
for (const s of steps) if (s.rollback && !s.paired && s.outcome !== 'ran') console.log(`refused\t${s.file}\t${s.outcome}`);
// Compare after writing the report so a mismatch preserves the restore evidence.
if (at > 0) {
  const { verifyReleasePlan } = await import('./verify-release-plan.mjs');
  verifyReleasePlan(run, report);
}
