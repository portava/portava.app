/**
 * What an administrator decides about Rent a Buddy is what holds afterwards: applications, pages, the city rollout, reviews,
 * packages, launch controls, city restrictions, limits, risk and support reports. Over HTTP through the real routes and
 * PostgreSQL, on three separate copies:
 *
 *   without 4482 and 4485   a copy of the database this suite is given, with both taken out where they are installed
 *   original 4485           4482 and the recorded 4485 alone
 *   companion               both migrations and the isolated notice proposal
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after everything
 * it has read. Nothing waits for a clock. PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { invalidateGcCache } from "../../routes/rentABuddyRollout.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = file("../../migrations/4482_city_restriction_identity.sql");
const ROLLBACK = file("../../../../../db/rollback/2026-12-28-4482-city-restriction-identity-rollback.sql");
// Only the isolated companion tests read the proposal. Neither ordered plan needs it.
const noticeUpdate = () => file("../../../../../docs/qualification/buddy-decision-notices/forward.sql");
const noticeReverse = () => file("../../../../../docs/qualification/buddy-decision-notices/reverse.sql");
const DECISION = file("../../migrations/4485_rab_application_decision.sql"), DECISION_UNDO = file("../../../../../db/rollback/2026-12-29-4485-rab-application-decision-rollback.sql");
const inOneStep = () => scalar("SELECT to_regprocedure('public.rab_decide_application(uuid,jsonb,jsonb)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };
const refused = (sql: string, why: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0); assert.match(r.stderr, why); };
const installed = () => scalar("SELECT EXISTS(SELECT FROM pg_constraint WHERE conname='rent_buddy_city_restrictions_key_nnd')") === "t";

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "", admin2 = "", reader = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, refusal: RegExp | null = null, loss: RegExp | null = null;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

/** The statement of 4485 that writes, and the three writes in it. */
const STEP = /"rab_decide_application"\([^]*"p_decision"/, HELD = ["rent_buddy_applications", "rent_buddy_profiles", "rent_buddy_admin_actions"];
const writes = (at: RegExp, table: string) => at.test(`UPDATE public."${table}"`) || at.test(`INSERT INTO public."${table}"`);
const sends = (at: RegExp, statement: string) => at.test(statement) || (STEP.test(statement) && HELD.some((table) => writes(at, table)));

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => sends(meeting!.at, s))) { const { go } = meeting; meeting = null; await go(); }
    if (refusal && statements.some((s) => refusal!.test(s))) throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    busy += 1;
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      if (loss && statements.some((s) => sends(loss!, s))) { loss = null; throw Object.assign(new Error("the connection ended before the answer came"), { code: "08006" }); }
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); busy -= 1; }
  },
};

/** Lets `second` happen when `first` is about to send the statement `at`. Returns what each of them got. */
async function during<T>(at: RegExp, first: () => Promise<Answer>, second: () => Promise<T>): Promise<[Answer, T]> {
  let other: Promise<T> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/** The database refuses each statement `at` while `what` runs. */
async function refusing<T>(at: RegExp, what: () => Promise<T>): Promise<T> {
  const table = HELD.find((one) => writes(at, one)); // in one step a table can only refuse from inside
  refusal = at;
  if (table) exec(`CREATE FUNCTION public.decide_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$;
    CREATE TRIGGER decide_refuse BEFORE INSERT OR UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.decide_refuse()`);
  try { return await what(); } finally { refusal = null; if (table) exec(`DROP TRIGGER decide_refuse ON public.${table}; DROP FUNCTION public.decide_refuse()`); }
}
/** The database carries out the statement `at`, and its answer is lost on the way. */
async function losing<T>(at: RegExp, what: () => Promise<T>): Promise<T> {
  loss = at;
  try { const answer = await what(); assert.equal(loss, null, `never sent: ${at}`); return answer; } finally { loss = null; }
}
/** What a route still does after its answer (notices, trust events) is over. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

const schemas = {
  legacy: "without 4482 and 4485",
  original: "with 4482 and original 4485 alone",
  companion: "with 4482, 4485 and the notice companion",
} as const;
type Schema = keyof typeof schemas;
const receipt4485 = "4485_rab_application_decision.sql";
const digest4485 = "c1e3214061461cce1fe0f4668359964de2ec81ba730176890595fe41df246483";
const expected: Record<Schema, { decisionBody: string | null; changeNote: number }> =
  JSON.parse(file("../../../../../docs/qualification/migration-crosswalk-dec18/server-behavior.json"));
const originalBody = expected.original.decisionBody;
const companionBody = expected.companion.decisionBody;
const bodyDigest = () => scalar("SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rab_decide_application(uuid,jsonb,jsonb)')");

async function open(copy: string, schema: Schema): Promise<void> {
  const withMigration = schema !== "legacy";
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION : ROLLBACK);
  if (withMigration !== inOneStep()) run(withMigration ? DECISION : DECISION_UNDO);
  assert.equal(createHash("sha256").update(DECISION).digest("hex"), digest4485);
  assert.equal(bodyDigest(), withMigration ? originalBody : null);
  if (withMigration) {
    // The disposable seed may be built without a ledger. Never overwrite a conflicting receipt.
    exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by,notes)
      VALUES('${receipt4485}','${digest4485}','ci','synthetic Buddy test fixture') ON CONFLICT DO NOTHING`);
    assert.equal(scalar(`SELECT checksum FROM schema_migration_ledger WHERE filename='${receipt4485}'`), digest4485);
  }
  if (schema === "companion") {
    run(noticeUpdate());
  }
  assert.equal(bodyDigest(), expected[schema].decisionBody,
    `${schemas[schema]}: restore the expected ${receipt4485} state. Keep buddy-decision-notices/forward.sql confined to the companion copy.`);
  setFlag("rent_buddy_enabled", true); setFlag("trust_engine_enabled", true); setFlag("COMPASS_ENABLED", true);
  exec(`DELETE FROM rent_buddy_launch_controls; INSERT INTO rent_buddy_launch_controls(enabled,require_id_verification,require_phone_verification) VALUES(true,false,false)`);
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://buddy-decisions.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["rentABuddy", "rentABuddySpec", "rentABuddyMarketplace", "rentABuddyRollout", "pulse", "compass", "passport"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
  app.use((await import("../../routes/wellKnownShare.js")).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  [admin, admin2, reader] = [person("decideadmin"), person("decideadmin"), person("decidereader")];
  exec(`UPDATE profiles SET role='admin' WHERE id IN ('${admin}','${admin2}')`);
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  _setTestFetch(null);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const setFlag = (flag: string, on: boolean) => { exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`); invalidateFlagsCache(); };
const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
/** Identity, phone and payout setup are finished. */
const real = (id: string) => { exec(`INSERT INTO identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at) VALUES('${id}','stripe','vs_${id}','live','verified',true,'PT',now());
  UPDATE profiles SET verification_level='id_verified',phone_verified_at=now() WHERE id='${id}'; INSERT INTO payment_parties(kind,profile_id) VALUES('user','${id}') ON CONFLICT DO NOTHING;
  INSERT INTO rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled,provider_updated_at)
    SELECT id,'fake','acct_${id.slice(0, 8)}','US','USD','verified',true,true,now() FROM payment_parties WHERE profile_id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (...a: Answer[]) => a.map((x) => `${x.status} ${JSON.stringify(x.body)}`).join(" | ");
const wrote = (table: string) => new RegExp(`UPDATE public\\."${table}"`), saved = (table: string) => new RegExp(`(UPDATE|INSERT INTO) public\\."${table}"`);
const conflict = (a: Answer, why: RegExp) => { assert.equal(a.status, 409, got(a)); assert.match(String(a.body.message), why); };
const ok = (...all: Answer[]) => { for (const a of all) assert.ok(a.status === 200 || a.status === 201, got(...all)); };
let towns = 0;
/** A town of its own for each case, open to everybody. */
const town = (status = "public_mvp") => { const city = `Synthville ${++towns}`; exec(`INSERT INTO rent_buddy_city_rollouts(city,country,status) VALUES('${city}','PT','${status}')`); return city; };
const actions = (target: string, action?: string) => Number(scalar(`SELECT count(*) FROM rent_buddy_admin_actions WHERE target_id='${target}'${action ? ` AND action='${action}'` : ""}`));

function buddy(status = "active", adminStatus = "active", city = town(), hold = false) {
  const user = person("decidebuddy"), id = randomUUID();
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,display_name,bio,city,country,status,admin_status,risk_hold,hourly_rate_usd,verified,verification_status,categories,languages,available_now,available_now_until)
    VALUES('${id}','${user}','Synthetic Buddy','A synthetic person who shows the old town on foot.','${city}','PT','${status}','${adminStatus}',${hold},40,true,'verified',ARRAY['city'],ARRAY['en'],true,now()+interval '2 hours')`);
  return { user, id, city, admin: (word: string, who = admin, body: Row = {}) => call(who, "POST", `/rent-a-buddy/admin/buddies/${id}/${word}`, body),
    risk: (state: string, who = admin) => call(who, "POST", `/rent-a-buddy/admin/users/${user}/risk-status`, { status: state }),
    limits: (method: string, body: Row, who = admin) => call(who, method, `/rent-a-buddy/admin/users/${user}/limits`, body),
    limited: () => rows<Row>(`SELECT rent_buddy_disabled AS closed,traveler_booking_disabled AS traveler,nightlife_disabled AS nightlife,public_meetup_required AS public,reason FROM rent_buddy_user_limits WHERE user_id='${user}'`)[0] ?? null,
    stored: () => Object.values(one<Row>(`SELECT status::text,admin_status,risk_hold FROM rent_buddy_profiles WHERE id='${id}'`)),
    categories: () => one<{ c: string[] }>(`SELECT categories AS c FROM rent_buddy_profiles WHERE id='${id}'`).c,
    seen: async () => {
      const [now, page, search] = [await call(reader, "GET", `/rent-a-buddy/available-now?city=${encodeURIComponent(city)}`), await call(reader, "GET", `/rent-a-buddy/buddies/${id}`), await call(reader, "POST", "/rent-a-buddy/search", { city })];
      return [now.body.buddies.some((b: Row) => b.id === id), !!page.body.buddy, (search.body.buddies ?? search.body.results).some((b: Row) => b.id === id)];
    } };
}
type Buddy = ReturnType<typeof buddy>;
const SHOWN = [true, true, true], HIDDEN = [false, false, false];
let days = 5;
const book = (traveler: string, b: Buddy, more: Row = {}) => call(traveler, "POST", "/rent-a-buddy/bookings", {
  buddyId: b.id, bookingDate: new Date(Date.now() + ++days * 864e5).toISOString().slice(0, 10), startTime: "10:00", durationH: 2, city: b.city, category: "city", meetupLocation: "Main Square", ...more });
function booking(b: Buddy, status: string) {
  const id = randomUUID(), traveler = person("decidetraveler");
  exec(`INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,total_usd,status,expires_at,rab_meeting_label)
    VALUES('${id}','${b.id}','${traveler}','${b.city}','city',current_date+7,'10:00',2,80,'${status}',now()+interval '40 hours','Main Square')`);
  return { id, traveler };
}

// ── Applications ─────────────────────────────────────────────────────────────

function application(user = person("decideapplicant"), status = "pending", city = town(), categories = ["city"]) {
  const id = randomUUID();
  exec(`INSERT INTO rent_buddy_applications(id,user_id,city,country,status,categories,languages,policy_accepted) VALUES('${id}','${user}','${city}','PT','${status}',ARRAY[${categories.map((c) => `'${c}'`)}],ARRAY['en'],true);
    INSERT INTO rent_buddy_training_checklist(application_id,user_id,item_key,completed) SELECT '${id}','${user}','item_'||n,true FROM generate_series(1,12) n`);
  return { user, id, city, decide: (body: Row, who = admin) => call(who, "PATCH", `/rent-a-buddy/admin/applications/${id}`, body),
    apply: (more: Row = {}) => call(user, "POST", "/rent-a-buddy/apply", { city, country: "PT", categories, languages: ["en"], ...more }),
    stored: () => one<Row>(`SELECT status::text,categories,admin_status FROM rent_buddy_applications WHERE id='${id}'`),
    page: () => rows<Row>(`SELECT id,status::text,admin_status,categories FROM rent_buddy_profiles WHERE user_id='${user}'`)[0] ?? null,
    shown: async (status = "pending") => { const list = await call(admin, "GET", `/rent-a-buddy/admin/applications?status=${status}`), a = list.body.applications.find((r: Row) => r.id === id) as Row; return { seenStatus: a.status, seenUpdatedAt: a.updatedAt }; },
    told: () => Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${user}'`)), heard: () => rows<{ w: string }>(`SELECT replace(event_type,'rent_buddy.application_','') AS w FROM notifications WHERE user_id='${user}' ORDER BY created_at`).map((r) => r.w),
    underBuddies: (word: string, body: Row = {}, who = admin2) => call(who, "POST", `/rent-a-buddy/admin/buddies/${scalar(`SELECT id FROM rent_buddy_profiles WHERE user_id='${user}'`)}/${word}`, body), trusted: () => Number(scalar(`SELECT count(*) FROM trust_events WHERE user_id='${user}'`)) };
}
function applications() {
  it("approving an application again does not open a page that was suspended, disabled or put on hold", async () => {
    for (const [status, state, hold] of [["suspended", "disabled", false], ["paused", "disabled", false], ["active", "disabled", false], ["active", "active", true], ["pending", "disabled", true]] as const) {
      const b = buddy(status, state, undefined, hold), a = application(b.user, "approved", b.city);
      const again = await a.decide({ status: "approved" });
      assert.deepEqual(b.stored(), [status, state, hold], got(again));
      conflict(again, /nothing was changed/);
      assert.equal(actions(a.id), 0);
      const c = buddy(status, state, undefined, hold), d = application(c.user, "pending", c.city);
      conflict(await d.decide({ status: "approved" }), /nothing was changed/);
      assert.deepEqual([d.stored().status, c.stored()], ["pending", [status, state, hold]]);
    }
  });
  it("a suspension that arrives while an application is approved stands", async () => {
    for (const at of [wrote("rent_buddy_applications"), saved("rent_buddy_profiles")]) {
      const b = buddy("pending", "active"), a = application(b.user, "pending", b.city);
      const [late, first] = await during(at, () => a.decide({ status: "approved" }), () => b.admin("suspend", admin2));
      ok(first);
      assert.deepEqual(b.stored(), ["suspended", "disabled", false]);
      conflict(late, /suspended/);
      await settled();
      assert.deepEqual([a.told(), a.trusted()], [0, 0], "nobody is told that they are a Buddy");
    }
  });
  it("the same approval again is one approval, and an active Buddy's categories can still be saved", async () => {
    const a = application(), first = await a.decide({ status: "approved" });
    ok(first); await settled();
    assert.deepEqual([a.page()!.status, a.page()!.admin_status, a.told(), a.trusted()], ["active", "active", 1, 1]);
    exec(`UPDATE trust_events SET created_at=now()-interval '3 days' WHERE user_id='${a.user}'; UPDATE notifications SET created_at=now()-interval '3 days' WHERE user_id='${a.user}'`);
    ok(await a.decide({ status: "approved" })); await settled();
    assert.deepEqual([actions(a.id), a.told(), a.trusted()], [1, 1, 1]);
    ok(await a.decide({ status: "approved", approvedCategories: ["food"] })); await settled();
    assert.deepEqual([a.page()!.categories, actions(a.id), a.told(), a.trusted()], [["food"], 2, 1, 1]);
    const b = application(), [late, quick] = await during(saved("rent_buddy_profiles"), () => b.decide({ status: "approved" }), () => b.decide({ status: "approved" }, admin2));
    ok(late, quick); await settled();
    assert.deepEqual([b.page()!.status, b.told(), b.trusted()], ["active", 1, 1]);
  });
  it("an approval whose page could not be saved is finished by the same approval again", async () => {
    const a = application();
    assert.equal((await refusing(saved("rent_buddy_profiles"), () => a.decide({ status: "approved" }))).status, 500);
    assert.equal(a.page(), null);
    ok(await a.decide({ status: "approved" })); await settled();
    assert.deepEqual([a.page()!.status, a.told(), a.trusted()], ["active", 1, 1]);
  });
  it("a rejected page is opened when the application is approved after all", async () => {
    const b = buddy("rejected", "rejected"), a = application(b.user, "rejected", b.city);
    ok(await a.decide({ status: "approved", seenStatus: "rejected" }));
    assert.deepEqual(b.stored(), ["active", "active", false]);
  });
  it("an approval from an old list does not undo a colleague's decision", async () => {
    const no = application(undefined, "pending", undefined, ["city", "food"]), seen = { seenStatus: "pending" };
    ok(await no.decide({ status: "rejected", reviewNotes: "Not the person in the photo.", ...seen }, admin2));
    conflict(await no.decide({ status: "approved", ...seen }), /rejected/);
    assert.deepEqual([no.stored().status, no.page(), actions(no.id, "status_changed_to_approved")], ["rejected", null, 0]);
    const a = application(undefined, "pending", undefined, ["city", "food"]), narrow = () => a.decide({ status: "approved", approvedCategories: ["city"], seenStatus: "pending" }, admin2);
    ok(await narrow());
    conflict(await a.decide({ status: "approved", approvedCategories: ["city", "food"], seenStatus: "pending" }), /other categories/);
    ok(await narrow(), await a.decide({ status: "approved" }), await a.decide({ status: "approved", approvedCategories: [], seenStatus: "pending" }));
    assert.deepEqual([a.page()!.categories, actions(a.id)], [["city"], 1], "Approve without naming categories leaves the ones that were approved");
    for (const status of ["rejected", "under_review"]) conflict(await a.decide({ status, seenStatus: "pending" }), /approved/);
    assert.deepEqual([a.stored().status, a.page()!.status], ["approved", "active"]);
    ok(await a.decide({ status: "approved", approvedCategories: ["city", "food"], seenStatus: "approved" }));
    assert.deepEqual(a.page()!.categories, ["city", "food"], "whoever has seen the approval can widen it");
  });
  it("the same rejection from an old list keeps the colleague's words, and an unfinished approval is finished from it", async () => {
    const a = application(), words = () => scalar(`SELECT review_notes FROM rent_buddy_applications WHERE id='${a.id}'`);
    ok(await a.decide({ status: "rejected", reviewNotes: "Not the person in the photo.", seenStatus: "pending" }, admin2), await a.decide({ status: "rejected", reviewNotes: "No reason.", seenStatus: "pending" }));
    assert.deepEqual([words(), actions(a.id)], ["Not the person in the photo.", 1]);
    const b = application(), press = () => b.decide({ status: "approved", approvedCategories: ["city"], seenStatus: "pending" });
    assert.equal((await refusing(saved("rent_buddy_profiles"), press)).status, 500);
    ok(await press()); await settled();
    assert.deepEqual([b.page()!.status, b.told(), b.trusted()], ["active", 1, 1]);
  });
  it("a hold, a rejection or other categories that arrive while the page is opened stand", async () => {
    for (const hold of ["risk_hold=true", "risk_hold=true,updated_at=now()"]) {
      const b = buddy("pending", "active"), a = application(b.user, "pending", b.city);
      const [late] = await during(saved("rent_buddy_profiles"), () => a.decide({ status: "approved" }), async () => exec(`UPDATE rent_buddy_profiles SET ${hold} WHERE id='${b.id}'`));
      assert.deepEqual(b.stored(), ["pending", "active", true], got(late));
      conflict(late, /on hold/);
      await settled();
      assert.deepEqual([a.told(), a.trusted()], [0, 0]);
    }
    const r = buddy("pending", "active"), wanted = application(r.user, "pending", r.city), [opened, no] = await during(saved("rent_buddy_profiles"), () => wanted.decide({ status: "approved" }), () => r.admin("reject", admin2));
    ok(no); assert.deepEqual(r.stored(), ["rejected", "rejected", false]); conflict(opened, /rejected/);
    const c = buddy(), d = application(c.user, "approved", c.city, ["city", "food"]);
    const [late, first] = await during(saved("rent_buddy_profiles"), () => d.decide({ status: "approved", approvedCategories: ["city", "food"], seenStatus: "approved" }), () => call(admin2, "PATCH", `/rent-a-buddy/admin/buddies/${c.id}/categories`, { categories: ["food"] }));
    ok(first); assert.deepEqual(c.categories(), ["food"]); conflict(late, /other categories/);
  });
  it("a Buddy who paused their own page can be approved for more, and the page stays paused", async () => {
    const b = buddy(), a = application(b.user, "approved", b.city);
    ok(await call(b.user, "POST", "/rent-a-buddy/me/profile/pause"), await a.apply({ categories: ["city", "food"] }));
    const said = await a.decide({ status: "approved", approvedCategories: ["city", "food"], seenStatus: "pending" });
    ok(said); await settled();
    assert.deepEqual([a.stored().status, b.stored(), b.categories(), a.told(), a.trusted()], ["approved", ["paused", "active", false], ["city", "food"], 0, 0]);
    assert.match(String(said.body.message), /paused/);
    ok(await a.decide({ status: "approved", seenStatus: "approved" }));
    assert.deepEqual([b.stored()[0], actions(a.id)], ["paused", 1]);
    ok(await call(b.user, "POST", "/rent-a-buddy/me/profile/resume"));
    assert.deepEqual([b.stored()[0], b.categories()], ["active", ["city", "food"]]);
  });
  it("somebody who was rejected as a Buddy and applies again is back in the queue", async () => {
    const waiting = async (id: string) => (await call(admin, "GET", "/rent-a-buddy/admin/applications?status=pending")).body.applications.some((one: Row) => one.id === id);
    for (const more of [{}, { bio: "I know every small street here." }]) {
      const a = application(); ok(await a.decide({ status: "approved" }));
      ok(await call(admin, "POST", `/rent-a-buddy/admin/buddies/${a.page()!.id}/reject`, { reason: "Did not turn up." }));
      assert.equal(a.page()!.status, "rejected");
      const again = await a.apply(more);
      assert.deepEqual([again.status, again.body.application?.status, a.stored().status, a.page()!.status, await waiting(a.id)], [201, "pending", "pending", "pending", true], got(again));
    }
    const lost = application(undefined, "approved"); // approved, and the page was never made
    ok(await lost.apply());
    assert.deepEqual([lost.stored().status, lost.page()!.status, await waiting(lost.id)], ["pending", "pending", true]);
  });
  it("the same approval again does not open a page that a colleague rejected meanwhile", async () => {
    for (const seen of [{ seenStatus: "pending" }, { seenStatus: "under_review" }, {}]) {
      const a = application(), press = () => a.decide({ status: "approved", ...seen });
      ok(await a.decide({ status: "approved", seenStatus: "pending" }));
      ok(await call(admin2, "POST", `/rent-a-buddy/admin/buddies/${a.page()!.id}/reject`, { reason: "Did not turn up." }));
      conflict(await press(), /rejected/); conflict(await a.decide({ status: "approved", approvedCategories: ["city"], ...seen }), /rejected/);
      await settled();
      assert.deepEqual([a.stored().status, a.page()!.status, a.page()!.admin_status, actions(a.id), a.told()], ["approved", "rejected", "rejected", 1, 2]);
      ok(await a.decide({ status: "approved", seenStatus: "approved" }));
      assert.deepEqual([a.page()!.status, a.page()!.admin_status], ["active", "active"], "whoever has seen the approved application can still open the page");
    }
  });
  it("approving a rejected application after all is finished by the same press again, when its page could not be saved", async () => {
    for (const says of [true, false]) for (const before of [false, true]) {
      const a = application(undefined, "pending", undefined, ["city", "food"]), approved = () => actions(a.id, "status_changed_to_approved");
      ok(await a.apply());
      if (before) { // rejected under Buddies once, before this approval, and applied again
        ok(await a.decide({ status: "approved" }), await call(admin2, "POST", `/rent-a-buddy/admin/buddies/${a.page()!.id}/reject`, {}), await a.apply());
        assert.equal(a.page()!.status, "pending");
      }
      ok(await a.decide({ status: "rejected", reviewNotes: "Not the person in the photo." }, admin2)); await settled();
      assert.deepEqual([a.page()!.status, a.page()!.admin_status], ["rejected", "active"], "applying again ended the rejection under Buddies");
      const seen = says ? await a.shown("rejected") : {}, told = a.told(), records = approved();
      exec(`UPDATE notifications SET created_at=created_at-interval '3 days' WHERE user_id='${a.user}'`); // all of it was days ago, in the same order
      const press = () => a.decide({ status: "approved", approvedCategories: ["city"], ...seen });
      assert.equal((await refusing(saved("rent_buddy_profiles"), press)).status, 500);
      assert.deepEqual([a.stored().status, a.page()!.status], [inOneStep() ? "rejected" : "approved", "rejected"]);
      ok(await press(), await press()); await settled();
      assert.deepEqual([a.page()!.status, a.page()!.admin_status, a.page()!.categories, approved(), a.told()], ["active", "active", ["city"], records + 1, told + 1]);
      ok(await call(admin2, "POST", `/rent-a-buddy/admin/buddies/${a.page()!.id}/reject`, {}));
      conflict(await press(), /rejected/); assert.equal(a.page()!.status, "rejected", "a rejection after that stands");
    }
  });
  it("two approvals of a rejected application at once are both answered, and open its page once", async () => {
    for (const adminStatus of ["active", "rejected"]) {
      const b = buddy("rejected", adminStatus), a = application(b.user, "rejected", b.city), press = (who: string) => a.decide({ status: "approved", seenStatus: "rejected" }, who);
      ok(...await during(saved("rent_buddy_profiles"), () => press(admin), () => press(admin2))); await settled();
      assert.deepEqual([b.stored(), a.told(), a.trusted()], [["active", "active", false], 1, 1]);
    }
  });
  it("a rejection of the page at the moment of the approval stands at the next press too, whichever clock was ahead", async () => {
    for (const seen of [{ seenStatus: "pending" }, {}]) {
      const b = buddy("pending", "active"), a = application(b.user, "pending", b.city), press = () => a.decide({ status: "approved", ...seen });
      const [late] = await during(wrote("rent_buddy_applications"), press, async () => { ok(await b.admin("reject", admin2)); exec(`UPDATE rent_buddy_profiles SET updated_at=now()-interval '2 seconds' WHERE id='${b.id}'`); });
      conflict(late, /rejected/); conflict(await press(), /rejected/);
      assert.deepEqual([b.stored(), a.trusted()], [["rejected", "rejected", false], 0]);
    }
  });
  it("an approval from an old list does not pass over a rejection after which the person applied again", async () => {
    const a = application(), old = await a.shown(), press = (seen: Row) => a.decide({ status: "approved", ...seen });
    ok(await a.decide({ status: "rejected", reviewNotes: "Not the person in the photo.", ...old }, admin2), await a.apply());
    assert.equal(a.stored().status, "pending");
    for (const status of ["approved", "rejected", "under_review"]) conflict(await a.decide({ status, ...old }), /Look at it again/);
    assert.deepEqual([a.stored().status, a.page()!.status, actions(a.id)], ["pending", "pending", 1]);
    const now = await a.shown();
    ok(await press(now), await press(now)); await settled();
    assert.deepEqual([a.stored().status, a.page()!.status, actions(a.id, "status_changed_to_approved")], ["approved", "active", 1], "the same press again is the same approval");
    const b = application(), [late] = await during(wrote("rent_buddy_applications"), () => b.decide({ status: "approved" }), async () => ok(await b.decide({ status: "rejected" }, admin2), await b.apply()));
    conflict(late, /Look at it again/); assert.deepEqual([b.stored().status, b.page()!.status], ["pending", "pending"], "nor when all of that happens at this moment");
  });
  it("an approval whose page is kept closed by a hold is on record, once", async () => {
    const b = buddy("pending", "active"), a = application(b.user, "pending", b.city), approved = () => actions(a.id, "status_changed_to_approved");
    const [late] = await during(saved("rent_buddy_profiles"), () => a.decide({ status: "approved", reviewNotes: "Good answers." }), async () => exec(`UPDATE rent_buddy_profiles SET risk_hold=true WHERE id='${b.id}'`));
    conflict(late, /on hold/);
    if (inOneStep()) { // the page could not be opened, so nothing of the decision is stored
      assert.deepEqual([a.stored().status, b.stored(), actions(a.id)], ["pending", ["pending", "active", true], 0]);
      const press = () => a.decide({ status: "approved", reviewNotes: "Good answers.", seenStatus: "pending" });
      conflict(await press(), /on hold/); ok(await b.admin("reactivate", admin, { riskHold: true }), await press(), await press());
      assert.deepEqual([a.stored().status, b.stored(), rows(`SELECT admin_id,notes FROM rent_buddy_admin_actions WHERE target_id='${a.id}'`)], ["approved", ["active", "active", false], [{ admin_id: admin, notes: "Good answers." }]]);
      return;
    }
    assert.deepEqual([a.stored().status, b.stored(), approved()], ["approved", ["pending", "active", true], 1]);
    assert.deepEqual(rows(`SELECT admin_id,notes FROM rent_buddy_admin_actions WHERE target_id='${a.id}'`), [{ admin_id: admin, notes: "Good answers." }]);
    conflict(await a.decide({ status: "approved", seenStatus: "pending" }), /on hold/);
    ok(await b.admin("reactivate", admin, { riskHold: true }), await a.decide({ status: "approved", seenStatus: "approved" }));
    assert.deepEqual([b.stored(), approved()], [["active", "active", false], 1]);
  });
  it("approving with every category unticked does not approve all of them", async () => {
    const none = { status: "approved", approvedCategories: [] }, a = application(undefined, "pending", undefined, ["city", "food"]);
    for (const seen of [{}, { seenStatus: "pending" }]) {
      const no = await a.decide({ ...none, ...seen });
      assert.deepEqual([no.status, no.body.error], [400, "invalid_payload"], got(no)); assert.match(String(no.body.message), /at least one/);
      assert.deepEqual([a.stored().status, a.page(), actions(a.id), a.told()], ["pending", null, 0, 0]);
    }
    assert.equal((await refusing(saved("rent_buddy_profiles"), () => a.decide({ status: "approved", approvedCategories: ["city"] }))).status, 500);
    assert.equal((await a.decide(none)).status, 400, "nor when an approval is finished whose page could not be saved"); assert.equal(a.page(), null);
    ok(await a.decide({ status: "approved", approvedCategories: ["city"] }), await a.decide(none)); assert.deepEqual(a.page()!.categories, ["city"], "of an open page it changes nothing");
    ok(await a.apply({ categories: ["city", "food", "museums"] })); assert.equal((await a.decide(none)).status, 400); assert.deepEqual(a.page()!.categories, ["city"], "somebody who applies for more");
    for (const status of ["under_review", "rejected"]) ok(await a.decide({ status, approvedCategories: [] }));
    const b = application(undefined, "pending", undefined, ["city", "food"]); ok(await b.decide({ status: "approved" })); assert.deepEqual(b.page()!.categories, ["city", "food"], "not named is as they were asked for");
    ok(await call(admin2, "POST", `/rent-a-buddy/admin/buddies/${b.page()!.id}/reject`, {})); conflict(await b.decide({ ...none, seenStatus: "pending" }), /Reactivate/);
    const c = application(); exec(`UPDATE rent_buddy_applications SET categories='{}' WHERE id='${c.id}'`); ok(await c.decide(none)); assert.deepEqual(c.page()!.categories, [], "none were asked for");
  });
  it("approving somebody who is closed for Rent a Buddy says so", async () => {
    const a = application(); ok(await call(admin, "POST", `/rent-a-buddy/admin/users/${a.user}/limits`, { rentBuddyDisabled: true }));
    const said = await a.decide({ status: "approved" });
    ok(said); assert.match(String(said.body.message), /Risk/);
  });
  it("sending an approved application again changes nothing, also when it was approved in between", async () => {
    const a = application(undefined, "pending", undefined, ["city", "food"]);
    ok(await a.apply({ bio: "I know every small street here." }));
    ok(await a.decide({ status: "approved", approvedCategories: ["city"] }));
    const again = await a.apply({ bio: "I know every small street here." });
    assert.deepEqual([again.status, again.body.application?.status], [201, "approved"], got(again));
    assert.deepEqual([a.stored().status, a.page()!.status, a.page()!.categories], ["approved", "active", ["city"]]);
    for (const [at, more, answer] of [[saved("rent_buddy_profiles"), {}, 201], [saved("rent_buddy_applications"), { motivation: "I like to walk." }, 409]] as const) {
      const b = application(undefined, "pending", undefined, ["city", "food"]);
      ok(await b.apply());
      const [late, first] = await during(at, () => b.apply(more), () => b.decide({ status: "approved", approvedCategories: ["city"] }));
      ok(first);
      assert.deepEqual([late.status, b.stored().status, b.page()!.status, b.page()!.categories], [answer, "approved", "active", ["city"]], got(late));
    }
  });
  it("a Buddy who applies for more waits for a decision, and keeps the categories that were approved until then", async () => {
    const a = application();
    ok(await a.decide({ status: "approved" }));
    const more = await a.apply({ categories: ["city", "food"] });
    ok(more);
    assert.deepEqual([a.stored().status, a.stored().categories, a.page()!.status, a.page()!.categories], ["pending", ["city", "food"], "active", ["city"]], got(more));
    ok(await a.decide({ status: "approved" }));
    assert.deepEqual(a.page()!.categories, ["city", "food"]);
  });
  it("applying again after a rejection is under review again, with the new categories", async () => {
    const b = buddy("rejected", "rejected"), a = application(b.user, "rejected", b.city);
    ok(await a.apply({ categories: ["food"] }));
    assert.deepEqual([a.stored().status, a.page()!.status, a.page()!.categories], ["pending", "pending", ["food"]]);
    const first = person("decideapplicant");
    const applied = await call(first, "POST", "/rent-a-buddy/apply", { city: a.city, country: "PT", categories: ["city"], languages: ["en"] });
    assert.equal(applied.body.application?.status, "pending", got(applied));
    assert.deepEqual(rows(`SELECT status::text,categories FROM rent_buddy_profiles WHERE user_id='${first}'`), [{ status: "pending", categories: ["city"] }]);
  });
  it("Suspend on an application takes the page off, and a limit that would do nothing is not reported as done", async () => {
    const b = buddy(), a = application(b.user, "approved", b.city);
    assert.deepEqual(await b.seen(), SHOWN);
    ok(await a.decide({ adminStatus: "suspended" }));
    assert.deepEqual([b.stored(), await b.seen()], [["suspended", "disabled", false], HIDDEN]);
    ok(await a.decide({ adminStatus: "suspended" }));
    assert.equal(actions(b.id, "suspended"), 1, "one record");
    const none = application();
    conflict(await none.decide({ adminStatus: "suspended" }), /no Buddy page/);
    assert.deepEqual([none.stored().admin_status, actions(none.id)], [null, 0]);
    assert.match(String((await none.decide({ adminStatus: "limited" })).body.message), /does not limit anything/);
  });
}

function upgradeRequired(answer: Answer) {
  assert.deepEqual([answer.status, answer.body.error, answer.body.retryable], [503, "precondition_unavailable", true], got(answer));
  assert.match(answer.body.message, /upgrade/);
}

/** Who hears of a decision depends on what is stored and what the person heard last. */
function news(schema: Schema) {
  const changedNote = schema === "original" ? upgradeRequired : ok;
  const long = (a: ReturnType<typeof application>) => exec(`UPDATE notifications SET created_at=created_at-interval '3 days' WHERE user_id='${a.user}'; UPDATE trust_events SET created_at=created_at-interval '3 days' WHERE user_id='${a.user}'`);
  it("a decision whose answer was lost is told by the next press, once", async () => {
    for (const status of ["approved", "rejected"] as const) for (const table of inOneStep() ? HELD.slice(0, 1) : HELD.slice(0, 2)) {
      const a = application(), waits = person("decidewaits"), why = `${status} ${table}`; ok(await a.apply()); real(a.user);
      exec(`INSERT INTO rent_buddy_waitlist(user_id,city,status) VALUES('${waits}','${a.city}','active')`);
      const press = (who = admin) => a.decide({ status, seenStatus: "pending" }, who), lost = await losing(saved(table), press); await settled();
      assert.deepEqual([lost.status, a.stored().status, a.heard()], [500, status, []], why);
      ok(...await Promise.all([press(), press(admin2)])); await settled(); ok(await press(admin2)); await settled();
      assert.deepEqual([a.page()!.status, a.heard(), a.trusted()], [status === "approved" ? "active" : "rejected", [status], status === "approved" ? 1 : 0], why);
      assert.equal(scalar(`SELECT count(*) FROM notifications WHERE user_id='${waits}'`), status === "approved" ? "1" : "0", `${why}: the people who wait for a Buddy there`);
    }
    for (const [word, heard] of [["approve", "approved"], ["reject", "rejected"]] as const) {
      const a = application(); ok(await a.apply());
      assert.equal((await losing(saved("rent_buddy_profiles"), () => a.underBuddies(word))).status, 500); await settled(); assert.deepEqual(a.heard(), []);
      ok(await a.underBuddies(word), await a.underBuddies(word, {}, admin)); await settled(); assert.deepEqual(a.heard(), [heard], `${word} under Buddies`);
    }
  });
  it("an identical note on a retry keeps the first reviewer and delivers the missing decision once", async () => {
    for (const status of ["approved", "rejected", "under_review"]) {
      const a = application(), press = (who: string) => a.decide({ status, reviewNotes: "Already checked." }, who);
      const review = () => one<Row>(`SELECT reviewed_by,reviewed_at::text,review_notes FROM rent_buddy_applications WHERE id='${a.id}'`);
      assert.equal((await losing(saved("rent_buddy_applications"), () => press(admin))).status, 500);
      const was = review();
      assert.equal(was.reviewed_by, admin);
      assert.equal(was.review_notes, "Already checked.");
      assert.ok(was.reviewed_at);
      ok(await press(admin2), await press(admin));
      await settled();
      assert.deepEqual([review(), actions(a.id), a.heard(), a.trusted()],
        [was, 1, status === "under_review" ? [] : [status], status === "approved" ? 1 : 0], status);
    }
  });
  it("a notice that could not be stored comes with the next press", async () => {
    for (const status of ["approved", "rejected"]) {
      const a = application(), press = () => a.decide({ status }); ok(await a.apply());
      ok(await refusing(/notification_insert_unless_duplicate/, async () => { const said = await press(); await settled(); return said; })); assert.deepEqual(a.heard(), []);
      ok(await press(), await press()); await settled(); assert.deepEqual(a.heard(), [status]);
    }
  });
  it("an approval is told once, whichever of the two screens it is made on, and also when it is made on both", async () => {
    for (const together of [false, true]) {
      const a = application(); ok(await a.apply());
      if (together) await Promise.all([a.underBuddies("approve"), a.decide({ status: "approved" })]); else ok(await a.underBuddies("approve"));
      await settled(); if (!together) long(a);
      ok(await a.decide({ status: "approved" })); await settled();
      assert.deepEqual([a.stored().status, a.page()!.status, a.heard(), a.trusted()], ["approved", "active", ["approved"], 1], `together: ${together}`);
    }
    const no = application(); ok(await no.apply(), await no.underBuddies("reject")); await settled(); long(no);
    ok(await no.decide({ status: "rejected" })); await settled(); assert.deepEqual(no.heard(), ["rejected"], "nor a rejection");
  });
  it("a Buddy who asks for more is told of the approval once, also when the first one is on no record", async () => {
    const a = application(); ok(await a.decide({ status: "approved" })); await settled(); long(a);
    exec(`DELETE FROM rent_buddy_admin_actions WHERE target_id='${a.id}'`);
    ok(await a.apply({ categories: ["city", "food"] }), await a.decide({ status: "approved" })); await settled();
    assert.deepEqual([a.page()!.categories, a.heard(), a.trusted()], [["city", "food"], ["approved"], 1]);
  });
  it("the last word that a person hears is the decision that stands", async () => {
    const a = application(); ok(await a.decide({ status: "approved" })); await settled();
    ok(await a.underBuddies("reject")); await settled(); ok(await a.apply(), await a.underBuddies("reject")); await settled();
    assert.deepEqual(a.heard(), ["approved", "rejected", "rejected"], "asked again, and answered again");
    ok(await a.underBuddies("reactivate")); await settled(); assert.equal(a.heard().length, 3, "the application still waits");
    ok(await a.decide({ status: "approved" }), await a.decide({ status: "approved" }, admin2)); await settled();
    assert.deepEqual([a.page()!.status, a.heard().slice(3), a.trusted()], ["active", ["approved"], 1], "approved earlier as well, and told after Reactivate");
    for (const word of ["reactivate", "unsuspend"]) {
      const b = application(); ok(await b.decide({ status: "approved" })); await settled(); ok(await b.underBuddies("suspend"), await b.underBuddies(word)); await settled();
      assert.deepEqual(b.heard(), ["approved"], "a suspension that was lifted");
      ok(await b.underBuddies("reject")); await settled(); ok(await b.underBuddies(word), await b.underBuddies(word)); await settled();
      assert.deepEqual([b.page()!.status, b.heard()], ["active", ["approved", "rejected", "approved"]], `${word}: the approval stands again`);
    }
  });
  it("a rejection that was overtaken is not told by pressing it again", async () => {
    const a = application(); ok(await a.apply(), await a.decide({ status: "rejected" })); await settled(); ok(await a.underBuddies("approve")); await settled();
    ok(await a.decide({ status: "rejected" }));
    changedNote(await a.decide({ status: "rejected", reviewNotes: "As I said." }, admin2));
    ok(await a.decide({ status: "rejected" })); await settled();
    assert.deepEqual([a.page()!.status, a.heard()], ["active", ["rejected", "approved"]]);
    const b = application(); ok(await b.decide({ status: "approved" })); await settled(); ok(await b.apply({ categories: ["city", "food"] }));
    assert.equal((await losing(saved("rent_buddy_applications"), () => b.decide({ status: "rejected" }))).status, 500); ok(await b.decide({ status: "rejected" }), await b.decide({ status: "rejected" })); await settled();
    assert.deepEqual([b.page()!.status, b.heard()], ["active", ["approved", "rejected"]], "a Buddy whose wish for more is rejected hears it, and stays one");
  });
  it("somebody who has been a Buddy for long hears nothing when the same approval is saved again", async () => {
    const b = buddy(), a = application(b.user, "approved", b.city, ["city", "food"]), at = "now()-interval '300 days'";
    exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=${at},updated_at=${at} WHERE id='${a.id}'; INSERT INTO rent_buddy_admin_actions(admin_id,target_type,target_id,action,created_at) VALUES('${admin}','application','${a.id}','status_changed_to_approved',${at})`);
    ok(await a.decide({ status: "approved", approvedCategories: ["city"], seenStatus: "approved" }), await a.decide({ status: "approved", approvedCategories: ["food"], seenStatus: "approved" }), await a.decide({ status: "approved" })); await settled();
    assert.deepEqual([b.categories(), a.heard(), a.trusted()], [["food"], [], 0]);
  });
  it("an old decision does not become news by a note, by its late record or under Buddies", async () => {
    for (const status of ["approved", "rejected"] as const) for (const recorded of [true, false]) for (const noted of [true, false]) {
      const b = buddy(status === "approved" ? "active" : "rejected", status === "approved" ? "active" : "rejected"), a = application(b.user, status, b.city), waits = person("decidewaits"), why = JSON.stringify([status, { recorded, noted }]); real(a.user);
      exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=now()-interval '300 days',updated_at=now()-interval '300 days' WHERE id='${a.id}'; INSERT INTO rent_buddy_waitlist(user_id,city,status) VALUES('${waits}','${b.city}','active')`);
      if (recorded) exec(`INSERT INTO rent_buddy_admin_actions(admin_id,target_type,target_id,action,created_at) VALUES('${admin}','application','${a.id}','status_changed_to_${status}',now()-interval '300 days')`);
      const decision = () => one<Row>(`SELECT reviewed_by,reviewed_at::text FROM rent_buddy_applications WHERE id='${a.id}'`), was = decision(), press = (body: Row = {}) => a.decide({ status, seenStatus: status, ...body }, admin2);
      const blocked = noted && schema === "original";
      if (noted) {
        const result = await press({ reviewNotes: "Still the same." });
        assert.equal(result.status, expected[schema].changeNote,
          `${schemas[schema]}: ${receipt4485} changed-note contract. Use a compatible server and retry after the reviewed upgrade.`);
        changedNote(result);
      } else ok(await press());
      await settled();
      if (blocked) assert.deepEqual([decision(), actions(a.id), a.heard(), a.trusted()], [was, Number(recorded), [], 0], why);
      ok(await press(), await press()); await settled();
      for (const who of [admin, admin2]) ok(await a.underBuddies(status === "approved" ? "approve" : "reject", {}, who)); await settled();
      assert.deepEqual([a.heard(), a.trusted(), scalar(`SELECT count(*) FROM notifications WHERE user_id='${waits}'`)], [[], 0, "0"], why);
      const savedNote = noted && !blocked;
      assert.deepEqual([decision(), scalar(`SELECT review_notes FROM rent_buddy_applications WHERE id='${a.id}'`), actions(a.id)], [was, savedNote ? "Still the same." : null, savedNote && (recorded || inOneStep()) ? 2 : 1], `${why}: who decided, and when, stays`);
    }
  });
  it("a decision whose answer was lost is told by the next press, also when that comes days later or brings a note", async () => {
    for (const status of ["approved", "rejected"] as const) for (const body of [{}, { reviewNotes: "Good to know." }]) {
      const a = application(); ok(await a.apply(), await a.decide({ status })); await settled(); assert.deepEqual(a.heard(), [status]);
      const at = new Date(Date.now() - 3 * 864e5).toISOString(), h = createHash("sha256").update(`rent_buddy_admin_action:application:${a.id}:status_changed_to_${status}:${Date.parse(at)}`).digest("hex");
      exec(`DELETE FROM notifications WHERE user_id='${a.user}'; DELETE FROM trust_events WHERE user_id='${a.user}'; UPDATE rent_buddy_applications SET reviewed_at='${at}' WHERE id='${a.id}';
        UPDATE rent_buddy_admin_actions SET created_at='${at}',id='${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}' WHERE target_id='${a.id}'`);
      const answer = await a.decide({ status, ...body });
      if (body.reviewNotes) changedNote(answer);
      else ok(answer);
      ok(await a.decide({ status }, admin2)); await settled();
      assert.deepEqual([a.heard(), a.trusted()], [[status], status === "approved" ? 1 : 0], JSON.stringify([status, body]));
    }
  });
  it("a rejection that closes an open page is told, also to somebody who heard of a rejection before", async () => {
    for (const waits of [false, true]) for (const word of ["reactivate", "unsuspend"]) for (const lost of [false, true]) {
      const a = application(), why = JSON.stringify([waits, word, lost]); ok(await a.apply());
      ok(waits ? await a.underBuddies("reject") : await a.decide({ status: "rejected" })); await settled(); long(a); assert.deepEqual(a.heard(), ["rejected"]);
      ok(await a.underBuddies(word)); await settled(); assert.equal(a.page()!.status, "active");
      if (!waits) {
        ok(await a.decide({ status: "rejected" }));
        changedNote(await a.decide({ status: "rejected", reviewNotes: "As I said." }));
        await settled(); assert.deepEqual([a.page()!.status, a.heard()], ["active", ["rejected"]], `${why}: the page stays open`);
      }
      if (lost) assert.equal((await losing(saved("rent_buddy_profiles"), () => a.underBuddies("reject"))).status, 500);
      ok(await a.underBuddies("reject"), await a.underBuddies("reject", {}, admin)); await settled();
      assert.deepEqual([a.page()!.status, a.heard()], ["rejected", ["rejected", "rejected"]], why);
    }
    const a = application(); ok(await a.apply(), await a.decide({ status: "rejected" })); await settled(); long(a);
    ok(await refusing(/notification_insert_unless_duplicate/, async () => { const said = await a.decide({ status: "approved" }); await settled(); return said; }), await a.underBuddies("reject"), await a.underBuddies("reject")); await settled();
    assert.deepEqual([a.page()!.status, a.heard()], ["rejected", ["rejected", "rejected"]], "opened by an approval that they never heard of");
  });
  it("a rejection is told each time that it ends a wait or closes an open page, also when its answer was lost", async () => {
    type A = ReturnType<typeof application>;
    const review = (a: A) => a.decide({ status: "under_review" }), told = async (...all: Answer[]) => { ok(...all); await settled(); };
    const wishRejected = async (a: A) => { await told(await a.decide({ status: "approved" })); await told(await a.apply({ categories: ["city", "food"] }), await a.decide({ status: "rejected" })); };
    /** What happens before the rejection, and what the person heard until then. */
    const ways: [string, (a: A) => Promise<unknown>, string[]][] = [
      ["looked at again", async (a) => { await told(await a.decide({ status: "rejected" })); long(a); ok(await review(a)); }, ["rejected"]],
      ["looked at again, and sent again", async (a) => { await told(await a.decide({ status: "rejected" })); long(a); ok(await review(a), await a.apply()); }, ["rejected"]],
      ["rejected under Buddies, and sent again", async (a) => { await told(await a.underBuddies("reject")); long(a); ok(await a.apply()); }, ["rejected"]],
      ["the same while it was looked at", async (a) => { await told(await review(a), await a.underBuddies("reject")); long(a); ok(await a.apply()); }, ["rejected"]],
      ["a Buddy whose wish for more was rejected, and looked at again", async (a) => { await wishRejected(a); ok(await review(a)); }, ["approved", "rejected"]],
      ["a Buddy whose wish for more was rejected", wishRejected, ["approved", "rejected"]],
    ];
    const failed: string[] = [];
    for (const [name, prepare, heard] of ways) for (const screen of ["application", "Buddies"]) for (const lost of [null, HELD[1], HELD[0]]) {
      if ((screen === "Buddies" && lost === HELD[0]) || (screen === "application" && prepare === wishRejected)) continue; // it is not written there, or is rejected already
      const a = application(), press = (who = admin) => (screen === "Buddies" ? a.underBuddies("reject", {}, who) : a.decide({ status: "rejected" }, who));
      ok(await a.apply()); await prepare(a); await settled(); assert.deepEqual(a.heard(), heard, name);
      if (heard.length === 1) assert.equal(a.page()!.status, "pending", `${name}: the person reads that a decision will follow`);
      if (lost) assert.equal((await losing(saved(lost), press)).status, 500);
      await told(await press()); await told(await press(admin2), await press());
      if (a.heard().join() !== [...heard, "rejected"].join()) failed.push(`${name}; rejected on ${screen}; lost: ${lost}; heard: ${a.heard()}`);
    }
    const old = application(); ok(await old.apply()); await wishRejected(old); exec(`DELETE FROM rent_buddy_admin_actions WHERE target_id IN ('${old.id}','${old.page()!.id}')`);
    await told(await old.underBuddies("reject")); await told(await old.underBuddies("reject", {}, admin));
    if (old.heard().length !== 3) failed.push(`a Buddy from before the records: heard: ${old.heard()}`);
    assert.deepEqual(failed, []);
  });
  it("looking again at an application whose page stays rejected under Buddies does not make the same rejection news", async () => {
    for (const earlier of [false, true]) {
      const a = application(); ok(await a.apply()); if (earlier) { ok(await a.decide({ status: "rejected" })); await settled(); ok(await a.apply()); }
      ok(await a.underBuddies("reject")); await settled(); const heard = a.heard(); assert.deepEqual(heard, earlier ? ["rejected", "rejected"] : ["rejected"]);
      ok(await a.decide({ status: "under_review" }));
      changedNote(await a.decide({ status: "under_review", reviewNotes: "Once more." }));
      assert.equal(a.page()!.status, "rejected");
      ok(await a.underBuddies("reject"), await a.decide({ status: "rejected" }), await a.decide({ status: "rejected" }, admin2), await a.underBuddies("reject", {}, admin)); await settled();
      assert.deepEqual([a.page()!.status, a.heard()], ["rejected", heard], `rejected earlier: ${earlier}`);
    }
  });
  it("one rejection is told once, whatever is or is not on record about it, and one that comes after it was taken back is told again", async () => {
    type A = ReturnType<typeof application>;
    const record = /INSERT INTO public\."rent_buddy_admin_actions"/, told = async (...all: Answer[]) => { ok(...all); await settled(); };
    const approved = async () => { const a = application(); ok(await a.apply()); await told(await a.decide({ status: "approved" })); return a; };
    /** Rejected under Buddies, and an administrator who opens the page is overtaken by the next rejection before the opening is on record. */
    const overtaken = async (opens: (a: A) => Promise<Answer>) => {
      const a = application(); ok(await a.apply()); await told(await a.underBuddies("reject"));
      await told(...await during(record, () => opens(a), () => a.underBuddies("reject"))); return a;
    };
    /** What happens until the person has heard of the last rejection that is news, and all that they hear, whoever rejects them again. */
    const ways: [string, () => Promise<A>, string[]][] = [
      ["a Buddy from before the records", async () => {
        const b = buddy(), a = application(b.user, "approved", b.city);
        exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=now()-interval '300 days',updated_at=now()-interval '300 days' WHERE id='${a.id}'`);
        await told(await a.underBuddies("reject")); return a;
      }, ["rejected"]],
      ["the same, and the application is looked at", async () => {
        const b = buddy(), a = application(b.user, "approved", b.city);
        exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=now()-interval '300 days',updated_at=now()-interval '300 days' WHERE id='${a.id}'`);
        await told(await a.underBuddies("reject")); await told(await a.decide({ status: "under_review" })); return a;
      }, ["rejected"]],
      ["an approval that a rejection of the page overtakes", async () => {
        const a = application(); ok(await a.apply());
        const [late, no] = await during(saved("rent_buddy_profiles"), () => a.decide({ status: "approved" }), () => a.underBuddies("reject")); conflict(late, /rejected/); await told(no); return a;
      }, ["rejected"]],
      ["the answer to the rejection under Buddies was lost, and the application is rejected", async () => {
        const a = await approved(); assert.equal((await losing(saved("rent_buddy_profiles"), () => a.underBuddies("reject"))).status, 500); await told(await a.decide({ status: "rejected" })); return a;
      }, ["approved", "rejected"]],
      ["the rejection under Buddies is on no record", async () => { const a = await approved(); await told(await refusing(record, () => a.underBuddies("reject"))); return a; }, ["approved", "rejected"]],
      ["rejected, suspended and rejected", async () => { const a = application(); ok(await a.apply()); await told(await a.underBuddies("reject")); await told(await a.underBuddies("suspend"), await a.underBuddies("reject")); return a; }, ["rejected"]],
      ["rejected on both screens, and looked at again", async () => { const a = application(); ok(await a.apply()); await told(await a.decide({ status: "rejected" })); await told(await a.underBuddies("reject"), await a.decide({ status: "under_review" })); return a; }, ["rejected"]],
      ["the same without a record", async () => { const a = application(); ok(await a.apply()); await told(await a.decide({ status: "rejected" })); await told(await refusing(record, () => a.underBuddies("reject")), await a.decide({ status: "under_review" })); return a; }, ["rejected"]],
      ...["reactivate", "unsuspend", "approve"].map((word) => [`${word}, and rejected at that moment`, () => overtaken((a) => a.underBuddies(word, {}, admin)), ["rejected", "rejected"]] as [string, () => Promise<A>, string[]]),
      ["opened by an approval that they did not hear of, and the answer to the next rejection was lost", async () => {
        const a = application(); ok(await a.apply()); await told(await a.decide({ status: "rejected" }));
        await told(await refusing(/notification_insert_unless_duplicate/, async () => { const said = await a.decide({ status: "approved" }); await settled(); return said; }));
        assert.equal((await losing(saved("rent_buddy_profiles"), () => a.underBuddies("reject"))).status, 500); await told(await a.underBuddies("reject")); return a;
      }, ["rejected", "rejected"]],
    ];
    const failed: string[] = [];
    for (const [name, prepare, heard] of ways) for (const screens of [["application", "Buddies"], ["Buddies", "application"]]) {
      const a = await prepare(), before = a.heard();
      for (const who of [admin, admin2]) for (const screen of screens) await told(await (screen === "Buddies" ? a.underBuddies("reject", {}, who) : a.decide({ status: "rejected" }, who)));
      if (before.join() !== heard.join() || a.heard().join() !== heard.join()) failed.push(`${name}; first on ${screens[0]}; heard: ${before}; then: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
    const a = application(); ok(await a.apply()); await told(await a.underBuddies("reject")); await told(await a.underBuddies("reactivate"), await a.decide({ status: "rejected" })); await told(await a.decide({ status: "rejected" }, admin2));
    assert.deepEqual([a.page()!.status, a.heard()], ["active", ["rejected", "rejected"]], "the page was opened again, and then the application is rejected");
  });
  it("a rejection that changes something is told, whatever became of the look before it", async () => {
    type A = ReturnType<typeof application>;
    const told = async (...all: Answer[]) => { ok(...all); await settled(); }, review = (a: A, who = admin) => a.decide({ status: "under_review" }, who), record = /INSERT INTO public\."rent_buddy_admin_actions"/;
    const wish = async () => { const a = application(); await told(await a.decide({ status: "approved" })); await told(await a.apply({ categories: ["city", "food"] }), await a.decide({ status: "rejected" })); return a; };
    /** An application, and what the person heard of it. Then an administrator looks at it again. */
    const starts: [string, () => Promise<A>, string[]][] = [
      ["a Buddy whose wish for more was rejected", wish, ["approved", "rejected"]],
      ["an application without a page", async () => { const a = application(); await told(await a.decide({ status: "rejected" })); assert.equal(a.page(), null); return a; }, ["rejected"]],
    ];
    const looks: [string, (a: A) => Promise<unknown>][] = [
      ["answered", async (a) => ok(await review(a))],
      ["the answer was lost, and it was pressed again", async (a) => { assert.equal((await losing(saved("rent_buddy_applications"), () => review(a))).status, 500); ok(await review(a)); }],
      ["its record could not be written", async (a) => { const said = await refusing(record, () => review(a)); assert.equal(said.status, inOneStep() ? 500 : 200); if (inOneStep()) ok(await review(a)); }],
      ...(inOneStep() ? [] : [["a colleague rejects it before that is on record", async (a) => { ok(...await during(record, () => review(a), () => a.decide({ status: "rejected" }, admin2))); }] as [string, (a: A) => Promise<unknown>]]),
    ];
    const failed: string[] = [];
    for (const [start, prepare, heard] of starts) for (const [look, looked] of looks) {
      const a = await prepare(); assert.deepEqual(a.heard(), heard, start); await looked(a); await settled();
      for (const who of [admin, admin2, admin]) await told(await a.decide({ status: "rejected" }, who));
      if (a.heard().join() !== [...heard, "rejected"].join()) failed.push(`${start}; looked at again: ${look}; heard: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("a rejection is told by the press that gives it, whichever clock is ahead, the one of the server or the one of the database", async () => {
    type A = ReturnType<typeof application>;
    const RealDate = Date, failed: string[] = [], told = async (...all: Answer[]) => { ok(...all); await settled(); };
    const shifted = (by: number) => class extends RealDate { constructor(...at: any[]) { if (at.length) super(...(at as [number])); else super(RealDate.now() + by); } static override now() { return RealDate.now() + by; } } as DateConstructor;
    const wish = async (a: A) => { await told(await a.decide({ status: "approved" })); await told(await a.apply({ categories: ["city", "food"] })); }, no = (a: A) => a.decide({ status: "rejected" });
    /** What happens before the rejection, where it is given, and what the person has heard until then. */
    const ways: [string, (a: A) => Promise<unknown>, "Buddies" | "application", string[]][] = [
      ["approved", async (a) => told(await a.decide({ status: "approved" })), "Buddies", ["approved"]],
      ["a Buddy who asks for more", wish, "application", ["approved"]],
      ["a Buddy whose wish for more was rejected", async (a) => { await wish(a); await told(await no(a)); }, "Buddies", ["approved", "rejected"]],
      ...["reactivate", "unsuspend"].map((word) => [`the same while the page was suspended, and then ${word}`, async (a) => { await wish(a); await told(await a.underBuddies("suspend"), await no(a)); await told(await a.underBuddies(word)); }, "Buddies", ["approved", "rejected"]] as [string, (a: A) => Promise<unknown>, "Buddies", string[]]),
      ...["reactivate", "unsuspend", "approve"].map((word) => [`rejected, and then ${word}`, async (a) => { ok(await a.apply()); await told(await no(a)); await told(await a.underBuddies(word)); }, "Buddies", word === "approve" ? ["rejected", "approved"] : ["rejected"]] as [string, (a: A) => Promise<unknown>, "Buddies", string[]]),
      ["rejected, and looked at again", async (a) => { ok(await a.apply()); await told(await no(a)); await told(await a.decide({ status: "under_review" })); }, "Buddies", ["rejected"]],
      ["rejected under Buddies, and sent again", async (a) => { ok(await a.apply()); await told(await a.underBuddies("reject")); await told(await a.apply()); }, "application", ["rejected"]],
    ];
    for (const by of [-30_000, 30_000]) for (const lost of [false, true]) for (const [name, prepare, screen, heard] of ways) {
      const a = application(), press = () => (screen === "Buddies" ? a.underBuddies("reject") : no(a)), why = `${name}; the server is ${by / 1000} s ahead; the first answer was lost: ${lost}`;
      let first: string[] = []; globalThis.Date = shifted(by);
      try {
        await prepare(a); await settled(); assert.deepEqual(a.heard(), heard, why);
        if (lost) { assert.equal((await losing(saved(screen === "Buddies" ? "rent_buddy_profiles" : "rent_buddy_applications"), press)).status, 500); await settled(); assert.deepEqual(a.heard(), heard, why); }
        await told(await press()); first = a.heard(); await told(await press(), await press());
      } finally { globalThis.Date = RealDate; }
      const wanted = [...heard, "rejected"].join();
      if (first.join() !== wanted || a.heard().join() !== wanted) failed.push(`${why}; heard: ${first}; then: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("of an approval and a rejection at one moment the person hears last what holds", async () => {
    const store = /notification_insert_unless_duplicate/, failed: string[] = [];
    const ways: [string, (a: ReturnType<typeof application>) => Promise<Answer>][] = [["application", (a) => a.decide({ status: "approved" })], ["Buddies", (a) => a.underBuddies("approve", {}, admin)]];
    for (const [screen, approve] of ways) for (const second of ["is told first", "is told second", "has lost its answer"]) {
      const a = application(); ok(await a.apply());
      let free = () => {}, no: Promise<Answer> | undefined; const gate = new Promise<void>((go) => { free = go; });
      const yes = await during(store, () => approve(a), async () => {
        if (second === "is told first") { no = a.underBuddies("reject"); return no; }
        if (second === "has lost its answer") { no = losing(saved("rent_buddy_profiles"), () => a.underBuddies("reject")); return no; }
        // The page is closed, and that administrator's request waits before it looks what the person heard, until the approval is answered.
        return new Promise<void>((arrived) => { meeting = { at: /FROM public\."notifications"/, go: () => { arrived(); return gate; } }; no = a.underBuddies("reject"); });
      });
      free(); ok(yes[0]); assert.equal((await no!).status, second === "has lost its answer" ? 500 : 200); await settled();
      assert.deepEqual([a.page()!.status, a.page()!.admin_status], ["rejected", "rejected"]);
      const heard = a.heard(), wanted = second === "is told first" ? "rejected,approved,rejected" : "approved,rejected";
      ok(await a.underBuddies("reject"), await a.underBuddies("reject", {}, admin)); await settled();
      if (heard.join() !== wanted || a.heard().join() !== wanted) failed.push(`${screen}; the rejection ${second}; heard: ${heard}; then: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("a page that is opened again while its rejection is being told is told last", async () => {
    for (const word of ["reactivate", "unsuspend"]) {
      const a = application(); ok(await a.decide({ status: "approved" })); await settled();
      ok(...await during(/notification_insert_unless_duplicate/, () => a.underBuddies("reject"), () => a.underBuddies(word, {}, admin))); await settled();
      assert.deepEqual([a.page()!.status, a.heard()], ["active", ["approved", "rejected", "approved"]], word);
    }
  });
  it("a page that is approved under Buddies while its rejection is being told is told last, whatever the application says", async () => {
    const failed: string[] = [], stores = /notification_insert_unless_duplicate/, looks = /FROM public\."notifications"/;
    for (const buddyAlready of [false, true]) for (const screen of ["Buddies", "application"]) for (const at of [looks, stores]) {
      const a = application(); ok(await a.apply()); if (buddyAlready) { ok(await a.decide({ status: "approved" })); await settled(); }
      ok(...await during(at, () => (screen === "Buddies" || buddyAlready ? a.underBuddies("reject") : a.decide({ status: "rejected" })), () => a.underBuddies("approve", {}, admin))); await settled();
      const heard = a.heard(); ok(await a.underBuddies("approve"), await a.underBuddies("approve", {}, admin)); await settled();
      if (a.page()!.status !== "active" || heard.at(-1) !== "approved" || a.heard().join() !== heard.join()) failed.push(`${JSON.stringify({ buddyAlready, screen, at: at === looks ? "before the look" : "before it is stored" })}: page ${a.page()!.status}; heard: ${heard}; then: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("an application that is rejected while its approval is being told is told last", async () => {
    const a = application(); ok(await a.apply());
    ok(...await during(/notification_insert_unless_duplicate/, () => a.decide({ status: "approved" }), () => a.decide({ status: "rejected", seenStatus: "approved" }, admin2))); await settled();
    assert.deepEqual([a.stored().status, a.heard().at(-1)], ["rejected", "rejected"], a.heard().join());
    const heard = a.heard(); ok(await a.decide({ status: "rejected" }), await a.decide({ status: "rejected" }, admin2)); await settled(); assert.deepEqual(a.heard(), heard);
  });
  it("somebody who applied again hears of the next rejection, also when their page did not get as far as waiting again", async () => {
    const failed: string[] = [];
    for (const screen of ["Buddies", "application"]) {
      const a = application(); ok(await a.apply(), await a.underBuddies("reject")); await settled(); assert.deepEqual(a.heard(), ["rejected"]);
      const half = await refusing(wrote("rent_buddy_profiles"), () => a.apply({ categories: ["food"] })); assert.equal(half.status, 500, got(half));
      assert.deepEqual([a.stored().status, a.page()!.status, a.page()!.admin_status], ["pending", "rejected", "rejected"]);
      const reject = (who = admin2) => (screen === "Buddies" ? a.underBuddies("reject", {}, who) : a.decide({ status: "rejected" }, who));
      ok(await reject()); await settled(); const heard = a.heard(); ok(await reject(), await reject(admin)); await settled();
      if (heard.join() !== "rejected,rejected" || a.heard().join() !== heard.join()) failed.push(`${screen}: heard: ${heard}; then: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("a wish that was rejected during a suspension is not approved by saving the page after it, and its approval later is told", async () => {
    const told = async (...all: Answer[]) => { ok(...all); await settled(); }, a = application(); ok(await a.apply()); await told(await a.decide({ status: "approved" }));
    await told(await a.apply({ categories: ["city", "food"] }), await a.underBuddies("suspend")); await told(await a.decide({ status: "rejected" })); await told(await a.underBuddies("reactivate"));
    assert.deepEqual([a.page()!.status, a.heard()], ["active", ["approved", "rejected"]]);
    await told(await a.apply({ categories: ["city", "museums"] })); await told(await a.underBuddies("approve"), await a.underBuddies("approve", {}, admin)); assert.deepEqual(a.heard(), ["approved", "rejected"], "the wish still waits");
    await told(await a.decide({ status: "approved" })); assert.deepEqual(a.heard(), ["approved", "rejected", "approved"]);
  });
  it("an approval under Buddies after a rejection whose answer was lost, or whose notice failed, comes with the next press", async () => {
    for (const way of ["answer", "notice"]) {
      const a = application(); ok(await a.apply(), await a.underBuddies("reject")); await settled();
      if (way === "answer") assert.equal((await losing(wrote("rent_buddy_profiles"), () => a.underBuddies("approve"))).status, 500); else ok(await refusing(/notification_insert_unless_duplicate/, () => a.underBuddies("approve")));
      await settled(); assert.deepEqual([a.page()!.status, a.heard()], ["active", ["rejected"]], way);
      ok(await a.underBuddies("approve"), await a.underBuddies("approve", {}, admin)); await settled(); assert.deepEqual(a.heard(), ["rejected", "approved"], way);
    }
  });
  it("a decision is written later than the time that is stored with the page, on the application as well", async () => {
    for (const status of ["rejected", "approved"]) {
      const a = application(); ok(await a.apply()); exec(`UPDATE rent_buddy_profiles SET updated_at=now()+interval '1 minute' WHERE user_id='${a.user}'`);
      const was = one<Row>(`SELECT updated_at AS at FROM rent_buddy_profiles WHERE user_id='${a.user}'`).at; ok(await a.decide({ status })); await settled();
      assert.deepEqual(one<Row>(`SELECT reviewed_at>'${was}' AS reviewed,updated_at>='${was}' AS updated FROM rent_buddy_applications WHERE id='${a.id}'`), { reviewed: true, updated: true }, status);
    }
  });
  it("a Buddy whose wish for more was rejected hears nothing when an administrator saves the open page again", async () => {
    const a = application(); ok(await a.decide({ status: "approved" })); await settled(); ok(await a.apply({ categories: ["city", "food"] }), await a.decide({ status: "rejected" })); await settled();
    for (const word of ["approve", "reactivate", "unsuspend"]) ok(await a.underBuddies(word), await a.underBuddies(word, {}, admin)); ok(await a.decide({ status: "rejected" })); await settled();
    assert.deepEqual([a.page()!.status, a.heard()], ["active", ["approved", "rejected"]]);
    ok(await a.decide({ status: "approved" })); await settled(); assert.deepEqual([a.page()!.categories, a.heard()], [["city", "food"], ["approved", "rejected", "approved"]], "the wish is granted after all");
  });
  it("a page that is open and saved again tells a Buddy nothing about a wish that still waits, and one that is opened after a review is told", async () => {
    const told = async (...all: Answer[]) => { ok(...all); await settled(); }, wish = async () => { const a = application(); ok(await a.apply()); await told(await a.decide({ status: "approved" })); await told(await a.apply({ categories: ["city", "food"] }), await a.decide({ status: "rejected" })); return a; };
    const failed: string[] = [];
    for (const [now, next] of [["pending", (a) => a.apply({ categories: ["city", "museums"] })], ["under_review", (a) => a.decide({ status: "under_review" })]] as [string, (a: ReturnType<typeof application>) => Promise<Answer>][]) {
      const a = await wish(); await told(await next(a)); assert.equal(a.stored().status, now);
      for (const word of ["approve", "reactivate", "unsuspend"]) await told(await a.underBuddies(word), await a.underBuddies(word, {}, admin));
      const saved = a.heard(); await told(await a.decide({ status: "approved" })); const granted = a.heard(); await told(await a.decide({ status: "approved" }, admin2), await a.underBuddies("approve"));
      if (saved.join() !== "approved,rejected" || granted.join() !== "approved,rejected,approved" || a.heard().join() !== granted.join()) failed.push(`${now}: heard: ${saved}; granted: ${granted}; then: ${a.heard()}`);
    }
    const a = await wish(), id = a.page()!.id;
    exec(`UPDATE rent_buddy_profiles SET display_name='Synthetic Buddy',bio='A synthetic person who shows the old town on foot.',hourly_rate_usd=40,cover_photo_url='https://example.invalid/a.jpg',preferred_meetup_zones=ARRAY['Main Square'],
        availability_blocks='[{"day":"mon"}]',policy_accepted=true WHERE id='${id}'; INSERT INTO buddy_services(buddy_id,title,category,is_active) VALUES('${id}','Walk','local_guide',true)`);
    await told(await call(a.user, "POST", "/rent-a-buddy/me/profile/pause", {}), await call(a.user, "POST", "/rent-a-buddy/me/profile/submit", { acceptSafety: true, acceptBoundaries: true }));
    assert.deepEqual([a.page()!.status, a.page()!.admin_status], ["pending", "pending_review"]);
    await told(await a.underBuddies("approve")); const opened = a.heard(); await told(await a.underBuddies("approve"), await a.underBuddies("approve", {}, admin));
    if (a.page()!.status !== "active" || opened.join() !== "approved,rejected,approved" || a.heard().join() !== opened.join()) failed.push(`sent for review: heard: ${opened}; then: ${a.heard()}`);
    assert.deepEqual(failed, []);
  });
  it("two administrators who reject at one moment, on one screen or on both, tell it once", async () => {
    const store = /notification_insert_unless_duplicate/, failed: string[] = [];
    for (const before of ["waits", "was rejected before"]) for (const [one, two] of [["application", "Buddies"], ["Buddies", "application"], ["application", "application"], ["Buddies", "Buddies"]]) {
      const a = application(), press = (screen: string, who: string) => (screen === "Buddies" ? a.underBuddies("reject", {}, who) : a.decide({ status: "rejected" }, who)); ok(await a.apply());
      if (before !== "waits") { ok(await a.decide({ status: "rejected" })); await settled(); ok(await a.apply()); }
      const had = a.heard().length; let second: Promise<Answer> | undefined;
      const [first] = await during(store, () => press(one!, admin), () => (second = press(two!, admin2))); ok(first, await second!); await settled();
      if (a.heard().length !== had + 1) failed.push(`${before}; ${one} and ${two}: ${a.heard()}`);
      // The first one waits before it looks what the person heard, until the second one has told them.
      const b = application(), again = (screen: string, who: string) => (screen === "Buddies" ? b.underBuddies("reject", {}, who) : b.decide({ status: "rejected" }, who)); ok(await b.apply());
      if (before !== "waits") { ok(await b.decide({ status: "rejected" })); await settled(); ok(await b.apply()); }
      const all = await during(/FROM public\."notifications"/, () => again(one!, admin), () => again(two!, admin2)); ok(...all); await settled();
      if (b.heard().length !== had + 1) failed.push(`${before}; ${two} is told while ${one} waits: ${b.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("what happens to a rejected page beside the decisions does not make the same rejection news", async () => {
    type A = ReturnType<typeof application>;
    const told = async (...all: Answer[]) => { ok(...all); await settled(); }, review = (a: A) => a.decide({ status: "under_review" }), saves = (a: A) => call(a.user, "PATCH", "/rent-a-buddy/me/profile", { bio: "I know every small street here." });
    const failed: string[] = [];
    for (const first of [["Buddies"], ["application", "Buddies"], ["Buddies", "application"]]) for (const look of [true, false]) {
      const a = application(); ok(await a.apply());
      for (const screen of first) await told(await (screen === "Buddies" ? a.underBuddies("reject") : a.decide({ status: "rejected" })));
      await told(await saves(a)); if (look) await told(await review(a)); await told(await saves(a));
      for (const who of [admin, admin2]) await told(await a.underBuddies("reject", {}, who), await a.decide({ status: "rejected" }, who), await saves(a));
      if (a.heard().join() !== "rejected") failed.push(`${first}; looked at again: ${look}; heard: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("a rejection after another look that reached nobody is told by the next one, on whichever screen", async () => {
    const failed: string[] = [], told = async (...all: Answer[]) => { ok(...all); await settled(); };
    for (const why of ["its answer was lost", "its notice could not be stored"]) for (const screens of [["application", "Buddies"], ["Buddies", "application"]]) {
      const a = application(); ok(await a.apply()); await told(await a.decide({ status: "rejected" })); await told(await a.decide({ status: "under_review" })); const no = () => a.underBuddies("reject");
      if (why === "its answer was lost") assert.equal((await losing(saved("rent_buddy_profiles"), no)).status, 500); else await told(await refusing(/notification_insert_unless_duplicate/, no));
      assert.deepEqual(a.heard(), ["rejected"]);
      for (const who of [admin, admin2]) for (const screen of screens) await told(await (screen === "Buddies" ? a.underBuddies("reject", {}, who) : a.decide({ status: "rejected" }, who)));
      if (a.heard().join() !== "rejected,rejected") failed.push(`${why}; next on ${screens[0]}; heard: ${a.heard()}`);
    }
    assert.deepEqual(failed, []);
  });
  it("a notice from before they said which decision they are about is not repeated, and does not hide a new decision", async () => {
    const plain = (a: ReturnType<typeof application>) => exec(`UPDATE notifications SET metadata='{}' WHERE user_id='${a.user}'`), told = async (...all: Answer[]) => { ok(...all); await settled(); };
    const a = application(); ok(await a.apply()); await told(await a.decide({ status: "rejected" })); plain(a);
    await told(await a.decide({ status: "rejected" }), await a.underBuddies("reject"), await a.decide({ status: "rejected" }, admin2)); assert.deepEqual(a.heard(), ["rejected"]);
    ok(await a.apply()); await told(await a.decide({ status: "rejected" })); assert.deepEqual(a.heard(), ["rejected", "rejected"]);
    const b = application(); await told(await b.decide({ status: "approved" })); plain(b); assert.equal((await losing(saved("rent_buddy_profiles"), () => b.underBuddies("reject"))).status, 500);
    await told(await b.underBuddies("reject")); await told(await b.underBuddies("reject")); assert.deepEqual(b.heard(), ["approved", "rejected"]);
  });
  it("applying again ends the rejection that was there, and not one that a colleague gives at that moment", async () => {
    const failed: string[] = [], page = (a: ReturnType<typeof application>) => `${a.stored().status}, page ${a.page()!.status}/${a.page()!.admin_status}`;
    for (const start of ["waits", "rejected as application", "rejected under Buddies"]) for (const screen of ["Buddies", "application"]) {
      const a = application(); ok(await a.apply()); if (start !== "waits") ok(start.endsWith("Buddies") ? await a.underBuddies("reject") : await a.decide({ status: "rejected" })); await settled();
      const reject = () => (screen === "Buddies" ? a.underBuddies("reject") : a.decide({ status: "rejected" }, admin2));
      const opens = async () => { if (start.endsWith("Buddies")) ok(await a.underBuddies("reactivate")); return reject(); }; // and then it is another rejection
      ok(...await during(saved("rent_buddy_profiles"), () => a.apply({ categories: ["food"] }), opens)); await settled();
      const wanted = screen === "Buddies" ? "pending, page rejected/rejected" : start.endsWith("Buddies") ? "rejected, page active/active" : "rejected, page rejected/active";
      if (page(a) !== wanted) failed.push(`${start}; at that moment on ${screen}: ${page(a)}`);
      if (screen === "Buddies") conflict(await a.decide({ status: "approved" }), /Reactivate/);
      else { ok(await a.apply({ categories: ["food"] })); if (!start.endsWith("Buddies") && page(a) !== "pending, page pending/active") failed.push(`${start}; applied once more: ${page(a)}`); }
    }
    assert.deepEqual(failed, []);
    const b = buddy("pending", "rejected"), old = application(b.user, "pending", b.city); ok(await old.apply({ categories: ["food"] })); assert.deepEqual(b.stored(), ["pending", "active", false], "half of an earlier rejection was still there");
    for (const start of ["Buddies", "application"]) { // something else is saved on the page at that moment, which is no decision
      const saves = application(); ok(await saves.apply(), start === "Buddies" ? await saves.underBuddies("reject") : await saves.decide({ status: "rejected" })); await settled();
      const [again] = await during(wrote("rent_buddy_profiles"), () => saves.apply({ categories: ["food"] }), async () => exec(`UPDATE rent_buddy_profiles SET bio='Another text.',updated_at=now() WHERE user_id='${saves.user}'`)); ok(again);
      assert.equal(page(saves), "pending, page pending/active", start); ok(await saves.decide({ status: "approved" })); assert.equal(saves.page()!.status, "active", start);
    }
  });
  it("a rejection under Buddies stays when the application is rejected as well, and is never taken back without a word", async () => {
    const failed: string[] = [], page = (a: ReturnType<typeof application>) => [a.page()!.status, a.page()!.admin_status];
    for (const first of ["Buddies", "application", "application, and opened since"]) for (const seen of [true, false]) {
      const a = application(), why = `${first}; seen: ${seen}`, look = async (status: string) => (seen ? a.shown(status) : {}); ok(await a.apply());
      if (first === "Buddies") ok(await a.underBuddies("reject"), await a.decide({ status: "rejected" }));
      else { ok(await a.decide({ status: "rejected" })); if (first !== "application") ok(await a.underBuddies("reactivate")); ok(await a.underBuddies("reject")); }
      assert.deepEqual(page(a), ["rejected", "rejected"], why);
      const looked = await a.decide({ status: "under_review", ...await look("rejected") });
      if (looked.status !== 200 || !/stays rejected/.test(String(looked.body.message)) || page(a).join() !== "rejected,rejected") { failed.push(`${why}: Under review: ${got(looked)} ${page(a)}`); continue; }
      conflict(await a.decide({ status: "approved", ...await look("under_review") }), /Reactivate/);
      ok(await a.underBuddies("reactivate"), await a.decide({ status: "approved", ...await look("under_review") })); assert.deepEqual(page(a), ["active", "active"], why);
    }
    const again = application(); ok(await again.apply(), await again.underBuddies("reject"), await again.apply({ categories: ["food"] }), await again.decide({ status: "rejected" }));
    const looked = await again.decide({ status: "under_review" }); ok(looked);
    if (looked.body.message !== undefined || page(again).join() !== "pending,active") failed.push(`sent again, and only the application was rejected since: ${got(looked)} ${page(again)}`);
    const all = application(); ok(await all.apply(), await all.underBuddies("reject"), await all.decide({ status: "rejected" }));
    const opened = await all.decide({ status: "approved", ...await all.shown("rejected") }); ok(opened); assert.deepEqual(page(all), ["active", "active"]);
    if (!/rejected under Buddies/.test(String(opened.body.message))) failed.push(`approving the rejected application: ${got(opened)}`);
    assert.deepEqual(failed, []);
  });
  it("a page that was rejected under Buddies while the application waits stays rejected until Reactivate", async () => {
    for (const before of ["pending", "under_review"]) for (const seen of [{ seenStatus: before }, {}]) {
      const a = application(); ok(await a.apply()); if (before !== "pending") ok(await a.decide({ status: before }));
      ok(await a.underBuddies("reject")); const page = () => [a.page()!.status, a.page()!.admin_status], approve = (more: Row = seen) => a.decide({ status: "approved", ...more });
      conflict(await approve(), /Reactivate/); assert.deepEqual([a.stored().status, page(), actions(a.id, "status_changed_to_approved")], [before, ["rejected", "rejected"], 0]);
      const looked = await a.decide({ status: "under_review", ...seen }); ok(looked); assert.match(String(looked.body.message), /stays rejected/);
      assert.deepEqual([a.stored().status, page()], ["under_review", ["rejected", "rejected"]], "Under review does not take the rejection away");
      conflict(await approve({ seenStatus: "under_review" }), /Reactivate/); await settled(); assert.deepEqual([page(), a.heard(), a.trusted()], [["rejected", "rejected"], ["rejected"], 0]);
      ok(await a.underBuddies("reactivate"), await approve({ seenStatus: "under_review" })); await settled(); assert.deepEqual([page(), a.heard()], [["active", "active"], ["rejected", "approved"]]);
    }
    const c = application(); ok(await c.apply(), await c.decide({ status: "rejected" }), await c.decide({ status: "under_review" })); assert.equal(c.page()!.status, "pending", "a rejection of the application itself is looked at once more");
    const b = buddy("rejected", "active"), a = application(b.user, "rejected", b.city), [late, no] = await during(saved("rent_buddy_profiles"), () => a.decide({ status: "approved", seenStatus: "rejected" }), () => b.admin("reject", admin2));
    ok(no); conflict(late, /rejected the page meanwhile/); assert.deepEqual(b.stored(), ["rejected", "rejected", false], "nor when it comes at this moment");
  });
}

/** With 4485: the decision, the page and the record are stored together, or not at all. */
function oneStep(companion: boolean) {
  const all = (a: ReturnType<typeof application>) => rows(`SELECT to_jsonb(a) AS app,(SELECT to_jsonb(p) FROM rent_buddy_profiles p WHERE p.user_id=a.user_id) AS page,
    (SELECT jsonb_agg(r ORDER BY r.id) FROM rent_buddy_admin_actions r WHERE r.target_id=a.id::text) AS records FROM rent_buddy_applications a WHERE a.id='${a.id}'`)[0];
  const records = (a: ReturnType<typeof application>) => rows(`SELECT admin_id,action,notes FROM rent_buddy_admin_actions WHERE target_id='${a.id}' ORDER BY created_at,id`);
  const entry = (who: string | null, status: string, notes: string | null = null) => ({ admin_id: who, action: `status_changed_to_${status}`, notes });
  const underBuddies = (a: ReturnType<typeof application>, word: string, body: Row = {}) => call(admin2, "POST", `/rent-a-buddy/admin/buddies/${a.page()!.id}/${word}`, body);
  const bio = async (a: ReturnType<typeof application>) => ok(await call(a.user, "PATCH", "/rent-a-buddy/me/profile", { bio: "I know every small street here." }));
  /** Approved by the first administrator, who gave [city], on a server without 4485. `page` and `record`: whether they were stored. */
  const before = (page: "missing" | "pending" | "open", record = false, categories = ["city", "food"]) => {
    const a = application(undefined, "approved", undefined, categories), status = page === "open" ? "active" : "pending";
    exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=date_trunc('milliseconds',now()-interval '3 days'),updated_at=now()-interval '3 days',review_notes='Good answers.' WHERE id='${a.id}'`);
    if (page !== "missing") exec(`INSERT INTO rent_buddy_profiles(user_id,city,categories,languages,status,admin_status,updated_at) VALUES('${a.user}','${a.city}',ARRAY['city'],ARRAY['en'],'${status}','active',now()-interval '3 days')`);
    if (record) exec(`INSERT INTO rent_buddy_admin_actions(admin_id,target_type,target_id,action,notes,created_at) VALUES('${admin}','application','${a.id}','status_changed_to_approved','Good answers.',now()-interval '2 days')`);
    return a;
  };
  const first = () => entry(admin, "approved", "Good answers."), SEEN = [{ seenStatus: "pending" }, {}, { seenStatus: "approved" }];

  it("a write that fails, at any of the three places, leaves nothing behind, and the same press again is one decision", async () => {
    const start: Record<string, () => Promise<ReturnType<typeof application>>> = {
      "without a page": async () => application(),
      "with a waiting page": async () => { const a = application(); ok(await a.apply()); return a; },
      "rejected before": async () => { const a = application(); ok(await a.apply(), await a.decide({ status: "rejected" }, admin2)); return a; },
      "a Buddy who asks for more": async () => { const a = application(); ok(await a.decide({ status: "approved" }, admin2), await a.apply({ categories: ["city", "food"], city: town() })); return a; },
    };
    for (const [name, make] of Object.entries(start)) for (const status of ["approved", "rejected", "under_review"]) for (const table of HELD) {
      const a = await make(); await settled();
      if (a.stored().status === status) continue;
      const was = all(a), had = records(a).length, told = a.told(), why = JSON.stringify([name, status, table]), page = a.page(), press = () => a.decide({ status, reviewNotes: "In my words." });
      exec(`UPDATE notifications SET created_at=now()-interval '3 days' WHERE user_id='${a.user}'`);
      const moves = status === "approved" || page?.status === (status === "rejected" ? "pending" : "rejected"); // whether the page is written at all
      const failed = await refusing(saved(table), press); await settled();
      if (table === "rent_buddy_profiles" && !moves) { ok(failed); assert.equal(records(a).length, had + 1, why); continue; }
      assert.equal(failed.status, 500, why + got(failed));
      assert.deepEqual([all(a), a.told()], [was, told], why);
      ok(await press(), await press()); await settled();
      assert.deepEqual([a.stored().status, records(a).length, records(a).at(-1)], [status, had + 1, entry(admin, status, "In my words.")], why);
      if (status === "approved") { const now = one<Row>(`SELECT city,categories,languages,status::text,admin_status FROM rent_buddy_profiles WHERE user_id='${a.user}'`), asked = one<Row>(`SELECT city,categories,languages FROM rent_buddy_applications WHERE id='${a.id}'`); assert.deepEqual(now, { ...asked, status: "active", admin_status: "active" }, why); }
      assert.equal(a.told(), told + (status === "rejected" || (status === "approved" && page?.status !== "active") ? 1 : 0), why);
    }
  });
  it("of two administrators at once one decides, in both orders, whoever waits for the other", async () => {
    for (const [mine, theirs] of [["approved", "rejected"], ["rejected", "approved"], ["approved", "approved"], ["rejected", "rejected"], ["under_review", "approved"]] as const) for (const waits of [false, true]) {
      const a = application(), why = JSON.stringify([mine, theirs, waits]); ok(await a.apply());
      let late: Answer;
      if (!waits) { const [answer, other] = await during(wrote("rent_buddy_applications"), () => a.decide({ status: mine }), () => a.decide({ status: theirs }, admin2)); ok(other); late = answer; }
      else { // theirs has written and is not over: mine waits for it in the database
        const c = new pg.Client(urlOf(scalar("SELECT current_database()")!)); await c.connect();
        try {
          const state = (await c.query("SELECT public.rab_decide_application($1)->'state' AS s", [a.id])).rows[0].s;
          await c.query("BEGIN");
          const page = theirs === "approved" ? { city: a.city, categories: ["city"], languages: ["en"], status: "active", admin_status: "active" } : { status: "rejected" };
          assert.equal((await c.query("SELECT public.rab_decide_application($1,$2,$3)->>'outcome' AS o", [a.id, state, { admin_id: admin2, status: theirs, notes: null, decide: true, record: true, page }])).rows[0].o, "stored");
          let done = false; const answer = a.decide({ status: mine }).finally(() => { done = true; });
          while (!done && scalar("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0)") !== "t") await new Promise((next) => setTimeout(next, 5));
          assert.equal(done, false, `${why}: the second did not wait`);
          await c.query("COMMIT"); late = await answer;
        } finally { await c.end(); }
      }
      if (mine === theirs) ok(late); else conflict(late, new RegExp(theirs));
      await settled();
      assert.deepEqual([a.stored().status, a.page()!.status, records(a)], [theirs, theirs === "approved" ? "active" : "rejected", [entry(admin2, theirs)]], why);
    }
    const a = application(undefined, "pending", undefined, ["city", "food"]), only = (c: string, who: string) => a.decide({ status: "approved", approvedCategories: [c] }, who);
    const [late, quick] = await during(wrote("rent_buddy_applications"), () => only("city", admin), () => only("food", admin2));
    ok(quick); conflict(late, /other categories/); assert.deepEqual([a.page()!.categories, records(a).length], [["food"], 1]);
  });
  if (!companion) it("original 4485 refuses a repair that could lose its notice, with or without a note", async () => {
    for (const page of ["missing", "pending"] as const) {
      const a = before(page), was = all(a);
      for (const who of [admin2, admin]) {
        upgradeRequired(await a.decide({ status: "approved" }, who));
        upgradeRequired(await a.decide({ status: "approved", reviewNotes: "I agree." }, who));
      }
      await settled();
      assert.deepEqual([all(a), a.heard(), a.trusted()], [was, [], 0]);
    }
  });
  if (companion) it("an approval from before without its page is finished by the next press, with the words of whoever made it, once", async () => {
    for (const page of ["missing", "pending"] as const) for (const seen of SEEN) for (const only of [undefined, ["food"]]) {
      const a = before(page), press = (who: string) => a.decide({ status: "approved", ...seen, ...(only ? { approvedCategories: only } : {}) }, who), why = JSON.stringify([page, seen, only]);
      ok(...await during(saved("rent_buddy_profiles"), () => press(admin), () => press(admin2)), await press(admin2)); await settled();
      assert.deepEqual([a.page()!.status, a.page()!.categories, records(a), a.told(), a.trusted()], ["active", only ?? ["city", "food"], [first()], 1, 1], why);
    }
    const a = before("missing"); ok(await a.decide({ status: "approved", reviewNotes: "I agree." }, admin2));
    assert.deepEqual(records(a), [first(), entry(admin2, "approved", "I agree.")], "words of their own are a decision of their own, and the first one is not lost");
  });
  if (companion) it("an approval from before that is finished now is news, also when the answer to that press was lost", async () => {
    for (const page of ["missing", "pending"] as const) {
      const a = before(page), press = (who: string) => a.decide({ status: "approved" }, who); assert.equal((await losing(saved("rent_buddy_profiles"), () => press(admin))).status, 500); await settled(); assert.deepEqual(a.heard(), []);
      ok(await press(admin2), await press(admin)); await settled(); assert.deepEqual([a.page()!.status, records(a), a.heard(), a.trusted()], ["active", [first()], ["approved"], 1], page);
    }
  });
  it("an approval from before without its record never changes the categories of an open page, also when the Buddy saved it since", async () => {
    for (const touched of [false, true]) for (const seen of SEEN) {
      const a = before("open"), why = JSON.stringify([touched, seen]); if (touched) await bio(a);
      const was = all(a), no = await a.decide({ status: "approved", ...seen }, admin2);
      conflict(no, /under Buddies/); assert.deepEqual(all(a), was, "whether [city] was chosen or left over is stored nowhere");
      if (seen.seenStatus === "pending") { conflict(await a.decide({ status: "approved", approvedCategories: ["city", "food"], ...seen }, admin2), /under Buddies/); assert.deepEqual(all(a), was); }
      ok(await a.decide({ status: "approved", approvedCategories: ["city"], ...seen }, admin2), await a.decide({ status: "approved", ...seen }, admin2));
      assert.deepEqual([a.page()!.categories, records(a)], [["city"], [first()]], why);
      const same = before("open", false, ["city"]); if (touched) await bio(same);
      ok(await same.decide({ status: "approved", ...seen }, admin2), await same.decide({ status: "approved", ...seen }, admin2));
      assert.deepEqual([same.page()!.categories, records(same)], [["city"], [first()]], "what was asked for is what the page has: nothing to guess");
    }
    const a = before("open"); ok(await a.decide({ status: "approved", approvedCategories: ["city", "food"], seenStatus: "approved" }, admin2)); await settled();
    assert.deepEqual([a.page()!.categories, records(a), a.told()], [["city", "food"], [first(), entry(admin2, "approved")], 0], "whoever has seen the approval and names categories decides anew");
  });
  it("a decision from before without its record gets it before another one replaces it", async () => {
    for (const status of ["rejected", "under_review"]) {
      const a = before("pending"); ok(await a.decide({ status, reviewNotes: "A second look." }, admin2), await a.decide({ status }, admin2));
      assert.deepEqual([a.stored().status, records(a)], [status, [first(), entry(admin2, status, "A second look.")]]);
    }
    const a = before("open", true); ok(await a.decide({ status: "rejected" }, admin2));
    assert.deepEqual(records(a), [first(), entry(admin2, "rejected")], "one that is on record is not written again");
  });
  it("an approval from before whose page was closed since stays closed, and nothing is written", async () => {
    for (const [set, why] of [["status='suspended',admin_status='disabled'", /suspended/], ["risk_hold=true", /on hold/], ["status='rejected',admin_status='rejected',updated_at=now()", /the page was rejected/]] as const) for (const seen of SEEN.slice(0, 2)) {
      const a = before("pending"); exec(`UPDATE rent_buddy_profiles SET ${set} WHERE user_id='${a.user}'`);
      const was = all(a); conflict(await a.decide({ status: "approved", ...seen }, admin2), why); assert.deepEqual(all(a), was);
      ok(await underBuddies(a, "reactivate", set.includes("hold") ? { riskHold: true } : {}));
      ok(await a.decide({ status: "approved", approvedCategories: ["city"], ...seen }, admin2)); assert.deepEqual([a.page()!.status, records(a)], ["active", [first()]]);
    }
    const a = before("pending"), open = (who: string) => a.decide({ status: "approved", seenStatus: "approved" }, who); ok(await underBuddies(a, "reject"));
    if (!companion) {
      const was = all(a);
      upgradeRequired(await open(admin));
      assert.deepEqual(all(a), was);
      return;
    }
    ok(...await during(saved("rent_buddy_profiles"), () => open(admin), () => open(admin2)), await open(admin));
    assert.deepEqual([a.page()!.status, records(a)], ["active", [first(), entry(admin2, "approved")]], "opening a page that a colleague rejected is a decision of its own");
  });
  it("a page that was rejected under Buddies while the application waits is not opened by an approval", async () => {
    for (const seen of SEEN.slice(0, 2)) {
      const a = application(), press = () => a.decide({ status: "approved", ...seen }); ok(await a.apply(), await underBuddies(a, "reject"));
      const was = all(a); conflict(await press(), /Reactivate/); assert.deepEqual(all(a), was);
      ok(await underBuddies(a, "reactivate"), await press()); assert.deepEqual([a.stored().status, a.page()!.status, records(a).length], ["approved", "active", 1]);
      const heard = () => Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${a.user}' AND event_type='rent_buddy.application_approved'`));
      await settled(); assert.deepEqual([heard(), a.trusted()], [1, 1], "the approval is told although Reactivate had opened the page"); ok(await press()); await settled(); assert.equal(heard(), 1, "and once");
    }
    const b = buddy("rejected", "active"), a = application(b.user, "rejected", b.city), [late, no] = await during(saved("rent_buddy_profiles"), () => a.decide({ status: "approved", seenStatus: "rejected" }), () => b.admin("reject", admin2));
    ok(no); conflict(late, /rejected the page meanwhile/); await settled(); assert.deepEqual([a.stored().status, b.stored(), actions(a.id), a.trusted()], ["rejected", ["rejected", "rejected", false], 0, 0]);
  });
  it("a Buddy who saves their page while it is approved for more loses nothing, and the approval arrives", async () => {
    const a = application(); ok(await a.decide({ status: "approved" }), await a.apply({ categories: ["city", "food"], languages: ["en", "fr"] }));
    const [done] = await during(saved("rent_buddy_profiles"), () => a.decide({ status: "approved", seenStatus: "pending" }), () => bio(a));
    ok(done); assert.deepEqual(one(`SELECT bio,categories,languages FROM rent_buddy_profiles WHERE user_id='${a.user}'`), { bio: "I know every small street here.", categories: ["city", "food"], languages: ["en", "fr"] });
    assert.equal(actions(a.id, "status_changed_to_approved"), 2);
  });
}

// ── The city rollout ─────────────────────────────────────────────────────────

function rollout(status: string, qa = false) {
  const city = town(status), id = scalar(`SELECT id FROM rent_buddy_city_rollouts WHERE city='${city}'`)!;
  const items = rows<{ c: string }>("SELECT column_name AS c FROM information_schema.columns WHERE table_schema='public' AND table_name='rent_buddy_launch_checklists' AND data_type='boolean'").map((r) => r.c);
  exec(`INSERT INTO rent_buddy_launch_checklists(city_rollout_id,checklist_status,${items.join(",")}) VALUES('${id}','${qa ? "passed" : "pending"}',${items.map(() => qa)})`);
  return { id, city, press: (what: string, body: Row = {}, who = admin) => call(who, "POST", `/admin/rent-buddy/rollout/cities/${id}/${what}`, body),
    set: (state: string) => call(admin2, "PATCH", `/rent-a-buddy/admin/city-status/${encodeURIComponent(city)}`, { status: state }),
    stored: () => scalar(`SELECT status FROM rent_buddy_city_rollouts WHERE id='${id}'`),
    log: () => rows<{ a: string }>(`SELECT action AS a FROM rent_buddy_launch_audit_logs WHERE city_rollout_id='${id}' ORDER BY created_at,id`).map((r) => r.a) };
}
function rollouts() {
  const cities = wrote("rent_buddy_city_rollouts");
  it("a late Advance or Resume does not open a city that was paused or suspended in between", async () => {
    const a = rollout("internal_testing");
    const [late, first] = await during(cities, () => a.press("advance-status", { fromStatus: "internal_testing" }), () => a.press("pause", { reason: "incident" }, admin2));
    ok(first); assert.equal(a.stored(), "paused"); conflict(late, /paused/);
    assert.deepEqual(a.log(), ["city_paused"]);
    const b = rollout("beta_testing");
    ok(await b.press("pause"));
    const [resumed, suspended] = await during(cities, () => b.press("resume"), () => b.set("suspended"));
    ok(suspended); assert.equal(b.stored(), "suspended"); conflict(resumed, /suspended/);
    assert.deepEqual(b.log(), ["city_paused"]);
  });
  it("two Advances at once are one step, and a repeat after a lost reply is the same step", async () => {
    const a = rollout("waitlist_only"), step = (who = admin) => a.press("advance-status", { fromStatus: "waitlist_only" }, who);
    const both = await during(cities, () => step(), () => step(admin2));
    ok(...both, await step());
    for (const r of both) assert.deepEqual([r.body.fromStatus, r.body.toStatus], ["waitlist_only", "buddy_applications_open"]);
    assert.deepEqual([a.stored(), a.log()], ["buddy_applications_open", ["city_status_advanced"]]);
    const old = rollout("waitlist_only"), [late, first] = await during(cities, () => old.press("advance-status"), () => old.press("advance-status", {}, admin2));
    ok(first); assert.equal(late.status, 409, got(late)); assert.equal(old.stored(), "buddy_applications_open");
    const far = rollout("beta_testing");
    conflict(await far.press("advance-status", { fromStatus: "waitlist_only", overrideReason: "launch" }), /beta testing/);
    assert.deepEqual([far.stored(), far.log()], ["beta_testing", []], "an old screen does not open a city");
  });
  it("Resume goes back to where the city was, and never past the QA checklist", async () => {
    for (const sent of [{}, { resumeStatus: "public_mvp" }]) {
      const a = rollout("beta_testing");
      ok(await a.press("pause"));
      const back = await a.press("resume", sent);
      assert.deepEqual([back.status, back.body.toStatus, a.stored()], [200, "beta_testing", "beta_testing"], got(back));
      ok(await a.press("resume", sent));
      assert.deepEqual(a.log(), ["city_paused", "city_resumed"], "a repeat is the same Resume");
    }
    const lower = rollout("beta_testing");
    ok(await lower.press("pause"), await lower.press("resume", { resumeStatus: "waitlist_only" }));
    assert.equal(lower.stored(), "waitlist_only");
    const shut = rollout("public_mvp", false);
    ok(await shut.press("pause"));
    const stopped = await shut.press("resume");
    assert.deepEqual([stopped.status, stopped.body.error, shut.stored()], [409, "qa_not_passed", "paused"], got(stopped));
    ok(await shut.press("resume", { overrideReason: "The incident is over." }));
    assert.deepEqual([shut.stored(), shut.log()], ["public_mvp", ["city_paused", "qa_override", "city_resumed"]]);
    const passed = rollout("public_mvp", true);
    ok(await passed.press("pause"), await passed.press("resume", { resumeStatus: "public_mvp" }));
    assert.equal(passed.stored(), "public_mvp");
  });
  it("a city whose earlier status is not known is asked for one", async () => {
    const a = rollout("paused");
    const asked = await a.press("resume");
    assert.deepEqual([asked.status, asked.body.error, a.stored()], [409, "resume_status_needed", "paused"], got(asked));
    assert.equal((await a.press("resume", { resumeStatus: "wide_open" })).status, 400);
    assert.equal((await a.press("resume", { resumeStatus: "public_mvp", chosen: true })).body.error, "qa_not_passed");
    ok(await a.press("resume", { resumeStatus: "internal_testing" }));
    assert.equal(a.stored(), "internal_testing");
    const stale = rollout("beta_testing"); // paused here, opened elsewhere, and paused elsewhere: the old record says nothing about this pause
    ok(await stale.press("pause"), await stale.set("waitlist_only"), await stale.set("paused"));
    exec(`UPDATE rent_buddy_launch_audit_logs SET created_at=now()-interval '1 day',metadata='{}' WHERE city_rollout_id='${stale.id}'`);
    assert.equal((await stale.press("resume")).body.error, "resume_status_needed");
    const passed = rollout("beta_testing", true); // an earlier app always asks for public_mvp: that is no choice
    ok(await passed.set("paused"));
    const early = await passed.press("resume", { resumeStatus: "public_mvp" });
    assert.deepEqual([early.status, early.body.error, passed.stored()], [409, "resume_status_needed", "paused"], got(early));
    ok(await passed.press("resume", { resumeStatus: "public_mvp", chosen: true }));
    assert.equal(passed.stored(), "public_mvp");
  });
  it("a Resume is about the pause it was pressed for, not about a later one", async () => {
    const a = rollout("beta_testing");
    ok(await a.press("pause"));
    const [late, again] = await during(cities, () => a.press("resume"), async () => { ok(await a.press("resume", {}, admin2)); return a.press("pause", { reason: "a new incident" }, admin2); });
    ok(again); assert.equal(a.stored(), "paused"); conflict(late, /paused/);
    ok(await a.press("resume")); assert.equal(a.stored(), "beta_testing");
  });
  it("Pause does not lift a suspension, and twice is one pause", async () => {
    for (const status of ["suspended", "disabled"]) {
      const a = rollout(status);
      conflict(await a.press("pause"), new RegExp(status));
      assert.deepEqual([a.stored(), a.log()], [status, []]);
    }
    const b = rollout("internal_testing"), both = await during(cities, () => b.press("pause"), () => b.press("pause", {}, admin2));
    ok(...both, await b.press("pause"));
    assert.deepEqual([b.stored(), b.log()], ["paused", ["city_paused"]]);
    ok(await b.press("resume"));
    assert.equal(b.stored(), "internal_testing", "a second Pause does not hide where it was");
    const c = rollout("internal_testing"), [late] = await during(cities, () => c.press("pause"), () => c.press("advance-status", {}, admin2));
    ok(late); assert.equal(c.stored(), "paused", "a pause holds, whatever came in between");
    ok(await c.press("resume")); assert.equal(c.stored(), "beta_testing");
  });
}

// ── Reviews and packages ─────────────────────────────────────────────────────

function review(status = "pending_moderation") {
  const b = buddy(), k = booking(b, "completed"), id = randomUUID();
  exec(`BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,body,moderation_status,is_public,blind_until)
    VALUES('${id}','${k.id}','${k.traveler}','${b.user}','traveler',1,'synthetic text','${status}',${status === "approved"},now()-interval '1 hour'); COMMIT;`);
  return { id, say: (word: string, seenStatus?: string, who = admin) => call(who, "POST", `/rent-a-buddy/admin/reviews/${id}/${word}`, seenStatus ? { seenStatus } : {}),
    stored: () => Object.values(one<Row>(`SELECT moderation_status,is_public FROM rent_buddy_reviews WHERE id='${id}'`)) };
}
function reviews() {
  it("a rejected review does not become public by a colleague's late approval, at once or from an old list", async () => {
    for (const seen of ["pending_moderation", undefined]) {
      const a = review(), [late, first] = await during(wrote("rent_buddy_reviews"), () => a.say("approve", seen), () => a.say("reject", seen, admin2));
      ok(first); assert.deepEqual(a.stored(), ["rejected", false]); conflict(late, /rejected/);
      const b = review();
      ok(await b.say("reject", seen, admin2));
      conflict(await b.say("approve", seen), /rejected/);
      assert.deepEqual([b.stored(), actions(b.id, "review_approved")], [["rejected", false], 0]);
    }
  });
  it("whoever has seen the rejection can still approve, and the reverse", async () => {
    const a = review();
    ok(await a.say("reject", "pending_moderation"), await a.say("approve", "rejected"));
    assert.equal(a.stored()[0], "approved");
    conflict(await a.say("reject", "pending_moderation", admin2), /approved/);
    ok(await a.say("reject", "approved"));
    assert.deepEqual(a.stored(), ["rejected", false]);
  });
  it("the same decision again is one decision", async () => {
    for (const [word, action] of [["approve", "review_approved"], ["reject", "review_rejected"]] as const) {
      const a = review(), both = await during(wrote("rent_buddy_reviews"), () => a.say(word, "pending_moderation"), () => a.say(word, "pending_moderation", admin2));
      ok(...both, await a.say(word, "pending_moderation"), await a.say(word));
      assert.equal(actions(a.id, action), 1);
    }
  });
}
function packages() {
  const pack = () => { const b = buddy(), id = randomUUID();
    exec(`INSERT INTO rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,admin_review_status,is_active) VALUES('${id}','${b.id}','Evening walk','city',2,80,'pending',true)`);
    return { id, b, say: (word: string, who = admin) => call(who, "POST", `/rent-a-buddy/admin/packages/${id}/${word}`, {}),
      stored: () => Object.values(one<Row>(`SELECT admin_review_status,is_active FROM rent_buddy_packages WHERE id='${id}'`)) }; };
  it("a package that was disabled is not approved by a late answer", async () => {
    const a = pack(), [late, first] = await during(wrote("rent_buddy_packages"), () => a.say("approve"), () => a.say("disable", admin2));
    ok(first); assert.deepEqual(a.stored(), ["disabled", false]); conflict(late, /disabled/);
    conflict(await a.say("approve"), /disabled/);
    assert.equal(actions(a.id, "package_approve"), 0);
  });
  it("the same decision again is one decision, and an approved package can still be disabled", async () => {
    const a = pack(), both = await during(wrote("rent_buddy_packages"), () => a.say("approve"), () => a.say("approve", admin2));
    ok(...both, await a.say("approve"));
    assert.deepEqual([a.stored(), actions(a.id, "package_approve")], [["approved", true], 1]);
    ok(await a.say("disable"), await a.say("disable", admin2));
    assert.deepEqual([a.stored(), actions(a.id, "package_disable")], [["disabled", false], 1]);
  });
  it("a package that is not there is not approved or disabled", async () => {
    for (const word of ["approve", "disable"]) { const id = randomUUID();
      assert.equal((await call(admin, "POST", `/rent-a-buddy/admin/packages/${id}/${word}`, {})).status, 404); assert.equal(actions(id), 0); }
  });
}

// ── Launch controls, the kill switch and city restrictions ───────────────────

function places() {
  const lax = { requireIdVerification: false, requirePhoneVerification: false };
  const control = async (key: Row, enabled: boolean) => ok(await call(admin, "POST", "/rent-a-buddy/admin/launch-controls", { ...key, enabled, ...lax }));
  const at = async (city: string, category = "city", country?: string) => (await call(reader, "GET", `/rent-a-buddy/availability/location?${new URLSearchParams({ city, category, ...(country ? { country } : {}) })}`)).body;
  it("a city closed without its country is closed, for the page and for a booking", async () => {
    const b = buddy(), traveler = real(person("decidetraveler")); real(b.user);
    await control({ countryCode: "PT" }, true);
    ok(await book(traveler, b));
    await control({ city: b.city }, false);
    assert.equal((await at(b.city, "city", "PT")).available, false);
    const shut = await book(traveler, b);
    assert.deepEqual([shut.status < 300, shut.body.booking?.id], [false, undefined], got(shut));
    const short = await call(traveler, "POST", `/rent-a-buddy/buddies/${b.id}/request`, { bookingDate: "2027-09-01", startTime: "10:00", durationH: 2, city: b.city, category: "city", meetupLocation: "Main Square" });
    assert.ok(short.status >= 400, got(short));
    await control({ city: b.city, countryCode: "PT" }, true);
    assert.equal((await at(b.city, "city", "PT")).available, true, "the entry that names both decides");
    await control({ city: b.city, category: "food" }, false);
    assert.equal((await at(b.city, "food", "PT")).available, false, "one that names the category as well decides before it");
  });
  it("a control for a city without its country can close, but does not open what is closed for the country or everywhere", async () => {
    const b = buddy(), traveler = real(person("decidetraveler")); real(b.user);
    const shut = async () => { const no = await book(traveler, b); assert.deepEqual([no.status, no.body.error, (await at(b.city, "city", "PT")).available], [403, "location_unavailable", false], got(no)); };
    const short = async () => (await call(traveler, "POST", `/rent-a-buddy/buddies/${b.id}/request`, { bookingDate: "2027-09-02", startTime: "10:00", durationH: 2, city: b.city, category: "city", meetupLocation: "Main Square" })).body.error;
    try {
      await control({ countryCode: "PT" }, false); await shut();
      await control({ city: b.city }, true); await control({ city: b.city, category: "city" }, true); await shut();
      assert.equal(await short(), "location_unavailable");
      exec("DELETE FROM rent_buddy_launch_controls WHERE country_code='PT' AND city IS NULL"); await control({}, false); await shut();
      await control({ countryCode: "PT", city: b.city }, true); ok(await book(traveler, b));
    } finally { exec("DELETE FROM rent_buddy_launch_controls"); await control({}, true); }
  });
  it("whoever opens a city without its country is told that this does nothing", async () => {
    const city = town(), save = (body: Row) => call(admin, "POST", "/rent-a-buddy/admin/launch-controls", { city, ...lax, ...body });
    try {
      const said = await save({ enabled: true }), patch = (body: Row) => call(admin, "PATCH", `/rent-a-buddy/admin/launch-controls/${said.body.control.id}`, body);
      assert.deepEqual([said.status, said.body.ok, said.body.control.enabled], [201, true, true]); assert.match(String(said.body.message), /country/);
      for (const quiet of [await save({ enabled: false }), await save({ enabled: true, countryCode: "PT" }), await patch({ enabled: false }), await patch({ minAge: 21 })]) { ok(quiet); assert.equal(quiet.body.message, undefined, got(quiet)); }
      const opened = await patch({ enabled: true });
      ok(opened); assert.match(String(opened.body.message), /country/);
      assert.equal((await call(admin, "PATCH", `/rent-a-buddy/admin/launch-controls/${randomUUID()}`, { enabled: true })).status, 200, "as before");
    } finally { exec(`DELETE FROM rent_buddy_launch_controls WHERE city='${city}'`); }
  });
  it("the kill switch stops every booking, also where a place has its own control, and can be lifted", async () => {
    for (const row of ["missing", "there"]) {
      exec(`DELETE FROM rent_buddy_global_controls`); if (row === "there") exec(`INSERT INTO rent_buddy_global_controls(id,cash_balance_paused) VALUES(1,true)`);
      const b = buddy(), traveler = real(person("decidetraveler")); real(b.user);
      await control({ countryCode: "PT", city: b.city }, true);
      const { invalidateGcCache } = await import("../../routes/rentABuddyRollout.js"); invalidateGcCache();
      ok(await book(traveler, b));
      const kill = (enabled: boolean) => call(admin, "POST", "/rent-a-buddy/admin/kill-switch", { enabled });
      try {
        ok(await kill(false), await kill(false));
        assert.deepEqual([(await book(traveler, b)).body.error, (await at(b.city, "city", "PT")).available], ["globally_paused", false], row);
        assert.equal(scalar("SELECT cash_balance_paused FROM rent_buddy_global_controls WHERE id=1"), row === "there" ? "t" : "f", "the other switches stay");
        const failed = await refusing(saved("rent_buddy_global_controls"), () => kill(true));
        assert.equal(failed.status, 500, "a switch that was not changed is not reported as changed");
        assert.equal(scalar("SELECT all_bookings_paused FROM rent_buddy_global_controls WHERE id=1"), "t");
      } finally { ok(await kill(true)); }
      ok(await book(traveler, b));
    }
  });
  it("a restriction for a whole city can be saved again, and is the one that applies", async () => {
    const b = buddy(), traveler = real(person("decidetraveler")); real(b.user);
    const save = (body: Row) => call(admin, "POST", "/rent-a-buddy/admin/restrictions/city-category", { city: b.city, ...body });
    const inPrivate = () => book(traveler, b, { meetupLocation: { type: "private", label: "Flat 2" } });
    const stored = () => rows(`SELECT category,require_public_meetup AS p FROM rent_buddy_city_restrictions WHERE city='${b.city}' ORDER BY category NULLS FIRST`);
    ok(await save({ requirePublicMeetup: true }), await save({ requirePublicMeetup: true }));
    assert.deepEqual(stored(), [{ category: null, p: true }]);
    assert.equal((await inPrivate()).body.error, "public_meetup_required");
    ok(await book(traveler, b));
    ok(await save({}), await save({ category: "food", requirePublicMeetup: true }), await save({ category: "food", requirePublicMeetup: true }));
    assert.deepEqual(stored(), [{ category: null, p: false }, { category: "food", p: true }]);
    ok(await book(traveler, b));
    const other = town(), first = () => call(admin, "POST", "/rent-a-buddy/admin/restrictions/city-category", { city: other, requirePublicMeetup: true });
    ok(...await during(/INSERT INTO public\."rent_buddy_city_restrictions"/, first, first));
    if (installed()) assert.equal(scalar(`SELECT count(*) FROM rent_buddy_city_restrictions WHERE city='${other}'`), "1");
  });
  it("several rows for one city, from before 4482, do not stop its bookings", async () => {
    if (installed()) return;
    const b = buddy(), traveler = real(person("decidetraveler")); real(b.user);
    exec(`INSERT INTO rent_buddy_city_restrictions(city,require_public_meetup,created_at) VALUES('${b.city}',true,now()),('${b.city}',false,now()-interval '1 day')`);
    ok(await book(traveler, b));
    assert.equal((await book(traveler, b, { meetupLocation: { type: "private", label: "Flat 2" } })).body.error, "public_meetup_required", "the newest applies");
  });
}

// ── Limits, risk and holds ───────────────────────────────────────────────────

function people() {
  it("a person set back to Normal is open again, unless somebody closed them for another reason", async () => {
    const b = buddy();
    ok(await b.risk("suspended"));
    assert.equal(b.limited()!.closed, true);
    ok(await b.risk("normal"), await b.risk("normal"));
    assert.equal(b.limited()!.closed, false);
    assert.deepEqual(await b.seen(), SHOWN);
    const c = buddy();
    ok(await c.limits("POST", { rentBuddyDisabled: true, reason: "chargeback" }), await c.risk("suspended"), await c.risk("normal"));
    assert.deepEqual([c.limited()!.closed, c.limited()!.reason], [true, "chargeback"], "not lifted by somebody who did not set it");
    const d = buddy();
    ok(await d.risk("suspended"), await d.limits("PATCH", { reason: "also asked for a deposit in cash" }), await call(admin, "POST", `/rent-a-buddy/admin/users/${d.user}/force-public-meetup`, { reason: "complaint" }), await d.risk("normal"));
    assert.deepEqual([d.limited()!.closed, d.limited()!.public], [false, true], "the other limit stays");
    assert.match(d.limited()!.reason, /^complaint$/);
  });
  it("a person who was locked out before is let in by Normal, and one closed by hand while suspended stays closed", async () => {
    const old = buddy();
    exec(`UPDATE rent_buddy_profiles SET risk_review_status='normal' WHERE id='${old.id}'; INSERT INTO rent_buddy_user_limits(user_id,rent_buddy_disabled,reason) VALUES('${old.user}',true,'Risk status: suspended')`);
    ok(await old.risk("normal"));
    assert.equal(old.limited()!.closed, false);
    const b = buddy();
    ok(await b.risk("suspended"), await b.limits("PATCH", { rentBuddyDisabled: true, reason: "fraud" }), await b.risk("normal"));
    assert.deepEqual([b.limited()!.closed, b.limited()!.reason], [true, "fraud"]);
  });
  it("Buddies > Approve does not open a page that was suspended or put on hold", async () => {
    for (const [status, state, hold] of [["suspended", "disabled", false], ["active", "active", true]] as const) {
      const b = buddy(status, state, undefined, hold); application(b.user, "approved", b.city);
      conflict(await b.admin("approve"), /nothing was changed/);
      assert.deepEqual(b.stored(), [status, state, hold]);
    }
  });
  it("Suspended and Normal at once end as the later one says", async () => {
    const b = buddy();
    ok(await b.risk("suspended"));
    const [, suspended] = await during(wrote("rent_buddy_user_limits"), () => b.risk("normal"), () => b.risk("suspended", admin2));
    ok(suspended);
    assert.deepEqual([scalar(`SELECT risk_review_status FROM rent_buddy_profiles WHERE id='${b.id}'`), b.limited()!.closed], ["suspended", true]);
    for (const limits of [null, { nightlifeDisabled: true, reason: "late nights" }]) {
      const c = buddy(); if (limits) ok(await c.limits("POST", limits));
      const [late, normal] = await during(saved("rent_buddy_user_limits"), () => c.risk("suspended"), () => c.risk("normal", admin2));
      ok(normal);
      assert.deepEqual([scalar(`SELECT risk_review_status FROM rent_buddy_profiles WHERE id='${c.id}'`), c.limited()!.closed, c.limited()!.nightlife, c.limited()!.reason], ["normal", false, !!limits, limits?.reason ?? null]);
      conflict(late, /Normal meanwhile/); assert.deepEqual(await c.seen(), SHOWN);
    }
  });
  it("only Normal opens a suspended person again, and any other status says that they stay closed", async () => {
    for (const status of ["under_review", "limited", "watch"]) {
      const b = buddy();
      ok(await b.risk("suspended"));
      const said = await b.risk(status);
      ok(said); assert.match(String(said.body.message), /Normal/);
      assert.deepEqual([b.limited()!.closed, await b.seen()], [true, HIDDEN]);
      ok(await b.risk("normal"));
      assert.deepEqual([b.limited()!.closed, await b.seen()], [false, SHOWN]);
      const open = await buddy().risk(status);
      ok(open); assert.equal(open.body.message, undefined, "nothing to say about somebody who is open");
    }
  });
  it("a closed person is not offered in Pulse, in Compass, on their passport or on the public link either", async () => {
    const b = buddy(), slug = b.city.toLowerCase().replace(/ /g, "-"), handle = scalar(`SELECT handle FROM profiles WHERE id='${b.user}'`), SHOWN = [true, true, true, true], HIDDEN = [false, false, false, false];
    const offered = async () => [
      JSON.stringify((await call(reader, "GET", `/pulse/live?city=${slug}&citySlug=${slug}`)).body).includes(b.id),
      JSON.stringify((await call(reader, "GET", `/compass/recommendations?surface=buddy&city=${encodeURIComponent(b.city)}`)).body).includes(b.id),
      !!(await call(reader, "GET", `/users/${handle}/passport`)).body.buddyProvider,
      (await (await realFetch(origin.replace("/api", `/buddy/${b.id}`))).text()).includes(b.city),
    ];
    assert.deepEqual(await offered(), SHOWN);
    ok(await b.risk("suspended")); assert.deepEqual(await offered(), HIDDEN);
    ok(await b.risk("normal")); assert.deepEqual(await offered(), SHOWN);
    ok(await b.limits("POST", { buddyDisabled: true })); assert.deepEqual(await offered(), HIDDEN);
    const unread = buddy();
    await refusing(/FROM public\."rent_buddy_user_limits"/, async () => assert.equal((await (await realFetch(origin.replace("/api", `/buddy/${unread.id}`))).text()).includes(unread.city), false));
  });
  it("while Rent a Buddy is switched off, or its switch cannot be read, no Buddy is offered: Pulse, Compass, passport, public link, shared card", async () => {
    const b = buddy(), slug = b.city.toLowerCase().replace(/ /g, "-"), handle = scalar(`SELECT handle FROM profiles WHERE id='${b.user}'`), service = randomUUID();
    exec(`INSERT INTO buddy_services(id,buddy_id,title,category,is_active,approved) VALUES('${service}','${b.id}','Walk','local_guide',true,true)`);
    const { resolveShareProjections } = await import("../../services/telegraph/shareables.js");
    const card = async (who: string) => { const [one] = await resolveShareProjections(bridge.client, who, randomUUID(), [{ objectType: "BUDDY_SERVICE", objectId: service }] as any); return [one!.available, one!.status]; };
    const offered = async () => [
      JSON.stringify((await call(reader, "GET", `/pulse/live?city=${slug}&citySlug=${slug}`)).body).includes(b.id),
      JSON.stringify((await call(reader, "GET", `/compass/recommendations?surface=buddy&city=${encodeURIComponent(b.city)}`)).body).includes(b.id),
      !!(await call(reader, "GET", `/users/${handle}/passport`)).body.buddyProvider,
      (await (await realFetch(origin.replace("/api", `/buddy/${b.id}`))).text()).includes(b.city), (await card(reader))[0],
    ];
    assert.deepEqual(await offered(), [true, true, true, true, true]); assert.deepEqual(await card(b.user), [true, "active"]);
    setFlag("rent_buddy_enabled", false);
    try { assert.deepEqual(await offered(), [false, false, false, false, false]); assert.deepEqual(await card(b.user), [true, "closed"], "their own card stays, and offers nothing"); } finally { setFlag("rent_buddy_enabled", true); }
    await refusing(/public\."feature_flags"[^]*'rent_buddy_enabled'/, async () => assert.deepEqual(await offered(), [false, false, false, false, false]));
    invalidateFlagsCache(); assert.deepEqual(await offered(), [true, true, true, true, true]);
    minor(b.user); assert.deepEqual(await offered(), [false, false, false, false, false], "nor whoever is under 18");
  });
  it("one more limit does not take another away, and a first one starts with nothing else", async () => {
    const b = buddy();
    ok(await b.risk("suspended"), await b.limits("POST", { nightlifeDisabled: true, reason: "late nights" }));
    assert.deepEqual([b.limited()!.closed, b.limited()!.nightlife], [true, true]);
    assert.match(b.limited()!.reason, /late nights/);
    ok(await b.limits("POST", { travelerBookingDisabled: true }));
    assert.deepEqual([b.limited()!.closed, b.limited()!.nightlife, b.limited()!.traveler], [true, true, true]);
    ok(await b.limits("POST", { rentBuddyDisabled: false }));
    assert.deepEqual([b.limited()!.closed, b.limited()!.nightlife], [false, true], "what is named is changed");
    const c = buddy(), both = await during(saved("rent_buddy_user_limits"), () => c.limits("POST", { nightlifeDisabled: true }), () => c.limits("POST", { rentBuddyDisabled: true, reason: "fraud" }, admin2));
    ok(...both);
    assert.deepEqual([c.limited()!.closed, c.limited()!.nightlife], [true, true], "also when both are the first");
  });
  it("a suspended person is not listed, not booked, and neither asks nor accepts", async () => {
    for (const close of [(b: Buddy) => b.risk("suspended"), (b: Buddy) => b.limits("POST", { buddyDisabled: true })]) {
      const b = buddy(), traveler = real(person("decidetraveler")), waiting = booking(b, "pending"); real(b.user);
      assert.deepEqual(await b.seen(), SHOWN);
      ok(await book(traveler, b), await close(b));
      assert.deepEqual(await b.seen(), HIDDEN);
      const sections = await call(reader, "GET", `/rent-a-buddy/sections?city=${encodeURIComponent(b.city)}`);
      assert.equal(JSON.stringify(sections.body).includes(b.id), false);
      const no = await book(traveler, b);
      assert.deepEqual([no.status, no.body.error, no.body.message], [403, "buddy_unavailable", "This Buddy can't take bookings right now."], got(no));
      assert.equal((await call(b.user, "POST", `/rent-a-buddy/bookings/${waiting.id}/accept`, {})).body.error, "access_limited");
      const own = await call(b.user, "GET", `/rent-a-buddy/buddies/${b.id}`);
      assert.equal(own.body.buddy?.id, b.id, "their own page stays theirs");
    }
    const t = person("decidetraveler"), city = town(), ask = () => call(t, "POST", "/rent-a-buddy/requests", { city, category: "city" });
    ok(await ask(), await call(admin, "POST", `/rent-a-buddy/admin/users/${t}/risk-status`, { status: "suspended" }));
    const no = await ask();
    assert.deepEqual([no.status, no.body.error], [403, "access_limited"], got(no));
    const unread = buddy();
    await refusing(/FROM public\."rent_buddy_user_limits"/, async () => {
      assert.equal((await call(reader, "POST", "/rent-a-buddy/search", { city: unread.city })).status, 503, "limits that cannot be read are not 'no limits'");
      const buyer = real(person("decidetraveler")); real(unread.user);
      const refusedBooking = await book(buyer, unread);
      assert.deepEqual([refusedBooking.status, scalar(`SELECT count(*) FROM rent_buddy_bookings WHERE buddy_id='${unread.id}'`)], [503, "0"], got(refusedBooking));
      const page = await call(reader, "GET", `/rent-a-buddy/buddies/${unread.id}`);
      assert.deepEqual([page.status, page.body.buddy], [503, undefined], got(page));
    });
  });
  it("Reactivate lifts the hold of a report, and only for whoever has seen it", async () => {
    for (const word of ["reactivate", "unsuspend"]) {
      const b = buddy("active", "disabled", undefined, true);
      ok(await b.admin(word, admin, { riskHold: true }));
      assert.deepEqual([b.stored(), await b.seen()], [["active", "active", false], SHOWN]);
      const c = buddy("active", "active", undefined, true); // reactivated before the hold was lifted with it
      ok(await c.admin(word, admin, { riskHold: true }));
      assert.deepEqual(c.stored(), ["active", "active", false]);
      assert.match(String(scalar(`SELECT notes FROM rent_buddy_admin_actions WHERE target_id='${c.id}'`)), /hold/);
      const d = buddy("suspended", "disabled", undefined, true);
      conflict(await d.admin(word, admin, { riskHold: false }), /on hold/);
      assert.deepEqual(d.stored(), ["suspended", "disabled", true]);
      const e = buddy("suspended", "disabled"), [late] = await during(wrote("rent_buddy_profiles"), () => e.admin(word), async () => exec(`UPDATE rent_buddy_profiles SET risk_hold=true WHERE id='${e.id}'`));
      assert.deepEqual([late.status, e.stored()], [409, ["suspended", "disabled", true]], got(late));
    }
  });
  it("an earlier app, which does not say that it has seen a hold, does not lift one", async () => {
    for (const word of ["reactivate", "unsuspend"]) {
      const b = buddy("suspended", "disabled"), flag = randomUUID();
      exec(`INSERT INTO rent_buddy_policy_flags(id,reporter_user_id,flagged_user_id,source_type,category,severity) VALUES('${flag}','${reader}','${b.user}','message','off_app_payment','critical')`);
      const confirmed = await call(admin2, "POST", `/rent-a-buddy/admin/safety/flags/${flag}/confirm`, {});
      ok(confirmed); assert.equal(confirmed.body.riskHold, "applied");
      for (const body of [{}, { riskHold: null }, { riskHold: "true" }]) conflict(await b.admin(word, admin, body), /on hold/);
      assert.deepEqual([b.stored(), await b.seen(), actions(b.id)], [["suspended", "disabled", true], HIDDEN, 0]);
      const open = buddy("active", "active", undefined, true);
      conflict(await open.admin(word), /on hold/);
      assert.deepEqual([open.stored(), await open.seen()], [["active", "active", true], HIDDEN], "nor on a page that is active otherwise");
      ok(await b.admin(word, admin, { riskHold: true }));
      assert.deepEqual([b.stored(), await b.seen()], [["active", "active", false], SHOWN]);
      const without = buddy("suspended", "disabled");
      ok(await without.admin(word)); assert.deepEqual(without.stored(), ["active", "active", false], "without a hold it works as before");
    }
  });
  it("Normal in Risk says when the page is still on hold, and Reactivate when the person is still closed", async () => {
    const b = buddy("active", "disabled", undefined, true), said = await b.risk("normal");
    ok(said); assert.match(String(said.body.message), /on hold/); assert.equal(b.stored()[2], true);
    const c = buddy("suspended", "disabled");
    ok(await c.risk("suspended"));
    const open = await c.admin("reactivate");
    ok(open); assert.match(String(open.body.message), /Risk/);
    assert.equal((await buddy().admin("reactivate")).body.message, undefined);
  });
}

// ── A request that names no Buddy yet ────────────────────────────────────────

const minor = (id: string) => { exec(`UPDATE profiles SET date_of_birth=current_date-interval '15 years' WHERE id='${id}'`); return id; };
const ageUnknown = (id: string) => { exec(`UPDATE profiles SET date_of_birth=NULL WHERE id='${id}'`); return id; };
const globally = (column: string, on: boolean) => { exec(`INSERT INTO rent_buddy_global_controls(id,${column}) VALUES(1,${on}) ON CONFLICT (id) DO UPDATE SET ${column}=${on}`); invalidateGcCache(); };
const post = (who: string, city: string, more: Row = {}) => call(who, "POST", "/rent-a-buddy/requests", { city, category: "city", desiredDate: "2027-02-01", desiredTime: "10:00", durationMinutes: 120, groupSize: 1, notes: "By the river", ...more });
const search = (who: string, city: string, more: Row = {}) => call(who, "POST", "/rent-a-buddy/appointment-requests", { bookingDate: new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10), startTime: "10:00", timeZone: "UTC",
  durationSeconds: 3600 * (more.durationMinutes ?? 120) / 60, meetingPlace: "Main Square", appointment: { market: city, service: more.category ?? "city", place_id: "square", party: more.groupSize ?? 1, radius_m: 500, currency: "USD" } });
const asked = (who: string) => [Number(scalar(`SELECT count(*) FROM rent_buddy_requests WHERE traveler_id='${who}'`)), Number(scalar(`SELECT count(*) FROM rab_inventory_requests WHERE viewer_id='${who}'`))];
const gap = (who: string, city: string, more: Row = {}) => call(who, "POST", "/rent-a-buddy/products/gaps", { enrollment: randomUUID(), startsAt: "2027-02-01T10:00:00Z", returnBy: "2027-02-01T14:00:00Z", approved: true,
  shared: { city, service: more.category ?? "city", startArea: "Centre", finishArea: "Centre", goal: "See the old town", budgetMinor: 5000, language: "", transport: "On foot", accessibility: "", party: 1, minutes: 120, zone: "UTC", areaLat: 41.2, areaLng: -8.6 } });
const said = (a: Answer) => [a.status, a.body.error, a.body.gate, a.body.message];

function wishes() {
  it("is stored in an open city, for an adult and for somebody whose date of birth is not known", async () => {
    for (const traveler of [person("decidetraveler"), ageUnknown(person("decidetraveler"))]) {
      const city = town(), one = await post(traveler, city), two = await search(traveler, city);
      ok(one, two);
      assert.deepEqual(asked(traveler), [1, 1]);
      const free = await gap(traveler, city); // it gets as far as the question whose trip it is
      assert.deepEqual([free.status, free.body.error], [409, "resource_unavailable"], got(free));
      assert.deepEqual([one.body.request.city, one.body.request.notes, one.body.request.status], [city, "By the river", "open"]);
    }
  });

  // Each state: what stands in the way, and what takes it away again.
  const inTheWay: [string, (t: string, b: Buddy) => Row | void, (() => void)?][] = [
    ["the bookings are paused", () => globally("all_bookings_paused", true), () => globally("all_bookings_paused", false)],
    ["the first emergency switch is on", () => setFlag("disable_rent_buddy_booking", true), () => setFlag("disable_rent_buddy_booking", false)],
    ["the other emergency switch is on", () => setFlag("disable_rab_bookings", true), () => setFlag("disable_rab_bookings", false)],
    ["only administrators are let in", () => setFlag("RENT_BUDDY_ADMIN_ONLY_MODE", true), () => setFlag("RENT_BUDDY_ADMIN_ONLY_MODE", false)],
    ["the city is closed", (_t, b) => exec(`UPDATE rent_buddy_city_rollouts SET status='disabled' WHERE city='${b.city}'`)],
    ["the city has a waiting list", (_t, b) => exec(`UPDATE rent_buddy_city_rollouts SET status='waitlist_only' WHERE city='${b.city}'`)],
    ["the city is not known", (_t, b) => exec(`DELETE FROM rent_buddy_city_rollouts WHERE city='${b.city}'`)],
    ["nightlife is closed", () => ({ category: "nightlife" })],
    ["no group is that size", () => ({ groupSize: 0 })],
    ["the account may not book", (t) => exec(`INSERT INTO rent_buddy_user_limits(user_id,traveler_booking_disabled) VALUES('${t}',true)`)],
    ["the account may not book that long", (t) => { exec(`INSERT INTO rent_buddy_user_limits(user_id,max_booking_duration_minutes) VALUES('${t}',60)`); }],
    ["the traveller is under 18", (t) => void minor(t)],
    ["an identity check says under 18", (t) => exec(`UPDATE identity_verifications SET is_over_18=false WHERE user_id='${t}'`)],
    ["the place has its own waiting list", (_t, b) => exec(`INSERT INTO rent_buddy_launch_controls(city,country_code,enabled,waitlist_only) VALUES('${b.city}','PT',false,true)`)],
    ["the place is closed", (_t, b) => exec(`INSERT INTO rent_buddy_launch_controls(city,country_code,enabled) VALUES('${b.city}','PT',false)`)],
    ["the place is for older people", (_t, b) => exec(`INSERT INTO rent_buddy_launch_controls(city,country_code,enabled,min_age,require_id_verification,require_phone_verification) VALUES('${b.city}','PT',true,60,false,false)`)],
  ];
  for (const [name, set, undo] of inTheWay) it(`${name}: refused in the words of the booking, and nothing is stored`, async () => {
    const b = buddy(), t = real(person("decidetraveler")); real(b.user);
    ok(await book(t, b));
    try {
      const more = set(t, b) ?? {}, hours = name.endsWith("that long") ? 2 : undefined;
      const no = await book(t, b, { ...more, ...(hours && { durationH: hours }) });
      assert.ok(no.status >= 400 && no.body.error, `the booking is refused (control): ${got(no)}`);
      const posted = await post(t, b.city, more);
      assert.deepEqual(said(posted), said(no), "the same answer");
      if (!("groupSize" in more)) assert.deepEqual(said(await gap(t, b.city, more)), said(no), "the same answer for a gap in a trip");
      const elsewhere = /^the place/.test(name); // the Buddy could be from a country for which nothing stands in the way
      const searched = await search(t, b.city, more);
      if (elsewhere) ok(searched); else assert.deepEqual(said(searched), said(no), "the same answer for an appointment");
      assert.deepEqual(asked(t), [0, elsewhere ? 1 : 0]);
    } finally { undo?.(); exec(`DELETE FROM rent_buddy_launch_controls WHERE city IS NOT NULL`); }
  });

  it("a city that staff closed for every country, and a list of places that all are closed, stop a search for an appointment too", async () => {
    const t = person("decidetraveler"), city = town();
    exec(`INSERT INTO rent_buddy_launch_controls(city,enabled) VALUES('${city}',false)`);
    try {
      for (const no of [await post(t, city), await search(t, city)]) assert.deepEqual([no.status, no.body.error], [403, "location_unavailable"], got(no));
      exec(`UPDATE rent_buddy_launch_controls SET enabled=false WHERE city IS NULL`);
      const no = await search(t, town());
      assert.deepEqual([no.status, no.body.error], [403, "location_unavailable"], got(no));
    } finally { exec(`DELETE FROM rent_buddy_launch_controls WHERE city IS NOT NULL; UPDATE rent_buddy_launch_controls SET enabled=true`); }
    ok(await post(t, city), await search(t, city));
  });

  it("two reasons at once: the one the booking names", async () => {
    const b = buddy(), t = minor(real(person("decidetraveler"))); real(b.user);
    exec(`UPDATE rent_buddy_city_rollouts SET status='disabled' WHERE city='${b.city}'`); globally("all_bookings_paused", true); setFlag("disable_rab_bookings", true);
    const codes: string[] = [];
    try {
      for (const lift of [() => setFlag("disable_rab_bookings", false), () => globally("all_bookings_paused", false), () => exec(`UPDATE rent_buddy_city_rollouts SET status='public_mvp' WHERE city='${b.city}'`), () => {}]) {
        const no = await book(t, b), posted = await post(t, b.city);
        assert.deepEqual(said(posted), said(no)); codes.push(no.body.error); lift();
      }
    } finally { globally("all_bookings_paused", false); setFlag("disable_rab_bookings", false); }
    assert.deepEqual(codes, ["feature_disabled", "globally_paused", "city_not_available", "age_requirement"]);
    assert.deepEqual(asked(t), [0, 0]);
  });

  it("in the first phase: nobody is sent to verify an identity while offers are closed anyway", async () => {
    const b = buddy(), t = person("decidetraveler"), proven = real(person("decidetraveler")); real(b.user);
    setFlag("RENT_BUDDY_MVP_MODE", true); setFlag("RENT_BUDDY_OFFERS_ENABLED", false);
    try {
      for (const who of [t, proven]) { const no = await post(who, b.city); assert.deepEqual([no.status, no.body.error], [403, "offers_unavailable"], got(no)); }
      const no = await book(t, b);
      assert.equal(no.body.error, "verification_required", got(no));
      assert.deepEqual(said(await search(t, b.city)), said(no), "an appointment is not booked from an offer");
      setFlag("RENT_BUDDY_OFFERS_ENABLED", true);
      assert.deepEqual(said(await post(t, b.city)), said(no));
      assert.deepEqual([asked(t), asked(proven)], [[0, 0], [0, 0]]);
      ok(await post(proven, b.city), await search(proven, b.city));
    } finally { setFlag("RENT_BUDDY_MVP_MODE", false); setFlag("RENT_BUDDY_OFFERS_ENABLED", false); }
  });

  it("without a working identity check nothing is stored either", async () => {
    const b = buddy(), t = real(person("decidetraveler")), kept = { env: process.env.NODE_ENV, runner: process.env.NODE_TEST_CONTEXT }; real(b.user);
    process.env.NODE_ENV = "production"; delete process.env.NODE_TEST_CONTEXT;
    try {
      const no = await book(t, b);
      assert.deepEqual([no.status, no.body.error], [503, "verification_unavailable"], got(no));
      for (const answer of [await post(t, b.city), await search(t, b.city)]) assert.deepEqual(said(answer), said(no));
    } finally { process.env.NODE_ENV = kept.env; if (kept.env === undefined) delete process.env.NODE_ENV; if (kept.runner !== undefined) process.env.NODE_TEST_CONTEXT = kept.runner; }
    assert.deepEqual(asked(t), [0, 0]);
    ok(await post(t, b.city), await search(t, b.city));
  });

  it("what cannot be read stores nothing", async () => {
    const t = person("decidetraveler"), city = town();
    for (const [unread, status, code] of [
      [/FROM public\."rent_buddy_global_controls"/, 503, "globally_paused"], [/FROM public\."profiles"[^]*date_of_birth|date_of_birth[^]*FROM public\."profiles"/, 503, "age_verification_unavailable"],
      [/FROM public\."identity_verifications"/, 503, "age_verification_unavailable"], [/FROM public\."rent_buddy_launch_controls"/, 503, "restrictions_unavailable"], [/FROM public\."rent_buddy_city_restrictions"/, 503, "restrictions_unavailable"],
    ] as const) await refusing(unread, async () => {
      invalidateGcCache();
      for (const no of [await post(t, city), await search(t, city)]) assert.deepEqual([no.status, no.body.error], [status, code], `${unread}: ${got(no)}`);
    });
    await refusing(/FROM public\."rent_buddy_city_rollouts"/, async () => { for (const no of [await post(t, city), await search(t, city)]) assert.equal(no.status >= 400, true, got(no)); });
    assert.deepEqual(asked(t), [0, 0]);
    ok(await post(t, city), await search(t, city));
  });
}

// ── People under 18 ──────────────────────────────────────────────────────────

function underAge() {
  const UNDER = [["the date of birth", minor], ["an identity check", (id: string) => { if (!Number(scalar(`SELECT count(*) FROM identity_verifications WHERE user_id='${id}'`))) real(id); exec(`UPDATE identity_verifications SET is_over_18=false WHERE user_id='${id}'`); return id; }]] as const;
  const listed = async (a: ReturnType<typeof application>, status = "pending") => (await call(admin, "GET", `/rent-a-buddy/admin/applications?status=${status}`)).body.applications.find((r: Row) => r.id === a.id)?.ageOnRecord;
  const NO_BUDDY = [400, "applicant_under_age"], NOT_CHECKED = [503, "degraded_unavailable"], code = (a: Answer) => [a.status, a.body.error];

  for (const [how, make] of UNDER) it(`cannot apply, cannot be approved and is not listed: ${how}`, async () => {
    const who = make(person("decideapplicant")), city = town(), no = await call(who, "POST", "/rent-a-buddy/apply", { city, country: "PT", categories: ["city"], languages: ["en"] });
    assert.deepEqual([...code(no), no.body.message], [403, "age_requirement", "Only people aged 18 and over can become a Buddy."]);
    assert.equal(scalar(`SELECT count(*) FROM rent_buddy_applications WHERE user_id='${who}'`), "0");
    // One that was sent before
    const a = application(who, "pending", city), tried = await a.decide({ status: "approved" });
    assert.equal(await listed(a), "under_18");
    assert.deepEqual([code(tried), a.stored().status, a.page(), actions(a.id)], [NO_BUDDY, "pending", null, 0], got(tried));
    assert.match(tried.body.message, /under 18/); assert.equal(JSON.stringify(tried.body).includes(String(new Date().getFullYear() - 15)), false, "never the date");
    ok(await a.decide({ status: "rejected", reviewNotes: "Under 18." }));
    // A page that was open before
    const b = buddy(); real(b.user); assert.deepEqual(await b.seen(), SHOWN); make(b.user);
    assert.deepEqual(await b.seen(), HIDDEN);
    const booked = await book(real(person("decidetraveler")), b);
    assert.equal(booked.status, 403, got(booked));
    assert.equal((await call(b.user, "GET", `/rent-a-buddy/buddies/${b.id}`)).body.buddy?.id, b.id, "their own page stays theirs");
    ok(await b.admin("suspend"));
    for (const word of ["reactivate", "unsuspend", "approve"]) { const answer = await b.admin(word); assert.deepEqual(code(answer), NO_BUDDY, `${word}: ${got(answer)}`); }
    assert.deepEqual(b.stored(), ["suspended", "disabled", false]);
    const c = buddy("pending", "active"); make(c.user);
    assert.deepEqual(code(await call(c.user, "POST", "/rent-a-buddy/me/profile/submit", {})), [403, "age_requirement"]);
  });

  it("the day somebody turns 18 opens it", async () => {
    const who = person("decideapplicant"), on = (day: string) => exec(`UPDATE profiles SET date_of_birth=((now() AT TIME ZONE 'UTC')::date-interval '18 years'${day})::date WHERE id='${who}'`), city = town();
    on("+interval '2 days'"); assert.equal((await post(who, city)).body.error, "age_requirement");
    on("-interval '1 day'"); ok(await post(who, city));
    const a = application(who); assert.equal(await listed(a), "adult"); ok(await a.decide({ status: "approved" }));
  });

  it("an unknown date of birth changes nothing, and staff see that it is not known", async () => {
    const who = ageUnknown(person("decideapplicant")), city = town();
    ok(await call(who, "POST", "/rent-a-buddy/apply", { city, country: "PT", categories: ["city"], languages: ["en"] }));
    const a = application(ageUnknown(person("decideapplicant")));
    assert.equal(await listed(a), "not_known");
    ok(await a.decide({ status: "approved" })); assert.equal(a.page()!.status, "active");
    const b = buddy(); ageUnknown(b.user); assert.deepEqual(await b.seen(), SHOWN);
    const own = await call(who, "GET", "/rent-a-buddy/apply");
    assert.equal(JSON.stringify(own.body).includes("ageOnRecord"), false, "only staff are told");
  });

  it("an age that cannot be checked is not an adult: nothing is approved, sent or listed", async () => {
    const a = application(), b = buddy("suspended", "disabled"), shown = buddy(), who = person("decideapplicant");
    await refusing(/FROM public\."identity_verifications"/, async () => {
      assert.equal(await listed(a), "not_checked", "the list of staff still opens");
      assert.deepEqual(code(await a.decide({ status: "approved" })), NOT_CHECKED);
      assert.deepEqual(code(await b.admin("reactivate")), NOT_CHECKED);
      assert.deepEqual(code(await call(who, "POST", "/rent-a-buddy/apply", { city: a.city, country: "PT", categories: ["city"] })), [503, "age_verification_unavailable"]);
      assert.equal((await call(reader, "POST", "/rent-a-buddy/search", { city: shown.city })).status, 503);
    });
    assert.deepEqual([a.stored().status, a.page(), b.stored()[0]], ["pending", null, "suspended"]);
    assert.deepEqual(await shown.seen(), SHOWN);
  });
}

// ── Available now ────────────────────────────────────────────────────────────

function availableNow() {
  const off = (b: Buddy) => exec(`UPDATE rent_buddy_profiles SET available_now=false,available_now_until=NULL,min_notice_hours=1 WHERE id='${b.id}'`);
  const stored = (b: Buddy) => Object.values(one<Row>(`SELECT available_now,min_notice_hours FROM rent_buddy_profiles WHERE id='${b.id}'`));
  const settings = (b: Buddy, body: Row) => call(b.user, "PATCH", "/rent-a-buddy/dashboard/availability/settings", body);
  it("the settings page switches it on only for a Buddy who can be paid, like the button", async () => {
    const b = buddy(); off(b);
    const button = await call(b.user, "POST", "/rent-a-buddy/me/available-now", { durationMinutes: 60 }), page = await settings(b, { availableNow: true, minNoticeHours: 4 });
    assert.equal(button.body.error, "payout_setup_required", got(button));
    assert.deepEqual([page.status, page.body], [button.status, button.body]);
    assert.deepEqual(stored(b), [false, 1], "nothing of the page is saved in part");
    ok(await settings(b, { availableNow: false, minNoticeHours: 4 })); assert.deepEqual(stored(b), [false, 4], "the rest is saved without it");
    real(b.user); ok(await settings(b, { availableNow: true, minNoticeHours: 2 })); assert.deepEqual(stored(b), [true, 2]);
  });
  it("a payout state that cannot be read does not switch it on", async () => {
    const b = buddy(); off(b); real(b.user);
    await refusing(/FROM public\."rent_buddy_payment_recipients"|FROM public\."payment_parties"/, async () => {
      const button = await call(b.user, "POST", "/rent-a-buddy/me/available-now", { durationMinutes: 60 }), page = await settings(b, { availableNow: true });
      assert.deepEqual([page.status, page.body.error], [button.status, button.body.error]); assert.equal(page.status, 503, got(page));
    });
    assert.deepEqual(stored(b), [false, 1]);
    ok(await settings(b, { availableNow: false }));
  });
}

// ── Support reports ──────────────────────────────────────────────────────────

function support() {
  const report = () => { const b = buddy(), k = booking(b, "confirmed"), id = randomUUID();
    exec(`INSERT INTO rent_buddy_support_reports(id,booking_id,reporter_id,category,details) VALUES('${id}','${k.id}','${k.traveler}','refund_request','synthetic')`);
    const shown = async (status = "open") => { const list = await call(admin, "GET", `/rent-a-buddy/admin/support/reports?status=${status}`); return list.body.reports.find((r: Row) => r.id === id) as Row; };
    return { id, shown, save: (body: Row, who = admin) => call(who, "PATCH", `/rent-a-buddy/admin/support/reports/${id}`, body),
      stored: () => Object.values(one<Row>(`SELECT status::text,admin_notes,resolved_at IS NOT NULL AS done FROM rent_buddy_support_reports WHERE id='${id}'`)) }; };
  const DONE = { status: "resolved", adminNotes: "Refunded 80 USD, case closed." }, STANDS = ["resolved", DONE.adminNotes, true];
  it("a report that a colleague closed is not reopened, and its notes are not erased, by a late save", async () => {
    const a = report(), seen = (await a.shown()).updated_at;
    const [late, first] = await during(wrote("rent_buddy_support_reports"), () => a.save({ status: "in_review", adminNotes: "", seenUpdatedAt: seen }), () => a.save({ ...DONE, seenUpdatedAt: seen }, admin2));
    ok(first); assert.deepEqual(a.stored(), STANDS); conflict(late, /resolved/);
    conflict(await a.save({ status: "in_review", adminNotes: "", seenUpdatedAt: seen }), /resolved/);
    conflict(await a.save({ status: "resolved", adminNotes: "", seenUpdatedAt: seen }), /resolved/);
    assert.deepEqual(a.stored(), STANDS);
  });
  it("an earlier app, which does not say what it has seen, does not reopen one either", async () => {
    const a = report(), [late, first] = await during(wrote("rent_buddy_support_reports"), () => a.save({ status: "in_review", adminNotes: "" }), () => a.save(DONE, admin2));
    ok(first); assert.equal(late.status, 409, got(late)); assert.deepEqual(a.stored(), STANDS);
    conflict(await a.save({ status: "in_review", adminNotes: "" }), /resolved/);
    assert.deepEqual(a.stored(), STANDS);
    for (const status of ["in_review", "resolved"]) conflict(await a.save({ status, adminNotes: "Refunded 80 USD" }), /resolved/); // its own older note, without what the colleague added
    assert.deepEqual(a.stored(), STANDS);
    ok(await a.save({ status: "in_review", adminNotes: `${DONE.adminNotes} They wrote again.` }));
    assert.deepEqual(a.stored(), ["in_review", `${DONE.adminNotes} They wrote again.`, false], "who knows the notes can reopen it");
  });
  it("the same save again is an answer, and whoever has seen it closed can open it again", async () => {
    const a = report(), seen = (await a.shown()).updated_at, save = () => a.save({ ...DONE, seenUpdatedAt: seen });
    ok(...await during(wrote("rent_buddy_support_reports"), save, save), await save());
    assert.deepEqual(a.stored(), STANDS);
    ok(await a.save({ status: "open", adminNotes: DONE.adminNotes, seenUpdatedAt: (await a.shown("resolved")).updated_at }));
    assert.deepEqual(a.stored(), ["open", DONE.adminNotes, false]);
    assert.equal((await call(admin, "PATCH", `/rent-a-buddy/admin/support/reports/${randomUUID()}`, DONE)).status, 404);
  });
}

// ── 4482 itself ──────────────────────────────────────────────────────────────

function migration(withMigration: boolean) {
  it("4482 applies twice, keeps the newest row for each city, and can be undone and applied again", () => {
    if (withMigration) run(ROLLBACK);
    exec("DELETE FROM rent_buddy_city_restrictions"); exec(`INSERT INTO rent_buddy_city_restrictions(city,reason) VALUES('${town()}','another city')`);
    const [a, b] = [town(), town()], left = () => rows<Row>(`SELECT city,category,reason FROM rent_buddy_city_restrictions WHERE city IN ('${a}','${b}') ORDER BY city,category NULLS FIRST,reason`);
    exec(`INSERT INTO rent_buddy_city_restrictions(city,category,require_public_meetup,reason,created_at) VALUES
      ('${a}',NULL,false,'older',now()-interval '2 days'),('${a}',NULL,true,'newest',now()-interval '1 day'),('${a}','food',true,'its own',now()-interval '9 days'),
      ('${b}',NULL,false,'same moment, open','2026-01-01'),('${b}',NULL,true,'same moment, strict','2026-01-01')`);
    const others = scalar(`SELECT md5(string_agg(r::text,'' ORDER BY id)) FROM rent_buddy_city_restrictions r WHERE city NOT IN ('${a}','${b}')`);
    assert.match(run(MIGRATION), /4482: 2 older row/);
    const kept = [{ city: a, category: null, reason: "newest" }, { city: a, category: "food", reason: "its own" }, { city: b, category: null, reason: "same moment, strict" }];
    assert.deepEqual(left(), kept);
    assert.match(run(MIGRATION), /4482: 0 older row/);
    refused(`INSERT INTO rent_buddy_city_restrictions(city) VALUES('${a}')`, /rent_buddy_city_restrictions_key_nnd/);
    // The planner applies what has no receipt. The undo takes this one, and only this one.
    const receipts = () => rows<{ f: string }>("SELECT filename AS f FROM schema_migration_ledger WHERE checksum='synthetic' ORDER BY 1").map((r) => r.f);
    exec("DELETE FROM schema_migration_ledger WHERE filename='4482_city_restriction_identity.sql'; INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('4482_city_restriction_identity.sql','synthetic','ci'),('synthetic_neighbour.sql','synthetic','ci')");
    run(ROLLBACK); assert.deepEqual(receipts(), ["synthetic_neighbour.sql"]);
    exec("INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('4482_city_restriction_identity.sql','synthetic','ci')");
    refused(ROLLBACK, /4482 is not installed/); assert.equal(receipts().length, 2, "an undo that is refused takes nothing");
    exec("DELETE FROM schema_migration_ledger WHERE checksum='synthetic'");
    exec("BEGIN; ALTER TABLE rent_buddy_city_restrictions DROP CONSTRAINT rent_buddy_city_restrictions_city_category_key; COMMIT");
    refused(MIGRATION, /PRECONDITION FAILED \(4482\)/);
    exec("ALTER TABLE rent_buddy_city_restrictions ADD CONSTRAINT rent_buddy_city_restrictions_city_category_key UNIQUE (city,category)");
    run(MIGRATION);
    assert.deepEqual(left(), kept);
    assert.equal(scalar(`SELECT md5(string_agg(r::text,'' ORDER BY id)) FROM rent_buddy_city_restrictions r WHERE city NOT IN ('${a}','${b}')`), others, "no other row changed");
    if (!withMigration) run(ROLLBACK);
  });
}

// ── 4485 itself ──────────────────────────────────────────────────────────────

function decisionUpdate(companion: boolean) {
  const known = "public.rab_decide_application(uuid,jsonb,jsonb)";
  const stored = () => scalar(`SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(a ORDER BY id) FROM rent_buddy_applications a),
    (SELECT jsonb_agg(p ORDER BY id) FROM rent_buddy_profiles p),
    (SELECT jsonb_agg(r ORDER BY id) FROM rent_buddy_admin_actions r))::text)`);
  const decided = (a: ReturnType<typeof application>) => actions(a.id, "status_changed_to_approved");
  it("a suspended page inserted after the state comparison wins over an earlier approval", async () => {
    const a = application();
    const db = urlOf(scalar("SELECT current_database()")!);
    const writer = new pg.Client(db), creator = new pg.Client(db);
    // Pause the real decision in this disposable copy just after it has seen no page.
    // Waiting before the comparison would exercise only the ordinary stale-state check.
    const text = /CREATE OR REPLACE FUNCTION[^]*?\nEND\n\$\$;/.exec(companion ? noticeUpdate() : DECISION)![0];
    const compared = "IF state<>p_seen THEN RETURN jsonb_build_object('outcome','changed'); END IF;";
    assert.ok(text.includes(compared));
    await writer.connect();
    try {
      await creator.connect();
      exec(text.replace(compared, compared + "\n  PERFORM pg_advisory_xact_lock(4485, 1);"));
      await writer.query("SET ROLE service_role; SET statement_timeout='15s'");
      const state = (await writer.query("SELECT public.rab_decide_application($1)->'state' AS s", [a.id])).rows[0].s;
      assert.equal(state.page, null);
      const pid = (await writer.query("SELECT pg_backend_pid() AS id")).rows[0].id;
      await creator.query("BEGIN; SET LOCAL statement_timeout='10s'; SELECT pg_advisory_xact_lock(4485, 1)");
      const page = { city: a.city, categories: ["city"], languages: ["en"], status: "active", admin_status: "active" };
      const decision = { admin_id: admin, status: "approved", notes: null, decide: true, record: true, page };
      const pending = writer.query("SELECT public.rab_decide_application($1,$2,$3)->>'outcome' AS outcome", [a.id, state, decision]);
      try {
        const until = Date.now() + 8000;
        while (!(await creator.query("SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting", [pid])).rows[0].waiting) {
          assert.ok(Date.now() < until, "writer did not reach the state comparison");
          await new Promise(resolve => setTimeout(resolve, 15));
        }
        await creator.query(`INSERT INTO rent_buddy_profiles(user_id,city,categories,languages,status,admin_status)
          VALUES ($1,'Porto',ARRAY['food'],ARRAY['pt'],'suspended','disabled')`, [a.user]);
        await creator.query("COMMIT");
      } finally {
        await creator.query("ROLLBACK");
        assert.equal((await pending).rows[0].outcome, "changed");
      }
      assert.deepEqual([a.stored().status, actions(a.id)], ["pending", 0]);
      assert.deepEqual(one(`SELECT city,categories,status,admin_status FROM rent_buddy_profiles WHERE user_id='${a.user}'`),
        { city: "Porto", categories: ["food"], status: "suspended", admin_status: "disabled" });
    } finally {
      await creator.end();
      await writer.end();
      exec(text);
    }
  });
  if (companion) it("a reversal between read and write refuses the note and a retry after upgrade saves it once", async () => {
    const b = buddy(), a = application(b.user, "approved", b.city), waits = person("decidewaits");
    real(a.user);
    exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=now()-interval '300 days' WHERE id='${a.id}';
      INSERT INTO rent_buddy_waitlist(user_id,city,status) VALUES('${waits}','${a.city}','active')`);
    const press = () => a.decide({ status: "approved", seenStatus: "approved", reviewNotes: "Add this.", approvedCategories: ["food"] }, admin2);
    const who = () => one<Row>(`SELECT reviewed_by,reviewed_at::text FROM rent_buddy_applications WHERE id='${a.id}'`);
    const effects = () => [a.heard(), a.trusted(), scalar(`SELECT count(*) FROM notifications WHERE user_id='${waits}'`)];
    const reviewer = who(), was = stored();
    try {
      const [answer] = await during(STEP, press, async () => run(noticeReverse()));
      upgradeRequired(answer);
      assert.equal(bodyDigest(), originalBody);
      upgradeRequired(await press());
      await settled();
      assert.equal(stored(), was);
      assert.deepEqual(effects(), [[], 0, "0"]);
    } finally { run(noticeUpdate()); }
    assert.equal((await losing(STEP, press)).status, 500);
    ok(await press(), await press());
    await settled();
    assert.deepEqual([who(), b.categories(), effects()], [reviewer, ["food"], [[], 0, "0"]]);
    assert.equal(scalar(`SELECT review_notes FROM rent_buddy_applications WHERE id='${a.id}'`), "Add this.");
    assert.deepEqual(rows(`SELECT admin_id,notes FROM rent_buddy_admin_actions WHERE target_id='${a.id}' ORDER BY created_at`),
      [{ admin_id: admin, notes: null }, { admin_id: admin2, notes: "Add this." }]);
  });
  if (companion) it("an incomplete approval waits for the upgrade and survives a lost reply when retried", async () => {
    const a = application(undefined, "approved");
    exec(`UPDATE rent_buddy_applications SET reviewed_by='${admin}',reviewed_at=now()-interval '3 days' WHERE id='${a.id}'`);
    const press = () => a.decide({ status: "approved" }, admin2);
    const [answer] = await during(STEP, press, async () => run(noticeReverse()));
    try {
      upgradeRequired(answer);
      assert.deepEqual([a.page(), actions(a.id), a.told(), a.trusted()], [null, 0, 0, 0]);
    } finally { run(noticeUpdate()); }
    assert.equal((await losing(STEP, press)).status, 500);
    ok(await press(), await press());
    await settled();
    assert.deepEqual([a.page()!.status, actions(a.id), a.heard(), a.trusted()], ["active", 1, ["approved"], 1]);
  });
  if (companion) it("both directions refuse missing or incorrect 4485 receipts and catalog drift", () => {
    const receipt = () => scalar(`SELECT row_to_json(r)::text FROM schema_migration_ledger r WHERE filename='${receipt4485}'`);
    const initial = receipt();
    for (const sql of [noticeReverse(), noticeUpdate()]) {
      const before = bodyDigest();
      // Keep every deliberate fault in the same transaction as the attempted change.
      const fault = (statement: string, why: RegExp) => {
        refused(sql.replace("BEGIN;", `BEGIN;
${statement};`), why);
        assert.equal(bodyDigest(), before);
        assert.equal(receipt(), initial);
      };
      fault(`DELETE FROM schema_migration_ledger WHERE filename='${receipt4485}'`, /receipt for 4485/);
      fault(`UPDATE schema_migration_ledger SET checksum='wrong' WHERE filename='${receipt4485}'`, /receipt for 4485/);
      fault(`ALTER FUNCTION ${known} SECURITY DEFINER`, /Unexpected Buddy/);
      fault(`ALTER FUNCTION ${known} SET search_path=public`, /Unexpected Buddy/);
      fault(`GRANT EXECUTE ON FUNCTION ${known} TO authenticated`, /only the server/);
      fault(`GRANT EXECUTE ON FUNCTION ${known} TO service_role WITH GRANT OPTION`, /only the server/);
      fault(`REVOKE EXECUTE ON FUNCTION ${known} FROM service_role`, /only the server/);
      run(sql);
      assert.equal(receipt(), initial);
      assert.equal(bodyDigest(), sql === noticeReverse() ? originalBody : companionBody);
    }
  });
  if (companion) it("the notice change preserves the recorded source, decisions and grants and can be reversed", () => {
    const fingerprint = () => scalar("SELECT md5(prosrc)||':'||proowner::text||':'||proacl::text FROM pg_proc WHERE oid='public.rab_decide_application(uuid,jsonb,jsonb)'::regprocedure");
    const rowsBefore = stored(), latest = fingerprint();
    run(noticeUpdate());
    assert.equal(fingerprint(), latest);
    refused(DECISION_UNDO, /not the text of 4485/);
    refused(DECISION, /not a text this file knows/);
    run(noticeReverse());
    const previous = fingerprint();
    assert.notEqual(previous, latest);
    refused(noticeReverse(), /Unrecognized Buddy/);
    run(noticeUpdate());
    assert.equal(fingerprint(), latest);
    run(noticeReverse());
    assert.equal(fingerprint(), previous);
    assert.equal(stored(), rowsBefore);
    run(noticeUpdate());
  });
  if (companion) return; // The remaining tests require original 4485, even when run individually.
  it("4485 applies twice, can be undone and applied again, and what was decided with it holds without it", async () => {
    const a = application(), b = application(), press = (x: typeof a) => x.decide({ status: "approved", seenStatus: "pending" });
    ok(await press(a)); await settled();
    const had = stored(); run(DECISION); run(DECISION); assert.equal(stored(), had);
    const receipts = () => rows<{ f: string }>("SELECT filename AS f FROM schema_migration_ledger WHERE checksum='synthetic' ORDER BY 1").map((r) => r.f);
    exec("DELETE FROM schema_migration_ledger WHERE filename='4485_rab_application_decision.sql'; INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('4485_rab_application_decision.sql','synthetic','ci'),('synthetic_neighbour.sql','synthetic','ci')");
    run(DECISION_UNDO); assert.deepEqual([inOneStep(), stored(), receipts()], [false, had, ["synthetic_neighbour.sql"]]);
    refused(DECISION_UNDO, /4485 is not installed/); exec("DELETE FROM schema_migration_ledger WHERE checksum='synthetic'");
    const page = (x: typeof a, word: string) => call(admin2, "POST", `/rent-a-buddy/admin/buddies/${x.page()!.id}/${word}`, {});
    ok(await press(a), await press(b), await page(a, "reject")); conflict(await press(a), /the page was rejected/); assert.deepEqual([decided(a), decided(b)], [1, 1], "the server without it finds the record");
    run(DECISION); ok(await press(b)); conflict(await press(a), /the page was rejected/); assert.deepEqual([inOneStep(), decided(a), decided(b)], [true, 1, 1], "and the other way round");
  });
  it("losing 4485 between the read and write never falls through to a partial write", async () => {
    const a = application(), press = () => a.decide({ status: "approved", reviewNotes: "Ready." });
    const was = stored();
    const [answer] = await during(STEP, press, async () => run(DECISION_UNDO));
    try {
      upgradeRequired(answer);
      assert.equal(stored(), was);
      assert.deepEqual([a.heard(), a.trusted()], [[], 0]);
      ok(await press(), await press()); // a new request reads a stable legacy schema
      await settled();
      assert.deepEqual([a.page()!.status, actions(a.id), a.heard(), a.trusted()], ["active", 1, ["approved"], 1]);
    } finally { run(DECISION); }
  });
  it("losing 4485 after a stale write requires a new request", async () => {
    const a = application(), press = () => a.decide({ status: "approved" });
    try {
      const [answer] = await during(STEP, press, async () => {
        exec(`UPDATE rent_buddy_applications SET updated_at=updated_at+interval '1 second' WHERE id='${a.id}'`);
        // The stale write returns changed. Remove 4485 just before the next read.
        meeting = { at: /"rab_decide_application"\(/, go: async () => run(DECISION_UNDO) };
      });
      assert.equal(inOneStep(), false);
      upgradeRequired(answer);
      assert.deepEqual([a.stored().status, a.page(), actions(a.id), a.heard(), a.trusted()], ["pending", null, 0, [], 0]);
    } finally { run(DECISION); }
  });
  it("4485 replaces no other text, needs its keys and columns, and only the server may run it", () => {
    const text = /CREATE OR REPLACE FUNCTION[^]*?\nEND\n\$\$;/.exec(DECISION)![0];
    exec(text.replace("BEGIN", "BEGIN -- changed"));
    refused(DECISION, /PRECONDITION FAILED \(4485\): rab_decide_application is not a text/); refused(DECISION_UNDO, /not the text of 4485/);
    exec(text); run(DECISION);
    for (const [change, back] of [["ALTER TABLE rent_buddy_profiles DROP CONSTRAINT rent_buddy_profiles_user_id_key", "ALTER TABLE rent_buddy_profiles ADD CONSTRAINT rent_buddy_profiles_user_id_key UNIQUE (user_id)"],
      ["ALTER TABLE rent_buddy_applications RENAME COLUMN review_notes TO other_notes", "ALTER TABLE rent_buddy_applications RENAME COLUMN other_notes TO review_notes"]] as const) {
      exec(change); try { refused(DECISION, /PRECONDITION FAILED \(4485\)/); } finally { exec(back); }
    }
    for (const role of ["anon", "authenticated"]) assert.equal(scalar(`SELECT has_function_privilege('${role}','${known}','EXECUTE')`), "f");
    assert.equal(scalar(`SELECT has_function_privilege('service_role','${known}','EXECUTE')`), "t");
    const id = randomUUID(), a = application();
    assert.equal(scalar(`SELECT public.rab_decide_application('${id}')->>'outcome'`), "none");
    refused(`SELECT public.rab_decide_application('${a.id}','{}')`, /a whole decision/); refused(`SELECT public.rab_decide_application('${a.id}','{}','{"status":"pending"}')`, /a whole decision/);
    assert.equal(scalar(`SELECT public.rab_decide_application('${a.id}','{}','{"admin_id":"${admin}","status":"approved","decide":true,"record":true}')->>'outcome'`), "changed");
    assert.equal(a.stored().status, "pending");
  });
}

for (const schema of Object.keys(schemas) as Schema[]) {
  const withMigration = schema !== "legacy";
  describe(`decisions of administrators about Rent a Buddy, ${schemas[schema]}`, { skip }, () => {
    const copy = `buddy_decisions_${schema}`;
    before(() => open(copy, schema));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    describe("applications", applications);
    describe("who hears of it", () => news(schema));
    describe("the city rollout", rollouts);
    describe("reviews", reviews);
    describe("packages", packages);
    describe("controls and restrictions", places);
    describe("limits, risk and holds", people);
    describe("a request that names no Buddy yet", wishes); describe("people under 18", underAge); describe("available now", availableNow);
    describe("support reports", support);
    it("a decision whose record could not be written gets it with the same press again, once", async () => {
      const lost = async (what: () => Promise<Answer>, target: string, action: string, whole = false) => { // whole: without its record it is not stored either, and is told so
        const before = actions(target, action), answer = await refusing(/INSERT INTO public\."rent_buddy_admin_actions"/, what);
        if (whole) assert.equal(answer.status, 500, got(answer)); else ok(answer);
        assert.equal(actions(target, action), before);
        ok(await what(), await what());
        assert.equal(actions(target, action), before + 1, action);
      };
      const r = review(), a = application(), no = application(), h = buddy("suspended", "disabled", undefined, true), b = buddy(), id = randomUUID();
      const pending = (one: string) => `INSERT INTO rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,admin_review_status,is_active) VALUES('${one}','${b.id}','Evening walk','city',2,80,'pending',true)`;
      exec(pending(id));
      await lost(() => r.say("approve", "pending_moderation"), r.id, "review_approved");
      ok(await r.say("reject", "approved"));
      await lost(() => r.say("approve", r.stored()[0]), r.id, "review_approved");
      await lost(() => call(admin, "POST", `/rent-a-buddy/admin/packages/${id}/approve`, {}), id, "package_approve");
      await lost(() => call(admin, "POST", `/rent-a-buddy/admin/packages/${id}/disable`, {}), id, "package_disable");
      await lost(() => a.decide({ status: "approved" }), a.id, "status_changed_to_approved", inOneStep());
      await lost(() => no.decide({ status: "rejected" }), no.id, "status_changed_to_rejected", inOneStep());
      await lost(() => h.admin("reactivate", admin, { riskHold: true }), h.id, "reactivated");
      // The second press comes when the first decision is stored and its record is not: one record as well.
      const record = saved("rent_buddy_admin_actions"), r2 = review(), a2 = application(), h2 = buddy("suspended", "disabled"), id2 = randomUUID();
      exec(pending(id2));
      ok(...await during(record, () => r2.say("approve", "pending_moderation"), () => r2.say("approve", "pending_moderation", admin2)));
      ok(...await during(record, () => a2.decide({ status: "rejected" }), () => a2.decide({ status: "rejected" }, admin2)));
      ok(...await during(record, () => h2.admin("reactivate"), () => h2.admin("reactivate", admin2)));
      ok(...await during(record, () => call(admin, "POST", `/rent-a-buddy/admin/packages/${id2}/approve`, {}), () => call(admin2, "POST", `/rent-a-buddy/admin/packages/${id2}/approve`, {})));
      assert.deepEqual([r2.id, a2.id, h2.id, id2].map((x) => actions(x)), [1, 1, 1, 1]);
    });
    it("decisions still work while the switch of the whole feature is off", async () => {
      setFlag("rent_buddy_enabled", false);
      try {
        const b = buddy(), a = application(b.user, "approved", b.city), r = review();
        ok(await b.admin("suspend")); conflict(await a.decide({ status: "approved" }), /suspended/);
        ok(await r.say("reject", "pending_moderation")); conflict(await r.say("approve", "pending_moderation"), /rejected/);
        assert.deepEqual(b.stored(), ["suspended", "disabled", false]);
        assert.equal((await a.apply()).status >= 400, true);
      } finally { setFlag("rent_buddy_enabled", true); }
    });
    describe("the update", () => migration(withMigration));
    if (withMigration) describe("an application decided in one step", () => oneStep(schema === "companion"));
    if (withMigration) describe("the update to one step", () => decisionUpdate(schema === "companion"));
  });
}
