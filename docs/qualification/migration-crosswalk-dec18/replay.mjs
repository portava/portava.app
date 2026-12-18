#!/usr/bin/env node
// replay.mjs: apply one ordering of the two migration histories to a DISPOSABLE
// database and record what every file did.
//
//   node replay.mjs <arm> --pr827 <dir> --out <dir>      (LOCAL_DB_URL in the environment)
//
// The database must already hold the shared history up to 4043, as
// scripts/local-db/up.sh builds it with LOCAL_DB_TO=4044. Ordering, checksum
// comparison, shape checks, the atomic apply and the ledger row all come from
// scripts/src/apply-migrations.ts. Only the transport differs: psql, not the
// Supabase Management API. It refuses any host other than this machine.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIGRATIONS_DIR, assertUnambiguousOrder, checksumOf, classifyMigration, formatDryRun,
  listMigrationFiles, planApply, readOrderOverrides, runPlan,
} from '../../../scripts/src/apply-migrations.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arm = argv[0];
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : argv[i + 1]; };
const die = (msg) => { console.error(`::error::crosswalk: ${msg}`); process.exit(2); };

// What each tree could see when its files were applied. `shared-ci` is the order
// CI logs show for hwokxgbmezheskbzskfr: 4200-4317 on 2026-12-15 (the tree at
// 36e3fc7a2 had no 4075, 4076 or 4318+), 4044-4096 on 2026-12-16, 65 still pending.
const release = (keep = () => true) => ({ tree: 'release', keep });
const throughDec15 = (f) => f < '4318' && !/^407[56]_/.test(f);
const ARMS = {
  release: [release()],
  pr827: [{ tree: 'pr827', keep: () => true }],
  'pr827-first': [{ tree: 'pr827', keep: () => true }, release()],
  // The order a merged tree can use on a target that has neither history: the planner
  // refuses both 4075s and both 4076s while all four are pending.
  'release-first': [release(), { tree: 'pr827', keep: () => true }],
  'shared-ci': [release(throughDec15), { tree: 'pr827', keep: () => true }, release()],
};
if (!ARMS[arm]) die(`unknown arm "${arm}"; expected ${Object.keys(ARMS).join(', ')}`);

const URL_ = process.env.LOCAL_DB_URL ?? '';
let target;
try { target = new URL(URL_); } catch { die('LOCAL_DB_URL is not a connection URL'); }
if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) die(`refusing host "${target.hostname}"; disposable local databases only`);
for (const k of ['SUPABASE_URL', 'SUPABASE_PROJECT_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY']) if (process.env[k]) die(`${k} is set; this must never run beside shared credentials`);

const dirs = { release: MIGRATIONS_DIR, pr827: resolve(opt('pr827') ?? die('--pr827 <dir> is required')) };
const OUT = join(resolve(opt('out') ?? 'crosswalk-out'), arm);
mkdirSync(OUT, { recursive: true });

function psql(sql, flags = []) {
  const r = spawnSync('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...flags, URL_, '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || '').split('\n').filter((l) => /ERROR|FATAL|DETAIL|CONTEXT|HINT/.test(l)).join(' | ').replace(/psql:<stdin>:/g, 'line ') || r.stderr || `psql exited ${r.status}`);
  return r.stdout;
}
const rows = (sql) => psql(sql).split('\n').filter(Boolean).map((l) => l.split('\t'));
const json = (sql) => JSON.parse(psql(`SELECT coalesce(json_agg(x), '[]') FROM (${sql}) x;`));

const CATALOG = readFileSync(join(HERE, 'catalog.sql'), 'utf8');
const catalogText = (full) => psql(CATALOG, ['-v', `full=${full}`]);
function catalogMap(text) {
  const m = new Map();
  for (const line of text.split('\n')) { if (!line) continue; const [kind, key, def] = line.split('\t'); m.set(`${kind}\t${key}`, def); }
  return m;
}
function changes(before, after) {
  const out = [];
  for (const [k, v] of after) if (!before.has(k)) out.push(['add', k]); else if (before.get(k) !== v) out.push(['change', k]);
  for (const k of before.keys()) if (!after.has(k)) out.push(['remove', k]);
  return out.map(([op, k]) => ({ op, kind: k.split('\t')[0], key: k.split('\t')[1] }));
}

// DDL seen by the server, so dynamic SQL inside DO blocks and replacements that
// leave an object unchanged are recorded too. Lives in its own schema and is
// excluded from every fingerprint.
const OBSERVE = `
CREATE SCHEMA crosswalk;
CREATE TABLE crosswalk.ddl(seq bigserial, file text, tag text, object_type text, identity text, dropped boolean, original boolean);
CREATE FUNCTION crosswalk.on_ddl() RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $f$
BEGIN
  INSERT INTO crosswalk.ddl(file, tag, object_type, identity, dropped, original)
  SELECT current_setting('crosswalk.file', true), command_tag, object_type, object_identity, false, true
  FROM pg_event_trigger_ddl_commands() WHERE coalesce(schema_name, '') NOT LIKE 'pg_temp%';
END $f$;
CREATE FUNCTION crosswalk.on_drop() RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $f$
BEGIN
  INSERT INTO crosswalk.ddl(file, tag, object_type, identity, dropped, original)
  SELECT current_setting('crosswalk.file', true), tg_tag, object_type, object_identity, true, original
  FROM pg_event_trigger_dropped_objects() WHERE NOT is_temporary AND object_type NOT IN ('default value');
END $f$;
CREATE EVENT TRIGGER crosswalk_ddl ON ddl_command_end EXECUTE FUNCTION crosswalk.on_ddl();
CREATE EVENT TRIGGER crosswalk_drop ON sql_drop EXECUTE FUNCTION crosswalk.on_drop();
GRANT USAGE ON SCHEMA crosswalk TO PUBLIC;`;

const ledgerRows = () => json(`SELECT filename, checksum, applied_by, notes, applied_at::text AS applied_at FROM public.schema_migration_ledger ORDER BY filename COLLATE "C"`);
const dmlCounters = () => new Map(rows(`SELECT schemaname||'.'||relname||E'\\t'||n_tup_ins||E'\\t'||n_tup_upd||E'\\t'||n_tup_del FROM pg_stat_user_tables WHERE schemaname <> 'crosswalk' AND relname <> 'schema_migration_ledger';`).map(([t, ...n]) => [t, n.map(Number)]));

// Every row of every populated table, with clock and random values reduced to
// whether they are set: two replays never agree on those.
function dataSnapshot() {
  const counts = rows(`SELECT format('%I.%I', n.nspname, c.relname)||E'\\t'||(xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p') AND n.nspname IN ('public','authz','auth','storage','cron') AND c.relname NOT IN ('schema_migration_ledger','spatial_ref_sys');`).filter(([, n]) => Number(n) > 0);
  const out = {};
  for (const [table] of counts) {
    const volatile = new Set(json(`SELECT a.attname FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = '${table}'::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND (a.atttypid IN ('timestamptz'::regtype,'timestamp'::regtype) OR pg_get_expr(d.adbin, d.adrelid) ~ '(random|nextval|now\\(|timestamp)' OR a.attidentity <> '')`).map((r) => r.attname));
    out[table] = json(`SELECT to_jsonb(t) AS r FROM ${table} t`).map(({ r }) => JSON.stringify(Object.fromEntries(Object.keys(r).sort().map((k) => [k, r[k] === null ? null : volatile.has(k) ? '<set>' : r[k]])))).sort();
  }
  return out;
}

// The server refuses features when its *_ready() probes say no, and several probes
// pin the md5 of a function body, so a mixed history can fail them silently.
function probes() {
  const out = {};
  for (const { fn, args } of json(`SELECT p.oid::regproc::text AS fn, pg_get_function_identity_arguments(p.oid) AS args FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '_ready$' AND p.prorettype = 'boolean'::regtype AND p.pronargs <= 1 ORDER BY 1, 2`)) {
    const calls = args === '' ? [''] : /integer$/.test(args) ? ['1', '2', '3', '4', '5', '6'] : [];
    for (const a of calls) { try { out[`${fn}(${a})`] = psql(`SELECT ${fn}(${a});`).trim(); } catch (e) { out[`${fn}(${a})`] = `error: ${e.message}`; } }
  }
  return out;
}

const VERIFY = existsSync(join(HERE, 'verify-target.sql')) ? readFileSync(join(HERE, 'verify-target.sql'), 'utf8') : null;
const verify = () => psql(VERIFY);
function snapshot(label) {
  if (VERIFY) writeFileSync(join(OUT, `verify-${label}.txt`), verify());
  writeFileSync(join(OUT, `probes-${label}.json`), JSON.stringify(probes(), null, 1));
  const text = catalogText(true);
  writeFileSync(join(OUT, `catalog-${label}.tsv`), text);
  writeFileSync(join(OUT, `data-${label}.json`), JSON.stringify(dataSnapshot(), null, 1));
  writeFileSync(join(OUT, `ledger-${label}.json`), JSON.stringify(ledgerRows(), null, 1));
}

const result = { arm, server: psql('SHOW server_version;').trim(), stages: [], completed: false };
const files = [];
const save = () => { writeFileSync(join(OUT, 'result.json'), JSON.stringify(result, null, 1)); writeFileSync(join(OUT, 'files.json'), JSON.stringify(files)); };

// ── receipts for the shared history ──────────────────────────────────────────
// up.sh runs files without recording them. Give each one the receipt a real apply
// would have left, and leave the rows 2254 seeded as 'backfill' exactly as they are.
const overrides = readOrderOverrides(dirs.release);
const skips = new Set(overrides.filter((o) => 'skip' in o).map((o) => o.skip));
const common = listMigrationFiles(dirs.release).filter((f) => existsSync(join(dirs.pr827, f)));
for (const f of common) if (readFileSync(join(dirs.pr827, f), 'utf8') !== readFileSync(join(dirs.release, f), 'utf8')) die(`${f} differs between the two trees`);
if (common.some((f) => f >= '4044')) die('a shared file sorts at or after 4044; the base is not a common prefix');
const quote = (s) => `'${s.replace(/'/g, "''")}'`;
psql(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by, notes) VALUES
${common.filter((f) => !skips.has(f)).map((f) => `(${quote(f)}, ${quote(checksumOf(readFileSync(join(dirs.release, f), 'utf8')))}, 'manual', 'disposable replay: shared history')`).join(',\n')}
ON CONFLICT (filename) DO NOTHING;`);
const blocks = (file, marker) => readFileSync(join(HERE, file), 'utf8').split(new RegExp(`^-- ${marker}: `, 'm')).slice(1).map((b) => { const i = b.indexOf('\n'); return [b.slice(0, i), b.slice(i + 1)]; });
const withFixture = process.env.CROSSWALK_FIXTURE !== 'off';
result.fixtureRefused = [];
if (withFixture) for (const [name, sql] of blocks('fixture.sql', 'row')) {
  try { psql(`BEGIN;\nSET LOCAL session_replication_role = replica;\n${sql}\nCOMMIT;`); } catch (e) { result.fixtureRefused.push({ name, error: e.message }); console.error(`::error::fixture row "${name}" was refused: ${e.message}`); }
}
psql(OBSERVE);
// The fingerprint must carry whole definitions. An earlier version cut them at 63
// bytes and reported a rewritten function as unchanged.
const whole = psql(`SELECT md5(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure) || E'\nowner=' || 'postgres');`).trim();
if (catalogMap(catalogText(false)).get('function\tpublic.trip_kernel_execute(p_command jsonb)') !== whole) die('the catalog fingerprint does not match the real definition of trip_kernel_execute');
snapshot('base');
result.sharedFiles = common.length;

// ── the stages ───────────────────────────────────────────────────────────────
let failed = false;
let prior = catalogMap(catalogText(false));
for (const [i, stage] of ARMS[arm].entries()) {
  const dir = dirs[stage.tree];
  const onDisk = listMigrationFiles(dir).filter(stage.keep).map((filename) => ({ filename, sql: readFileSync(join(dir, filename), 'utf8') }));
  const receipts = ledgerRows();
  const plan = planApply(onDisk, receipts, [], overrides);
  const byName = new Map(onDisk.map((m) => [m.filename, m.sql]));
  const label = `${i + 1}-${stage.tree}`;
  writeFileSync(join(OUT, `plan-${label}.txt`), formatDryRun(plan, (f) => classifyMigration(byName.get(f), f)) + '\n');
  const rec = { stage: label, pending: plan.pending, proven: plan.skipped.length, unproven: plan.unproven.length, orphaned: plan.orphaned, drifted: plan.drifted, ambiguous: assertUnambiguousOrder(plan.pending), applied: 0 };
  result.stages.push(rec);
  console.log(`${arm} stage ${label}: ${plan.pending.length} pending, ${plan.skipped.length} proven, ${plan.unproven.length} unproven, ${plan.orphaned.length} orphaned, ${plan.drifted.length} drifted`);
  if (rec.ambiguous.length || plan.drifted.length) { failed = true; rec.refused = 'planner refused the plan'; break; }
  for (const filename of plan.pending) {
    const t0 = Date.now();
    const counters = dmlCounters();
    const [outcome] = await runPlan([filename], (f) => byName.get(f), async (f, sql) => { psql(`SET crosswalk.file = ${quote(f)};\n${sql}`); }, { appliedBy: 'ci', notes: `disposable crosswalk replay ${arm} ${label}` });
    const now = catalogMap(catalogText(false));
    const dml = [...dmlCounters()].map(([t, n]) => { const b = counters.get(t) ?? [0, 0, 0]; return { table: t, ins: n[0] - b[0], upd: n[1] - b[1], del: n[2] - b[2] }; }).filter((d) => d.ins || d.upd || d.del);
    const touched = json(`SELECT DISTINCT tag, object_type, identity, dropped FROM crosswalk.ddl WHERE file = ${quote(filename)}`);
    files.push({ stage: label, tree: stage.tree, filename, status: outcome.status, detail: outcome.detail, changes: changes(prior, now), touched, dml, ms: Date.now() - t0 });
    prior = now;
    if (outcome.status !== 'applied') { failed = true; rec.stoppedAt = { filename, status: outcome.status, detail: outcome.detail }; console.error(`::warning::${arm}: ${filename} ${outcome.status}: ${outcome.detail}`); break; }
    rec.applied += 1;
  }
  const after = new Map(ledgerRows().map((r) => [r.filename, JSON.stringify(r)]));
  rec.alteredReceipts = receipts.filter((r) => after.get(r.filename) !== JSON.stringify(r)).map((r) => r.filename);
  snapshot(label);
  save();
  if (failed) break;
}
result.completed = !failed;
save();
const attempt = (sql) => { try { return psql(`BEGIN;\n${sql}\nROLLBACK;`, ['-v', 'VERBOSITY=verbose']).trim().split('\n').join(' / '); } catch (e) { return `error ${/ERROR:\s+(.*?)(?= \| |$)/.exec(e.message)?.[1] ?? e.message}`; } };
const checksWith = (before) => Object.fromEntries(blocks('scenarios.sql', 'check').map(([name, sql]) => [name, attempt(`${before}\n${sql}`)]));
if (withFixture) {
  const plain = checksWith('');
  writeFileSync(join(OUT, 'scenarios.json'), JSON.stringify(plain, null, 1));
  // Each proposal is applied inside the same rolled-back transaction as the check.
  const proposals = {};
  const dir = join(HERE, 'proposals');
  if (arm !== 'release' && arm !== 'pr827' && existsSync(dir)) for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, f), 'utf8');
    const applies = attempt(`${sql}\n${sql}\nSELECT 'applies, and applies again';`);
    const after = checksWith(sql);
    proposals[f] = { applies, checksChanged: Object.fromEntries(Object.entries(after).filter(([k, v]) => plain[k] !== v).map(([k, v]) => [k, { before: plain[k], after: v }])) };
    if (!applies.startsWith('error')) {
      const catalog = CATALOG.replace(/^SET default_transaction_read_only.*$/m, '');
      const now = catalogMap(psql(`BEGIN;\n${sql}\n${catalog}\nROLLBACK;`, ['-v', 'full=false']));
      proposals[f].factsChanged = changes(prior, now);
    }
  }
  writeFileSync(join(OUT, 'proposals.json'), JSON.stringify(proposals, null, 1));
}
// The verifier must notice tampering. Each change is undone before the next.
if (VERIFY && result.completed && arm === 'shared-ci') {
  const verdict = () => { const t = verify().trim().split('\n'); return { result: t.at(-1), stops: t.filter((l) => l.startsWith('STOP')) }; };
  const ledger = 'public.schema_migration_ledger';
  const tamper = { untouched: verdict() };
  for (const [name, change, undo] of [
    ['a receipt whose checksum differs', `UPDATE ${ledger} SET checksum = repeat('0', 64) WHERE filename LIKE '4046!_%' ESCAPE '!'`, () => `UPDATE ${ledger} SET checksum = ${quote(checksumOf(readFileSync(join(dirs.pr827, common.length && listMigrationFiles(dirs.pr827).find((f) => f.startsWith('4046_'))), 'utf8')))} WHERE filename LIKE '4046!_%' ESCAPE '!'`],
    ['a receipt from an unknown branch', `INSERT INTO ${ledger}(filename, checksum, applied_by) VALUES ('4365_unknown.sql', repeat('1', 64), 'manual')`, () => `DELETE FROM ${ledger} WHERE filename = '4365_unknown.sql'`],
    ['a disabled trigger', 'ALTER TABLE public.notifications DISABLE TRIGGER mention_notice_consent', () => 'ALTER TABLE public.notifications ENABLE TRIGGER mention_notice_consent'],
    ['a grant changed outside the ledger', 'REVOKE SELECT ON public.recommendations FROM service_role', () => 'GRANT SELECT ON public.recommendations TO service_role'],
    ['a PR 827 feature switched on', `UPDATE public.feature_flags SET enabled = true WHERE flag = 'rab_verified_booking_commission'`, () => `UPDATE public.feature_flags SET enabled = false WHERE flag = 'rab_verified_booking_commission'`],
  ]) { psql(`${change};`); const v = verdict(); tamper[name] = { noticed: v.stops.filter((l) => !tamper.untouched.stops.includes(l)), result: v.result }; psql(`${undo()};`); }
  tamper['after undoing every change'] = verdict();
  writeFileSync(join(OUT, 'verifier-tamper.json'), JSON.stringify(tamper, null, 1));
  for (const [k, v] of Object.entries(tamper)) if (v.noticed && !v.noticed.length) { console.error(`::error::verify-target.sql did not notice ${k}`); process.exitCode = 1; }
}
// Rehearse the repository's own rollback files for the 65 pending files, newest first.
if (result.completed && arm === 'shared-ci') {
  const dir = resolve(MIGRATIONS_DIR, '../../../../db/rollback');
  const scripts = readdirSync(dir).filter((f) => f.endsWith('-rollback.sql'));
  const before = catalogMap(readFileSync(join(OUT, 'catalog-2-pr827.tsv'), 'utf8'));
  const steps = [];
  for (const f of [...result.stages[2].pending].reverse()) {
    const script = scripts.find((s) => s.includes(`-${f.slice(0, 4)}-`));
    if (!script) { steps.push({ file: f, rollback: null }); continue; }
    const t = readFileSync(join(dir, script), 'utf8');
    try { psql(t); steps.push({ file: f, rollback: script, outcome: 'ran' }); } catch (e) { steps.push({ file: f, rollback: script, outcome: e.message }); }
  }
  const left = changes(before, catalogMap(catalogText(true)));
  const stillThere = new Set(ledgerRows().map((r) => r.filename));
  writeFileSync(join(OUT, 'rollback-rehearsal.json'), JSON.stringify({ steps, receiptsLeft: result.stages[2].pending.filter((f) => stillThere.has(f)).length, factsThatDidNotReturn: left }, null, 1));
  console.log(`rollback rehearsal: ${steps.filter((s) => s.outcome === 'ran').length} ran, ${steps.filter((s) => s.rollback && s.outcome !== 'ran').length} refused, ${steps.filter((s) => !s.rollback).length} have no script; ${left.length} facts differ from before the 65 files`);
}
console.log(`${arm}: ${failed ? 'STOPPED' : 'completed'}; ${files.filter((f) => f.status === 'applied').length} files applied`);
// A stop is a finding about the ordering, not a harness failure; compare.mjs decides.
// A refused fixture row is a harness failure: some data step ran against nothing.
if (result.fixtureRefused.length) process.exitCode = 1;
