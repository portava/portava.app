// Orchestrator for the combined Trips / Core / Roam recovery run.
// usage: node harness.mjs <outdir> [scenario ...]
// Every scenario runs on a fresh clone of the migrated template with its own
// login role, PostgREST, API process and worker processes. Observations are
// appended to <outdir>/observations.jsonl; check.mjs judges them against the
// pre-hashed manifest.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ids, uid, PEOPLE, psql, psqlTry, verifyCluster, freePort, sleep, until, sha256, newSecret, jwt, child, pgEnv,
  HERE, LAB, PGBIN, PG, TEMPLATE } from "./lib.mjs";

const OUT = path.resolve(process.argv[2] ?? path.join(LAB, "evidence/run"));
const ONLY = process.argv.slice(3);
mkdirSync(path.join(OUT, "logs"), { recursive: true });
const PRIVATE = path.join(LAB, "work/run-private"); // configs with secrets; never part of evidence
mkdirSync(PRIVATE, { recursive: true });
const redactions = [];
const redact = (s) => { let t = String(s); for (const r of redactions) if (r) t = t.split(r).join("<redacted>"); return t; };
const now = () => new Date().toISOString();
const NAMES = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
const PROTECTED = ["trail_reviewed_job", "trail_mixed_native", "trail_mixed_matches", "trail_mixed_claim", "trail_mixed_effect_permit",
  "trail_mixed_permit", "trail_dispatch_current", "trail_dispatch_digest", "trail_enqueue_mixed", "trail_mixed_register", "trail_mixed_status",
  "trail_host_admission_current", "ready_whole_trail", "trail_review_action", "trail_review_action_4097", "roam_coordinate", "roam_trip_action",
  "roam_admission_command", "roam_core_claim", "roam_core_finish", "roam_core_finish_outcome", "roam_core_enqueue", "roam_request_recorded",
  "roam_compass_outings", "roam_seats_used", "roam_trip_scope", "roam_party_conflict", "trip_group_calendar_for_person"];
const identitySql = `select coalesce(jsonb_object_agg(proname||'('||pg_get_function_identity_arguments(p.oid)||')',
  jsonb_build_object('src',encode(sha256(convert_to(prosrc,'UTF8')),'hex'),'owner',pg_get_userbyid(proowner),'acl',coalesce(proacl::text,''),
  'definer',prosecdef,'config',coalesce(proconfig::text,''),'lang',(select lanname from pg_language where oid=prolang))),'{}')
  from pg_proc p where pronamespace='public'::regnamespace and proname = any(array[${PROTECTED.map((f) => `'${f}'`).join(",")}])`;

function record(file, obj) { appendFileSync(path.join(OUT, file), JSON.stringify(obj) + "\n"); }
function makeLog(scn) {
  const f = path.join(OUT, "logs", scn + ".log");
  return (who, kind, data) => appendFileSync(f, `${now()} ${who} ${kind} ${redact(typeof data === "string" ? data.trimEnd() : JSON.stringify(data))}\n`);
}

// ---------------------------------------------------------------- environment
async function startGateway(w) {
  w.pgrstPort = await freePort();
  const conf = path.join(PRIVATE, w.db + ".postgrest.conf");
  writeFileSync(conf, `db-uri = "postgresql://${w.login}@127.0.0.1:${PG.port}/${w.db}"\ndb-schemas = "public"\ndb-anon-role = "anon"\n` +
    `db-pool = 40\nserver-host = "127.0.0.1"\nserver-port = ${w.pgrstPort}\njwt-secret = "${w.secret}"\n`);
  w.gateway = spawn(path.join(LAB, "bin/postgrest"), [conf], { stdio: ["ignore", "pipe", "pipe"] });
  w.gateway.stdout.on("data", (d) => w.log("postgrest", "out", String(d)));
  w.gateway.stderr.on("data", (d) => w.log("postgrest", "err", String(d)));
  w.origin = `http://127.0.0.1:${w.pgrstPort}`;
  await until(async () => {
    try { const r = await fetch(w.origin + "/feature_flags?select=flag&limit=0", { headers: { Authorization: "Bearer " + w.service } }); return r.ok; }
    catch { return false; }
  }, 15000, "PostgREST ready", 100);
}
async function stopGateway(w) { if (w.gateway && w.gateway.exitCode === null) { w.gateway.kill("SIGKILL"); await once(w.gateway, "exit"); } }
async function startApi(w) {
  w.apiPort = await freePort();
  w.api = child("api", path.join(HERE, "server.mjs"), {
    HARNESS_CFG: JSON.stringify({ origin: w.origin, service: w.service, tokens: w.tokens, users: ids, port: w.apiPort }),
    EVENT_MENU_RANKING_MODE: "shadow", PAYMENT_PROVIDER: "", STRIPE_SECRET_KEY: "", SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "",
    DATABASE_URL: "", REDIS_URL: "", OPENAI_API_KEY: "", NODE_ENV: "test",
  }, w.log);
  await w.api.wait((e) => e.event === "listening", 60000, "API listening");
  w.apiBase = `http://127.0.0.1:${w.apiPort}/api`;
}
async function stopApi(w) { if (w.api && w.api.proc.exitCode === null) await w.api.kill(); }

async function setup(scn) {
  const w = { scn, log: makeLog(scn), db: "tcr_" + scn.toLowerCase() + "_" + randomUUID().slice(0, 8), secret: newSecret(), state: {} };
  w.login = w.db + "_login";
  redactions.push(w.secret);
  w.log("harness", "cluster", verifyCluster());
  psql("postgres", `create database ${w.db} template ${TEMPLATE}`);
  psql(w.db, `CREATE ROLE ${w.login} LOGIN NOINHERIT; GRANT service_role, anon TO ${w.login};`);
  w.service = jwt(w.secret, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 7200 });
  w.tokens = {};
  for (const p of PEOPLE) w.tokens[p] = jwt(w.secret, { sub: ids[p], role: "authenticated", exp: Math.floor(Date.now() / 1000) + 7200, ...(p === "O" ? { session_id: ids.DEV } : {}) });
  redactions.push(w.service, ...Object.values(w.tokens));
  w.identityBefore = JSON.parse(psql(w.db, identitySql));
  await startGateway(w);
  await startApi(w);
  w.sql = (s) => psql(w.db, s);
  w.json = (s) => JSON.parse(psql(w.db, s) || "null");
  return w;
}
async function teardown(w) {
  for (const k of w.workers ?? []) if (k.proc.exitCode === null) await k.kill();
  for (const h of w.holders ?? []) await h.abort().catch(() => {});
  await stopApi(w);
  await stopGateway(w);
  try { psql("postgres", `drop database if exists ${w.db} with (force); drop role if exists ${w.login};`); } catch (e) { w.log("harness", "teardown", String(e.message)); }
  rmSync(path.join(PRIVATE, w.db + ".postgrest.conf"), { force: true });
}

// ---------------------------------------------------------------- HTTP
async function call(w, role, method, url, body, ms = 30000) {
  const res = await fetch(w.apiBase + url, {
    method, headers: { Authorization: "Bearer " + (w.tokens[role] ?? "invalid"), "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(ms),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  w.log("http", role, { method, url: url.replace(/[0-9a-f-]{36}/g, (m) => NAMES[m] ?? m), status: res.status, body: data });
  return { status: res.status, data, text };
}
const post = (w, role, url, body) => call(w, role, "POST", url, body);
const get = (w, role, url) => call(w, role, "GET", url);
function must(r, what, status = 200) {
  if (r.status !== status) { const e = new Error(`${what}: expected ${status}, got ${r.status} ${JSON.stringify(r.data)}`); e.boundary = what; e.response = r; throw e; }
  return r.data;
}

// ---------------------------------------------------------------- world (setup facts + real owners)
function worldFacts(w, opts = {}) {
  const q = (s) => `'${s}'`;
  const people = PEOPLE.map((p) => `(${q(ids[p])},${q(p)})`).join(",");
  return `BEGIN;
SELECT floor(extract(epoch FROM now()))::bigint AS t0 \\gset
INSERT INTO auth.users(id,email) SELECT u::uuid, n||'@example.invalid' FROM (VALUES ${people}) z(u,n);
INSERT INTO profiles(id,handle,name,role) SELECT u::uuid,'tcr_'||lower(n),'Synthetic '||n,CASE WHEN n='D' THEN 'admin' ELSE 'user' END
 FROM (VALUES ${people}) z(u,n) ON CONFLICT(id) DO UPDATE SET role=excluded.role;
INSERT INTO feature_flags(flag,enabled) SELECT f,true FROM unnest(ARRAY['roam_activity_enabled','roam_assisted_offers_enabled','roam_public_live_plans_enabled','shared_moments_enabled','external_places_enabled','live_places_enabled','place_days_enabled']) f
 ON CONFLICT(flag) DO UPDATE SET enabled=true;
INSERT INTO places(id,name,normalized_name,city,status) VALUES (${q(ids.PO)},'Station plaza','station plaza','Fixture City','active'),
 (${q(ids.P1)},'Museum','museum','Fixture City','active'),(${q(ids.P2)},'Garden','garden','Fixture City','active');
INSERT INTO trips(id,owner_id,title,destination_city) VALUES (${q(ids.TRIP)},${q(ids.O)},'Synthetic trip','Fixture City'),(${q(ids.TRIP2)},${q(ids.T2)},'Control trip','Fixture City');
INSERT INTO trip_members(trip_id,user_id,status,role) VALUES (${q(ids.TRIP)},${q(ids.O)},'accepted','owner'),(${q(ids.TRIP)},${q(ids.A)},'accepted','member'),
 (${q(ids.TRIP)},${q(ids.R)},'accepted','member'),(${q(ids.TRIP2)},${q(ids.T2)},'accepted','owner') ON CONFLICT DO NOTHING;
INSERT INTO trails(id,slug,title,created_by,review_state,lifecycle_status,destination) VALUES (${q(ids.TRAIL)},'synthetic-trail','Synthetic trail',${q(ids.U)},'approved','active','Fixture City');
INSERT INTO route_plans(id,owner_user_id,trip_id,status,is_approximated) VALUES (${q(ids.PLAN)},${q(ids.O)},${q(ids.TRIP)},'draft',false);
INSERT INTO route_stops(id,route_plan_id,title,order_index,source_type,source_id,planned_arrival_time) VALUES
 (${q(ids.S0)},${q(ids.PLAN)},'Start',0,'place',${q(ids.PO)},NULL),(${q(ids.S1)},${q(ids.PLAN)},'Museum',1,'place',${q(ids.P1)},to_timestamp(:t0+3600)),
 (${q(ids.S2)},${q(ids.PLAN)},'Garden',2,'place',${q(ids.P2)},to_timestamp(:t0+3*3600)),(${q(ids.S3)},${q(ids.PLAN)},'Return',3,'place',${q(ids.PO)},NULL);
INSERT INTO posts(id,author_id,canonical_place_id) VALUES (${q(ids.POST)},${q(ids.H)},${q(ids.P1)}),(${q(ids.POST2)},${q(ids.H)},${q(ids.P1)});
INSERT INTO roam_trip_coordinators VALUES (${q(ids.TRIP)},${q(ids.M)},now()+make_interval(secs=>${opts.grantSeconds ?? 3 * 3600}));
COMMIT;
-- Real owners from here on.
SELECT publish_discovery_menu_visit(${q(ids.D)},'place',pl.id,gen_random_uuid(),jsonb_build_object(
  'place',pl.id,'place_revision',pl.updated_at,'object_revision',pl.updated_at,'observed_s',floor(extract(epoch FROM pl.updated_at))::bigint,
  'until_s',:t0+5*3600,'revision',1,'receipt','visit-'||pl.name,'duration_s',CASE WHEN pl.id=${q(ids.P1)} THEN 3600 ELSE 1800 END,
  'available_from_s',:t0,'available_until_s',:t0+6*3600,'cost_minor',CASE WHEN pl.id=${q(ids.P1)} THEN 100 ELSE 0 END,'capacity',4,
  'requirements','[]'::jsonb,'currency','USD','party',3,'availability','PASS','safety','PASS')) IS NOT NULL AS visits FROM places pl WHERE pl.id IN (${q(ids.P1)},${q(ids.P2)});
SELECT publish_trail_layout(${q(ids.U)},${q(ids.TRAIL)},jsonb_build_object('id',${q(ids.LAYOUT)},'trail_version',(SELECT updated_at FROM trails WHERE id=${q(ids.TRAIL)}),'places',jsonb_build_array(${q(ids.P1)},${q(ids.P2)}),'replaces',NULL)) IS NOT NULL AS layout;
SELECT publish_event_menu('session',${q(ids.O)},${q(ids.DEV)},${q(ids.CTX)},jsonb_build_object('surface','trip_planning','trip',${q(ids.TRIP)},'city','Fixture City','origin',${q(ids.PO)},
  'starts_s',:t0+600,'ends_s',:t0+6*3600,'until_s',:t0+${opts.sessionUntilS ?? 5 * 3600},'budget_minor',100000,'currency','USD','party',3,'menu_size',4,'interests','{}'::jsonb,
  'requirements','[]'::jsonb,'hidden_ids','[]'::jsonb,'session',${q(ids.SESS)},'replaces',NULL)) IS NOT NULL AS menu;
SELECT (b->'stops'->0->>'start')::bigint AS s1 FROM (SELECT trail_itinerary_binding(${q(ids.TRIP)},${q(ids.CTX)},${q(ids.PLAN)},${q(ids.LAYOUT)},
  (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[${q(ids.O)},${q(ids.A)},${q(ids.R)}]::uuid[]) x),ARRAY[${q(ids.O)}]::uuid[],floor(extract(epoch FROM statement_timestamp()))::bigint) b) z \\gset
INSERT INTO trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private,status)
 VALUES (${q(ids.ITEM)},${q(ids.TRIP)},${q(ids.O)},'Museum visit',${q(ids.P1)},to_timestamp(:s1),to_timestamp(:s1+3600),false,'confirmed'),
        (${q(ids.ITEM2)},${q(ids.TRIP2)},${q(ids.T2)},'Museum, next day',${q(ids.P1)},to_timestamp(:s1+86400),to_timestamp(:s1+86400+3600),false,'confirmed');
SELECT open_trail_itinerary(${q(ids.O)},${q(ids.DEV)},${q(ids.TRIP)},jsonb_build_object('id',${q(ids.REQ)},'context',${q(ids.CTX)},'layout',${q(ids.LAYOUT)},'plan',${q(ids.PLAN)},
  'attendees',jsonb_build_array(${q(ids.O)},${q(ids.A)},${q(ids.R)}),'payers',jsonb_build_array(${q(ids.O)}),'replaces',NULL))::text AS opened \\gset
SELECT floor(extract(epoch FROM statement_timestamp()))::bigint AS t \\gset
SELECT (binding->>'ready')::bigint AS ready,(binding->>'deadline')::bigint AS deadline,(binding->'stops'->1->>'start')::bigint AS s2,
 binding->>'origin_stop' AS os, binding->>'return_stop' AS rs, binding->'stops'->0->>'stop' AS st1, binding->'stops'->1->>'stop' AS st2
 FROM trail_itinerary_requests WHERE id=${q(ids.REQ)} \\gset
-- Measured-fare producer boundary (provider fixture, labeled): three measured transit legs.
SELECT publish_trail_fares(${q(ids.PLAN)},jsonb_build_object('id',${q(ids.QUOTE)},'request',${q(ids.REQ)},'replaces',NULL,'legs',jsonb_build_array(
 jsonb_build_object('from_stop',:'os','to_stop',:'st1','party',3,'currency','USD','fare',0,'mode','transit','provider','fixture-transit','receipt','leg-0','walking',0,'seconds',600,'access','{}'::jsonb,'observed',:t,'until',:t+4*3600,'depart_from',:ready,'depart_until',:s1-600),
 jsonb_build_object('from_stop',:'st1','to_stop',:'st2','party',3,'currency','USD','fare',0,'mode','transit','provider','fixture-transit','receipt','leg-1','walking',0,'seconds',600,'access','{}'::jsonb,'observed',:t,'until',:t+4*3600,'depart_from',:s1+3600,'depart_until',:s2-600),
 jsonb_build_object('from_stop',:'st2','to_stop',:'rs','party',3,'currency','USD','fare',0,'mode','transit','provider','fixture-transit','receipt','leg-2','walking',0,'seconds',600,'access','{}'::jsonb,'observed',:t,'until',:t+4*3600,'depart_from',:s2+1800,'depart_until',:deadline-600))))::text AS quote \\gset
SELECT trail_review_action(${q(ids.O)},${q(ids.DEV)},${q(ids.TRIP)},${q(ids.REQ)},'allocate',jsonb_build_object('id',${q(ids.VER)},'quote',${q(ids.QUOTE)},'replaces',NULL,
  'allocations',jsonb_build_array(jsonb_build_object(${q(ids.O)},100),'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb)))::text AS allocated \\gset
SELECT jsonb_build_object('t0',:t0,'s1',:s1,'s2',:s2,'stop',:'st1','opened',:'opened'::jsonb,'quote',:'quote'::jsonb,'allocated',:'allocated'::jsonb,
  'ready',:ready,'deadline',:deadline,'budget',(SELECT (binding->>'budget_minor')::bigint FROM trail_itinerary_requests WHERE id=${q(ids.REQ)}));
`;
}
const rev = (w, who) => Number(w.sql(`select revision from trail_itinerary_contributions where version='${ids.VER}' and person='${ids[who]}'`));
const gen = (w) => Number(w.sql(`select generation from trail_itinerary_versions where id='${ids.VER}'`));
const factsOf = (w) => ({ ready_at: w.world.ready, deadline: w.world.deadline, budget_minor: w.world.budget, reserve_minor: 0, commitments: [], calendar_complete: true,
  recurrence_complete: true, origin_confirmed: true, endpoint_prep: 0, endpoint_access: {}, modes: ["transit"], requirements: [], goals: { museum: { target: 1, weight: 1 } }, walk_limit: 1000,
  use_group_route: true, stop_coverage: [{ museum: 1 }, {}] });
const respond = (w, who, body) => post(w, who, `/trips/${ids.TRIP}/plan/whole-trails/${ids.REQ}/responses`, body);
async function share(w, who, facts = factsOf(w)) { return respond(w, who, { action: "share", version: ids.VER, expected: rev(w, who), facts }); }
async function approveTrips(w) {
  const g = gen(w);
  must(await respond(w, "O", { action: "approve_attendance", version: ids.VER, expected: rev(w, "O"), quote: ids.QUOTE, generation: g }), "Trips approve_attendance O");
  must(await respond(w, "O", { action: "approve_payment", version: ids.VER, expected: rev(w, "O"), quote: ids.QUOTE, generation: g, amount: 100, currency: "USD" }), "Trips approve_payment O");
  for (const p of ["A", "R"]) must(await respond(w, p, { action: "approve_attendance", version: ids.VER, expected: rev(w, p), quote: ids.QUOTE, generation: g }), "Trips approve_attendance " + p);
}
const reviewed = (w) => w.json(`select jsonb_build_object('reviewed',trail_reviewed_job('${ids.O}','${ids.TRIP}','${ids.REQ}','${ids.VER}') is not null,
  'generation',(select generation from trail_itinerary_versions where id='${ids.VER}'))`);

const iso = (s) => new Date(s * 1000).toISOString();
async function publish(w, id, post2, startS, { decisionUntil } = {}) {
  return post(w, "H", "/roam/publications", { allowLate: true, waitlistEnabled: false, capacity: 4, holdSeconds: 120, reconfirmSeconds: 120,
    meeting: "Museum entrance", startsAt: iso(startS), endsAt: iso(startS + 3600), requestUntil: iso(startS + 900),
    decisionUntil: decisionUntil ?? iso(startS + 1800), meetUntil: iso(startS + 2400), cohosts: [], id, publicMedia: true, postId: post2,
    placeId: ids.P1, activity: "walk", zone: "UTC" });
}
const hostCmd = (w, outing, body, ms) => call(w, "H", "POST", `/roam/outings/${outing}/actions`, { checkpoint: 1, key: randomUUID(), ...body }, ms);

async function buildWorld(w, opts = {}) {
  const out = psql(w.db, worldFacts(w, opts));
  w.world = JSON.parse(out.split("\n").pop());
  w.log("harness", "world", w.world);
  for (const p of ["O", "A", "R"]) must(await share(w, p), "Trips share " + p);
  await approveTrips(w);
  const rv = reviewed(w);
  if (!rv.reviewed) { const e = new Error("real Trips review did not become reviewed"); e.boundary = "trail_reviewed_job"; throw e; }
  // Control: T2's unrelated request on another date, approved by the same host.
  must(await publish(w, ids.CTL, ids.POST2, w.world.s1 + 86400), "control publication");
  must(await post(w, "T2", "/roam/trip-links/" + ids.CLINK, { action: "propose", stop: ids.ITEM2, version: 0, outing: ids.CTL, checkpoint: 1, people: [ids.T2] }), "control propose");
  must(await post(w, "T2", "/roam/trip-links/" + ids.CLINK, { action: "consent", checkpoint: 1 }), "control consent");
  must(await post(w, "T2", "/roam/trip-links/" + ids.CLINK, { action: "submit" }), "control submit");
  const ctl = must(await hostCmd(w, ids.CTL, { action: "approve", requestId: ids.CLINK, bookerId: ids.T2, party: 1 }), "control approve");
  if (ctl.outcome !== "approved") { const e = new Error("control approval " + JSON.stringify(ctl)); e.boundary = "control"; throw e; }
  // The trip's Roam request: host publication on the reviewed stop window, booker proposal, consents.
  must(await publish(w, ids.OUT, ids.POST, w.world.s1, opts), "publication");
  must(await post(w, "O", "/roam/trip-links/" + ids.LINK, { action: "propose", stop: ids.ITEM, version: 0, outing: ids.OUT, checkpoint: 1, people: [ids.O, ids.A, ids.R] }), "propose");
  for (const p of ["O", "A", "R"]) must(await post(w, p, "/roam/trip-links/" + ids.LINK, { action: "consent", checkpoint: 1 }), "consent " + p);
  // EXTERNAL PRIOR CONFIRMATION (Buddy/Payments boundary, not under test): seeded with RAB guards bypassed in this transaction only.
  w.sql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
    VALUES ('${ids.BK}','${ids.B}','${ids.O}',to_timestamp(${w.world.s1})::date,1,'Fixture City','walk','${ids.TRIP}',to_timestamp(${w.world.s1}),1,1,3,'scheduled','captured',100,false,'Museum entrance');
    INSERT INTO rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state,receipt)
    VALUES ('${ids.ROP}','${ids.M}','${ids.O}','${ids.BK}','confirm',repeat('a',64),1,1,'${ids.B}',100,'prior-reservation','prior-approval',now()+interval '1 day','confirmed',
      jsonb_build_object('id','prior-buddy-confirmation','operation','${ids.ROP}'));
    INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES ('coordinator','${ids.O}','${ids.M}','Fixture City',ARRAY['walk'],'synthetic-coordinator-grant');
    COMMIT;`);
  w.sibling = w.json(`select jsonb_build_object('state',state,'receipt',encode(sha256(convert_to(receipt::text,'UTF8')),'hex'),'booking',(select status||'/'||payment_status from rent_buddy_bookings where id='${ids.BK}')) from rab_owner_operations where id='${ids.ROP}'`);
  w.control = w.json(`select jsonb_build_object('state',state,'party',party) from roam_parties where outing_id='${ids.CTL}' and booker_id='${ids.T2}'`);
}
async function register(w, step = "registered") {
  const { scope } = must(await post(w, "O", "/roam/coordination/" + ids.LINK, { action: "proposal" }), "coordination proposal");
  const r = await post(w, "O", `/trips/roam/${ids.LINK}/dispatch`, { scope, checkpoint: 1, mixed: { id: ids.PAIR, trip: ids.TRIP, request: ids.REQ,
    version: ids.VER, generation: gen(w), stop: w.world.stop, rab: ids.ROP, rabReview: "a".repeat(64), previous: null } });
  if (r.status !== 200 || !r.data.registered) { const e = new Error("dispatch registration " + r.status + " " + JSON.stringify(r.data)); e.boundary = "trail_enqueue_mixed"; e.response = r; throw e; }
  w.roamOp = r.data.operation;
  w.roamReview = w.sql(`select review from roam_core_jobs where operation='${w.roamOp}'`);
  await observe(w, step, { http: r.status });
}

// ---------------------------------------------------------------- workers and barriers
function worker(w, name, opts = {}) {
  w.workers ??= [];
  const k = child(name, path.join(HERE, "worker.mjs"), {
    WORKER_CFG: JSON.stringify({ origin: w.origin, service: w.service, apiBase: w.apiBase, token: w.tokens.M, principal: ids.M, ...opts }),
    EVENT_MENU_RANKING_MODE: "shadow", PAYMENT_PROVIDER: "", STRIPE_SECRET_KEY: "", SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", DATABASE_URL: "", NODE_ENV: "test",
  }, w.log);
  w.workers.push(k);
  return k;
}
async function result(k, ms = 60000) { const r = await k.wait((e) => e.event === "result", ms, "result"); await k.exited; return r.mixed; }
async function runWorker(w, name, opts) { return result(worker(w, name, opts)); }
// Clock advance for a held lease (labeled): the lease is 30 s; make it due now.
function advance(w) { w.sql(`update trail_mixed_recoveries set due=clock_timestamp() where id='${ids.PAIR}'`); w.log("harness", "clock", "lease made due"); }
async function holder(w, lockSql) {
  const p = spawn(PGBIN + "/psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"], { env: pgEnv(w.db), stdio: ["pipe", "pipe", "pipe"] });
  const exit = once(p, "exit");
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => w.log("holder", "err", String(d)));
  p.stdin.write(`begin; ${lockSql}; select 'pid:'||pg_backend_pid();\n`);
  const pid = await until(() => (out.match(/pid:(\d+)/) ?? [])[1], 6000, "holder lock");
  const h = {
    pid,
    async blocked(ms = 15000) {
      return until(() => w.sql(`select exists(select from pg_stat_activity a where ${pid}=any(pg_blocking_pids(a.pid)))`) === "t", ms, "a statement blocked on the holder");
    },
    blockedPids() { return w.sql(`select string_agg(pid::text,',') from pg_stat_activity a where ${pid}=any(pg_blocking_pids(a.pid))`); },
    async release(extra = "") { if (!p.stdin.writableEnded) p.stdin.end(`${extra}commit;\n`); const [code] = await exit; if (code !== 0) throw new Error("holder exit " + code); },
    async abort() { if (!p.stdin.writableEnded) p.stdin.end("rollback;\n"); await exit; },
  };
  (w.holders ??= []).push(h);
  return h;
}
const personLock = (who) => `select pg_advisory_xact_lock(hashtextextended('${ids[who]}',4059))`;

// ---------------------------------------------------------------- observation
async function observe(w, step, extra = {}) {
  const s = w.json(`select jsonb_build_object(
    'party',(select jsonb_build_object('state',state,'party',party,'request',request_id) from roam_parties where outing_id='${ids.OUT}' and booker_id='${ids.O}'),
    'partiesForBooker',(select count(*) from roam_parties where outing_id='${ids.OUT}' and booker_id='${ids.O}'),
    'seatsUsed',(select roam_seats_used('${ids.OUT}',clock_timestamp())),
    'capacity',(select capacity from roam_occurrences where id='${ids.OUT}'),
    'requestReceipts',(select count(*) from roam_admission_receipts where action_key='${ids.LINK}'),
    'approvalReceipts',(select count(*) from roam_admission_receipts where outing_id='${ids.OUT}' and command->>'action'='approve' and outcome->>'outcome'='approved'),
    'approveAttempts',(select count(*) from roam_admission_receipts where outing_id='${ids.OUT}' and command->>'action'='approve'),
    'requestReceipt',(select outcome from roam_admission_receipts where action_key='${ids.LINK}' limit 1),
    'coord',(select jsonb_agg(jsonb_build_object('operation',operation,'state',state,'receipt',receipt) order by operation) from roam_coord_operations where link='${ids.LINK}'),
    'job',(select jsonb_build_object('operation',operation,'state',state,'receipt',receipt,'lease',lease is not null) from roam_core_jobs where link='${ids.LINK}'),
    'mixed',(select jsonb_build_object('status',status,'due',due<=clock_timestamp(),'digest',roam_dispatch_digest is not null) from trail_mixed_recoveries where id='${ids.PAIR}'),
    'link',(select jsonb_build_object('people',people,'consented',consented,'receipt',receipt is not null,'checkpoint',checkpoint) from roam_trip_links where id='${ids.LINK}'),
    'members',(select jsonb_agg(user_id order by user_id) from trip_members where trip_id='${ids.TRIP}' and status='accepted'),
    'reviewed',trail_reviewed_job('${ids.O}','${ids.TRIP}','${ids.REQ}','${ids.VER}') is not null,
    'generation',(select generation from trail_itinerary_versions where id='${ids.VER}'),
    'control',(select jsonb_build_object('state',state,'party',party,'seats',roam_seats_used('${ids.CTL}',clock_timestamp())) from roam_parties where outing_id='${ids.CTL}' and booker_id='${ids.T2}'),
    'sibling',(select jsonb_build_object('state',state,'receipt',encode(sha256(convert_to(receipt::text,'UTF8')),'hex'),'booking',(select status||'/'||payment_status from rent_buddy_bookings where id='${ids.BK}')) from rab_owner_operations where id='${ids.ROP}'),
    'bookingsForBooker',(select count(*) from rent_buddy_bookings where traveler_id='${ids.O}'),
    'otherParties',(select count(*) from roam_parties where outing_id='${ids.OUT}' and booker_id<>'${ids.O}'))`);
  const coordMain = (s.coord ?? []).find((c) => c.operation === w.roamOp) ?? null;
  if (coordMain?.receipt && !w.state.original) w.state.original = coordMain.receipt;
  const rcpt = (r) => (r == null ? "absent" : JSON.stringify(r) === JSON.stringify(w.state.original) ? "original" : "other");
  const compass = {}, tripsView = {}, recoveryView = {}, bodies = {};
  for (const p of ["O", "A", "R", "H", "X", "T2"]) {
    const c = await get(w, p, "/compass/roam-outings");
    compass[p] = (c.data?.outings ?? []).map((o) => NAMES[o.id] ?? o.id);
    const t = await get(w, p, `/trips/${ids.TRIP}/plan/whole-trails/${ids.REQ}`);
    tripsView[p] = t.status;
    const r = await get(w, p, `/trips/${ids.TRIP}/plan/whole-trails/${ids.REQ}/service-recovery`);
    recoveryView[p] = { status: r.status, state: r.data?.status ?? r.data?.state ?? r.data?.error ?? null };
    bodies[p] = c.text + "\n" + t.text + "\n" + r.text;
  }
  const outing = await get(w, "O", "/roam/outings/" + ids.OUT);
  const removed = PEOPLE.filter((p) => ["A", "R"].includes(p) && !(s.members ?? []).includes(ids[p]));
  const secretsSeen = {};
  for (const p of ["H", "X", "T2", ...removed]) {
    const hits = ["LINK", "REQ", "PAIR", "BK", "VER", "ROP", "ITEM"].filter((k) => bodies[p].includes(ids[k]));
    if (hits.length) secretsSeen[p] = hits;
  }
  const obs = {
    scenario: w.scn, step, at: now(), ...extra,
    core: { job: s.job?.state ?? "absent", jobReceipt: rcpt(s.job?.receipt), coord: coordMain?.state ?? "absent", coordReceipt: rcpt(coordMain?.receipt),
      coordOps: (s.coord ?? []).length, submittedOps: (s.coord ?? []).filter((c) => c.state === "submitted").length, mixed: s.mixed?.status ?? "absent", mixedDue: s.mixed?.due ?? null },
    native: { requestReceipts: s.requestReceipts, approvalReceipts: s.approvalReceipts, approveAttempts: s.approveAttempts, party: s.party ? { state: s.party.state, party: s.party.party } : null,
      partiesForBooker: s.partiesForBooker, otherParties: s.otherParties, seatsUsed: s.seatsUsed, capacity: s.capacity, remaining: outing.data?.remaining ?? null,
      linkReceiptMatches: s.requestReceipt && w.state.original ? JSON.stringify(s.requestReceipt) === JSON.stringify(w.state.original) || s.requestReceipt?.actionKey === w.state.original?.actionKey : null,
      consented: (s.link?.consented ?? []).map((x) => NAMES[x] ?? x), people: (s.link?.people ?? []).map((x) => NAMES[x] ?? x) },
    trips: { reviewed: s.reviewed, generation: s.generation, members: (s.members ?? []).map((x) => NAMES[x] ?? x) },
    compass, tripsView, recoveryView, removed, secretsSeen,
    control: s.control, controlBaseline: w.control, sibling: s.sibling, siblingBaseline: w.sibling, bookingsForBooker: s.bookingsForBooker,
  };
  record("observations.jsonl", obs);
  w.log("harness", "observe " + step, obs);
  return obs;
}

// ---------------------------------------------------------------- shared step helpers
async function hostApprove(w, step, more = {}) {
  const r = await hostCmd(w, ids.OUT, { action: "approve", requestId: ids.LINK, bookerId: ids.O, party: 3, ...more });
  return observe(w, step, { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null });
}
async function bookerWithdraw(w, step, key, prev) {
  const r = await post(w, "O", `/roam/outings/${ids.OUT}/actions`, { action: "withdraw", checkpoint: 1, key, requestId: ids.LINK });
  return { r, obs: await observe(w, step, { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null,
    ...(prev ? { sameResponse: JSON.stringify(prev.data) === JSON.stringify(r.data) } : {}) }) };
}
async function withdrawTwice(w, a = "withdraw-1", b = "withdraw-2", c = "withdraw-3") {
  const key = randomUUID();
  const first = await bookerWithdraw(w, a, key);
  await bookerWithdraw(w, b, key, first.r);
  if (c) await bookerWithdraw(w, c, randomUUID());
}
async function workerStep(w, step, name, opts) { const v = await runWorker(w, name, opts); return observe(w, step, { worker: v }); }

// ---------------------------------------------------------------- scenarios
const S = {};
S.H1 = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await hostApprove(w, "host-approve");
  advance(w); await workerStep(w, "worker-2", "w2");
  advance(w); await workerStep(w, "worker-3", "w3");
  await withdrawTwice(w);
};
S.K1a = async (w) => {
  await register(w);
  const k = worker(w, "w1", { pauseBefore: ["reserve"] });
  await k.wait((e) => e.event === "paused" && e.phase === "reserve", 60000, "pause before reserve");
  await observe(w, "paused-before-reserve");
  await k.kill(); await observe(w, "killed");
  // Genuine lease expiry: no clock advance in this scenario.
  await until(() => w.sql(`select due<=clock_timestamp() from trail_mixed_recoveries where id='${ids.PAIR}'`) === "t", 40000, "lease expiry", 250);
  await workerStep(w, "worker-2", "w2");
  await hostApprove(w, "host-approve");
  advance(w); await workerStep(w, "worker-3", "w3");
};
S.K1b = async (w) => {
  await register(w);
  const k = worker(w, "w1", { pauseBefore: ["execute"] });
  await k.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "pause before execute");
  await observe(w, "paused-before-execute");
  await k.kill(); await observe(w, "killed");
  advance(w); await workerStep(w, "worker-2", "w2");
  await hostApprove(w, "host-approve");
  advance(w); await workerStep(w, "worker-3", "w3");
};
S.K2 = async (w) => {
  await register(w);
  const k = worker(w, "w1", { holdAfter: ["execute"] });
  await k.wait((e) => e.event === "held" && e.phase === "execute", 60000, "execute committed");
  await k.kill();
  await observe(w, "committed-then-killed");
  // Restart everything while work is pending: API, PostgREST and PostgreSQL.
  await stopApi(w); await stopGateway(w);
  const r = spawnSyncCtl(["restart", "-D", PG.data, "-m", "fast", "-w", "-l", path.join(LAB, "pg/pg.log")]);
  w.log("harness", "pg_ctl restart", r);
  verifyCluster();
  await startGateway(w); await startApi(w);
  await observe(w, "restarted");
  advance(w); await workerStep(w, "worker-2", "w2");
  await hostApprove(w, "host-approve");
  advance(w); await workerStep(w, "worker-3", "w3");
};
S.K3a = async (w) => {
  await register(w);
  const k1 = worker(w, "w1", { holdAfter: ["execute"] });
  await k1.wait((e) => e.event === "held" && e.phase === "execute", 60000, "execute reply held");
  await observe(w, "ack-held");
  advance(w); await workerStep(w, "worker-2", "w2");
  k1.go(); const v1 = await result(k1);
  await observe(w, "ack-released", { worker: v1 });
  await hostApprove(w, "host-approve");
  advance(w);
  const a = worker(w, "w3a"), b = worker(w, "w3b");
  const both = await Promise.all([result(a), result(b)]);
  await observe(w, "duplicate-workers", { workers: both.sort() });
};
S.K3b = async (w) => {
  await register(w);
  const k1 = worker(w, "w1", { pauseBefore: ["execute"] });
  await k1.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "w1 pause");
  await observe(w, "w1-paused");
  advance(w);
  const k2 = worker(w, "w2", { pauseBefore: ["execute"] });
  await k2.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "w2 pause");
  await observe(w, "w2-paused");
  k1.go(); await observe(w, "w1-resumed", { worker: await result(k1) });
  k2.go(); await observe(w, "w2-resumed", { worker: await result(k2) });
};
// In-flight race: execute waits inside the native owner on a traveler's lock.
async function inflight(w, step, raceFn) {
  const h = await holder(w, personLock("A"));
  const k = worker(w, "w1");
  await h.blocked(60000);
  const raced = await raceFn();
  await h.release();
  const v = await result(k);
  return observe(w, step, { worker: v, http: raced?.status ?? null, raceError: raced?.data?.error ?? null });
}
// Host approval waits on the booker's admission lock while the race commits.
async function approvalRace(w, step, raceFn, more = {}) {
  const h = await holder(w, personLock("O"));
  const approving = hostCmd(w, ids.OUT, { action: "approve", requestId: ids.LINK, bookerId: ids.O, party: 3, ...more }).catch((e) => ({ status: null, data: { error: "client:" + e.name } }));
  await h.blocked(15000);
  const raced = await raceFn();
  await h.release();
  const r = await approving;
  return observe(w, step, { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null, raceHttp: raced?.status ?? null, raceError: raced?.data?.error ?? null });
}
const withdrawA = (w) => respond(w, "A", { action: "withdraw_attendance", version: ids.VER, expected: rev(w, "A"), quote: ids.QUOTE, generation: gen(w) });
const removeR = (w) => call(w, "O", "DELETE", `/trips/${ids.TRIP}/members/${ids.R}`);
const reshareA = (w) => share(w, "A", { ...factsOf(w), walk_limit: 900 });
S.R1a = async (w) => {
  await register(w);
  await inflight(w, "raced", () => withdrawA(w));
  advance(w); await workerStep(w, "worker-2", "w2");
};
S.R1b = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await approvalRace(w, "raced", () => withdrawA(w));
  const rc = await post(w, "M", "/roam/coordination/" + ids.LINK, { action: "reconcile", operation: w.roamOp, review: w.roamReview });
  await observe(w, "stale-reconcile", { http: rc.status, state: rc.data?.state ?? null, receipt: rc.data?.receipt == null ? "absent" : JSON.stringify(rc.data.receipt) === JSON.stringify(w.state.original) ? "original" : "other" });
  await hostApprove(w, "host-retry");
  advance(w); await workerStep(w, "worker-2", "w2");
  await withdrawTwice(w, "withdraw-1", "withdraw-2", null);
};
S.R1c = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await hostApprove(w, "host-approve");
  const r = await withdrawA(w);
  await observe(w, "withdrawn-after", { http: r.status });
  advance(w); await workerStep(w, "worker-2", "w2");
  await withdrawTwice(w, "withdraw-1", "withdraw-2", null);
};
S.R2a = async (w) => {
  await register(w);
  const k = worker(w, "w1", { pauseBefore: ["execute"] });
  await k.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "pause before execute");
  await observe(w, "paused-before-execute");
  const r = await removeR(w);
  await observe(w, "member-removed", { http: r.status });
  k.go(); await observe(w, "resumed", { worker: await result(k) });
  advance(w); await workerStep(w, "worker-2", "w2");
};
S.R2b = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await approvalRace(w, "raced", () => removeR(w));
  await withdrawTwice(w, "withdraw-1", "withdraw-2", null);
};
S.R2c = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await hostApprove(w, "host-approve");
  const r = await removeR(w);
  await observe(w, "member-removed", { http: r.status });
  advance(w); await workerStep(w, "worker-2", "w2");
  await withdrawTwice(w, "withdraw-1", "withdraw-2", null);
};
const replaceParty = (w) => post(w, "O", "/roam/trip-links/" + uid("fact/REPLACEMENT-DRAFT"), { action: "replace_party", previous: ids.LINK, stop: ids.ITEM, version: 0,
  outing: ids.OUT, checkpoint: 1, people: [ids.O, ids.A] });
S.R3a = async (w) => {
  await register(w);
  const k = worker(w, "w1", { pauseBefore: ["execute"] });
  await k.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "pause before execute");
  const r = await replaceParty(w);
  await observe(w, "edit-refused", { http: r.status, error: r.data?.error ?? null });
  k.go(); await observe(w, "resumed", { worker: await result(k) });
};
S.R3b = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  const r = await replaceParty(w);
  await observe(w, "edit-refused", { http: r.status, error: r.data?.error ?? null });
  await hostApprove(w, "host-approve");
};
S.R3c = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  const r = await post(w, "O", `/roam/outings/${ids.OUT}/actions`, { action: "resize", checkpoint: 1, key: randomUUID(), requestId: ids.LINK, party: 2, expectedParty: 3 });
  await observe(w, "resize", { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null });
  await hostApprove(w, "host-approve-2", { party: 2 });
  await hostApprove(w, "host-approve-3");
};
S.R4a = async (w) => {
  await register(w);
  await inflight(w, "raced", () => reshareA(w));
};
S.R4b = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await approvalRace(w, "raced", () => reshareA(w));
  await approveTrips(w);
  await observe(w, "reapproved");
  await hostApprove(w, "host-retry");
  advance(w); await workerStep(w, "worker-2", "w2");
  await withdrawTwice(w, "withdraw-1", "withdraw-2", null);
};
S.R5a = async (w) => {
  // The grant was created with a short expiry at setup (amendment 1.1): its
  // expiry is part of the reviewed scope, so it cannot be shortened later.
  await register(w);
  const k = worker(w, "w1", { pauseBefore: ["execute"] });
  await k.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "pause before execute");
  await observe(w, "paused-before-execute");
  const expiry = Number(w.sql(`select extract(epoch from expires_at) from roam_trip_coordinators where trip='${ids.TRIP}'`));
  const clock = () => Number(w.sql("select extract(epoch from clock_timestamp())"));
  if (clock() > expiry - 3.5) { const e = new Error("setup too slow: grant expiry already near at the pause"); e.boundary = "timing"; throw e; }
  // The production transport aborts an owner call after 10 s: open the wait ~3 s before expiry.
  await until(() => clock() > expiry - 3, 60000, "three seconds before grant expiry", 100);
  const h = await holder(w, personLock("A"));
  k.go();
  await h.blocked(5000);
  const blockedBeforeExpiry = clock() < expiry;
  await until(() => clock() > expiry + 0.2, 60000, "grant expiry", 100);
  await h.release();
  await observe(w, "expired-in-wait", { worker: await result(k), blockedBeforeExpiry });
};
S.R5b = async (w) => {
  // The reviewed planning session ends 40 s after world build (amendment 1.1).
  await register(w);
  await workerStep(w, "worker-1", "w1");
  const cutoff = Number(w.sql(`select least((binding->>'until')::numeric,(binding->>'deadline')::numeric) from trail_itinerary_requests where id='${ids.REQ}'`));
  const clock = () => Number(w.sql("select extract(epoch from clock_timestamp())"));
  const h = await holder(w, personLock("O"));
  const approving = hostCmd(w, ids.OUT, { action: "approve", requestId: ids.LINK, bookerId: ids.O, party: 3 }, 120000).catch((e) => ({ status: null, data: { error: "client:" + e.name } }));
  await h.blocked(15000);
  const before = clock() < cutoff;
  await until(() => clock() > cutoff + 0.2, 120000, "reviewed binding expiry", 100);
  await h.release();
  const r = await approving;
  await observe(w, "expired-in-wait", { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null, blockedBeforeExpiry: before });
};
S.P4 = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  await hostApprove(w, "host-approve");
  advance(w);
  const h = await holder(w, `select 1 from roam_core_jobs where link='${ids.LINK}' for update`);
  const k = worker(w, "w2");
  await h.blocked(60000);
  const victims = h.blockedPids();
  w.sql(`select pg_terminate_backend(p::int) from unnest(string_to_array('${victims}',',')) p`);
  await k.kill();
  await h.release();
  await observe(w, "interrupted", { terminated: victims.split(",").length });
  await workerStep(w, "worker-3", "w3");
};
S.P6 = async (w) => {
  await register(w);
  await workerStep(w, "worker-1", "w1");
  const op = (b) => post(w, "M", "/roam/coordination/" + ids.LINK, b);
  let r = await op({ action: "execute", operation: randomUUID(), review: w.roamReview, claim: randomUUID() });
  await observe(w, "wrong-operation", { http: r.status, error: r.data?.error ?? null });
  r = await op({ action: "execute", operation: w.roamOp, review: "b".repeat(64), claim: randomUUID() });
  await observe(w, "wrong-review", { http: r.status, error: r.data?.error ?? null });
  r = await hostCmd(w, ids.OUT, { action: "approve", requestId: ids.LINK, bookerId: ids.O, party: 2 });
  await observe(w, "wrong-party", { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null });
  r = await hostCmd(w, ids.OUT, { action: "approve", requestId: ids.CLINK, bookerId: ids.O, party: 3 });
  await observe(w, "wrong-request", { http: r.status, outcome: r.data?.outcome ?? null, error: r.data?.error ?? null });
  // Sibling receipts: the control's admission receipt offered to Core, and a
  // foreign Buddy operation offered to the Buddy coordination owner.
  const sib = w.sql(`select outcome::text from roam_admission_receipts where action_key='${ids.CLINK}' limit 1`);
  const fin = w.sql(`select roam_core_finish('${w.roamOp}',null,'submitted','${sib.replace(/'/g, "''")}'::jsonb)`);
  const rab = await post(w, "M", "/rent-a-buddy/coordination/" + ids.BK, { action: "reconcile", operation: uid("fact/FOREIGN-RAB-OP") });
  advance(w);
  const claim = randomUUID();
  const claimed = w.json(`select trail_mixed_claim('${ids.M}','${claim}')`);
  let permit = null;
  if (claimed?.id) permit = w.sql(`select trail_mixed_effect_permit('${ids.M}','${ids.PAIR}','${claim}',trail_reviewed_job('${ids.O}','${ids.TRIP}','${ids.REQ}','${ids.VER}'),'${w.roamOp}','${sib.replace(/'/g, "''")}'::jsonb)`);
  await observe(w, "sibling-receipt", { accepted: fin === "t" || permit === "t" || (rab.status === 200 && rab.data?.state === "confirmed"), coreFinish: fin, permit, rabHttp: rab.status, rabState: rab.data?.state ?? rab.data?.error ?? null });
  await hostApprove(w, "host-approve");
};

// ---------------------------------------------------------------- independent schedules (frozen chain)
async function registerPlain(w, step = "registered") {
  const { scope } = must(await post(w, "O", "/roam/coordination/" + ids.LINK, { action: "proposal" }), "coordination proposal");
  const r = await post(w, "O", `/trips/roam/${ids.LINK}/dispatch`, { scope, checkpoint: 1 });
  if (r.status !== 200 || !r.data.operation) { const e = new Error("plain dispatch " + r.status + " " + JSON.stringify(r.data)); e.boundary = "roam_core_enqueue"; throw e; }
  w.roamOp = r.data.operation;
  w.roamReview = w.sql(`select review from roam_core_jobs where operation='${w.roamOp}'`);
  await observe(w, step, { http: r.status });
}
async function resultFull(k, ms = 60000) { const r = await k.wait((e) => e.event === "result", ms, "result"); await k.exited; return r; }
async function plainStep(w, step, name, opts) { const r = await resultFull(worker(w, name, opts)); return observe(w, step, { worker: r.mixed, coreRuns: r.core }); }
function advanceCore(w) { w.sql(`update roam_core_jobs set due=clock_timestamp() where link='${ids.LINK}'`); w.log("harness", "clock", "core lease made due"); }
async function restartAll(w) {
  await stopApi(w); await stopGateway(w);
  const r = spawnSyncCtl(["restart", "-D", PG.data, "-m", "fast", "-w", "-l", path.join(LAB, "pg/pg.log")]);
  w.log("harness", "pg_ctl restart", r);
  verifyCluster();
  await startGateway(w); await startApi(w);
}
S.PH1 = async (w) => {
  await registerPlain(w);
  await plainStep(w, "worker-1", "w1");
  await hostApprove(w, "host-approve");
  await plainStep(w, "worker-2", "w2");
  await withdrawTwice(w, "withdraw-1", "withdraw-2", null);
};
S.PK2 = async (w) => {
  await registerPlain(w);
  const k = worker(w, "w1", { holdAfter: ["execute"] });
  await k.wait((e) => e.event === "held" && e.phase === "execute", 60000, "execute committed");
  await k.kill();
  await observe(w, "committed-then-killed");
  await restartAll(w);
  await observe(w, "restarted");
  advanceCore(w);
  await plainStep(w, "worker-2", "w2");
  await hostApprove(w, "host-approve");
};
S.PR2a = async (w) => {
  await registerPlain(w);
  const k = worker(w, "w1", { pauseBefore: ["execute"] });
  await k.wait((e) => e.event === "paused" && e.phase === "execute", 60000, "pause before execute");
  await observe(w, "paused-before-execute");
  const r = await removeR(w);
  await observe(w, "member-removed", { http: r.status });
  k.go();
  const res = await resultFull(k);
  await observe(w, "resumed", { worker: res.mixed, coreRuns: res.core });
};
S.T1 = async (w) => {
  await observe(w, "reviewed");
  let r = await withdrawA(w);
  await observe(w, "attendance-withdrawn", { http: r.status });
  r = await respond(w, "A", { action: "approve_attendance", version: ids.VER, expected: rev(w, "A"), quote: ids.QUOTE, generation: gen(w) });
  await observe(w, "reapproved", { http: r.status });
  r = await removeR(w);
  await observe(w, "member-removed", { http: r.status });
};

function spawnSyncCtl(args) {
  const r = require_spawnSync(PGBIN + "/pg_ctl", args, { encoding: "utf8", env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
  return { status: r.status, out: (r.stdout + r.stderr).trim().split("\n").slice(-3).join(" | ") };
}
import { spawnSync as require_spawnSync } from "node:child_process";

// ---------------------------------------------------------------- main
process.on("unhandledRejection", (e) => { console.log(JSON.stringify({ event: "unhandledRejection", message: redact(String(e?.message ?? e)) })); });
const ORDER = ["H1", "K1a", "K1b", "K2", "K3a", "K3b", "R1a", "R1b", "R1c", "R2a", "R2b", "R2c", "R3a", "R3b", "R3c", "R4a", "R4b", "R5a", "R5b", "P4", "P6",
  "PH1", "PK2", "PR2a", "T1"];
const run = ONLY.length ? ORDER.filter((s) => ONLY.includes(s)) : ORDER;
for (const scn of run) {
  const started = Date.now();
  let w, status = "ran", detail = null;
  try {
    w = await setup(scn);
    const opts = {};
    if (scn === "R5a") opts.grantSeconds = 20;
    if (scn === "R5b") opts.sessionUntilS = 40;

    try { await buildWorld(w, opts); }
    catch (e) { status = "blocked"; detail = { boundary: e.boundary ?? "world", message: redact(e.message) }; throw e; }
    await S[scn](w);
  } catch (e) {
    if (status === "ran") { status = e.boundary ? "blocked" : "failed"; detail = { boundary: e.boundary ?? null, message: redact(e.message), stack: redact(String(e.stack).split("\n").slice(0, 4).join(" | ")) }; }
    w?.log("harness", "error", detail);
  } finally {
    if (w) {
      try { w.identityAfter = JSON.parse(psql(w.db, identitySql)); } catch { w.identityAfter = null; }
      const same = w.identityAfter && JSON.stringify(w.identityBefore) === JSON.stringify(w.identityAfter);
      record("identities.jsonl", { scenario: scn, protected: Object.keys(w.identityBefore).length, unchanged: !!same, digest: sha256(JSON.stringify(w.identityBefore)), after: w.identityAfter ? sha256(JSON.stringify(w.identityAfter)) : null });
      await teardown(w).catch(() => {});
    }
    record("scenarios.jsonl", { scenario: scn, status, detail, seconds: Math.round((Date.now() - started) / 100) / 10 });
    console.log(JSON.stringify({ scenario: scn, status, detail, seconds: Math.round((Date.now() - started) / 100) / 10 }));
  }
}
