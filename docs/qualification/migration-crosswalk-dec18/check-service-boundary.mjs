#!/usr/bin/env node
// check-service-boundary.mjs --arm <order> --out <dir> [--release <checkout>]
//   (LOCAL_DB_URL: the finished replay of that order)
// Decision D1 keeps four privileges away from the server role wherever PR 827's files ran. This
// asks what on the release side would need them, in three ways: the database code that runs with
// the caller's privileges (service-boundary.sql), what the server does with these tables, run as
// the server role, and every place in the server's source that names one of them directly.
// Every statement runs in a transaction that is rolled back. compare.mjs holds the answers
// against evidence/service-boundary.csv, so a new dependency shows up as a new line.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDatabase } from './local-database.mjs';
import { OPEN_LIMITS_SQL } from '../../../artifacts/api-server/src/scripts/lib/serverPrivilegeLimits.ts';
import { startersOf } from './evidence-rows.mjs';
import { REPAIR, WITHDRAWALS } from './trees.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const opt = (name, otherwise) => { const i = process.argv.indexOf(`--${name}`); if (i < 0 && otherwise === undefined) throw new Error(`--${name} is required`); return i < 0 ? otherwise : process.argv[i + 1]; };
const { url } = localDatabase();
const arm = opt('arm'), release = resolve(opt('release', join(HERE, '../../..')));
const psql = (input) => spawnSync('psql', ['-X', '-q', '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', url, '-f', '-'], { input, encoding: 'utf8', maxBuffer: 1 << 28 });

const scan = psql(`BEGIN READ ONLY;\n${readFileSync(join(HERE, 'service-boundary.sql'), 'utf8')}\nROLLBACK;`);
if (scan.status !== 0) throw new Error(scan.stderr.slice(0, 600));
const limited = psql(`SELECT count(*) FROM public.schema_migration_ledger WHERE filename IN (${WITHDRAWALS.map((f) => `'${f}'`).join(', ')});`).stdout.trim() === String(WITHDRAWALS.length);
// The same question certify:migrations asks in stage 3. Only where 4383 ran beside the four files may it find them open.
const open = psql(`${OPEN_LIMITS_SQL};`), ran4383 = psql(`SELECT count(*) FROM public.schema_migration_ledger WHERE filename = '${REPAIR}' AND applied_by <> 'backfill';`).stdout.trim() === '1';
const found = open.stdout.split('\n').filter(Boolean).map((l) => l.split('\t')[0]);
if (open.status !== 0 || found.join() !== (limited && ran4383 ? WITHDRAWALS : []).join()) throw new Error(`the certification check of the four limits answered "${found.join()}" ${open.stderr.slice(0, 300)}`);
// Naming a table is not needing it. Each of these was read, and says what it does with the table.
// One that is not here has not been reviewed, and ends this script with an error.
const INSERTS = 'only inserts an audit row. The insert privilege stays';
const REVIEWED = {
  'creator_attribution_rule_version_is_published()': 'reads published rates. That privilege stays, and only the insert is withheld',
  'creator_type_coverage_snapshot()': 'reads published rates. That privilege stays, and only the insert is withheld',
  'discovery_admin_audit_append_only()': 'names the table in an error message',
  'discovery_shadow_serves_append_only()': 'names the table in an error message',
  'guard_discovery_admin_audit_retention()': 'names the table in an error message',
  'guard_trail_audit_redaction()': 'names the table in an error message',
  'discovery_stop_measurements(timestamp with time zone,timestamp with time zone)': 'looks up client privileges and policies by table name, and reads no row of it',
  'event_menu_qualified_signals(uuid[],bigint,bigint)': 'recommendations is the name of a step inside its own query',
  'record_discovery_serve_request(jsonb)': 'only inserts. ON CONFLICT DO NOTHING without a target needs no read',
  'trail_admin_curate(uuid,text,uuid,text,text,uuid,text,text)': INSERTS,
  'trail_admin_merge(uuid,uuid,uuid,text,text)': INSERTS,
  'trail_admin_move_lifecycle(uuid,text,uuid,text,text)': INSERTS,
  'trail_admin_review_edge(uuid,uuid,text,text,uuid,text,text)': INSERTS,
  'trend_integrity_review_record(text,text,text,jsonb,uuid,text,text)': INSERTS,
  // 4053 replaces this one with a version that runs as its owner, so it may appear only without the limits.
  ...(limited ? {} : { 'discovery_admin_replay(text,text,text,jsonb)': 'reads the table. 4053 makes it run as its owner when it adds the limit' }),
};
const dependants = scan.stdout.split('\n').filter(Boolean).map((l) => l.split('\t')).map((d) => [...d, REVIEWED[d[1]] ?? 'NOT REVIEWED']);
// The scan must be able to see something, or an empty answer means nothing.
const planted = psql(`BEGIN;\nCREATE FUNCTION public.crosswalk_probe() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM public.recommendations';\nGRANT EXECUTE ON FUNCTION public.crosswalk_probe() TO service_role;\nCREATE VIEW public.crosswalk_probe_view WITH (security_invoker=true) AS SELECT id FROM public.discovery_shadow_serves;\n${readFileSync(join(HERE, 'service-boundary.sql'), 'utf8')}\nROLLBACK;`);
for (const name of ['crosswalk_probe()', 'crosswalk_probe_view']) if (!planted.stdout.includes(`${name}\t`)) throw new Error(`the scan missed a planted dependant: ${name} ${planted.stderr.slice(0, 300)}`);

const serve = `public.record_discovery_serve_request(jsonb_build_object('id','AAAAAAAAAAAAAAAAAACW01','viewer_class','anonymous','session_id','00000000-0000-4000-a000-0000000000f1','surface','discovery','serve_point',10,'model_version','crosswalk','served_count',0,'served_at',now()))`;
const close = `public.trail_admin_move_lifecycle('00000000-0000-4000-a000-0000000000f3','archived',(SELECT id FROM public.profiles ORDER BY id LIMIT 1),'crosswalk','crosswalk-close-1')`;
// What the release server does with these tables, as it does it.
const paths = {
  'log a served request, then the same one again (lib/discoveryServeLog.ts)': `SELECT ${serve};\nSELECT ${serve};`,
  'purge the request log (its scheduler)': `SELECT public.purge_expired_discovery_recommendations(10)->>'status';`,
  'write a shadow comparison (lib/discoveryShadow.ts)': `WITH i AS (INSERT INTO public.discovery_shadow_serves(user_id,observed_at,destination,category,radius_km,page,page_size,serve_point,legacy_total,pde_total,overlap_count,displaced_count,top_changed,engine_mode,mode_reason) SELECT id,now(),'x','x',1,0,20,1,0,0,0,0,false,'shadow','resolved' FROM public.profiles ORDER BY id LIMIT 1 RETURNING 1) SELECT count(*) FROM i;`,
  'read the shadow comparison through its bounded view (lib/discoveryShadowDivergenceRead.ts)': `SELECT count(*) >= 0 FROM public.discovery_shadow_serves_visible;`,
  'read the request log through its bounded view (the three Discovery reports)': `SELECT count(*) >= 0 FROM public.recommendations_visible;`,
  'read Trail audit history through its function (services/trails/trailAdmin.ts)': `SELECT public.read_trail_admin_audit('00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-0000000000f3')->>'outcome';`,
  'close a Trail as an administrator, then send the same request again (services/trails/trailAdmin.ts)': `SELECT ${close}->>'outcome';\nSELECT ${close}->>'outcome';`,
  'measure the Discovery stop conditions (lib/discoveryStopMeasurements.ts)': `SELECT public.discovery_stop_measurements(now() - interval '1 day', now())->'rls_leak'->>'state';`,
  'count qualified event signals (4341)': `SELECT count(*) FROM public.event_menu_qualified_signals(ARRAY['00000000-0000-4000-a000-0000000000f4'::uuid], extract(epoch FROM now())::bigint);`,
  'read a creator rate (services/creators/CreatorAttributionService.ts)': `SELECT count(*) > 0 FROM public.creator_rule_versions;`,
  'read ranking samples for the admin page (routes/adminRankingConfig.ts)': `SELECT count(*) >= 0 FROM public.ranking_debug_samples;`,
  'write a ranking sample (services/ranking/DiscoveryRankingService.ts)': `WITH i AS (INSERT INTO public.ranking_debug_samples(viewer_id,item_id,surface,content_type,final_score,components,explanation_key,sampled_at) SELECT id,'node/1','discovery','place',1,'{}','x',now() FROM public.profiles ORDER BY id LIMIT 1 RETURNING 1) SELECT count(*) FROM i;`,
  // What the limits exist to stop.
  'direct read of discovery_admin_audit_events': 'SELECT count(*) >= 0 FROM public.discovery_admin_audit_events;',
  'direct read of recommendations': 'SELECT count(*) >= 0 FROM public.recommendations;',
  'direct read of discovery_shadow_serves': 'SELECT count(*) >= 0 FROM public.discovery_shadow_serves;',
  'direct insert into creator_rule_versions': `WITH i AS (INSERT INTO public.creator_rule_versions(creator_type,rule_version,params,effective_from) SELECT creator_type,'crosswalk/probe',params,now() FROM public.creator_rule_versions ORDER BY creator_type LIMIT 1 RETURNING 1) SELECT count(*) FROM i;`,
};
const answer = (sql) => {
  const r = psql(`BEGIN;\nINSERT INTO public.trails(id,slug,title,lifecycle_status) VALUES ('00000000-0000-4000-a000-0000000000f3','crosswalk-close','crosswalk','active');\nSET LOCAL ROLE service_role;\n${sql}\nROLLBACK;`);
  return r.status === 0 ? r.stdout.trim().split('\n').join(' / ') : `error ${/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.slice(0, 200)}`;
};
const answers = Object.fromEntries(Object.entries(paths).map(([name, sql]) => [name, answer(sql)]));

// The server's own source, without comments: which file names which table, and for what.
const TABLES = ['discovery_admin_audit_events', 'recommendations', 'discovery_shadow_serves', 'creator_rule_versions', 'ranking_debug_samples'];
const src = join(release, 'artifacts/api-server/src');
const uses = new Set();
// Planned account deletion counts a person's rows in every table it knows, by name, as the server
// role. That includes discovery_shadow_serves. Only its own tests start it today.
const PLANNED = ['DeletionDryRun', 'DeletionExecutor', 'verification'].map((f) => `services/accountDeletion/${f}.ts`);
const sources = {};
for (const e of readdirSync(src, { withFileTypes: true, recursive: true })) {
  if (!e.isFile() || !e.name.endsWith('.ts') || /\.test\.ts$/.test(e.name)) continue;
  const file = join(e.parentPath, e.name);
  if (/^(test|migrations)\//.test(relative(src, file))) continue;
  const text = readFileSync(file, 'utf8');
  sources[relative(src, file)] = text;
  for (const m of text.matchAll(/\.from\(\s*["'`](\w+)["'`]\s*\)\s*\.(\w+)\(/g)) if (TABLES.includes(m[1])) uses.add(`${m[1]}\t${m[2]}\t${relative(src, file)}`);
}
for (const f of PLANNED) if (!sources[f]) throw new Error(`${f} is gone: look again at who counts a person's rows`);
const starts = startersOf(sources, PLANNED);
uses.add(`discovery_shadow_serves\tcount, by a computed name\tservices/accountDeletion/DeletionDryRun.ts (${starts.length ? `started from ${starts.join(', ')}` : 'only tests start it'})`);
const code = [...uses].sort().map((l) => l.split('\t'));
if (!code.length) throw new Error('no direct use was found in the server source, not even the known ones');

const out = join(resolve(opt('out')), arm);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'service-boundary.json'), JSON.stringify({ dependants, answers, code }, null, 1));
for (const d of dependants) console.log(`${arm}  ${d.join(' | ')}`);
for (const [name, a] of Object.entries(answers)) console.log(`${arm}  ${name}: ${a}`);
for (const c of code) console.log(`${arm}  source: ${c.join(' | ')}`);
const unknown = dependants.filter((d) => d[4] === 'NOT REVIEWED');
for (const d of unknown) console.error(`::error::${arm}: ${d[1]} uses ${d[2]} with its caller's privileges, and nobody has said whether it needs one that decision D1 withholds`);
if (unknown.length) process.exitCode = 1;
