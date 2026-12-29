/**
 * What an administrator decides about Rent a Buddy is what holds afterwards: applications, pages, the city rollout, reviews,
 * packages, launch controls, city restrictions, limits, risk and support reports. Over HTTP through the real routes and
 * PostgreSQL, on two structures:
 *
 *   without 4482 and 4485   a copy of the database this suite is given, with both taken out where they are installed
 *   with them               every check as well. 4485 stores the decision about an application in one step: the statement
 *                           of that step then stands for each of the three writes it holds
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after everything
 * it has read. Nothing waits for a clock. PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = file("../../migrations/4482_city_restriction_identity.sql");
const ROLLBACK = file("../../../../../db/rollback/2026-12-28-4482-city-restriction-identity-rollback.sql");
const DECISION = file("../../migrations/4485_rab_application_decision.sql"), DECISION_UNDO = file("../../../../../db/rollback/2026-12-29-4485-rab-application-decision-rollback.sql");
const inOneStep = () => scalar("SELECT to_regprocedure('public.rab_decide_application(uuid,jsonb,jsonb)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };
const refused = (sql: string, why: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0); assert.match(r.stderr, why); };
const installed = () => scalar("SELECT EXISTS(SELECT FROM pg_constraint WHERE conname='rent_buddy_city_restrictions_key_nnd')") === "t";

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "", admin2 = "", reader = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, refusal: RegExp | null = null;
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
/** What a route still does after its answer (notices, trust events) is over. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION : ROLLBACK);
  if (withMigration !== inOneStep()) run(withMigration ? DECISION : DECISION_UNDO);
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
    told: () => Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${user}'`)), trusted: () => Number(scalar(`SELECT count(*) FROM trust_events WHERE user_id='${user}'`)) };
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
      assert.deepEqual([a.page()!.status, a.page()!.admin_status], ["rejected", before ? "rejected" : "active"]);
      const seen = says ? await a.shown("rejected") : {}, told = a.told(), records = approved();
      exec(`UPDATE notifications SET created_at=now()-interval '3 days' WHERE user_id='${a.user}'`); // the same notice is not sent twice in a short time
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

/** With 4485: the decision, the page and the record are stored together, or not at all. */
function oneStep() {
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
  it("an approval from before without its page is finished by the next press, with the words of whoever made it, once", async () => {
    for (const page of ["missing", "pending"] as const) for (const seen of SEEN) for (const only of [undefined, ["food"]]) {
      const a = before(page), press = (who: string) => a.decide({ status: "approved", ...seen, ...(only ? { approvedCategories: only } : {}) }, who), why = JSON.stringify([page, seen, only]);
      ok(...await during(saved("rent_buddy_profiles"), () => press(admin), () => press(admin2)), await press(admin2)); await settled();
      assert.deepEqual([a.page()!.status, a.page()!.categories, records(a), a.told(), a.trusted()], ["active", only ?? ["city", "food"], [first()], 1, 1], why);
    }
    const a = before("missing"); ok(await a.decide({ status: "approved", reviewNotes: "I agree." }, admin2));
    assert.deepEqual(records(a), [first(), entry(admin2, "approved", "I agree.")], "words of their own are a decision of their own, and the first one is not lost");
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

function decisionUpdate() {
  const known = "public.rab_decide_application(uuid,jsonb,jsonb)", stored = () => scalar(`SELECT md5((SELECT string_agg(a::text,'' ORDER BY id) FROM rent_buddy_applications a)||(SELECT string_agg(p::text,'' ORDER BY id) FROM rent_buddy_profiles p)||(SELECT string_agg(r::text,'' ORDER BY id) FROM rent_buddy_admin_actions r))`);
  const decided = (a: ReturnType<typeof application>) => actions(a.id, "status_changed_to_approved");
  it("a suspended page inserted after the state comparison wins over an earlier approval", async () => {
    const a = application();
    const db = urlOf(scalar("SELECT current_database()")!);
    const writer = new pg.Client(db), creator = new pg.Client(db);
    // Pause the real decision in this disposable copy just after it has seen no page.
    // Waiting before the comparison would exercise only the ordinary stale-state check.
    const text = /CREATE OR REPLACE FUNCTION[^]*?\nEND\n\$\$;/.exec(DECISION)![0];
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

for (const withMigration of [false, true]) {
  describe(`decisions of administrators about Rent a Buddy, ${withMigration ? "with" : "without"} 4482 and 4485`, { skip }, () => {
    const copy = `buddy_decisions_${withMigration ? "with" : "without"}`;
    before(() => open(copy, withMigration));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    describe("applications", applications);
    describe("the city rollout", rollouts);
    describe("reviews", reviews);
    describe("packages", packages);
    describe("controls and restrictions", places);
    describe("limits, risk and holds", people);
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
    if (withMigration) describe("an application decided in one step", oneStep);
    if (withMigration) describe("the update to one step", decisionUpdate);
  });
}
