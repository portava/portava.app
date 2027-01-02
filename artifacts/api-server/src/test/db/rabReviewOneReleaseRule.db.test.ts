/**
 * Who may review a Buddy booking, when a review becomes readable, and what follows from it: over HTTP through the real
 * routes, the real worker step (publishDueReviews) and PostgreSQL, on three structures (migration 4472).
 *
 *   as migrated          a copy of the database this suite is given
 *   the earlier design   the same without 4472 and with fixtures/earlierBuddyReviewDesign.sql, where it is not there yet.
 *                        The faults of the two designs together have to show here. A check that names one must fail.
 *   repaired             that copy after 4472. Every check passes.
 *
 * Real: routes, supabase-js, triggers, functions, the admin's decisions, trust, stamp and notice. PostgREST is
 * postgrestSqlBridge. Time passes by moving the rows of one booking into the past (`later`); the exact deadline is met
 * inside one transaction, where now() stands still. Synthetic people; the copies are dropped afterwards.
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
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { publishDueReviews } from "../../lib/rentBuddyRequestSweeper.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const REPAIR = file("../../migrations/4472_rab_review_one_release_rule.sql");
const BACK = file("../../../../../db/rollback/2026-12-28-4472-rab-review-one-release-rule-rollback.sql");
const EARLIER = file("../fixtures/earlierBuddyReviewDesign.sql");
const JOB = "UPDATE public.rent_buddy_reviews SET rating_release_pending=false WHERE rating_release_pending AND blind_until<=statement_timestamp()";
const hasRepair = () => scalar("SELECT to_regprocedure('public.rab_set_public_rating(uuid)') IS NOT NULL") === "t";
const hasEarlierDesign = () => scalar("SELECT to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NOT NULL") === "t";

type Row = Record<string, any>;
type Side = "traveler" | "buddy";
const SIDES: Side[] = ["traveler", "buddy"];
const STATUSES = ["completed", "completed_pending_traveler_confirmation", "disputed"];
const other = (side: Side): Side => (side === "traveler" ? "buddy" : "traveler");
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

// ── One structure: a copy of the database with the routes in front of it ─────

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "";
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  query: async (sql) => last(await pool.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  },
};

async function open(copy: string, prepare: () => void): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('trust_engine_enabled',true),('stamp_system_v2_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;
    INSERT INTO stamp_definitions(slug,name,stamp_type,category,rarity,is_active,is_repeatable)
      VALUES('top_rated_buddy','Top Rated Buddy','rent_buddy','rent_buddy','rare',true,false) ON CONFLICT (slug) DO UPDATE SET is_active=true`);
  prepare();
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://buddy-reviews.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  const { default: api } = await import("../../routes/rentABuddy.js"), { default: decisions } = await import("../../routes/rentABuddySpec.js");
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use("/api", api, decisions);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rent-a-buddy`;
  admin = person("reviewadmin");
  exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
}
async function close(copy: string): Promise<void> {
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; return id; };
async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Row }> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

// ── People, bookings and what they do ────────────────────────────────────────

interface World { traveler: string; buddy: string; profile: string; market: string }
/** A Buddy and a traveler in a market of their own. `pilot`: its approved policy is rab-review-v1.0, seven days. */
function world(pilot = true): World {
  const w = { traveler: person("reviewtraveler"), buddy: person("reviewbuddy"), profile: randomUUID(), market: `fx-${randomUUID().slice(0, 8)}` };
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,display_name,city,country,status,admin_status,verified) VALUES('${w.profile}','${w.buddy}','Synthetic Buddy','${w.market}','US','active','active',true)`);
  if (pilot) approvePolicy(w);
  return w;
}
const approvePolicy = (w: World) => exec(`INSERT INTO rab_review_policies(market,service,version,approval_reference,effective_from,release_on_pair,delay_seconds)
  VALUES('${w.market}','svc','rab-review-v1.0','local exercise only',now()-interval '90 days',true,604800)`);

interface Served { status?: string; ended?: string; lasted?: string; met?: boolean; segment?: boolean }
/** A booking whose service ended `ended` ago after `lasted`. Written as rows: how a service is held is tested elsewhere. */
function bookingSql(w: World, id: string, o: Served = {}): string {
  const { status = "completed", ended = "1 day", lasted = "1 hour", met = true, segment = true } = o;
  const end = `now()-interval '${ended}'`, start = `${end}-interval '${lasted}'`;
  return `SET LOCAL session_replication_role=replica;
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status,started_at,completed_at,rab_generation)
      VALUES('${id}','${w.profile}','${w.traveler}',(${end})::date,1,'${w.market}','svc','${status}',${start},${status === "completed" ? end : "NULL"},0);
    ${met ? `INSERT INTO rab_rescue_meetups(offer_id,generation,case_revision,seconds,total_minor,code_hash,expires_at,verified_at) VALUES('${id}',0,1,3600,2000,'\\x00',now(),${start});` : ""}
    ${segment ? `INSERT INTO rab_served_segments(booking_id,buddy_id,began_at,ended_at,currency,reason) VALUES('${id}','${w.profile}',${start},${end},'USD','${lasted === "1 hour" ? "session_ended" : "early_exit"}');` : ""}
    SET LOCAL session_replication_role=origin;`;
}
const booking = (w: World, o: Served = {}): string => { const id = randomUUID(); exec(bookingSql(w, id, o), { single: true }); return id; };

const right = (who: string, b: string) => call(who, "GET", `/bookings/${b}/review-right`);
const words = (side: Side, b: string) => `The words of the ${side} about ${b.slice(0, 8)}`;
const post = (w: World, side: Side, b: string, rating = 5) => call(w[side], "POST", `/bookings/${b}/review`, { rating, body: words(side, b) });
async function write(w: World, side: Side, b: string, rating = 5): Promise<string> {
  const saved = await post(w, side, b, rating);
  assert.equal(saved.status, 201, `the ${side}'s review: ${JSON.stringify(saved.body)}`);
  return saved.body.review.id;
}
async function decide(review: string, decision: "approve" | "reject", seenStatus?: string): Promise<void> {
  const r = await call(admin, "POST", `/admin/reviews/${review}/${decision}`, { seenStatus, ...(decision === "reject" && { reason: "synthetic" }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
/** The worker's step, as its minute tick runs it, and the job of the earlier design where that is installed. */
async function sweep(): Promise<void> {
  if (hasEarlierDesign()) exec(JOB);
  await publishDueReviews(bridge.client);
}
/** Lets `time` pass for one booking and its reviews. */
const later = (b: string, time: string) => exec(`SET LOCAL session_replication_role=replica;
  UPDATE rent_buddy_bookings SET started_at=started_at-interval '${time}',completed_at=completed_at-interval '${time}' WHERE id='${b}';
  UPDATE rab_rescue_meetups SET verified_at=verified_at-interval '${time}' WHERE offer_id='${b}';
  UPDATE rab_served_segments SET began_at=began_at-interval '${time}',ended_at=ended_at-interval '${time}' WHERE booking_id='${b}';
  UPDATE rent_buddy_reviews SET created_at=created_at-interval '${time}',blind_until=blind_until-interval '${time}',
    rab_served_from=rab_served_from-interval '${time}',rab_served_until=rab_served_until-interval '${time}' WHERE booking_id='${b}'`, { single: true });

/** Everything that would tell somebody about a review of booking `b`, on every way there is. */
async function shown(w: World, b: string) {
  const receipts = async (reader: Side) => {
    const r = await right(w[reader], b);
    assert.equal(r.status, 200);
    return r.body.reviews.some((x: Row) => !x.authored && x.body === words(other(reader), b));
  };
  const list = await call(w.traveler, "GET", `/buddies/${w.profile}/reviews`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const page = await call(w.traveler, "GET", `/buddies/${w.profile}`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const db = rows<Row>(`SELECT average_rating::float8 AS stars,review_count::int AS reviews,
      rab_passport_service_reviews('${w.buddy}')->>'asBuddy' AS as_buddy, rab_passport_service_reviews('${w.traveler}')->>'asTraveler' AS as_traveler,
      (SELECT count(*)::int FROM trust_events t JOIN rent_buddy_reviews r ON r.id::text=t.source_id WHERE t.source_type='review' AND r.booking_id='${b}') AS credits,
      (SELECT count(*)::int FROM user_stamps s JOIN stamp_definitions d ON d.id=s.stamp_definition_id WHERE s.user_id='${w.buddy}' AND d.slug='top_rated_buddy') AS stamps,
      (SELECT count(*)::int FROM notifications WHERE user_id IN ('${w.buddy}','${w.traveler}')) AS notices
    FROM rent_buddy_profiles WHERE id='${w.profile}'`)[0]!;
  const text = words("traveler", b), listed = list.body.reviews.some((x: Row) => x.body === text);
  assert.deepEqual([JSON.stringify(page.body).includes(text), Number(page.body.buddy.reviewCount), Number(page.body.buddy.averageRating ?? 0)],
    [listed, db.reviews, db.stars], "the Buddy's own page says what the list of the reviews says");
  return {
    toBuddy: await receipts("buddy"), toTraveler: await receipts("traveler"),
    inPublic: listed,
    reviews: db.reviews, stars: db.stars, asBuddy: Number(db.as_buddy), asTraveler: Number(db.as_traveler),
    credits: db.credits, stamps: db.stamps, notices: db.notices,
  };
}
const NOTHING = { toBuddy: false, toTraveler: false, inPublic: false, reviews: 0, stars: 0, asBuddy: 0, asTraveler: 0, credits: 0, stamps: 0, notices: 0 };
/** Only the traveler's review with `stars` is out. */
const ONLY_TRAVELERS = (stars = 5) => ({ ...NOTHING, toBuddy: true, inPublic: true, reviews: 1, stars, asBuddy: 1, credits: 1 });
const BOTH = { ...ONLY_TRAVELERS(), toTraveler: true, asTraveler: 1, credits: 2 };
async function sees(w: World, b: string, expected: typeof NOTHING, when: string): Promise<void> {
  assert.deepEqual(await shown(w, b), expected, when);
}
/** Until the connection `pid` waits for a lock. */
async function stands(pid: number): Promise<void> {
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((ok) => setTimeout(ok, 20))) {
    if (scalar(`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}`) === "Lock") return;
  }
  throw new Error(`connection ${pid} never waited for a lock`);
}
/** What the worker finds due in this market. Zero is what keeps the queue of fifty free for others. */
const dueNow = () => Number(scalar("SELECT rab_release_due_reviews()"));

// ── The checks ───────────────────────────────────────────────────────────────

interface Check { name: string; /** What the earlier design does here before 4472. */ fault?: RegExp; /** A fault of 4310 alone, which the earlier design covers up. */ plain?: RegExp; /** Goes wrong before 4472 only by chance, so it proves nothing there. */ chance?: true; run: () => Promise<void> }

const CHECKS: Check[] = [
  { name: "a verified service, whole or partial, can be reviewed by both people in all three statuses, once", fault: /500|db_error/, async run() {
    const refused: string[] = [];
    for (const status of STATUSES) for (const lasted of ["1 hour", "18 minutes"]) for (const side of SIDES) {
      const w = world(), b = booking(w, { status, lasted }), what = `${status}, ${lasted}, ${side}`;
      const before = await right(w[side], b);
      assert.deepEqual([before.status, before.body], [200, { eligible: true, reviews: [] }], what);
      const saved = await post(w, side, b);
      if (saved.status !== 201) { refused.push(`${what}: ${saved.status} ${saved.body.error}`); continue; }
      const afterwards = await right(w[side], b);
      assert.equal(afterwards.body.eligible, false, `${what}: offered again`);
      assert.deepEqual(afterwards.body.reviews.map((r: Row) => [r.authored, r.body]), [[true, words(side, b)]], what);
      assert.equal((await post(w, side, b)).status, 409, `${what}: a second one`);
      assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b}'`), "1", what);
      assert.equal((await right(w[other(side)], b)).body.eligible, true, `${what}: the other person may still write`);
    }
    assert.deepEqual(refused, [], "offered and then refused");
  } },

  { name: "a verified session that the traveler or the Buddy ends, or that is then disputed, can be reviewed by both", fault: /500|db_error/, async run() {
    const refused: string[] = [];
    for (const how of ["the traveler ends it", "the Buddy ends it", "the traveler disputes it"]) {
      const w = world(), b = booking(w, { status: "in_progress", segment: false });
      const ended = await call(how === "the traveler ends it" ? w.traveler : w.buddy, "POST", `/bookings/${b}/complete`, {});
      assert.equal(ended.status, 200, `${how}: ${JSON.stringify(ended.body)}`);
      if (how === "the traveler disputes it") assert.equal((await call(w.traveler, "POST", `/bookings/${b}/dispute`, { reason: "other" })).status, 200);
      // These routes record the end on the booking and no segment of its own.
      assert.equal(scalar(`SELECT count(*) FROM rab_served_segments WHERE booking_id='${b}'`), "0");
      for (const side of SIDES) {
        assert.equal((await right(w[side], b)).body.eligible, true, `${how}, ${side}`);
        const saved = await post(w, side, b);
        if (saved.status !== 201) refused.push(`${how}, ${side}: ${saved.status} ${saved.body.error}`);
      }
    }
    assert.deepEqual(refused, [], "offered and then refused");
  } },

  // The end of such a service is on no row of the booking: the two may still be together. The dispute says until when it is proven.
  { name: "a verified session that is disputed while it runs can be reviewed by both, before and after the decision", fault: /disputed while it ran/, plain: /disputed while it ran/, async run() {
    for (const how of ["dispute", "cash"]) for (const when of ["before", "after"]) {
      const w = world(), b = booking(w, { status: "in_progress", segment: false }), what = `${how}, ${when} the decision`;
      assert.equal((await right(w.traveler, b)).body.eligible, false, `${what}: still running`);
      const disputed = how === "dispute" ? await call(w.traveler, "POST", `/bookings/${b}/dispute`, { reason: "other" })
        : await call(w.buddy, "POST", `/bookings/${b}/confirm-cash`, { confirmed: false });
      assert.equal(disputed.status, 200, JSON.stringify(disputed.body));
      if (when === "after") {
        const decided = await call(admin, "POST", `/admin/bookings/${b}/resolve-dispute`, { resolution: "synthetic", favorTraveler: false });
        assert.equal(decided.status, 200, JSON.stringify(decided.body));
      }
      assert.deepEqual(rows(`SELECT status::text,completed_at FROM rent_buddy_bookings WHERE id='${b}'`), [{ status: when === "after" ? "completed" : "disputed", completed_at: null }], "no end is made up on the booking");
      for (const side of SIDES) {
        const offered = (await right(w[side], b)).body.eligible, saved = await post(w, side, b);
        assert.deepEqual([offered, saved.status], [true, 201], `${what}, ${side}: disputed while it ran`);
      }
      assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews r JOIN rent_buddy_disputes d USING (booking_id)
        WHERE r.booking_id='${b}' AND r.rab_served_until=d.created_at AND r.blind_until=d.created_at+interval '7 days'`), "2", `${what}: the seven days begin when the dispute was opened`);
    }
    // A dispute proves no service: not without a meeting, not before it, and not once the booking is cancelled.
    for (const [what, o, opened] of [["never met", { met: false }, "now()"], ["opened before the meeting", {}, "now()-interval '3 days'"], ["cancelled", { status: "cancelled" }, "now()"]] as const) {
      const w = world(), b = booking(w, { status: "disputed", segment: false, ...o });
      exec(`INSERT INTO rent_buddy_disputes(booking_id,raised_by,reason,created_at) VALUES('${b}','${w.traveler}','other',${opened})`);
      for (const side of SIDES) assert.deepEqual([(await right(w[side], b)).body.eligible, (await post(w, side, b)).status], [false, 409], `${what}, ${side}`);
    }
  } },

  { name: "a review holds stars, scores and words within their limits, and no photos; anything else is refused and nothing is saved", async run() {
    const w = world(), b = booking(w), send = (more: Row) => call(w.traveler, "POST", `/bookings/${b}/review`, { rating: 5, ...more });
    for (const more of [{ photos: [`post-media/${w.buddy}/1.jpg`] }, { photos: ["https://elsewhere.invalid/x.jpg"] }, { photos: [`post-media/${w.traveler}/1.jpg`] }, { photos: [1, { a: 1 }] }, { photos: "x" },
      { body: "x".repeat(2001) }, { body: { a: 1 } }, { safetyScore: 99999 }, { safetyScore: "abc" }, { communicationScore: 0 }, { punctualityScore: 4.5 },
      { categoryRatings: { safety: 6 } }, { categoryRatings: { safety: "five" } }, { categoryRatings: [5] }, { categoryRatings: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`c${i}`, 5])) }]) {
      const refused = await send(more);
      assert.deepEqual([refused.status, refused.body.error], [400, "invalid_payload"], JSON.stringify(more).slice(0, 80));
    }
    assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b}'`), "0");
    // What the review form sends, and the empty values that a client may send for what was left out.
    const saved = await send({ body: "x".repeat(2000), safetyScore: 5, communicationScore: 1, punctualityScore: null, categoryRatings: { safety: 5, onTime: 1 }, photos: [] });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.deepEqual(rows(`SELECT length(body) AS words,safety_score,communication_score,punctuality_score,category_ratings,photos FROM rent_buddy_reviews WHERE booking_id='${b}'`),
      [{ words: 2000, safety_score: 5, communication_score: 1, punctuality_score: null, category_ratings: { safety: 5, onTime: 1 }, photos: [] }]);
  } },

  { name: "without a verified service, or for somebody else, nothing is offered and nothing is saved", async run() {
    const stranger = person("reviewstranger");
    const cases: Array<[string, Served]> = [
      ["requested", { status: "requested" }], ["scheduled", { status: "scheduled" }], ["in progress", { status: "in_progress" }], ["cancelled", { status: "cancelled" }],
      ["cancelled before it began", { status: "cancelled", met: false, segment: false }],
      ["completed, never met", { met: false, segment: false }], ["disputed, never met", { status: "disputed", met: false, segment: false }],
      ["waiting, met but no end on record", { status: "completed_pending_traveler_confirmation", segment: false }],
      ["disputed, met but no end on record", { status: "disputed", segment: false }], ["ended the moment it began", { lasted: "0 seconds" }],
    ];
    for (const [what, o] of cases) {
      const w = world(), b = booking(w, o);
      for (const side of SIDES) {
        assert.deepEqual((await right(w[side], b)).body, { eligible: false, reviews: [] }, `${what}, ${side}`);
        const saved = await post(w, side, b);
        assert.deepEqual([saved.status, saved.body.error], [409, "verified_segment_required"], `${what}, ${side}`);
      }
      assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b}'`), "0", what);
    }
    const w = world(), b = booking(w);
    assert.equal((await right(stranger, b)).body.eligible, false);
    assert.equal((await call(stranger, "POST", `/bookings/${b}/review`, { rating: 5 })).status, 403);
    // Past the route, the database itself refuses a role or a person that does not belong.
    for (const [reviewer, reviewee, role] of [[stranger, w.buddy, "traveler"], [w.traveler, w.buddy, "buddy"], [w.traveler, stranger, "traveler"]]) {
      const r = psql(`SET LOCAL ROLE service_role; INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating) VALUES('${b}','${reviewer}','${reviewee}','${role}',5)`, { single: true });
      assert.match(r.stderr, /verified_segment_required/);
    }
  } },

  { name: "while Rent a Buddy is off a review is neither offered nor taken, and what was written stays readable to its author", async run() {
    const w = world(), b = booking(w), written = booking(w);
    await write(w, "traveler", written);
    exec("UPDATE feature_flags SET enabled=false WHERE flag='rent_buddy_enabled'");
    try {
      const offered = await right(w.traveler, b);
      assert.equal((await post(w, "traveler", b)).status, 403);
      assert.deepEqual([offered.status, offered.body.eligible], [200, false], "offered although it will be refused");
      assert.equal((await right(w.traveler, written)).body.reviews.length, 1);
    } finally { exec("UPDATE feature_flags SET enabled=true WHERE flag='rent_buddy_enabled'"); }
    assert.equal((await right(w.traveler, b)).body.eligible, true, "offered again");
    // An unreadable switch is not an answer: no offer is hidden by it.
    bridge.faults.push(({ target, params }) => target === "feature_flags" && params.get("flag") === "eq.rent_buddy_enabled" ? { status: 503, body: { code: "57014", message: "synthetic" } } : null);
    try { assert.equal((await right(w.traveler, b)).status, 503); } finally { bridge.faults.pop(); }
  } },

  { name: "one review alone, approved or not, is hidden until its seven days are over", async run() {
    const w = world(), b = booking(w);
    const mine = await write(w, "traveler", b);
    await sweep();
    await sees(w, b, NOTHING, "written");
    await decide(mine, "approve");
    await sweep();
    await sees(w, b, NOTHING, "approved, one day after the service");
    later(b, "5 days 23 hours");
    await sweep();
    await sees(w, b, NOTHING, "approved, an hour before the deadline");
    later(b, "1 hour 1 minute");
    await sweep();
    await sees(w, b, ONLY_TRAVELERS(), "after the deadline");
    await sweep();
    await sees(w, b, ONLY_TRAVELERS(), "the next runs add nothing");
  } },

  { name: "the second review does not end the blind period while either of the two waits for moderation", fault: /before moderation is through/, async run() {
    for (const first of SIDES) for (const approveFirst of ["before", "after"]) {
      const w = world(), b = booking(w);
      const one = await write(w, first, b);
      if (approveFirst === "before") await decide(one, "approve");
      const two = await write(w, other(first), b);
      await sweep();
      await sees(w, b, NOTHING, `${first} first, before moderation is through`);
      if (approveFirst === "after") await decide(one, "approve");
      await sweep(); await sweep();
      await sees(w, b, NOTHING, `${first} first, approved ${approveFirst} the second came; that one waits: before moderation is through`);
      await decide(two, "approve");
      await sweep();
      await sees(w, b, BOTH, "both approved");
      await sweep();
      await sees(w, b, BOTH, "once");
    }
  } },

  { name: "three good reviews whose answers wait for moderation give no stars, credit, stamp, Passport total or notice", fault: /before moderation is through/, async run() {
    const w = world(), bs = [booking(w), booking(w), booking(w)], answers: string[] = [];
    for (const b of bs) { await decide(await write(w, "traveler", b), "approve"); answers.push(await write(w, "buddy", b)); }
    for (let i = 0; i < 4; i++) await sweep();
    for (const b of bs) await sees(w, b, NOTHING, "before moderation is through");
    for (const id of answers) await decide(id, "approve");
    for (let i = 0; i < 3; i++) await sweep();
    const out = await shown(w, bs[0]!);
    assert.deepEqual([out.reviews, out.stars, out.asBuddy, out.asTraveler, out.credits, out.stamps, out.notices], [3, 5, 3, 3, 2, 1, 1], "all of it, once, after both were approved");
  } },

  { name: "a rejected review never shows, and the other one waits for the deadline", fault: /must wait/, async run() {
    const w = world(), b = booking(w);
    await decide(await write(w, "traveler", b, 4), "approve");
    await decide(await write(w, "buddy", b), "reject");
    await sweep();
    await sees(w, b, NOTHING, "it must wait");
    later(b, "6 days 1 minute");
    await sweep(); await sweep();
    await sees(w, b, ONLY_TRAVELERS(4), "after the deadline, the approved one only");
  } },

  { name: "a hold keeps a review back past its deadline, its removal lets it out, and an objection hides nothing", fault: /under a hold/, async run() {
    const w = world(), b = booking(w);
    const mine = await write(w, "traveler", b), theirs = await write(w, "buddy", b);
    await decide(mine, "approve");
    const held = await call(admin, "POST", `/admin/reviews/${theirs}/eligibility-hold`, { basis: "attendance", reason: "synthetic" });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    await decide(theirs, "approve");
    await sweep();
    await sees(w, b, NOTHING, "both approved, one under a hold");
    later(b, "6 days 1 minute");
    await sweep();
    await sees(w, b, ONLY_TRAVELERS(), "after the deadline the held one is still back");
    const queue = (await call(admin, "GET", "/admin/review-appeals")).body as unknown as Row[];
    const appeal = queue.find((a) => a.review_id === theirs)!;
    assert.equal((await call(admin, "POST", `/admin/review-appeals/${appeal.id}`, { uphold: true, reason: "synthetic" })).status, 200);
    await sweep();
    await sees(w, b, BOTH, "the hold is gone");
    // The Buddy objects to what is out: it stays out until somebody decides, and goes when it is removed.
    assert.equal((await call(w.buddy, "POST", `/reviews/${mine}/appeal`, { reason: "synthetic" })).status, 200);
    await sweep();
    await sees(w, b, BOTH, "an objection alone");
    const objection = ((await call(admin, "GET", "/admin/review-appeals")).body as unknown as Row[]).find((a) => a.review_id === mine)!;
    assert.equal((await call(admin, "POST", `/admin/review-appeals/${objection.id}`, { uphold: false, reason: "synthetic" })).status, 200);
    await sweep();
    const out = await shown(w, b);
    assert.deepEqual([out.inPublic, out.reviews, out.stars, out.asBuddy, out.toTraveler], [false, 0, 0, 0, true], "removed; the other person's stays");
  } },

  { name: "a hold that was already decided is not answered as if it held the review again", fault: /as if it were held/, plain: /as if it were held/, async run() {
    const w = world(), b = booking(w), mine = await write(w, "traveler", b);
    const hold = (reason: string) => call(admin, "POST", `/admin/reviews/${mine}/eligibility-hold`, { basis: "attendance", reason });
    const held = await hold("first");
    assert.deepEqual([held.status, await hold("first")], [200, held], "the same request again while it is held");
    const id = scalar(`SELECT id FROM rab_review_appeals WHERE review_id='${mine}'`);
    assert.equal((await call(admin, "POST", `/admin/review-appeals/${id}`, { uphold: true, reason: "synthetic" })).status, 200);
    for (const reason of ["first", "new evidence"]) {
      const again = await hold(reason);
      assert.deepEqual([again.status, again.body.error], [409, "decision_conflict"], `${reason}: as if it were held`);
    }
    assert.equal(scalar(`SELECT count(*) FROM rab_review_appeals WHERE review_id='${mine}' AND disposition='upheld'`), "1", "the first decision stays on record");
    assert.equal(scalar(`SELECT rab_review_under_hold('${mine}',true)`), "f");
  } },

  { name: "a review that is out and then rejected goes, comes back when it is approved again, and gives its credit once", fault: /must wait|once/, async run() {
    const w = world(), b = booking(w), mine = await write(w, "traveler", b), theirs = await write(w, "buddy", b);
    await decide(mine, "approve");
    await sweep();
    await sees(w, b, NOTHING, "it must wait for the other");
    await decide(theirs, "approve");
    await sweep();
    await decide(mine, "reject");
    await sweep();
    const gone = await shown(w, b);
    assert.deepEqual([gone.toBuddy, gone.inPublic, gone.reviews, gone.stars, gone.asBuddy, gone.toTraveler], [false, false, 0, 0, 0, true], "the other person's stays");
    await decide(mine, "approve", "rejected");
    await sweep(); await sweep();
    const again = await shown(w, b);
    assert.deepEqual([again.inPublic, again.reviews, again.stars, again.asBuddy, again.credits], [true, 1, 5, 1, 2], "back, with each credit once");
    // An objection that is refused leaves everything as it is.
    assert.equal((await call(w.buddy, "POST", `/reviews/${mine}/appeal`, { reason: "synthetic" })).status, 200);
    const objection = ((await call(admin, "GET", "/admin/review-appeals")).body as unknown as Row[]).find((a) => a.review_id === mine)!;
    assert.equal((await call(admin, "POST", `/admin/review-appeals/${objection.id}`, { uphold: true, reason: "synthetic" })).status, 200);
    await sweep();
    assert.deepEqual(await shown(w, b), again, "an objection that is refused");
  } },

  { name: "the worker does not wait for a review that somebody is deciding about, and finds it at the next run", fault: /lock timeout/, async run() {
    const w = world(), b = booking(w);
    await decide(await write(w, "traveler", b), "approve");
    later(b, "6 days 1 minute");
    const moderator = await pool.connect(), worker = await pool.connect();
    try {
      await moderator.query(`BEGIN; SELECT FROM rent_buddy_reviews WHERE booking_id='${b}' FOR UPDATE`);
      await worker.query("SET lock_timeout='2s'");
      assert.equal(Number((await worker.query("SELECT rab_release_due_reviews() AS n")).rows[0].n), 0);
      // The decision takes the booking after the review: with a worker that waits, one of the two is a deadlock victim.
      await moderator.query(`UPDATE rent_buddy_reviews SET moderation_status='rejected' WHERE booking_id='${b}'; UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE booking_id='${b}'; COMMIT`);
    } finally { await worker.query("RESET lock_timeout"); moderator.release(); worker.release(); }
    await sweep();
    await sees(w, b, ONLY_TRAVELERS(), "the next run");
  } },

  { name: "an answer that deadlocks with a decision about the review it would release is stored, once", async run() {
    const w = world(), b = booking(w), first = await write(w, "traveler", b);
    await decide(first, "approve");
    later(b, "6 days 1 minute"); // due, and the worker has not come yet
    const undone = bridge.failed.length, moderator = await pool.connect();
    try {
      // The moderator holds the review, the answer holds the booking and waits for the review, then the moderator wants the booking.
      await moderator.query(`BEGIN; SET LOCAL deadlock_timeout='20s'; SELECT FROM rent_buddy_reviews WHERE id='${first}' FOR UPDATE`);
      const answer = post(w, "buddy", b);
      for (const end = Date.now() + 10_000; ; await new Promise((ok) => setTimeout(ok, 5))) {
        if (scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'") === "1") break;
        assert.ok(Date.now() < end, "the answer never waited");
      }
      await moderator.query(`UPDATE rent_buddy_reviews SET moderation_status='rejected' WHERE id='${first}'; COMMIT`);
      const saved = await answer;
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
    } finally { await moderator.query("ROLLBACK"); moderator.release(); }
    assert.match(bridge.failed.slice(undone).join("\n"), /rent_buddy_reviews.*40P01/, "PostgreSQL did undo the answer once");
    assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b}' AND role='buddy'`), "1");
    await sweep();
    await sees(w, b, NOTHING, "one rejected, the other not yet looked at");
  } },

  { name: "a decision that began before a review came out and ends after it does not take that review out of the stars", plain: /stars/, async run() {
    const w = world(), out = booking(w), slow = booking(w);
    const waiting = await write(w, "traveler", slow), mine = await write(w, "traveler", out, 2), theirs = await write(w, "buddy", out);
    const holder = await pool.connect(), moderator = await pool.connect();
    try {
      await holder.query(`BEGIN; SELECT FROM rent_buddy_bookings WHERE id='${slow}' FOR UPDATE`);
      const pid = (await moderator.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const begun = moderator.query(`UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE id='${waiting}'`);
      await stands(pid);
      await decide(mine, "approve"); await decide(theirs, "approve");
      await holder.query("COMMIT");
      await begun;
    } finally { holder.release(); moderator.release(); }
    const seen = await shown(w, out);
    assert.deepEqual([seen.inPublic, seen.reviews, seen.stars], [true, 1, 2], "the stars count what is out");
  } },

  { name: "an objection from before the policy hides nothing once the policy is there", fault: /objection from before/, plain: /objection from before/, async run() {
    const w = world(false), b = booking(w), mine = await write(w, "traveler", b);
    await decide(mine, "approve");
    exec(`SELECT rab_appeal_review('${w.traveler}','${mine}','synthetic')`);
    later(b, "8 days");
    approvePolicy(w);
    await sweep();
    await sees(w, b, ONLY_TRAVELERS(), "the worker finds it: an objection from before");
  } },

  { name: "three workers with many bookings of the same Buddies release all of them and none is undone", chance: true, async run() {
    const ws = [world(), world(), world()], all: string[] = [];
    exec(Array.from({ length: 42 }, (_, i) => {
      const w = ws[i % 3]!, id = randomUUID(); all.push(id);
      return `${bookingSql(w, id, { ended: "9 days" })}
        INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating,body) VALUES('${id}','${w.traveler}','${w.buddy}','traveler',4,'x');
        SET LOCAL session_replication_role=replica; UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE booking_id='${id}'; SET LOCAL session_replication_role=origin;`;
    }).join("\n"), { single: true });
    const workers = await Promise.all([1, 2, 3].map(() => pool.connect()));
    try {
      // One may look again at a booking that another has just released. Twice, because one run takes 50.
      for (let run = 0; run < 2; run++) await Promise.all(workers.map((c) => c.query("SELECT rab_release_due_reviews()")));
    } finally { for (const c of workers) c.release(); }
    assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE is_public AND booking_id IN (${all.map((id) => `'${id}'`).join(",")})`), "42");
    for (const w of ws) assert.deepEqual(rows(`SELECT review_count::int AS n,average_rating::float8 AS avg FROM rent_buddy_profiles WHERE id='${w.profile}'`), [{ n: 14, avg: 4 }]);
  } },

  { name: "without an approved policy nothing is published or due, and one approved later sets the deadline", fault: /not due/, async run() {
    const w = world(false), b = booking(w);
    await decide(await write(w, "traveler", b), "approve");
    const theirs = await write(w, "buddy", b);
    await decide(theirs, "approve");
    later(b, "8 days");
    await sweep();
    await sees(w, b, NOTHING, "nine days later");
    assert.equal(dueNow(), 0, "not due, or it takes a place in the queue at every run");
    assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b}' AND blind_until='infinity'`), "2");
    // Also with a deadline that something else wrote.
    exec(`UPDATE rent_buddy_reviews SET blind_until=now()-interval '1 day' WHERE booking_id='${b}'; SELECT rab_refresh_review_release('${b}')`);
    await sweep();
    await sees(w, b, NOTHING, "a deadline without a policy");
    assert.equal(dueNow(), 0, "not due without a policy");
    approvePolicy(w);
    await sweep();
    await sees(w, b, BOTH, "the policy covers the day of the service");
    const x = world(false), c = booking(x);
    await decide(await write(x, "traveler", c), "approve");
    approvePolicy(x);
    await sweep();
    await sees(x, c, NOTHING, "one day after the service: the new policy asks for seven");
    later(c, "6 days 1 minute");
    await sweep();
    await sees(x, c, ONLY_TRAVELERS(), "and lets it out then");
  } },

  { name: "just before the deadline hidden, at the deadline and just after it out, also while the answer waits", async run() {
    const w = world();
    for (const [moved, expected] of [["-1 microsecond", "f"], ["0", "t"], ["1 microsecond", "t"]] as const) {
      const b = randomUUID(), review = (side: Side) => `INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating,body) VALUES('${b}','${w[side]}','${w[other(side)]}','${side}',5,'x');`;
      // One transaction: the service ended exactly seven days before now(), give or take a microsecond.
      const [released, readable, stars] = exec(`${bookingSql(w, b, { ended: `7 days ${moved}` })}
        ${review("traveler")} ${review("buddy")}
        UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE booking_id='${b}' AND role='traveler';
        \\o /dev/null
        SELECT rab_release_due_reviews();
        \\o
        SELECT is_public FROM rent_buddy_reviews WHERE booking_id='${b}' AND role='traveler';
        SELECT count(*)>0 FROM rab_review_receipts('${w.buddy}','${b}') WHERE NOT authored;
        SELECT review_count FROM rent_buddy_profiles WHERE id='${w.profile}';
        DELETE FROM rent_buddy_reviews WHERE booking_id='${b}'; UPDATE rent_buddy_profiles SET average_rating=0,review_count=0 WHERE id='${w.profile}'`, { single: true });
      assert.deepEqual([released, readable, stars], [expected, expected, expected === "t" ? "1" : "0"], `the deadline ${moved}`);
    }
  } },

  { name: "at the same moment: both write, one writes twice, both are approved, and two workers run", fault: /seven days/, async run() {
    const w = world(), b = booking(w), twice = booking(w);
    const both = await Promise.all(SIDES.map((side) => post(w, side, b)));
    assert.deepEqual(both.map((r) => r.status), [201, 201], JSON.stringify(both.map((r) => r.body)));
    const same = await Promise.all([1, 2, 3].map(() => post(w, "traveler", twice)));
    assert.deepEqual(same.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b}' AND blind_until=rab_served_until+interval '7 days'`), "2", "each keeps its seven days");
    await Promise.all([sweep(), sweep()]);
    await sees(w, b, NOTHING, "nobody has approved them");
    await Promise.all(both.map((r) => decide(r.body.review.id, "approve")));
    await Promise.all([sweep(), sweep(), sweep()]);
    await sweep();
    await sees(w, b, BOTH, "once");
  } },

  { name: "a review from before the served segments keeps its own deadline and its place in the stars", async run() {
    const w = world(), old = [booking(w, { ended: "30 days", met: false, segment: false }), booking(w, { ended: "3 days", met: false, segment: false })];
    const ids = [historical(w, old[0]!, 4, "23 days"), historical(w, old[1]!, 2, "-4 days")];
    assert.equal(ids.length, 2);
    await sweep();
    const out = await shown(w, old[0]!);
    assert.deepEqual([out.reviews, out.stars, out.asBuddy, out.stamps], [1, 4, 0, 0], "the due one is out; Passport counts verified services only");
    assert.equal(scalar(`SELECT is_public FROM rent_buddy_reviews WHERE booking_id='${old[1]}'`), "f");
    assert.equal(scalar(`SELECT date_trunc('hour',now()-blind_until)=interval '23 days' FROM rent_buddy_reviews WHERE booking_id='${old[0]}'`), "t", "its deadline is as it was");
  } },
];

/** An approved review of the traveler as it was stored before 4210: no segment, no policy. `past`: how long ago its deadline was. */
function historical(w: World, b: string, rating: number, past: string, anonymous = false): string {
  const id = randomUUID();
  exec(`SET LOCAL session_replication_role=replica;
    INSERT INTO rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,body,is_public,moderation_status,blind_until,created_at${anonymous ? ",anonymous_public_id" : ""})
      VALUES('${id}','${b}','${w.traveler}','${w.buddy}','traveler',${rating},'${words("traveler", b)}',false,'approved',now()-interval '${past}',now()-interval '40 days'${anonymous ? ",gen_random_uuid()" : ""})`, { single: true });
  return id;
}
const stars = (w: World, asTheView = true) => {
  const [kept] = rows<Row>(`SELECT review_count::int AS n,average_rating::float8 AS avg FROM rent_buddy_profiles WHERE id='${w.profile}'`);
  if (asTheView && hasEarlierDesign() && hasRepair()) {
    const [seen] = rows<Row>(`SELECT coalesce(max(review_count),0)::int AS n,coalesce(max(average_rating),0)::float8 AS avg FROM rb_visible_review_ratings WHERE reviewee_id='${w.buddy}'`);
    assert.deepEqual(seen, kept, "the view of the earlier design counts as the profile does");
  }
  return kept;
};

/** Only where there are anonymous reviews at all. */
const ANONYMOUS: Check[] = [
  { name: "an anonymous review counts in the stars, never shows its words, and stops nobody else's publication", fault: /rb_anonymous_review_private_row|stars|published/, async run() {
    const w = world(), old = booking(w, { ended: "30 days", met: false, segment: false }), b = booking(w);
    historical(w, old, 3, "23 days", true);
    await decide(await write(w, "traveler", b), "approve");
    later(b, "6 days 1 minute");
    await sweep(); await sweep();
    const out = await shown(w, b);
    assert.deepEqual([out.toBuddy, out.inPublic, out.asBuddy, out.credits], [true, true, 1, 1], "the other review is published");
    assert.deepEqual(stars(w), { n: 2, avg: 4 }, "both count in the stars");
    const private_ = await shown(w, old);
    assert.deepEqual([private_.toBuddy, private_.inPublic, private_.credits], [false, false, 0], "its words and its author stay private");
    assert.equal(dueNow(), 0, "nothing of it is due");
  } },
  { name: "an anonymous review counts from its deadline, and not while it is held or once it is rejected", fault: /rb_anonymous_review_private_row|counts/, async run() {
    const w = world(), old = booking(w, { ended: "3 days", met: false, segment: false });
    const id = historical(w, old, 3, "-4 days", true);
    exec(`UPDATE rent_buddy_reviews SET updated_at=now() WHERE id='${id}'`); // the trigger of the earlier design marks it as waiting
    await sweep();
    assert.deepEqual(stars(w), { n: 0, avg: 0 }, "it is not due");
    later(old, "4 days 1 minute");
    await sweep();
    assert.deepEqual(stars(w), { n: 1, avg: 3 }, "it counts from its deadline");
    // An appeal of its author holds a review from before the policy back.
    const appeal = scalar(`SELECT rab_appeal_review('${w.traveler}','${id}','synthetic')`)!;
    exec(`UPDATE rent_buddy_reviews SET updated_at=now() WHERE id='${id}'`);
    assert.deepEqual(stars(w), { n: 0, avg: 0 }, "it counts although it is held");
    exec(`SELECT rab_decide_review_appeal('${admin}','${appeal}',true,'synthetic')`);
    assert.deepEqual(stars(w), { n: 1, avg: 3 }, "it counts again");
    await decide(id, "reject");
    assert.deepEqual(stars(w), { n: 0, avg: 0 }, "it counts although it is rejected");
  } },
  { name: "an anonymous review of a verified service waits for the other one's approval as any does, and then counts at once", fault: /rb_anonymous_review_private_row|waits/, async run() {
    const w = world(), b = booking(w), mine = await write(w, "traveler", b, 4), theirs = await write(w, "buddy", b);
    exec(`UPDATE rent_buddy_reviews SET anonymous_public_id=gen_random_uuid() WHERE id='${mine}'`);
    await decide(mine, "approve");
    await sweep();
    assert.deepEqual(stars(w), { n: 0, avg: 0 }, "it waits");
    await decide(theirs, "approve");
    assert.deepEqual(stars(w), { n: 1, avg: 4 }, "both are approved");
    await sweep();
    const out = await shown(w, b);
    assert.deepEqual([out.toBuddy, out.inPublic, out.toTraveler, out.reviews], [false, false, true, 1], "its words stay private, the other review is out");
  } },
  { name: "the words of an anonymous review are closed to every signed-in person but its author", async run() {
    const w = world(), old = booking(w, { ended: "30 days", met: false, segment: false }), id = historical(w, old, 3, "23 days", true);
    const reads = (who: string) => exec(`GRANT SELECT ON rent_buddy_reviews TO authenticated; SELECT set_config('request.jwt.claims','{"sub":"${who}","role":"authenticated"}',true) IS NULL;
      SET LOCAL ROLE authenticated; SELECT count(*) FROM rent_buddy_reviews WHERE id='${id}'; RESET ROLE; REVOKE SELECT ON rent_buddy_reviews FROM authenticated`, { single: true }).at(-1);
    const granted = scalar("SELECT has_table_privilege('authenticated','rent_buddy_reviews','SELECT')");
    try { assert.deepEqual([reads(w.buddy), reads(admin), reads(w.traveler)], ["0", "0", "1"]); }
    finally { if (granted === "t") exec("GRANT SELECT ON rent_buddy_reviews TO authenticated"); }
  } },
];

function all(checks: Check[]): void { for (const c of checks) it(c.name, c.run); }
const COPY = `rab_review_rule_${process.pid}`;

describe("Buddy reviews as this database was migrated", { skip }, () => {
  before(() => open(`${COPY}_a`, () => {}));
  after(() => close(`${COPY}_a`));
  beforeEach(() => _resetRateLimit());
  all(CHECKS);
  it("the anonymous reviews of the earlier design, where it is installed", async () => {
    if (hasEarlierDesign()) for (const c of ANONYMOUS) await c.run();
    else assert.equal(scalar("SELECT count(*) FROM pg_attribute WHERE attrelid='public.rent_buddy_reviews'::regclass AND attname='anonymous_public_id'"), "0");
  });
  it("4472 changes nothing where the earlier design is not, and its rollback gives the texts of 4310 back", async () => {
    const texts = () => rows(`SELECT p.oid::regprocedure::text AS f,md5(prosrc) AS text,proacl::text AS acl FROM pg_proc p WHERE pronamespace='public'::regnamespace AND proname ~ '^(rab_|rb_)' ORDER BY 1`);
    const triggers = () => rows(`SELECT tgname,tgenabled,pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid='public.rent_buddy_reviews'::regclass ORDER BY 1`);
    const before = texts(), hung = triggers(), data = () => scalar("SELECT md5(string_agg(r::text,'' ORDER BY id)) FROM rent_buddy_reviews r");
    const kept = data();
    exec(REPAIR);
    assert.deepEqual([texts(), triggers(), data()], [before, hung, kept], "a second run changes nothing");
    exec(`SET session_replication_role=replica; DELETE FROM rab_review_effects; DELETE FROM rab_review_appeals; DELETE FROM rent_buddy_reviews; DELETE FROM rab_review_policies;`);
    exec(BACK);
    if (!hasEarlierDesign()) {
      // Reviews in every state, some without the record of their decision: the rows are as the policy made them, and stay.
      for (const [one, two, recorded] of [["approve", "approve", true], ["approve", "approve", false], ["approve", "reject", true], ["approve", null, true], [null, null, true]] as const) {
        const w = world(), b = booking(w);
        for (const [side, decision] of [["traveler", one], ["buddy", two]] as const) { const id = await write(w, side, b); if (decision) await decide(id, decision); }
        if (one === "approve" && two === "approve") await decide(scalar(`SELECT id FROM rent_buddy_reviews WHERE booking_id='${b}' AND role='buddy'`)!, "reject");
        if (!recorded) exec(`DELETE FROM rent_buddy_admin_actions WHERE target_id IN (SELECT id::text FROM rent_buddy_reviews WHERE booking_id='${b}')`);
      }
      const made = data();
      assert.equal(scalar("SELECT count(*) FROM rent_buddy_reviews WHERE is_public"), "2");
      exec(REPAIR);
      assert.equal(data(), made, "no row changes");
      exec(BACK);
      const faults = CHECKS.filter((c) => c.plain);
      assert.equal(faults.length, 4);
      for (const c of faults) await assert.rejects(c.run, (e: Error) => { assert.match(e.message, c.plain!, c.name); return true; }, `4310 alone: ${c.name}`);
    }
    assert.equal(scalar("SELECT count(*) FROM pg_trigger WHERE tgname='rb_set_review_deadline'"), hasEarlierDesign() ? "1" : "0");
    assert.equal(scalar("SELECT to_regprocedure('public.rab_set_public_rating(uuid)') IS NULL"), "t");
    exec(REPAIR);
    assert.deepEqual([texts(), triggers()], [before, hung], "and it can be applied again");
  });
});

describe("Buddy reviews on a database that carries the earlier design", { skip }, () => {
  before(async () => {
    await open(`${COPY}_b`, () => {
      exec("SET session_replication_role=replica; DELETE FROM rab_review_effects; DELETE FROM rab_review_appeals; DELETE FROM rent_buddy_reviews; DELETE FROM rab_review_policies;");
      exec(BACK);
      if (!hasEarlierDesign()) exec(EARLIER);
      // The rollback allows no policy beside the earlier design. The faults below need one, as a database had it that never saw 4472.
      exec("DROP TRIGGER IF EXISTS rab_policy_waits_for_4472 ON rab_review_policies");
    });
  });
  after(() => close(`${COPY}_b`));
  beforeEach(() => _resetRateLimit());

  describe("before 4472 the two designs contradict each other", () => {
    for (const c of [...CHECKS, ...ANONYMOUS].filter((c) => !c.chance && !c.plain || c.fault)) {
      if (c.fault) it(`fails: ${c.name}`, () => {
        const known = bridge.failed.length; // what the database refused before belongs to another check
        return assert.rejects(c.run, (e: Error) => { assert.match(`${e.message}\n${bridge.failed.slice(known).join("\n")}`, c.fault!); return true; });
      });
      else it(c.name, c.run);
    }
    after(() => exec(`SET session_replication_role=replica; UPDATE rent_buddy_reviews SET moderation_status='rejected',is_public=false WHERE to_jsonb(rent_buddy_reviews)->>'anonymous_public_id' IS NOT NULL`));
  });

  describe("4472 puts right what they wrote", () => {
    it("withholds what came out too early, keeps what came out rightly, and counts the stars again", async () => {
      const early = world(), kept = world(), lost = world(), none = world(false), anonymous = world(), seeded = world();
      const held = world(), flip = world(), late = world(), overdue = world(), alone = world();
      const removed = world(), freed = world(), unlogged = world();
      const b = { early: booking(early), kept: booking(kept), lost: booking(lost), none: booking(none), old: booking(anonymous, { ended: "30 days", met: false, segment: false }),
        held: booking(held), flip: booking(flip), late: booking(late, { status: "completed" }), overdue: booking(overdue), alone: booking(alone),
        removed: booking(removed), freed: booking(freed), unlogged: booking(unlogged) };
      await decide(await write(early, "traveler", b.early), "approve");
      const answer = await write(early, "buddy", b.early);
      await sweep();
      await sees(early, b.early, ONLY_TRAVELERS(), "the fault: out after one day");
      for (const [w, id] of [[kept, b.kept], [lost, b.lost]] as const) for (const side of SIDES) await decide(await write(w, side, id), "approve");
      await decide(scalar(`SELECT id FROM rent_buddy_reviews WHERE booking_id='${b.lost}' AND role='buddy'`)!, "reject");
      await write(none, "traveler", b.none);
      // Approved both, but never both at one moment: one was under a hold, or was rejected before the other was approved.
      const h1 = await write(held, "traveler", b.held), h2 = await write(held, "buddy", b.held);
      assert.equal((await call(admin, "POST", `/admin/reviews/${h2}/eligibility-hold`, { basis: "attendance", reason: "synthetic" })).status, 200);
      await decide(h1, "approve"); await decide(h2, "approve");
      const f1 = await write(flip, "traveler", b.flip), f2 = await write(flip, "buddy", b.flip);
      await decide(f2, "approve"); await decide(f2, "reject"); await decide(f1, "approve");
      // The answer was removed after an objection, before the other one was approved.
      const r1 = await write(removed, "traveler", b.removed), r2 = await write(removed, "buddy", b.removed);
      await decide(r2, "approve");
      exec(`SELECT rab_decide_review_appeal('${admin}',rab_appeal_review('${removed.traveler}','${r2}','synthetic'),false,'synthetic')`);
      await decide(r1, "approve");
      // As flip, and nobody recorded the rejection: the record does not say what the review is.
      const u1 = await write(unlogged, "traveler", b.unlogged), u2 = await write(unlogged, "buddy", b.unlogged);
      await decide(u2, "approve"); await decide(u2, "reject");
      exec(`DELETE FROM rent_buddy_admin_actions WHERE target_id='${u2}' AND action='review_rejected'`);
      await decide(u1, "approve");
      // Out rightly: the end of a hold cleared both, and one was rejected later.
      const e1 = await write(freed, "traveler", b.freed), e2 = await write(freed, "buddy", b.freed);
      const basis = await call(admin, "POST", `/admin/reviews/${e2}/eligibility-hold`, { basis: "attendance", reason: "synthetic" });
      await decide(e1, "approve"); await decide(e2, "approve");
      assert.equal((await call(admin, "POST", `/admin/review-appeals/${basis.body.id ?? scalar(`SELECT id FROM rab_review_appeals WHERE review_id='${e2}'`)}`, { uphold: true, reason: "synthetic" })).status, 200);
      await decide(e2, "reject");
      // Out rightly, and a hold came later.
      const a1 = await write(alone, "traveler", b.alone), a2 = await write(alone, "buddy", b.alone);
      await decide(a1, "approve"); await decide(a2, "approve");
      assert.equal((await call(admin, "POST", `/admin/reviews/${a2}/eligibility-hold`, { basis: "attendance", reason: "synthetic" })).status, 200);
      // The trigger counts from completed_at, or from midnight of the booking date: later than the service ended.
      exec(`SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET completed_at=NULL,booking_date=(now()+interval '1 day')::date WHERE id='${b.late}';
        UPDATE rent_buddy_bookings SET completed_at=completed_at+interval '3 days' WHERE id='${b.overdue}'`, { single: true });
      await decide(await write(late, "traveler", b.late), "approve");
      await decide(await write(overdue, "traveler", b.overdue), "approve");
      later(b.overdue, "7 days");
      historical(anonymous, b.old, 3, "23 days", true);
      exec(`UPDATE rent_buddy_profiles SET average_rating=0,review_count=0 WHERE id='${anonymous.profile}'; UPDATE rent_buddy_profiles SET average_rating=4.5,review_count=12 WHERE id='${seeded.profile}'`);
      await sweep().catch(() => {});
      const rightly = await shown(lost, b.lost);
      assert.equal(rightly.inPublic, true);
      for (const [w, id] of [[held, b.held], [flip, b.flip], [alone, b.alone], [removed, b.removed], [unlogged, b.unlogged], [freed, b.freed]] as const) assert.equal((await shown(w, id)).inPublic, true, "out before 4472");
      assert.equal((await shown(overdue, b.overdue)).inPublic, false, "the fault: eight days after the service still hidden");

      exec(REPAIR);
      const out = await shown(early, b.early);
      assert.deepEqual(out, { ...NOTHING, credits: 1 }, "withheld again; the credit it gave stays");
      assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${b.early}' AND blind_until=rab_served_until+interval '7 days'`), "2");
      assert.equal((await shown(kept, b.kept)).inPublic, true, "both were approved");
      assert.deepEqual(await shown(lost, b.lost), rightly, "both were approved when it came out, one was rejected later");
      assert.equal(scalar(`SELECT blind_until FROM rent_buddy_reviews WHERE booking_id='${b.none}'`), "infinity", "no policy, no deadline");
      const TRUE_DEADLINE = "blind_until=rab_served_until+interval '7 days'";
      for (const [w, id, what] of [[held, b.held, "one was under a hold"], [flip, b.flip, "one was rejected before the other was approved"],
        [removed, b.removed, "one was removed before the other was approved"], [unlogged, b.unlogged, "the record of one is not what it is"]] as const) {
        const after = await shown(w, id);
        assert.deepEqual([after.inPublic, after.toBuddy, after.reviews, after.stars], [false, false, 0, 0], `never cleared together: ${what}`);
        assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${id}' AND ${TRUE_DEADLINE}`), "2");
      }
      assert.equal((await shown(alone, b.alone)).inPublic, true, "cleared together, the hold came later");
      assert.equal((await shown(freed, b.freed)).inPublic, true, "cleared together by the end of a hold, one was rejected later");
      assert.equal(scalar(`SELECT count(*) FROM rent_buddy_reviews WHERE booking_id IN ('${b.late}','${b.overdue}') AND ${TRUE_DEADLINE}`), "2", "a deadline that was too late is the policy's");
      assert.equal((await shown(late, b.late)).inPublic, false, "and is still to come");
      assert.equal((await shown(overdue, b.overdue)).inPublic, true, "or is over");
      assert.deepEqual([stars(anonymous), stars(seeded, false)], [{ n: 1, avg: 3 }, { n: 12, avg: 4.5 }], "counted again only where there are anonymous reviews");
      const state = () => scalar("SELECT md5(string_agg(r::text,'' ORDER BY id)) FROM rent_buddy_reviews r");
      const once = state();
      exec(REPAIR);
      assert.equal(state(), once, "a second run changes no row");
      await decide(answer, "approve");
      await sweep(); await sweep();
      await sees(early, b.early, BOTH, "out when both are approved, and each credit once");
    });
    it("refuses a text it does not know, and the way back while a policy is on record", () => {
      const copy = scalar("SELECT pg_get_functiondef('public.rb_cache_visible_review_rating(uuid)'::regprocedure)");
      assert.ok(copy);
      const changed = psql(`BEGIN; CREATE OR REPLACE FUNCTION public.rb_cache_visible_review_rating(recipient uuid) RETURNS void LANGUAGE sql AS 'SELECT NULL::void';\n${REPAIR}`);
      assert.match(changed.stderr, /PRECONDITION FAILED \(4472\): public\.rb_cache_visible_review_rating\(uuid\) is not a text this file knows/);
      for (const [change, reason] of [
        ["DROP VIEW public.rb_visible_review_ratings", /incomplete or changed \(9 of 12/],
        ["CREATE OR REPLACE VIEW public.rb_visible_review_ratings WITH (security_invoker=true) AS SELECT reviewee_id,round(avg(rating),2) AS average_rating,count(*)::integer AS review_count FROM public.rent_buddy_reviews WHERE rating>1 GROUP BY reviewee_id", /incomplete or changed/],
        ["DROP TRIGGER rb_track_review_rating ON public.rent_buddy_reviews", /incomplete or changed/],
        ["DROP POLICY rb_anonymous_review_read ON public.rent_buddy_reviews", /incomplete or changed/],
        ["ALTER TABLE public.rent_buddy_reviews DROP CONSTRAINT rb_anonymous_review_private_row", /incomplete or changed/],
        ["DROP INDEX public.rab_reviews_subject; CREATE INDEX rab_reviews_subject ON public.rent_buddy_reviews (rating)", /is another index/],
        ["ALTER TABLE public.rent_buddy_reviews DISABLE TRIGGER rab_bind_review", /triggers of 4210/],
        ["CREATE OR REPLACE FUNCTION public.rab_bind_review() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'", /rab_bind_review\(\) is not a text/],
      ] as const) assert.match(psql(`BEGIN; ${change};\n${REPAIR}`).stderr, reason, change);
      assert.notEqual(scalar("SELECT count(*) FROM rab_review_policies"), "0");
      assert.match(psql(BACK).stderr, /a review policy is on record/);
      assert.equal(scalar("SELECT count(*) FROM pg_trigger WHERE tgname='rb_set_review_deadline'"), "0");
    });
    it("no policy can be approved between the way back and the next 4472, so nothing comes out early", async () => {
      exec("SET session_replication_role=replica; DELETE FROM rab_review_effects; DELETE FROM rab_review_appeals; DELETE FROM rent_buddy_reviews; DELETE FROM rab_review_policies;");
      exec(BACK);
      const w = world(false), b = booking(w);
      await decide(await write(w, "traveler", b), "approve");
      assert.throws(() => approvePolicy(w), /4472 has to be applied again before a review policy is approved/);
      await write(w, "buddy", b);
      await sweep();
      await sees(w, b, NOTHING, "one approved, the answer waits");
      exec(REPAIR);
      approvePolicy(w);
      await sweep();
      await sees(w, b, NOTHING, "one day after the service, with the policy");
      later(b, "6 days 1 minute");
      await sweep();
      await sees(w, b, ONLY_TRAVELERS(), "after the deadline");
      assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname='rab_policy_waits_for_4472'"), "0", "4472 takes the lock off again");
    });
  });

  describe("after 4472", () => { before(() => { exec(REPAIR); }); all([...CHECKS, ...ANONYMOUS]); });
});
