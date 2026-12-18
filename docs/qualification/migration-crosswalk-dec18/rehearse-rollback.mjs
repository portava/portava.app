#!/usr/bin/env node
// rehearse-rollback.mjs --out <crosswalk-out>      (LOCAL_DB_URL: the finished shared-ci replay)
// Runs the repository's own rollback files for the files still pending on shared
// CI, newest first, on the disposable replay, and reports what does not return to
// the state before them. It writes no new rollback and never touches a shared database.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(resolve(process.argv[process.argv.indexOf('--out') + 1]), 'shared-ci');
const url = process.env.LOCAL_DB_URL ?? '';
if (!/^postgres(ql)?:\/\/[^/]*@?127\.0\.0\.1:/.test(url)) { console.error('::error::refusing: LOCAL_DB_URL is not 127.0.0.1'); process.exit(2); }
const psql = (sql, flags = []) => { const r = spawnSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...flags, url, '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 30 }); if (r.status !== 0) throw new Error(r.stderr.split('\n').filter((l) => /ERROR|DETAIL|HINT/.test(l)).join(' | ').replace(/psql:<stdin>:/g, 'line ')); return r.stdout; };
const facts = (text) => new Map(text.split('\n').filter(Boolean).map((l) => { const [kind, key, def] = l.split('\t'); return [`${kind}\t${key}`, def]; }));
const catalog = () => facts(psql(readFileSync(join(HERE, 'catalog.sql'), 'utf8'), ['-v', 'full=true']));
const pending = JSON.parse(readFileSync(join(OUT, 'result.json'), 'utf8')).stages[2].pending;
const before = facts(readFileSync(join(OUT, 'catalog-2-pr827.tsv'), 'utf8'));
const dir = resolve(HERE, '../../../db/rollback');
const scripts = readdirSync(dir).filter((f) => f.endsWith('-rollback.sql'));
const steps = [];
for (const file of [...pending].reverse()) {
  const rollback = scripts.find((s) => s.includes(`-${file.slice(0, 4)}-`)) ?? null;
  let outcome = null;
  if (rollback) { try { psql(readFileSync(join(dir, rollback), 'utf8')); outcome = 'ran'; } catch (e) { outcome = e.message; } }
  steps.push({ file, rollback, outcome });
}
const after = catalog();
const left = [];
for (const k of new Set([...before.keys(), ...after.keys()])) if (before.get(k) !== after.get(k)) left.push(`${!before.has(k) ? 'still present' : !after.has(k) ? 'missing' : 'different'}\t${k}`);
const receipts = new Set(psql('SELECT filename FROM public.schema_migration_ledger;').split('\n'));
const report = { ran: steps.filter((s) => s.outcome === 'ran').length, refused: steps.filter((s) => s.rollback && s.outcome !== 'ran'), noScript: steps.filter((s) => !s.rollback).map((s) => s.file), receiptsLeft: pending.filter((f) => receipts.has(f)).length, factsThatDidNotReturn: left.sort() };
writeFileSync(join(OUT, 'rollback-rehearsal.json'), JSON.stringify(report, null, 1));
console.log(`rollback rehearsal: ${report.ran} ran, ${report.refused.length} refused, ${report.noScript.length} have no script, ${report.receiptsLeft} receipts left, ${left.length} facts did not return`);
// Refusals are results. No script running at all means the rehearsal tested nothing.
if (!report.ran) { console.error('::error::no rollback file ran'); process.exitCode = 1; }
for (const s of report.refused) console.log(`refused\t${s.file}\t${s.outcome}`);
for (const l of left.slice(0, 80)) console.log(l);
