// Measures the locks of 4330, 4341, 4343 and 4428 on a filled local database, with writers and readers beside them.
// The results and what follows from them are in apply-4428-4432.md. The migration files run as they are.
//
//   MEASURE_DB_URL=postgresql://postgres@127.0.0.1:PORT/DATABASE node docs/qualification/roam/measure_rollout_locks.mjs
//
// STOPS (20000) is the number of trip stops with two Roam reviews each. SLOW_PLANS=1 writes slow plans to the server's log.
//
// DATABASE is disposable and holds the chain before 4330: artifacts/api-server/scripts/local-db/up.sh with
// LOCAL_DB_TO=4330. pg_cron allows one database for each server, so cron.database_name must name it for the build.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const api = new URL("../../../artifacts/api-server/", import.meta.url);
const { Client } = createRequire(new URL("package.json", api))("pg");
const url = process.env.MEASURE_DB_URL;
assert.match(url ?? "", /^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost):/, "a disposable database on this computer only");
const STOPS = Number(process.env.STOPS ?? 20000);
const files = readdirSync(new URL("src/migrations/", api)).filter((f) => f >= "4330" && f < "4429").sort();
const text = (n) => readFileSync(new URL(`src/migrations/${files.find((f) => f.startsWith(`${n}_`))}`, api), "utf8");
const connect = async () => { const c = new Client({ connectionString: url }); await c.connect(); await c.query("SET search_path=public,extensions; SET synchronous_commit=on"); return c; };

const FILL = `SET session_replication_role=replica;
CREATE FUNCTION public.fill_id(kind text, n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(kind||n)::uuid $$;
INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false) ON CONFLICT(flag) DO UPDATE SET enabled=false;
INSERT INTO public.profiles(id,handle,name) SELECT fill_id('person',n),'p'||n,'Person '||n FROM generate_series(1,50000) n;
INSERT INTO public.places(id,name,normalized_name,city) SELECT fill_id('place',n),'Place '||n,'place '||n,'Town '||n%50 FROM generate_series(1,1000) n;
INSERT INTO public.trips(id,owner_id,title,destination_city) SELECT fill_id('trip',n),fill_id('person',n),'Trip '||n,'Town '||n%50 FROM generate_series(1,40000) n;
-- An owner and four members each. One membership in twenty has ended.
INSERT INTO public.trip_members(trip_id,user_id,role,status) SELECT fill_id('trip',n),fill_id('person',1+(n-1+k*7919)%50000),
  CASE WHEN k=0 THEN 'owner' ELSE 'member' END::member_role,CASE WHEN k>0 AND (n+k)%20=0 THEN 'left' ELSE 'accepted' END
  FROM generate_series(1,40000) n, generate_series(0,4) k;
INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
  SELECT fill_id('stop',n),fill_id('trip',1+(n-1)%40000),fill_id('person',1+(n-1)%40000),'Stop '||n,fill_id('place',1+n%1000),
    now()+make_interval(days=>1+n%60,hours=>-1),now()+make_interval(days=>1+n%60,hours=>5),false FROM generate_series(1,80000) n;
INSERT INTO public.roam_occurrences(id,host_id,cohosts,creation_terms,hold_seconds,reconfirm_seconds,meeting,capacity,starts_at,ends_at,
    request_until,decision_until,meet_until,allow_late,waitlist_enabled,source_post,venue,activity,zone,published)
  SELECT fill_id('outing',n),fill_id('person',40000+n),'{}','{}',60,60,'Gate',40,t,t+interval '3 hours',t,t+interval '1 hour',t+interval '1 hour',true,true,
    fill_id('post',n),fill_id('place',1+n%1000),'"walk"','UTC',true FROM generate_series(1,8000) n, LATERAL (SELECT now()+make_interval(days=>1+n%60) t) d;
-- Two reviews at one stop. The first was sent, and one in ten of those has been withdrawn. The second competes with it.
INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people,consented,receipt)
  SELECT fill_id('link'||k,n),fill_id('stop',n),0,fill_id('outing',1+(n+k*60-1)%7980),1,b,ARRAY[b,g],ARRAY[b,g],CASE WHEN k=0 THEN '{"outcome":"pending"}'::jsonb END
  FROM generate_series(1,${STOPS}) n, generate_series(0,1) k, LATERAL (SELECT fill_id('person',n) b, fill_id('person',1+(n-1+7919)%50000) g) p;
INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline)
  SELECT outing_id,booker,id,2,CASE WHEN n%10=0 THEN 'withdrawn' WHEN n%2=0 THEN 'approved' ELSE 'pending' END,1,now()+interval '60 days'
  FROM generate_series(1,${STOPS}) n JOIN public.roam_trip_links l ON l.id=fill_id('link0',n);
-- People who asked for a place without a trip.
INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline)
  SELECT fill_id('outing',1+n%8000),fill_id('person',20000+n),fill_id('own',n),1,'approved',1,now()+interval '60 days' FROM generate_series(1,20000) n;
INSERT INTO public.events(id,host_id,title,state,visibility) SELECT fill_id('event',n),fill_id('person',n),'Event '||n,'open','public' FROM generate_series(1,5000) n;
INSERT INTO public.event_menu_evidence_actors(viewer,qualified) SELECT fill_id('person',n),true FROM generate_series(1,20000) n;
INSERT INTO public.event_menu_source_terms(event_id,event_updated_at,place_id,revision,observed_s,until_s,safety,categories,requirements,quality_bp,exposures,successes,trend_bp,receipt)
  SELECT fill_id('event',n),now(),fill_id('place',1+n%1000),1,1,2,'PASS','{}','{}',0,0,0,0,'r' FROM generate_series(1,5000) n;
INSERT INTO public.event_menu_legacy_responses(id,viewer,device,session_id,surface,city,items,issued,expires,qualified_at_issue)
  SELECT fill_id('list',n),fill_id('person',1+n%20000),fill_id('device',n%20000),fill_id('session',n),'pulse','Town '||n%50,
    ARRAY(SELECT fill_id('event',1+(n*7+k)%5000) FROM generate_series(1,4) k),t,t+interval '1 day',true
  FROM generate_series(1,250000) n, LATERAL (SELECT now()-make_interval(mins=>n%129600) t) d;
INSERT INTO public.event_menu_legacy_actions(response,event,kind,occurred) SELECT r.id,e,'visible_impression',r.issued FROM public.event_menu_legacy_responses r, unnest(r.items) e;
RESET session_replication_role; ANALYZE;`;
// Requests withdrawn before a newer request of the same booker took the row (4428 repairs those of the time before 4330).
const ASKED_AGAIN = `SET session_replication_role=replica;
INSERT INTO public.roam_admission_receipts(outing_id,actor_id,action_key,command,outcome) SELECT l.outing_id,l.booker,gen_random_uuid(),
  jsonb_build_object('action','withdraw','requestId',l.id),'{"outcome":"withdrawn"}' FROM generate_series(1,${STOPS},65) n JOIN public.roam_trip_links l ON l.id=fill_id('link0',n);
DELETE FROM public.roam_parties p USING generate_series(1,${STOPS},65) n, public.roam_trip_links l WHERE l.id=fill_id('link0',n) AND p.outing_id=l.outing_id AND p.booker_id=l.booker;
RESET session_replication_role;`;

const pick = (max) => 1 + Math.floor(Math.random() * max);
const WORK = {
  member: () => `UPDATE public.trip_members SET permissions_version=permissions_version+1 WHERE trip_id=fill_id('trip',${pick(40000)}) AND role='owner'`,
  party: () => { const n = pick(20000); return `UPDATE public.roam_parties SET deadline=deadline WHERE outing_id=fill_id('outing',${1 + n % 8000}) AND booker_id=fill_id('person',${20000 + n})`; },
  review: () => `UPDATE public.roam_trip_links SET consented=consented WHERE id=fill_id('link0',${pick(STOPS)})`,
  readReview: () => `SELECT * FROM public.roam_trip_links WHERE id=fill_id('link0',${pick(STOPS)})`,
  action: () => `INSERT INTO public.event_menu_legacy_actions(response,event,kind,occurred) SELECT id,items[1],'hide',now() FROM public.event_menu_legacy_responses WHERE id=fill_id('list',${pick(250000)}) ON CONFLICT DO NOTHING`,
  readAction: () => `SELECT * FROM public.event_menu_legacy_actions WHERE response=fill_id('list',${pick(250000)})`,
};
const CASES = {
  4330: { first: "roam_occurrences", last: "roam_trip_links", beside: ["party", "review", "readReview"], hold: "party", read: "SELECT id FROM public.roam_trip_links LIMIT 1" },
  4341: { first: "event_menu_legacy_actions", last: "event_menu_source_terms", beside: ["action", "readAction"], hold: "action", read: "SELECT event FROM public.event_menu_legacy_actions LIMIT 1" },
  4343: { first: "trip_members", last: "roam_trip_links", beside: ["member", "review", "readReview"], hold: "member", read: "SELECT id FROM public.roam_trip_links LIMIT 1" },
  4428: { first: "roam_occurrences", last: "roam_trip_links", beside: ["party", "review", "readReview"], hold: "party", read: "SELECT id FROM public.roam_trip_links LIMIT 1" },
};

/**
 * Runs one file beside the workers. `end` is its last word: COMMIT or ROLLBACK. `held` is a statement somebody keeps open for that long,
 * and `old` a transaction that read another table before the workers started and stays open. `limit` is a statement_timeout.
 */
async function measure(n, { end = "ROLLBACK", timeout, limit, held, holdMs = 0, old = false, beside = CASES[n].beside } = {}) {
  const { first, last } = CASES[n];
  const admin = await connect(), watch = await connect(), holder = await connect();
  if (process.env.SLOW_PLANS) await admin.query("LOAD 'auto_explain'; SET auto_explain.log_min_duration=300; SET auto_explain.log_nested_statements=on");
  const pid = (await admin.query("SELECT pg_backend_pid() p")).rows[0].p;
  const whole = text(n), at = whole.lastIndexOf("COMMIT;");
  const sql = `${timeout ? `SET lock_timeout='${timeout}';` : ""}${limit ? `SET statement_timeout='${limit}';` : ""}${whole.slice(0, at)}${end};`;
  if (old) { await holder.query("BEGIN ISOLATION LEVEL REPEATABLE READ"); await holder.query("SELECT count(*) FROM public.places"); }
  let on = true, polling = true, lockAt = null;
  const longest = {}, done = {};
  const workers = beside.map(async (kind) => {
    const c = await connect(); longest[kind] = 0; done[kind] = 0;
    while (on) { const t = performance.now(); await c.query(WORK[kind]()); longest[kind] = Math.max(longest[kind], performance.now() - t); done[kind]++; await sleep(2); }
    await c.end();
  });
  await sleep(300);
  for (const k in longest) longest[k] = 0;
  let release = Promise.resolve();
  if (held) { await holder.query("BEGIN"); await holder.query(held); release = sleep(holdMs).then(() => holder.query("COMMIT")); }
  const start = performance.now();
  const poll = (async () => { while (polling) {
    const { rows } = await watch.query(`SELECT count(DISTINCT relation)::int n FROM pg_locks WHERE pid=$1 AND granted AND mode IN ('ShareRowExclusiveLock','AccessExclusiveLock')
      AND relation IN ($2::regclass,$3::regclass)`, [pid, `public.${first}`, `public.${last}`]);
    if (rows[0].n && lockAt === null) lockAt = performance.now();
  } })();
  let error = null;
  try { await admin.query(sql); } catch (e) { error = e.message; }
  const stop = performance.now();
  if (error) await admin.query("ROLLBACK");
  if (old) release = holder.query("COMMIT");
  polling = false; await poll; await release; await sleep(100); on = false; await Promise.all(workers);
  await Promise.all([admin.end(), watch.end(), holder.end()]);
  const ms = (x) => Math.round(x);
  return { toFirstLock: lockAt === null ? null : ms(lockAt - start), held: lockAt === null ? 0 : ms(stop - lockAt), total: ms(stop - start), error,
    longestWait: Object.fromEntries(Object.entries(longest).map(([k, v]) => [k, ms(v)])) };
}
const say = (n, what, r) => console.log(JSON.stringify({ file: n, what, ...r }));

const db = await connect();
assert.equal((await db.query("SELECT to_regprocedure('public.roam_retire_competing_reviews(uuid,uuid,uuid)') f")).rows[0].f, null, "the chain before 4330");
if (!(await db.query("SELECT to_regproc('public.fill_id') f")).rows[0].f) await db.query(FILL);
for (const file of files) {
  const n = file.slice(0, 4), c = CASES[n];
  if (n === "4428") await db.query(ASKED_AGAIN);
  if (!c) { await db.query(text(n)); continue; }
  const { rows } = await db.query(`SELECT count(*)::int n FROM public.${c.last}`);
  console.log(`-- ${file}: ${c.last} ${rows[0].n} rows`);
  for (let i = 1; i <= 3; i++) say(n, `alone with workers, run ${i}`, await measure(n));
  const row = WORK[c.hold]();
  say(n, "a writer holds a row for 6 s, no timeout", await measure(n, { held: row, holdMs: 6000, timeout: "0" }));
  say(n, "a writer holds a row for 6 s, 2s", await measure(n, { held: row, holdMs: 6000, timeout: "2s" }));
  say(n, "somebody reads for 6 s, no timeout", await measure(n, { held: c.read, holdMs: 6000, timeout: "0" }));
  say(n, "somebody reads for 6 s, 2s", await measure(n, { held: c.read, holdMs: 6000, timeout: "2s" }));
  if (n === "4330") {
    say(n, "an older transaction is open and reviews change", await measure(n, { old: true }));
    say(n, "an older transaction is open and no review changes", await measure(n, { old: true, beside: ["party"] }));
  }
  if (n === "4343") say(n, "statement_timeout 50ms", await measure(n, { limit: "50ms" }));
  say(n, "installed", await measure(n, { end: "COMMIT" }));
}
await db.end();
