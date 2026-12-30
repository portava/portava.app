#!/usr/bin/env node
// replay.mjs: apply one ordering of the two migration histories to a DISPOSABLE
// database and record what every file did.
//
//   node replay.mjs <arm> --pr827 <dir> --out <dir> [--must-complete]      (LOCAL_DB_URL in the environment)
//
// The database must already hold the shared history up to 4043, as
// scripts/local-db/up.sh builds it with LOCAL_DB_TO=4044. Ordering, checksum
// comparison, shape checks, the atomic apply and the ledger row all come from
// scripts/src/apply-migrations.ts. Only the transport differs: psql, not the
// Supabase Management API. It refuses any host other than this machine.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertUnambiguousOrder, buildSkipRecordStatement, checksumOf, classifyMigration, formatDryRun,
  planApply, runPlan, serviceGrantConflicts, TRIAL_FEE_RULE,
} from '../../../scripts/src/apply-migrations.ts';
import { localDatabase, trySql, whileOpen } from './local-database.mjs';
import { rehearseMemoryDefinitions } from './rehearse-memory-definitions.mjs';
import { rehearse } from './planner-command.mjs';
import { controlProblems, feeRuleProblem, followupControls, followupProblems, unexpectedStops } from './verifier-evidence.mjs';
import { dataSnapshot } from './data-snapshot.mjs';
import { FOLLOWUPS, overrides, overridesFor, overridesWith4383, readTrees, shared, WITHDRAWALS } from './trees.mjs';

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
  // The release history on its own ends before the files that need both.
  release: [release((f) => f < FOLLOWUPS)],
  pr827: [{ tree: 'pr827', keep: () => true }],
  'pr827-first': [{ tree: 'pr827', keep: () => true }, release()],
  // The other way round on a target that has neither history.
  'release-first': [release((f) => f < FOLLOWUPS), { tree: 'pr827', keep: () => true }, release()],
  // Plain filename order of both trees together, which is what scripts/local-db/up.sh and, since
  // decision D2, the planner run on a fresh database from a merged checkout.
  merged: [
    { tree: 'pr827', keep: (f) => f < '4076' }, release((f) => f < '4076'),
    { tree: 'pr827', keep: (f) => f < '4077' }, release((f) => f < '4077'),
    { tree: 'pr827', keep: () => true }, release(),
  ],
  // The same order again, applied by the planner's own command in one batch. compare-command.mjs
  // checks that both end in the same place.
  'planner-command': [{ tree: 'merged', keep: () => true, command: true }],
  'shared-ci': [release(throughDec15), { tree: 'pr827', keep: () => true }, release()],
  // The control. Decision D1 leaves 4383 out of every order above. This one runs it anyway, from
  // a tree that holds both sets of files. The planner has to refuse it, the four limits have to
  // disappear, and the final checks of 4059 and 4075 have to fail.
  'shared-ci-4383': [release(throughDec15), { tree: 'pr827', keep: () => true }, { tree: 'merged', keep: () => true, run4383: true }],
};
if (!ARMS[arm]) die(`unknown arm "${arm}"; expected ${Object.keys(ARMS).join(', ')}`);

let target;
try { target = localDatabase(); } catch (e) { die(e.message); }
const URL_ = target.url;
for (const k of ['SUPABASE_URL', 'SUPABASE_PROJECT_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY']) if (process.env[k]) die(`${k} is set; this must never run beside shared credentials`);

const trees = readTrees(resolve(opt('pr827') ?? die('--pr827 <dir> is required')));
const treeFiles = { release: trees.release, pr827: trees.all827, merged: trees.merged };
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
  // `was` is the fingerprint before, so that a rollback can be asked whether it brought the fact back.
  return out.map(([op, k]) => ({ op, kind: k.split('\t')[0], key: k.split('\t')[1], ...(before.has(k) && { was: before.get(k) }) }));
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
// Exit 3 is the verifier's own STOP. It must arrive with a full report, and only then.
function verify(before = '') {
  const r = spawnSync('psql', ['-X', '-At', URL_, '-f', '-'], { input: before + VERIFY, encoding: 'utf8', maxBuffer: 1 << 30 });
  const stop = /^RESULT \| STOP \|/m.test(r.stdout);
  if (!/^RESULT \| /m.test(r.stdout) || r.status !== (stop ? 3 : 0)) throw new Error(`verify-target.sql exited ${r.status}: ${r.stderr.slice(0, 600)}`);
  return r.stdout;
}
// The rows later files refuse or rewrite. Each check must count a planted row, or a
// misspelled column would read as "nothing to worry about".
function checkRowCounts(stage) {
  const count = () => new Map(verify().split('\n').filter((l) => /^\w+ \| rows: /.test(l)).map((l) => { const [, label, n] = l.split(' | '); return [label, n]; }));
  const start = count(), seen = {};
  for (const [title, sql] of blocks('verifier-rows.sql', 'row')) {
    if (title.startsWith('@base ') !== (stage === 'base')) continue;
    const name = title.replace('@base ', '');
    const [plant, undo] = sql.split(/^-- undo$/m);
    psql(`BEGIN;\nSET LOCAL session_replication_role = replica;\n${plant}\nCOMMIT;`);
    const label = `rows: ${name}`;
    seen[name] = { before: start.get(label), planted: count().get(label) };
    psql(`BEGIN;\nSET LOCAL session_replication_role = replica;\n${undo}\nCOMMIT;`);
    if (!(Number(seen[name].planted) > Number(seen[name].before))) { console.error(`::error::verify-target.sql did not count "${name}": ${JSON.stringify(seen[name])}`); process.exitCode = 1; }
  }
  if (JSON.stringify([...count()]) !== JSON.stringify([...start])) die('the planted rows were not all removed');
  if (!Object.keys(seen).length) die(`no rows were planted for ${stage}`);
  writeFileSync(join(OUT, `verifier-rows-${stage}.json`), JSON.stringify(seen, null, 1));
}
function snapshot(label) {
  if (VERIFY) {
    const report = verify();
    writeFileSync(join(OUT, `verify-${label}.txt`), report);
    // The legacy grant in 4047 reopens captions when applied after 4399.
    // Require a specific refusal even if a different check already stopped.
    const mediaConflict = arm === 'release-first' && ['2-pr827', '3-release'].includes(label);
    if (/^STOP \| 4399 media access \|/m.test(report) !== mediaConflict ||
        (mediaConflict && !/^RESULT \| STOP \|/m.test(report))) {
      throw new Error(`Unexpected 4399 media verdict for ${arm} at ${label}`);
    }
    // Every state reached here is a genuine one, so a complaint about an object is a false alarm.
    for (const l of unexpectedStops(report)) { console.error(`::error::verify-target.sql is wrong about ${arm} after ${label}: ${l}`); process.exitCode = 1; }
  }
  writeFileSync(join(OUT, `probes-${label}.json`), JSON.stringify(probes(), null, 1));
  const text = catalogText(true);
  writeFileSync(join(OUT, `catalog-${label}.tsv`), text);
  writeFileSync(join(OUT, `data-${label}.json`), JSON.stringify(dataSnapshot({ rows, json }), null, 1));
  writeFileSync(join(OUT, `ledger-${label}.json`), JSON.stringify(ledgerRows(), null, 1));
}

const result = { arm, server: psql('SHOW server_version;').trim(), stages: [], completed: false };
const files = [];
const save = () => { writeFileSync(join(OUT, 'result.json'), JSON.stringify(result, null, 1)); writeFileSync(join(OUT, 'files.json'), JSON.stringify(files)); };

// ── receipts for the shared history ──────────────────────────────────────────
// up.sh runs files without recording them. Give each one the receipt a real apply
// would have left, and leave the rows 2254 seeded as 'backfill' exactly as they are.
const skips = new Set(overrides.filter((o) => 'skip' in o).map((o) => o.skip));
const { common } = trees;
const quote = (s) => `'${s.replace(/'/g, "''")}'`;
psql(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by, notes) VALUES
${common.filter((f) => !skips.has(f)).map((f) => `(${quote(f)}, ${quote(checksumOf(trees.read(f)))}, 'manual', 'disposable replay: shared history')`).join(',\n')}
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
if (VERIFY && withFixture && arm === 'shared-ci') checkRowCounts('base');
result.sharedFiles = common.length;

// ── the stages ───────────────────────────────────────────────────────────────
let failed = false;
let prior = catalogMap(catalogText(false));
for (const [i, stage] of ARMS[arm].entries()) {
  const onDisk = treeFiles[stage.tree].filter(stage.keep).map((filename) => ({ filename, sql: trees.read(filename) }));
  const receipts = ledgerRows();
  const inForce = overridesFor(onDisk.map((m) => m.filename), stage.run4383 ? overridesWith4383 : overrides);
  const plan = planApply(onDisk, receipts, [], inForce);
  const byName = new Map(onDisk.map((m) => [m.filename, m.sql]));
  const label = `${i + 1}-${stage.tree}`;
  writeFileSync(join(OUT, `plan-${label}.txt`), formatDryRun(plan, (f) => classifyMigration(byName.get(f), f)) + '\n');
  // The backup the rollback plan depends on, taken just before shared CI's pending files.
  if (arm === 'shared-ci' && i === 2) {
    rehearseMemoryDefinitions(psql);
    if (VERIFY && withFixture) checkRowCounts('pending');
    const backup = join(process.env.RUNNER_TEMP ?? tmpdir(), 'crosswalk-backup');
    const r = spawnSync('pg_basebackup', ['-h', '127.0.0.1', '-p', target.port, '-U', 'postgres', '-D', backup, '-X', 'stream', '-c', 'fast'], { encoding: 'utf8' });
    if (r.status !== 0) die(`pg_basebackup failed: ${r.stderr}`);
  }
  const rec = { stage: label, pending: plan.pending, proven: plan.skipped.length, unproven: plan.unproven.length, orphaned: plan.orphaned, drifted: plan.drifted, ambiguous: assertUnambiguousOrder(plan.pending, [...onDisk.map((m) => m.filename), ...receipts.map((r) => r.filename)], shared), commandRefuses: serviceGrantConflicts(plan.pending, receipts), applied: 0 };
  result.stages.push(rec);
  console.log(`${arm} stage ${label}: ${plan.pending.length} pending, ${plan.skipped.length} proven, ${plan.unproven.length} unproven, ${plan.orphaned.length} orphaned, ${plan.drifted.length} drifted`);
  if (stage.run4383 && JSON.stringify(rec.commandRefuses) !== JSON.stringify(WITHDRAWALS)) die(`the planner must refuse 4383 beside all four limits, and refused it for: ${rec.commandRefuses.join(', ') || 'none'}`);
  if (rec.ambiguous.length || plan.drifted.length || (!stage.run4383 && rec.commandRefuses.length)) { failed = true; rec.refused = 'planner refused the plan'; break; }
  if (stage.command) {
    const flag = `public.feature_flags WHERE flag = ${quote(TRIAL_FEE_RULE)}`;
    try {
      const done = await rehearse({
        trees, target, pending: plan.pending, receipts: () => JSON.stringify(ledgerRows()),
        // The column takes no NULL. For that one case the limit goes, and it comes back with the row gone.
        setFeeRule: (value) => psql(`ALTER TABLE public.feature_flags ALTER enabled DROP NOT NULL; INSERT INTO public.feature_flags(flag, enabled) VALUES (${quote(TRIAL_FEE_RULE)}, ${value});`),
        clearFeeRule: () => psql(`DELETE FROM ${flag}; ALTER TABLE public.feature_flags ALTER enabled SET NOT NULL;`),
        sql: trySql, whileOpen,
      });
      rec.steps = done.steps; rec.applied = done.order.length;
      for (const filename of done.order) files.push({ stage: label, tree: stage.tree, filename, status: 'applied' });
      for (const s of done.steps) console.log(`${arm}: ${s.name} (exit ${s.exit})`);
    } catch (e) { failed = true; rec.stoppedAt = { filename: label, status: 'command', detail: e.message }; console.error(`::error::${arm}: ${e.message}`); process.exitCode = 1; }
  }
  // As the planner does before it applies anything: a left-out file gets a 'backfill' receipt.
  for (const o of stage.command ? [] : inForce) if ('skip' in o && plan.supersededUnrecorded.includes(o.skip)) psql(buildSkipRecordStatement(o));
  for (const filename of stage.command ? [] : plan.pending) {
    // make-verifier.mjs compares the end of this order with the state before the first follow-up.
    if (arm === 'merged' && filename === plan.pending.find((f) => f >= FOLLOWUPS)) writeFileSync(join(OUT, 'catalog-before-followups.tsv'), catalogText(true));
    if (arm === 'shared-ci' && ['4075_distribution_stats_classify_enum.sql', '4076_place_contributor_stamp_tiers.sql'].includes(filename)) {
      const number = filename.slice(0, 4);
      const owner = number === '4075' ? 'distribution' : 'stamps';
      const before = psql(readFileSync(resolve(HERE, `../../../db/rollback/2026-12-18-${number}-${owner}-before.sql`), 'utf8'));
      if (!before.trim()) die(`${number} pre-apply snapshot missing`);
      writeFileSync(join(OUT, `before-${number}.json`), before);
    }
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
  // Read from the database itself after every stage, so it holds for every order.
  const feeRule = feeRuleProblem(json(`SELECT enabled FROM public.feature_flags WHERE flag = ${quote(TRIAL_FEE_RULE)}`), after.has('4079_verified_booking_commission.sql'));
  if (feeRule) { failed = true; rec.stoppedAt ??= { filename: label, status: 'refused', detail: feeRule }; console.error(`::error::${arm} after ${label}: ${feeRule}`); process.exitCode = 1; }
  else rec.trialFeeRule = after.has('4079_verified_booking_commission.sql') ? 'off' : 'not there yet';
  save();
  if (failed) break;
}
result.completed = !failed;
save();
if (!failed) console.log(`${arm}: ${TRIAL_FEE_RULE} after each stage: ${result.stages.map((s) => `${s.stage} ${s.trialFeeRule}`).join(', ')}`);
// A correct apply must not leave a STOP that was not there before it. The rollback plan relies on that.
if (VERIFY && !failed && arm.startsWith('shared-ci')) {
  const stopsAt = (label) => readFileSync(join(OUT, `verify-${label}.txt`), 'utf8').split('\n').filter((l) => l.startsWith('STOP'));
  const [before, after] = result.stages.slice(-2).map((s) => stopsAt(s.stage));
  // After the control it has to stop for exactly the four privileges that 4383 gave back.
  const limits = after.filter((l) => l.startsWith('STOP | service_role ')), wanted = arm === 'shared-ci-4383' ? WITHDRAWALS.length : 0;
  if (limits.length !== wanted) { console.error(`::error::verify-target.sql stops on ${limits.length} service role privileges, expected ${wanted}: ${limits.join(' // ')}`); process.exitCode = 1; }
  for (const l of after.filter((l) => !before.includes(l) && !limits.includes(l))) { console.error(`::error::verify-target.sql reports a new STOP after a correct apply: ${l}`); process.exitCode = 1; }
}
const attempt = (sql) => { try { return psql(`BEGIN;\n${sql}\nROLLBACK;`, ['-v', 'VERBOSITY=verbose']).trim().split('\n').join(' / '); } catch (e) { return `error ${/ERROR:\s+(.*?)(?= \| |$)/.exec(e.message)?.[1] ?? e.message}`; } };
const helpers = readFileSync(join(HERE, 'scenarios.sql'), 'utf8').split(/^-- check: /m)[0];
const checksWith = (before) => Object.fromEntries(blocks('scenarios.sql', 'check').map(([name, sql]) => [name, attempt(`${before}\n${helpers}\n${sql}`)]));
if (withFixture) {
  const plain = checksWith('');
  const singlePayout = trees.release.includes('4394_rab_single_payout_path.sql');
  if (arm !== 'release' && arm !== 'pr827') {
    if (singlePayout) {
      const result = attempt(readFileSync(join(HERE, 'payout-release-check.sql'), 'utf8'));
      if (result !== 'release payout checks passed') die(`${arm}: ${result}`);
      console.log(`${arm}: ${result}`);
    } else {
      const clock = attempt(readFileSync(join(HERE, 'payout-unreserved.sql'), 'utf8'));
      if (clock !== 'first / t|t / marked, so it is sent again')
        die(`${arm}: review the cross-version dispatch result without a prior balance: ${clock}`);
      const pause = readFileSync(join(HERE, 'payout-pause.sql'), 'utf8');
      const pauseCheck = readFileSync(join(HERE, 'payout-pause-check.sql'), 'utf8');
      const paused = attempt([pause, pause, pauseCheck].join('\n'));
      if (paused !== 'payout pause checks passed') die(`${arm}: ${paused}`);
      console.log(`${arm}: ${paused}`);
    }
  }
  writeFileSync(join(OUT, 'scenarios.json'), JSON.stringify(plain, null, 1));
  // Each proposal is applied inside the same rolled-back transaction as the check.
  const proposals = {};
  const dir = join(HERE, 'proposals');
  // Proposal A says it changes nothing on a release-only database, so it is tried there too.
  if (arm !== 'pr827') for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql') && (arm !== 'release' || f.startsWith('a-'))).sort()) {
    const sql = readFileSync(join(dir, f), 'utf8');
    const applies = attempt(`${sql}\n${sql}\nSELECT 'applies, and applies again';`);
    // Proposal F assumes both workers can send. Still record its effects, but
    // on 4394 the live contract is the single sender exercised above.
    if (f === 'f-one-payout-clock.sql' && !singlePayout) {
      const result = attempt(`${sql}\n${readFileSync(join(HERE, 'payout-clock-check.sql'), 'utf8')}`);
      if (result !== 'payout clock checks passed; unsafe, stuck and overpaid cases still open') die(`${arm}: ${result}`);
      console.log(`${arm}: ${result}`);
    }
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
  // A verifier that breaks is a missed control, not a reason to leave the change in place.
  const verdict = (before) => {
    let t; try { t = verify(before).trim().split('\n'); } catch (e) { return { result: `error: ${e.message}`, stops: [] }; }
    return { result: t.at(-1), stops: t.filter((l) => l.startsWith('STOP')) };
  };
  const ledger = 'public.schema_migration_ledger';
  const tamper = { untouched: verdict() };
  const body = psql(`SELECT pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);`);
  for (const [name, change, undo] of [
    ['a receipt whose checksum differs', `UPDATE ${ledger} SET checksum = repeat('0', 64) WHERE filename LIKE '4046!_%' ESCAPE '!'`, () => `UPDATE ${ledger} SET checksum = ${quote(checksumOf(trees.read(trees.own827.find((f) => f.startsWith('4046_')))))} WHERE filename LIKE '4046!_%' ESCAPE '!'`],
    ['a receipt from an unknown branch', `INSERT INTO ${ledger}(filename, checksum, applied_by) VALUES ('4365_unknown.sql', repeat('1', 64), 'manual')`, () => `DELETE FROM ${ledger} WHERE filename = '4365_unknown.sql'`],
    ['a disabled trigger', 'ALTER TABLE public.notifications DISABLE TRIGGER mention_notice_consent', () => 'ALTER TABLE public.notifications ENABLE TRIGGER mention_notice_consent'],
    ['a function body changed outside the ledger', body.replace(/\bBEGIN\b/, 'BEGIN /* changed */'), () => body],
    ['a grant changed outside the ledger', 'GRANT SELECT ON public.recommendations TO service_role', () => 'REVOKE SELECT ON public.recommendations FROM service_role'],
    ['a PR 827 feature switched on', `UPDATE public.feature_flags SET enabled = true WHERE flag = 'rab_verified_booking_commission'`, () => `UPDATE public.feature_flags SET enabled = false WHERE flag = 'rab_verified_booking_commission'`],
  ]) { psql(`${change};`); const v = verdict(); tamper[name] = { noticed: v.stops.filter((l) => !tamper.untouched.stops.includes(l)), result: v.result }; psql(`${undo()};`); }
  // One object per follow-up, or the recorded checksum for data and replacement changes.
  for (const [file, [, change, undo]] of followupControls) { psql(`${change};`); const v = verdict(); tamper[file] = { noticed: v.stops.filter((l) => !tamper.untouched.stops.includes(l)), result: v.result }; psql(`${undo};`); }
  // Two roles that cannot see enough must be told to stop, not to review. Row security hides the
  // receipts from the first. The second reads them all, and may not read the other tables.
  for (const [name, attribute] of [['a role that can read neither the receipts nor the rows', ''], ['a role that reads the receipts but not the rows', 'BYPASSRLS']]) {
    psql(`CREATE ROLE crosswalk_reader ${attribute}; GRANT USAGE ON SCHEMA public, authz TO crosswalk_reader; GRANT SELECT ON ${ledger}, public.feature_flags TO crosswalk_reader;`);
    const limited = verdict('SET ROLE crosswalk_reader;\n');
    tamper[name] = { noticed: limited.stops.filter((l) => !tamper.untouched.stops.includes(l)), result: limited.result };
    psql('DROP OWNED BY crosswalk_reader; DROP ROLE crosswalk_reader;');
  }
  tamper['after undoing every change'] = verdict();
  writeFileSync(join(OUT, 'verifier-tamper.json'), JSON.stringify(tamper, null, 1));
  for (const problem of [...controlProblems(tamper), ...followupProblems(tamper)]) { console.error(`::error::${problem}`); process.exitCode = 1; }
}
console.log(`${arm}: ${failed ? 'STOPPED' : 'completed'}; ${files.filter((f) => f.status === 'applied').length} files applied`);
// A stop is a finding about the ordering, not a harness failure; compare.mjs decides.
// Whoever goes on to use the finished database asks for --must-complete instead.
if (failed && argv.includes('--must-complete')) process.exitCode = 1;
// A refused fixture row is a harness failure: some data step ran against nothing.
if (result.fixtureRefused.length) process.exitCode = 1;
