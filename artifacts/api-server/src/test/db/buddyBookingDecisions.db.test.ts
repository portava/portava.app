/**
 * Rent a Buddy, bookings and packages: the same tap again is one action with one answer, and what is said about a
 * booking, a package or a Buddy who is free now stays true. Over HTTP through the real routes and PostgreSQL, on a copy of
 * the database this suite is given, with 4467, 4483 and 4492 of this checkout.
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after everything
 * it has read. Nothing waits for a clock. Real: routes, supabase-js, triggers, functions. PostgREST is postgrestSqlBridge.
 * Synthetic people; the copy is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { startBuddyRequestSweeper, stopBuddyRequestSweeper } from "../../lib/rentBuddyRequestSweeper.js";
import { invalidateSuggestedCityCache } from "../../routes/rentABuddyRollout.js";
import { packageRequestState } from "../../services/rentBuddy/PackageBookingRepeats.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const TIP_ONCE = file("../../migrations/4483_rab_tip_once.sql");
const TIP_BACK = file("../../../../../db/rollback/2026-12-28-4483-rab-tip-once-rollback.sql");
const PRICING = file("../../migrations/4492_rab_booking_change_amounts.sql");
const ONE_ANSWER = file("../../migrations/4467_rab_one_change_decision.sql");
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const COPY = `buddy_booking_decisions_${process.pid}`;

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, broken: { at: RegExp; stored: boolean } | null = null, busy = 0;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql, { timeoutMs: 180_000 }); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    const fails = broken && statements.some((s) => broken!.at.test(s)) ? broken : null;
    busy += 1;
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      if (fails) broken = null;
      if (fails && !fails.stored) throw Object.assign(new Error("synthetic: the database refused"), { code: "57014" });
      await c.query("COMMIT");
      if (fails) throw Object.assign(new Error("synthetic: the answer was lost"), { code: "08006" });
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
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}
/** `count` once those that are expected have come, and once nothing more is on its way. */
async function counted(count: () => number, expected: number, what = ""): Promise<void> {
  for (let tries = 0; count() < expected && tries < 100; tries += 1) await settled();
  await settled();
  assert.equal(count(), expected, what);
}

/** The clock of the server is `days` ahead while `then` runs. The one of the database is not. */
async function onDay<T>(days: number, then: () => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ["Date"], now: Date.now() + days * 86_400_000 });
  try { return await then(); } finally { mock.timers.reset(); }
}

async function call(who: string, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const post = (who: string, path: string, body: unknown = {}) => call(who, "POST", `/rent-a-buddy${path}`, body);
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const number = (sql: string) => Number(scalar(sql));
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const updates = (table: string) => new RegExp(`UPDATE public\\."${table}"`);

// ── People, Buddies, bookings, packages ──────────────────────────────────────

/** An adult whose identity and payment account are checked, which a booking needs. */
function person(label: string): string {
  const id = seedUser(label);
  signedIn[id] = id;
  exec(`UPDATE profiles SET date_of_birth='1990-01-01',verification_level='id_verified',phone_verified_at=now() WHERE id='${id}';
    INSERT INTO identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at) VALUES('${id}','stripe','vs_${id}','live','verified',true,'PT',now());
    INSERT INTO payment_parties(kind,profile_id) VALUES('user','${id}') ON CONFLICT DO NOTHING;
    INSERT INTO rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled,provider_updated_at)
      SELECT id,'fake','acct_${id.slice(0, 8)}','US','USD','verified',true,true,now() FROM payment_parties WHERE profile_id='${id}'`);
  return id;
}
interface Buddy { user: string; id: string; city: string }
/** A live Buddy in a city of their own, so that lists hold nobody else. */
function buddy(set = ""): Buddy {
  const b = { user: person("bookingbuddy"), id: randomUUID(), city: `Synthtown${randomUUID().slice(0, 8)}` };
  exec(`INSERT INTO rent_buddy_city_rollouts(city,status) VALUES('${b.city}','public_mvp');
    INSERT INTO rent_buddy_profiles(id,user_id,display_name,bio,city,country,status,admin_status,hourly_rate_usd,verified,verification_status,categories,languages)
      VALUES('${b.id}','${b.user}','Synthetic Buddy','A synthetic person who shows the old town on foot.','${b.city}','PT','active','active',40,true,'verified',ARRAY['city'],ARRAY['en']);
    ${set && `UPDATE rent_buddy_profiles SET ${set} WHERE id='${b.id}'`}`);
  return b;
}
interface Booking { id: string; traveler: string; buddy: Buddy }
function booking(more: Row = {}, b = buddy(), traveler = person("bookingtraveler")): Booking {
  const id = randomUUID(), cols: Row = { city: `'${b.city}'`, category: "'city'", booking_date: "current_date+7", start_time: "'10:00'", duration_h: "2", total_usd: "80",
    status: "'scheduled'", expires_at: "now()+interval '40 hours'", rab_meeting_label: "'Rossio'", ...more };
  exec(`INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,${Object.keys(cols).join(",")}) VALUES('${id}','${b.id}','${traveler}',${Object.values(cols).join(",")})`);
  return { id, traveler, buddy: b };
}
const stored = (k: Booking, columns = "status::text") => one<Row>(`SELECT ${columns} FROM rent_buddy_bookings WHERE id='${k.id}'`);
const events = (k: Booking, event: string) => () => number(`SELECT count(*) FROM buddy_booking_events WHERE booking_id='${k.id}' AND event='${event}'`);
const notices = (k: Booking, to: string) => () => number(`SELECT count(*) FROM notifications WHERE user_id='${to}' AND action_url LIKE '%/${k.id}'`);
const day = (n: number) => scalar(`SELECT (current_date+${n})::text`)!;

// ── Packages ─────────────────────────────────────────────────────────────────

function walk(b: Buddy, set: Row = {}): string {
  const id = randomUUID(), cols: Row = { title: "'Old town walk'", category: "'city'", duration_h: "2", price_usd: "80", max_group: "4", admin_review_status: "'approved'", is_active: "true", ...set };
  exec(`INSERT INTO rent_buddy_packages(id,buddy_id,${Object.keys(cols).join(",")}) VALUES('${id}','${b.id}',${Object.values(cols).join(",")})`);
  return id;
}
const EDITS: [string, (b: Buddy, id: string, body: Row) => Promise<Answer>, (a: Answer) => unknown][] = [
  ["the dashboard", (b, id, body) => call(b.user, "PATCH", `/rent-a-buddy/dashboard/packages/${id}`, body), (a) => a.body.adminReviewStatus],
  ["the marketplace", (b, id, body) => call(b.user, "PATCH", `/rent-a-buddy/me/packages/v2/${id}`, body), (a) => a.body.pkg?.adminReviewStatus],
];
function packages() {
  const now = (id: string) => one<Row>(`SELECT admin_review_status::text AS review,max_group,title FROM rent_buddy_packages WHERE id='${id}'`);
  for (const [where, edit, said] of EDITS) {
    it(`${where}: a package approved for a small group waits for a review once it is for a large one`, async () => {
      const b = buddy(), id = walk(b);
      const raised = await edit(b, id, { maxGroup: 20, title: "A big walk" });
      assert.equal(raised.status, 200, got(raised));
      assert.deepEqual(now(id), { review: "pending", max_group: 20, title: "A big walk" });
      assert.equal(said(raised), "pending", got(raised));
      const again = await edit(b, id, { maxGroup: 20, title: "A big walk" });
      assert.deepEqual([again.status, said(again)], [200, "pending"], got(again)); // the first answer may be lost: this one says it too
      assert.deepEqual(now(id), { review: "pending", max_group: 20, title: "A big walk" });
    });
    it(`${where}: a group of up to four, and a large one that was reviewed, need no new review`, async () => {
      const b = buddy(), small = walk(b, { max_group: "2" }), large = walk(b, { max_group: "12" }), down = walk(b, { max_group: "20", admin_review_status: "'disabled'" });
      for (const [id, maxGroup, review] of [[small, 4, "approved"], [large, 12, "approved"], [down, 15, "disabled"]] as const) {
        const a = await edit(b, id, { maxGroup });
        assert.equal(a.status, 200, got(a));
        assert.deepEqual([now(id).review, now(id).max_group], [review, maxGroup]);
      }
    });
    it(`${where}: an approval that comes while the group is being raised does not cover the large group`, async () => {
      const b = buddy(), id = walk(b, { admin_review_status: "'pending'" });
      const approve = async () => exec(`UPDATE rent_buddy_packages SET admin_review_status='approved' WHERE id='${id}'`);
      const [raised] = await during(updates("rent_buddy_packages"), () => edit(b, id, { maxGroup: 20 }), approve);
      assert.equal(raised.status, 200, got(raised));
      assert.deepEqual([now(id).review, now(id).max_group], ["pending", 20]);
    });
    it(`${where}: nor does one that comes between the two writes`, async () => {
      const b = buddy(), id = walk(b, { admin_review_status: "'pending'" });
      const approve = async () => exec(`UPDATE rent_buddy_packages SET admin_review_status='approved' WHERE id='${id}'`);
      // The second write is the one that asks for any other state.
      const [raised] = await during(/UPDATE public\."rent_buddy_packages"[\s\S]* WHERE [\s\S]* OR /, () => edit(b, id, { maxGroup: 20 }), approve);
      assert.deepEqual([raised.status, said(raised)], [200, "pending"], got(raised));
      assert.deepEqual([now(id).review, now(id).max_group], ["pending", 20]);
    });
    it(`${where}: a group size that is not a whole number is refused`, async () => {
      const b = buddy(), id = walk(b);
      for (const maxGroup of NO_SIZE) {
        const a = await edit(b, id, { maxGroup, title: "A big walk" });
        assert.deepEqual([a.status, a.body.error], [400, "invalid_payload"], `${JSON.stringify(maxGroup)}: ${got(a)}`);
        assert.deepEqual(now(id), { review: "approved", max_group: 4, title: "Old town walk" });
      }
    });
    it(`${where}: a package of somebody else is not changed`, async () => {
      const b = buddy(), other = buddy(), id = walk(b);
      await edit(other, id, { maxGroup: 20 });
      assert.deepEqual(now(id), { review: "approved", max_group: 4, title: "Old town walk" });
    });
  }
}

/** PostgreSQL reads "2_0" and "0x14" as 20, and JavaScript reads "2_0" as no number at all. */
const NO_SIZE = ["2_0", "0x14", "20", 4.5, 0, -3, null, [20], true];
function newPackages() {
  const make = (b: Buddy, more: Row) => post(b.user, "/me/packages/v2", { title: "Old town walk", category: "city", priceUsd: 80, ...more });
  const kept = (b: Buddy) => rows<Row>(`SELECT admin_review_status::text AS review,max_group FROM rent_buddy_packages WHERE buddy_id='${b.id}'`);
  it("a group size that is not a whole number is refused", async () => {
    const b = buddy();
    for (const maxGroup of NO_SIZE.filter((size) => size !== null)) {
      const a = await make(b, { maxGroup });
      assert.deepEqual([a.status, a.body.error], [400, "invalid_payload"], `${JSON.stringify(maxGroup)}: ${got(a)}`);
    }
    assert.deepEqual(kept(b), []);
  });
  it("without a size it is for one person, and only one for more than four waits for a review", async () => {
    for (const [maxGroup, size, review] of [[undefined, 1, "approved"], [null, 1, "approved"], [4, 4, "approved"], [5, 5, "pending"]] as const) {
      const b = buddy(), a = await make(b, { maxGroup });
      assert.equal(a.status, 201, got(a));
      assert.deepEqual(kept(b), [{ review, max_group: size }]);
    }
  });
}

// ── Available now ────────────────────────────────────────────────────────────

const OVER = "available_now=true,available_now_until=now()-interval '3 days'", RUNNING = "available_now=true,available_now_until=now()+interval '1 hour'", OPEN = "available_now=true,available_now_until=NULL";
function availableNow() {
  /** Where a traveler sees the Buddy as free now. */
  async function seen(b: Buddy): Promise<Row> {
    const who = person("bookinglooker"), at = encodeURIComponent(b.city), has = (list: Row[] | undefined) => (list ?? []).some((x) => x.id === b.id);
    const list = await call(who, "GET", `/rent-a-buddy/available-now?city=${at}`), sections = await call(who, "GET", `/rent-a-buddy/sections?city=${at}`);
    const search = await call(who, "GET", `/buddies?city=${at}&available=now`), launch = await call(who, "GET", `/rent-buddy/launch-status?city=${at}`);
    for (const a of [list, sections, search, launch]) assert.equal(a.status, 200, got(a));
    return { list: has(list.body.buddies), section: has(sections.body.sections.find((s: Row) => s.key === "available_now").buddies), search: has(search.body.buddies), count: launch.body.availableNowCount };
  }
  const SHOWN = { list: true, section: true, search: true, count: 1 }, GONE = { list: false, section: false, search: false, count: 0 };
  const setting = async (b: Buddy) => (await call(b.user, "GET", "/rent-a-buddy/dashboard/availability")).body.settings.availableNow;
  const save = (b: Buddy, body: Row) => call(b.user, "PATCH", "/rent-a-buddy/dashboard/availability/settings", body);
  const flag = (b: Buddy) => one<Row>(`SELECT available_now AS on, available_now_until IS NOT NULL AS timed FROM rent_buddy_profiles WHERE id='${b.id}'`);

  it("a Buddy is shown until the chosen time and not after it", async () => {
    assert.deepEqual(await seen(buddy(RUNNING)), SHOWN);
    assert.deepEqual(await seen(buddy(OPEN)), SHOWN);
    assert.deepEqual(await seen(buddy(OVER)), GONE);
    assert.deepEqual(await seen(buddy()), GONE);
  });
  it("the Buddy's own page says the same", async () => {
    for (const [set, on] of [[RUNNING, true], [OPEN, true], [OVER, false]] as const) assert.equal(await setting(buddy(set)), on, set);
  });
  it("the switch on the dashboard starts again after an old time", async () => {
    const b = buddy(OVER), a = await save(b, { availableNow: true });
    assert.equal(a.status, 200, got(a));
    assert.deepEqual(flag(b), { on: true, timed: false });
    assert.deepEqual(await seen(b), SHOWN);
    assert.equal(await setting(b), true);
  });
  it("saving the page while a chosen time runs does not make it endless", async () => {
    const b = buddy(RUNNING), a = await save(b, { availableNow: true, minNoticeHours: 3 });
    assert.equal(a.status, 200, got(a));
    assert.deepEqual(flag(b), { on: true, timed: true });
    assert.equal(number(`SELECT min_notice_hours FROM rent_buddy_profiles WHERE id='${b.id}'`), 3);
  });
  it("a time that ends while the page is being saved does not leave the switch off", async () => {
    const b = buddy(RUNNING), end = async () => exec(`UPDATE rent_buddy_profiles SET ${OVER} WHERE id='${b.id}'`);
    const [a] = await during(/UPDATE public\."rent_buddy_profiles"[\s\S]*"available_now_until" IS NULL/, () => save(b, { availableNow: true, minNoticeHours: 3 }), end);
    assert.equal(a.status, 200, got(a));
    assert.deepEqual(flag(b), { on: true, timed: false });
    assert.equal(number(`SELECT min_notice_hours FROM rent_buddy_profiles WHERE id='${b.id}'`), 3);
  });
  it("settings that cannot be stored do not switch the Buddy on", async () => {
    for (const set of ["", OVER]) {
      const b = buddy(set), before = flag(b), a = await save(b, { availableNow: true, maxBookingsPerDay: 99_999_999_999 });
      assert.equal(a.status, 500, got(a));
      assert.deepEqual(flag(b), before);
    }
  });
  it("the sweeper turns back the switches whose time is over, and no others", async () => {
    const all = [RUNNING, OPEN, OVER, ""].map((set) => buddy(set)), real = globalThis.setTimeout;
    let tick: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ...rest: []) => (fn.name === "tick" ? (tick ??= fn, { unref() {} }) : real(fn, ...rest))) as typeof setTimeout;
    try { startBuddyRequestSweeper(); } finally { globalThis.setTimeout = real; }
    try {
      assert.ok(tick, "a pass is planned");
      tick();
      for (let tries = 0; flag(all[2]!).on && tries < 100; tries += 1) await settled();
      await settled();
    } finally { stopBuddyRequestSweeper(); }
    assert.deepEqual(all.map(flag), [{ on: true, timed: true }, { on: true, timed: false }, { on: false, timed: false }, { on: false, timed: false }]);
  });
  it("the answer to a save says whether the Buddy is available now, also when that was not saved", async () => {
    for (const [set, body, on] of [[OVER, {}, false], [RUNNING, {}, true], [OPEN, {}, true], [OVER, { availableNow: true }, true], [RUNNING, { availableNow: false }, false]] as const) {
      const a = await save(buddy(set), { minNoticeHours: 3, ...body });
      assert.deepEqual([a.status, a.body], [200, { ok: true, availableNow: on }], `${set} ${JSON.stringify(body)}`);
    }
  });
  it("settings that were saved are saved, also when the switch could not be read afterwards", async () => {
    const b = buddy(OPEN);
    let asked = 0;
    bridge.faults.push(({ method, target, params }) => (method === "GET" && target === "rent_buddy_profiles" && params.get("select")?.includes("available_now_until")
      ? (asked += 1, { status: 400, body: { code: "57014", message: "synthetic: not read", details: null, hint: null } }) : null));
    try {
      const a = await save(b, { minNoticeHours: 3 });
      assert.deepEqual([a.status, a.body], [200, { ok: true }], got(a));
      assert.equal(asked, 1, "the switch was asked for");
    } finally { bridge.faults.pop(); }
    assert.equal(number(`SELECT min_notice_hours FROM rent_buddy_profiles WHERE id='${b.id}'`), 3);
  });
  it("switched off it is off, and the old time goes with it", async () => {
    for (const set of [RUNNING, OVER]) {
      const b = buddy(set), a = await save(b, { availableNow: false });
      assert.equal(a.status, 200, got(a));
      assert.deepEqual(flag(b), { on: false, timed: false });
      assert.deepEqual(await seen(b), GONE);
    }
  });
  it("a package request to a Buddy whose time is over gets the ordinary time to answer", async () => {
    for (const [set, minutes] of [[RUNNING, 15], [OVER, 24 * 60]] as const) {
      const b = buddy(set), a = await post(person("bookingtraveler"), `/packages/${walk(b)}/book`, { bookingDate: day(5) });
      assert.equal(a.status, 201, got(a));
      assert.ok(Math.abs((Date.parse(a.body.booking.expires_at) - Date.now()) / 60_000 - minutes) < 3, `${set}: ${a.body.booking.expires_at}`);
    }
  });
}

// ── Prices ───────────────────────────────────────────────────────────────────

const CASH = { status: "'confirmed'", payment_mode: "'deposit_plus_cash'", cash_balance_usd: "80", deposit_usd: "0" }, IN_APP = { status: "'confirmed'", payment_mode: "'full_in_app'", cash_balance_usd: "0", deposit_usd: "80" };
function prices() {
  const ask = (k: Booking, usd: number) => post(k.buddy.user, `/bookings/${k.id}/change-request`, { changeField: "price_usd", proposedValue: { price_usd: usd } });
  const answer = (k: Booking, id: string, decision = "accept") => post(k.traveler, `/bookings/${k.id}/respond-change-request`, { changeRequestId: id, decision });
  const payment = (k: Booking, state: string, captured = 0) => exec(`INSERT INTO rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,charge_model,state,currency,amount_minor,
      service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
    SELECT gen_random_uuid(),'${k.id}',1,'fake','${randomUUID()}','acct_synthetic',id,'platform','${state}','USD',8000,8000,0,0,0,0,0,0,0,'synthetic','none','US','US',${captured} FROM payment_parties WHERE profile_id='${k.buddy.user}'`);
  const money = (k: Booking) => stored(k, "total_usd::float AS total,deposit_usd::float AS in_app,cash_balance_usd::float AS cash");
  async function agreed(k: Booking, usd: number) {
    const asked = await ask(k, usd);
    assert.equal(asked.status, 201, got(asked));
    const a = await answer(k, asked.body.changeRequest.id);
    assert.equal(a.status, 200, got(a));
  }
  it("in cash the whole new price is due, whether it went up or down", async () => {
    for (const usd of [120, 40]) {
      const k = booking(CASH);
      await agreed(k, usd);
      assert.deepEqual(money(k), { total: usd, in_app: 0, cash: usd });
      const cash = await post(k.buddy.user, `/bookings/${k.id}/confirm-cash`, { confirmed: true, amountUsd: usd });
      assert.equal(cash.status, 200, got(cash));
    }
  });
  it("in the app the whole new price is paid there, and nothing is due in cash", async () => {
    const k = booking(IN_APP);
    await agreed(k, 120);
    assert.deepEqual(money(k), { total: 120, in_app: 120, cash: 0 });
  });
  it("a price that is paid, or being paid, is not changed any more: not asked for, and not accepted", async () => {
    const settled: [string, Row, (k: Booking) => unknown][] = [
      ["cash the Buddy confirmed", CASH, (k) => exec(`UPDATE rent_buddy_bookings SET cash_balance_confirmed_by_buddy=true WHERE id='${k.id}'`)],
      ["cash the traveler confirmed", CASH, (k) => exec(`UPDATE rent_buddy_bookings SET cash_balance_confirmed_by_traveler=true WHERE id='${k.id}'`)],
      ["a payment that waits for the traveler", IN_APP, (k) => payment(k, "awaiting_payment")],
      ["a payment that is made", IN_APP, (k) => payment(k, "succeeded", 8000)],
    ];
    for (const [what, how, pay] of settled) {
      const k = booking(how), asked = await ask(k, 120);
      assert.equal(asked.status, 201, `${what}: ${got(asked)}`);
      const before = money(k);
      pay(k);
      const late = await answer(k, asked.body.changeRequest.id);
      assert.deepEqual([late.status, late.body.error], [409, "change_request_unusable"], `${what}: ${got(late)}`);
      assert.deepEqual(money(k), before, what);
      const no = await answer(k, asked.body.changeRequest.id, "decline");
      assert.equal(no.status, 200, `${what}: ${got(no)}`);
      const again = await ask(k, 130);
      assert.deepEqual([again.status, again.body.error], [409, "change_not_possible"], `${what}: ${got(again)}`);
      for (const said of [late, again]) assert.match(String(said.body.message), /already paid, or a payment for it was started and is still open\./, what); // one that was only opened holds it too
    }
  });
  it("a payment that failed or was given up does not hold the old price", async () => {
    const k = booking(IN_APP);
    payment(k, "canceled");
    await agreed(k, 60);
    assert.deepEqual(money(k), { total: 60, in_app: 60, cash: 0 });
  });
}

// ── Extra time ───────────────────────────────────────────────────────────────

function extraTime() {
  it("is refused with the reason, and nothing is changed", async () => {
    const k = booking(), next = booking({ start_time: "'14:00'" }, k.buddy), add = (more: Row = {}) => post(k.traveler, `/bookings/${k.id}/add-time`, { hours: 1, ...more });
    for (const hours of [3, 4]) { const a = await add(); assert.deepEqual([a.status, a.body.newDurationH], [200, hours], got(a)); }
    const over = await add();
    assert.deepEqual([over.status, over.body.error], [409, "schedule_conflict"], got(over));
    assert.doesNotMatch(String(over.body.message), /database/i);
    assert.equal(stored(k, "duration_h::float AS h").h, 4);
    assert.equal(stored(next).status, "scheduled");
  });
  it("is added once to the length that the person saw, however often it is sent", async () => {
    const k = booking(), add = () => post(k.traveler, `/bookings/${k.id}/add-time`, { hours: 1, seenDurationH: 2 });
    const first = await add(), again = await add();
    assert.deepEqual([first.status, first.body.newDurationH], [200, 3], got(first));
    assert.deepEqual([again.status, again.body.error, again.body.durationH], [409, "booking_changed", 3], got(again));
    assert.equal(stored(k, "duration_h::float AS h").h, 3);
  });
}

// ── The same tap again ───────────────────────────────────────────────────────

interface Tap { name: string; at: Row; by: "traveler" | "buddy"; path: string; body?: Row; status: string; event: string; sent: RegExp }
const TAPS: Tap[] = [
  { name: "cancel by the traveler", at: {}, by: "traveler", path: "cancel", body: { reason: "Ill" }, status: "cancelled_by_traveler", event: "cancelled_by_traveler", sent: updates("rent_buddy_bookings") },
  { name: "cancel by the Buddy", at: {}, by: "buddy", path: "cancel", body: { reason: "Ill" }, status: "cancelled_by_buddy", event: "cancelled_by_buddy", sent: updates("rent_buddy_bookings") },
  { name: "accept", at: { status: "'requested'" }, by: "buddy", path: "accept", status: "scheduled", event: "accepted", sent: /rab_answer_open_request/ },
  { name: "decline", at: { status: "'requested'" }, by: "buddy", path: "decline", body: { decline_reason: "Away" }, status: "declined", event: "declined", sent: /rab_answer_open_request/ },
  { name: "complete by the traveler", at: { status: "'in_progress'", booking_date: "current_date" }, by: "traveler", path: "complete", status: "completed", event: "completed", sent: updates("rent_buddy_bookings") },
  { name: "complete by the Buddy", at: { status: "'in_progress'", booking_date: "current_date" }, by: "buddy", path: "complete", status: "completed_pending_traveler_confirmation", event: "buddy_marked_complete", sent: updates("rent_buddy_bookings") },
  { name: "dispute by the traveler", at: { status: "'in_progress'", booking_date: "current_date" }, by: "traveler", path: "dispute", body: { reason: "route_violation" }, status: "disputed", event: "dispute_opened", sent: updates("rent_buddy_bookings") },
  { name: "dispute by the Buddy", at: { status: "'in_progress'", booking_date: "current_date" }, by: "buddy", path: "dispute", body: { reason: "harassment" }, status: "disputed", event: "dispute_opened", sent: updates("rent_buddy_bookings") },
];
function sameTap() {
  const counters = (k: Booking) => one<Row>(`SELECT completed_count,cancel_count FROM rent_buddy_profiles WHERE id='${k.buddy.id}'`);
  for (const t of TAPS) {
    const tap = (k: Booking) => post(t.by === "buddy" ? k.buddy.user : k.traveler, `/bookings/${k.id}/${t.path}`, t.body);
    /** One effect: one line of the history, one notice, one count, one dispute. */
    async function once(k: Booking) {
      assert.equal(stored(k).status, t.status);
      await counted(events(k, t.event), 1, "one line in the history");
      const other = t.by === "buddy" ? k.traveler : k.buddy.user;
      if (t.path !== "complete") await counted(notices(k, other), 1, "one notice");
      assert.deepEqual(counters(k), { completed_count: t.path === "complete" ? 1 : 0, cancel_count: t.status === "cancelled_by_buddy" ? 1 : 0 });
      assert.equal(number(`SELECT count(*) FROM rent_buddy_disputes WHERE booking_id='${k.id}'`), t.path === "dispute" ? 1 : 0);
    }
    it(`${t.name}: sent again after a lost reply`, async () => {
      const k = booking(t.at), first = await tap(k);
      assert.equal(first.status, 200, got(first));
      const again = await tap(k);
      assert.deepEqual(again, first);
      await once(k);
    });
    it(`${t.name}: tapped twice at once`, async () => {
      const k = booking(t.at), [late, first] = await during(t.sent, () => tap(k), () => tap(k));
      assert.equal(first.status, 200, got(first));
      assert.deepEqual(late, first);
      await once(k);
    });
  }
  it("a dispute decides about the row, not about who asks: the other person, or another reason, hears that there is one", async () => {
    const k = booking({ status: "'in_progress'", booking_date: "current_date" }), say = (who: string, reason: string) => post(who, `/bookings/${k.id}/dispute`, { reason });
    assert.equal((await say(k.traveler, "harassment")).status, 200);
    for (const [who, reason] of [[k.buddy.user, "harassment"], [k.traveler, "no_show"]] as const) {
      const a = await say(who, reason);
      assert.deepEqual([a.status, a.body.error, a.body.disputeId], [409, "already_disputed", undefined], got(a));
    }
    assert.equal(number(`SELECT count(*) FROM rent_buddy_disputes WHERE booking_id='${k.id}'`), 1);
  });
  it("a tap that comes after the other person's decision does not hear that it worked", async () => {
    const lost: [Row, "traveler" | "buddy", string, "traveler" | "buddy", string, string][] = [
      [{}, "traveler", "cancel", "buddy", "cancel", "cancelled_by_traveler"],
      [{ status: "'requested'" }, "traveler", "cancel", "buddy", "accept", "cancelled_by_traveler"],
      [{ status: "'requested'" }, "buddy", "decline", "traveler", "cancel", "declined"],
      [{ status: "'in_progress'", booking_date: "current_date" }, "traveler", "complete", "buddy", "complete", "completed"],
      [{ status: "'in_progress'", booking_date: "current_date" }, "buddy", "complete", "traveler", "complete", "completed_pending_traveler_confirmation"],
    ];
    for (const [at, firstBy, first, thenBy, then, status] of lost) {
      const k = booking(at), who = (p: string) => (p === "buddy" ? k.buddy.user : k.traveler);
      assert.equal((await post(who(firstBy), `/bookings/${k.id}/${first}`)).status, 200);
      const a = await post(who(thenBy), `/bookings/${k.id}/${then}`);
      assert.deepEqual([a.status, a.body.error, a.body.currentStatus], [409, "invalid_transition", status], `${first}, then ${then}: ${got(a)}`);
      assert.equal(stored(k).status, status);
    }
  });
  it("an earlier tap that is sent again does not undo or repeat what was decided after it", async () => {
    const k = booking({ status: "'requested'" });
    assert.equal((await post(k.buddy.user, `/bookings/${k.id}/accept`)).status, 200);
    assert.equal((await post(k.traveler, `/bookings/${k.id}/cancel`)).status, 200);
    const late = await post(k.buddy.user, `/bookings/${k.id}/accept`);
    assert.deepEqual([late.status, late.body.currentStatus], [409, "cancelled_by_traveler"], got(late));
    assert.equal(stored(k).status, "cancelled_by_traveler");
  });
  it("a booking that somebody else completed was not completed by the traveler", async () => {
    const k = booking({ status: "'completed'", booking_date: "current_date-1", updated_at: "now()-interval '1 hour'" });
    exec(`INSERT INTO buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status) VALUES('${k.id}',NULL,'completed','in_progress','completed'),('${k.id}','${k.buddy.user}','completed','in_progress','completed')`);
    for (const who of [k.traveler, k.buddy.user]) {
      const a = await post(who, `/bookings/${k.id}/complete`);
      assert.deepEqual([a.status, a.body.error, a.body.currentStatus], [409, "invalid_transition", "completed"], got(a));
    }
  });
  it("a booking that was never asked of the Buddy is not called accepted", async () => {
    const k = booking(), a = await post(k.buddy.user, `/bookings/${k.id}/accept`);
    assert.deepEqual([a.status, a.body.error], [409, "invalid_transition"], got(a));
  });
}

// ── Package bookings ─────────────────────────────────────────────────────────

function packageBookings() {
  const made = (p: string) => number(`SELECT count(*) FROM rent_buddy_bookings WHERE package_id='${p}'`);
  before(() => exec("INSERT INTO rent_buddy_fee_rules (buddy_level, platform_fee_percent, platform_fee_basis_points) VALUES ('new', 10, 1000) ON CONFLICT (buddy_level) DO NOTHING")); // without a fee nothing is recorded in the ledger
  const book = (who: string, p: string, more: Row = {}) => post(who, `/packages/${p}/book`, { bookingDate: day(9), ...more });
  for (const [how, more] of [["without a key", {}], ["with a key", { operationId: "one-package-booking-0001" }]] as const) {
    it(`${how}: sent again after a lost reply, and twice at once`, async () => {
      const p = walk(buddy()), t = person("bookingtraveler"), first = await book(t, p, more), again = await book(t, p, more);
      assert.deepEqual([first.status, again.status], [201, 201], got(again));
      assert.deepEqual(again.body, first.body);
      assert.equal(made(p), 1);
      const q = walk(buddy()), u = person("bookingtraveler"), [late, won] = await during(/INSERT INTO public\."rent_buddy_bookings"/, () => book(u, q, more), () => book(u, q, more));
      assert.deepEqual([won.status, late.status, late.body.booking?.id], [201, 201, won.body.booking.id], got(late));
      assert.equal(made(q), 1);
      await counted(() => number(`SELECT count(*) FROM rent_buddy_earnings_ledger WHERE booking_id='${won.body.booking.id}'`), 1);
    });
  }
  for (const [how, more] of [["without a key", {}], ["with a key", { operationId: "one-package-booking-0004" }]] as const) {
    it(`${how}: the repeat does not show what the Buddy told only our team`, async () => {
      const b = buddy(), p = walk(b), t = person("bookingtraveler"), first = await book(t, p, more), id = first.body.booking.id;
      assert.equal((await post(b.user, `/bookings/${id}/accept`)).status, 200);
      const alert = await post(b.user, `/bookings/${id}/safety/feel-unsafe`, {});
      assert.equal(alert.status, 200, got(alert));
      const k = { id, traveler: t, buddy: b };
      assert.notEqual(stored(k, "safety_status::text AS s").s, "normal");
      exec(`UPDATE rent_buddy_bookings SET dispute_reason='only for our team',cancellation_reason='only for our team' WHERE id='${id}'`);
      const again = await book(t, p, more);
      assert.deepEqual([again.status, again.body.booking.id, again.body.booking.status], [201, id, "scheduled"], got(again));
      assert.doesNotMatch(JSON.stringify(again.body), /uncomfortable|unsafe|safety|only for our team|rab_/);
      assert.deepEqual(Object.keys(again.body.booking).sort(), Object.keys(first.body.booking).sort());
    });
  }
  it("a request that ran out unanswered can be made again, before anybody swept it away", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), first = await book(t, p);
    exec(`UPDATE rent_buddy_bookings SET expires_at=now()-interval '1 minute' WHERE id='${first.body.booking.id}'`);
    const second = await book(t, p), again = await book(t, p);
    assert.equal(second.status, 201, got(second));
    assert.notEqual(second.body.booking.id, first.body.booking.id);
    assert.equal(again.body.booking?.id, second.body.booking.id, got(again));
    assert.equal(made(p), 2);
  });
  it("another way of paying is another request", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), key = { operationId: "one-package-booking-0005" };
    for (const paymentMode of [undefined, "full_in_app"]) { const a = await book(t, p, { paymentMode }); assert.equal(a.status, 201, got(a)); }
    assert.equal(made(p), 2);
    assert.equal((await book(t, p, key)).status, 201);
    const other = await book(t, p, { ...key, paymentMode: "full_in_app" });
    assert.deepEqual([other.status, other.body.error], [409, "action_key_conflict"], got(other));
  });
  it("a database without the key books as before, and one that does not answer books nothing", async () => {
    const asked = { traveler: randomUUID(), packageId: randomUUID(), day: day(9), sentDay: day(9), groupSize: 1, notes: null, paymentMode: null, operationId: undefined };
    const says = (code: string): any => { const q: any = new Proxy({}, { get: (_, k) => (k === "then" ? (ok: (v: unknown) => void) => ok({ data: null, error: { code } }) : () => q) }); return q; };
    for (const code of ["42703", "PGRST204"]) assert.deepEqual(await packageRequestState(says(code), asked), { kind: "new", columns: {} });
    assert.equal((await packageRequestState(says("57014"), asked)).kind, "unread");
  });
  it("another day, another note or another person is another booking", async () => {
    const p = walk(buddy()), t = person("bookingtraveler");
    for (const a of [await book(t, p), await book(t, p, { bookingDate: day(10) }), await book(t, p, { notes: "With my sister" }), await book(person("bookingtraveler"), p)]) assert.equal(a.status, 201, got(a));
    assert.equal(made(p), 4);
  });
  it("after the first one is over it can be booked again, and that is again one booking", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), ids = new Set<string>();
    for (let n = 1; n <= 3; n += 1) {
      const first = await book(t, p), again = await book(t, p);
      assert.deepEqual([first.status, again.status, again.body.booking.id], [201, 201, first.body.booking.id]);
      ids.add(first.body.booking.id);
      assert.equal(made(p), n);
      assert.equal((await post(t, `/bookings/${first.body.booking.id}/cancel`)).status, 200);
    }
    assert.equal(ids.size, 3);
  });
  it("two different keys are two bookings, and one key is not used for another day", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), one = { operationId: "one-package-booking-0002" };
    assert.equal((await book(t, p, one)).status, 201);
    assert.equal((await book(t, p, { operationId: "one-package-booking-0003" })).status, 201);
    const other = await book(t, p, { ...one, bookingDate: day(11) });
    assert.deepEqual([other.status, other.body.error], [409, "action_key_conflict"], got(other));
    assert.equal(made(p), 2);
  });
  it("with a key and no day it is the day of the first request, also when the repeat comes after midnight", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), today = { operationId: "one-package-booking-0006", bookingDate: undefined }, first = await book(t, p, today);
    assert.equal(first.status, 201, got(first));
    await onDay(1, async () => {
      const again = await book(t, p, today), other = await book(t, p, { ...today, bookingDate: day(11) });
      assert.deepEqual([again.status, again.body], [201, first.body], got(again));
      assert.deepEqual([other.status, other.body.error], [409, "action_key_conflict"], got(other));
    });
    assert.equal(made(p), 1);
  });
  it("without a key and without a day, today is the day on which it is asked: on the next day it is another booking", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), today = { bookingDate: undefined }, first = await book(t, p, today), again = await book(t, p, today);
    assert.deepEqual([first.status, again.status, again.body.booking?.id], [201, 201, first.body.booking?.id], got(again));
    await onDay(1, async () => {
      const next = await book(t, p, today);
      assert.equal(next.status, 201, got(next));
      assert.notEqual(next.body.booking.booking_date, first.body.booking.booking_date);
    });
    assert.equal(made(p), 2);
  });
  it("a booking with a key and no day is found by the same request without the key, and by one that names its day", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), key = { operationId: "one-package-booking-0007" }, first = await book(t, p, { ...key, bookingDate: undefined });
    assert.equal(first.status, 201, got(first));
    const on = String(first.body.booking.booking_date).slice(0, 10);
    for (const more of [{ bookingDate: undefined }, { bookingDate: on }, { ...key, bookingDate: on }]) { const again = await book(t, p, more); assert.deepEqual([again.status, again.body], [201, first.body], got(again)); }
    assert.equal(made(p), 1);
    const q = walk(buddy()), named = { operationId: "one-package-booking-0008" }, its = await book(t, q, { ...named, bookingDate: on }), unnamed = await book(t, q, { ...named, bookingDate: undefined });
    assert.deepEqual([its.status, unnamed.status, unnamed.body], [201, 201, its.body], got(unnamed));
    const r = walk(buddy()), later = { operationId: "one-package-booking-0009" };
    assert.equal((await book(t, r, later)).status, 201);
    const other = await book(t, r, { ...later, bookingDate: undefined });
    assert.deepEqual([other.status, other.body.error, made(r)], [409, "action_key_conflict", 1], "today is not the day that was booked");
  });
  it("a group size that is not a whole number books nothing", async () => {
    const p = walk(buddy(), { max_group: "4" }), t = person("bookingtraveler");
    for (const groupSize of ["2_0", "0x3", 1.5, 0, true, [1]]) {
      const a = await book(t, p, { groupSize });
      assert.deepEqual([a.status, a.body.error], [400, "invalid_payload"], `${JSON.stringify(groupSize)}: ${got(a)}`);
    }
    assert.equal(made(p), 0);
  });
  it("a repeat finds its booking although the package was changed or taken down in the meantime", async () => {
    const p = walk(buddy()), t = person("bookingtraveler"), first = await book(t, p);
    exec(`UPDATE rent_buddy_packages SET price_usd=95,is_active=false WHERE id='${p}'`);
    const again = await book(t, p);
    assert.deepEqual([again.status, again.body.booking?.id], [201, first.body.booking.id], got(again));
    assert.equal(made(p), 1);
  });
}

// ── For how many people a booking is ─────────────────────────────────────────

/** Every way to a booking that takes the number from the app. `kept`: how many it is for when nothing is said. */
const PARTIES: { name: string; kept: number; refused: unknown[]; ask: (b: Buddy, traveler: string, groupSize?: unknown) => Promise<Answer> }[] = [
  { name: "a booking", kept: 1, refused: ["2_0", "0x14", "2", 1.5, 0, -3, true, [2], null],
    ask: (b, t, groupSize) => post(t, "/bookings", { buddyId: b.id, bookingDate: day(9), startTime: "10:00", durationH: 2, city: b.city, category: "city", groupSize }) },
  { name: "a request to one Buddy", kept: 1, refused: ["2_0", "0x14", "2", 1.5, 0, -3, true, [2]],
    ask: (b, t, groupSize) => post(t, `/buddies/${b.id}/request`, { bookingDate: day(9), durationH: 2, city: b.city, category: "city", groupSize }) },
  // A 0 is still taken here, as before.
  { name: "booking the same again", kept: 2, refused: ["2_0", "0x14", "2", 1.5, -3, true, [2]],
    ask: (b, t, groupSize) => post(t, `/bookings/${booking({ status: "'completed'", booking_date: "current_date-3", group_size: "2" }, b, t).id}/rebook`, { bookingDate: day(9), groupSize }) },
];
function parties() {
  const flag = (name: string, on: boolean) => { exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${name}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`); invalidateFlagsCache(); };
  before(() => { flag("RENT_BUDDY_MVP_MODE", true); flag("RENT_BUDDY_GROUP_BOOKINGS_ENABLED", false); });
  after(() => flag("RENT_BUDDY_MVP_MODE", false));
  const asked = (t: string) => rows<Row>(`SELECT group_size FROM rent_buddy_bookings WHERE traveler_id='${t}' AND status::text<>'completed'`).map((r) => r.group_size);
  it("a number of people that the database cannot hold is refused, also where groups are open", async () => {
    flag("RENT_BUDDY_GROUP_BOOKINGS_ENABLED", true);
    try {
      for (const { name, ask } of PARTIES) for (const size of [2147483648, 10000000000]) {
        const t = person("bookingtraveler"), a = await ask(buddy(), t, size);
        assert.deepEqual([a.status, a.body.error, asked(t)], [400, "invalid_payload", []], `${name}: ${got(a)}`);
      }
    } finally { flag("RENT_BUDDY_GROUP_BOOKINGS_ENABLED", false); }
  });
  for (const { name, kept, refused, ask } of PARTIES) {
    it(`${name}: a group size that is not a whole number of people is refused, and nothing is booked`, async () => {
      const b = buddy(), t = person("bookingtraveler"), wrong: string[] = [];
      for (const size of refused) {
        const a = await ask(b, t, size);
        if (a.status !== 400 || a.body.error !== "invalid_payload") wrong.push(`${JSON.stringify(size)}: ${a.status} ${a.body.error ?? ""}`);
      }
      assert.deepEqual([wrong, asked(t)], [[], []]);
    });
    it(`${name}: up to four are booked, more are not while groups are closed, and no number means what it meant`, async () => {
      for (const [size, status, people] of [[undefined, 201, [kept]], [1, 201, [1]], [4, 201, [4]], [5, 403, []], [20, 403, []]] as const) {
        const t = person("bookingtraveler"), a = await ask(buddy(), t, size);
        assert.deepEqual([a.status, asked(t)], [status, people], `${size}: ${got(a)}`);
        if (status === 403) assert.equal(a.body.error, "group_bookings_unavailable");
      }
    });
  }
}

// ── Tips ─────────────────────────────────────────────────────────────────────

function tips() {
  const done = () => { const k = booking({ status: "'completed'", booking_date: "current_date-1" }); exec(`INSERT INTO rent_buddy_earnings_ledger(buddy_user_id,booking_id) VALUES('${k.buddy.user}','${k.id}')`); return k; };
  const tip = (k: Booking, amountUsd: number, operationId?: string, who = k.traveler) => post(who, `/bookings/${k.id}/tip`, { amountUsd, ...(operationId ? { operationId } : {}) });
  const total = (k: Booking) => one<Row>(`SELECT b.tip_usd::float AS booking,(SELECT amount_usd::float FROM rent_buddy_tips WHERE booking_id=b.id) AS tips,(SELECT tip_usd::float FROM rent_buddy_earnings_ledger WHERE booking_id=b.id) AS ledger FROM rent_buddy_bookings b WHERE id='${k.id}'`);
  const all = (n: number) => ({ booking: n, tips: n, ledger: n });
  it("the same tip twice, one after the other and at once", async () => {
    const k = done(), first = await tip(k, 10, "tip-one-0001"), again = await tip(k, 10, "tip-one-0001");
    assert.equal(first.status, 200, got(first));
    assert.deepEqual(again, first);
    assert.deepEqual(total(k), all(10));
    const two = await Promise.all([1, 2, 3].map(() => tip(k, 5, "tip-two-0002")));
    assert.deepEqual(two.map((a) => [a.status, a.body.totalTipUsd]), [[200, 15], [200, 15], [200, 15]]);
    assert.deepEqual(total(k), all(15));
  });
  it("a second tip is added, also one of the same amount and one without a key", async () => {
    const k = done();
    for (const [key, sum] of [["tip-one-0001", 10], ["tip-two-0002", 20], [undefined, 30]] as const) { const a = await tip(k, 10, key); assert.deepEqual([a.status, a.body.totalTipUsd], [200, sum], got(a)); }
    assert.deepEqual(total(k), all(30));
  });
  it("one key is not used for another amount, and nobody else can use it", async () => {
    const k = done();
    assert.equal((await tip(k, 10, "tip-one-0001")).status, 200);
    const other = await tip(k, 20, "tip-one-0001"), stranger = await tip(k, 10, "tip-one-0001", k.buddy.user);
    assert.deepEqual([other.status, other.body.error], [409, "action_key_conflict"], got(other));
    assert.equal(stranger.status, 403, got(stranger));
    assert.deepEqual(total(k), all(10));
  });
  it("a tip whose answer is lost, or that the database refuses, is not added another way", async () => {
    for (const [stored, sum] of [[true, 10], [false, 0]] as const) {
      const k = done();
      broken = { at: /rb_accumulate_booking_tip_once/, stored };
      try { const lost = await tip(k, 10, "tip-one-0001"); assert.equal(lost.status, 500, got(lost)); assert.equal(broken, null, "the database was asked"); } finally { broken = null; }
      assert.equal(total(k).tips ?? 0, sum);
      const again = await tip(k, 10, "tip-one-0001");
      assert.deepEqual([again.status, again.body.totalTipUsd], [200, 10], got(again));
      assert.deepEqual(total(k), all(10));
    }
  });
  it("the undo and the update again keep every amount, and without the update a tip is added as before", async () => {
    const k = done();
    assert.equal((await tip(k, 10, "tip-one-0001")).status, 200);
    run(TIP_BACK);
    try {
      bridge = makeBridge(engine, { url: "https://buddy-decisions.invalid", tokens: () => signedIn });
      _setTestServiceClient(bridge.client);
      const a = await tip(k, 5, "tip-two-0002");
      assert.deepEqual([a.status, a.body.totalTipUsd], [200, 15], got(a));
      assert.match(psql(TIP_BACK).stderr, /4483 is not installed/);
    } finally { run(TIP_ONCE); run(TIP_ONCE); }
    bridge = makeBridge(engine, { url: "https://buddy-decisions.invalid", tokens: () => signedIn });
    _setTestServiceClient(bridge.client);
    assert.deepEqual(total(k), all(15));
    const b = await tip(k, 5, "tip-new-0003"), again = await tip(k, 5, "tip-new-0003");
    assert.deepEqual([b.body.totalTipUsd, again.body.totalTipUsd], [20, 20], got(again));
  });
  it("the update refuses another text under its name", async () => {
    exec("CREATE OR REPLACE FUNCTION public.rb_accumulate_booking_tip_once(p_booking_id uuid,p_traveler_id uuid,p_amount_usd numeric,p_note text,p_operation text) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb'");
    for (const sql of [TIP_ONCE, TIP_BACK]) assert.match(psql(sql).stderr, /not a text this file knows|not the text of 4483/);
    exec("DROP FUNCTION public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text)");
    run(TIP_ONCE);
  });
}

describe("Rent a Buddy: bookings and packages keep to one decision", { skip }, () => {
  before(async () => {
    onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${COPY}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(COPY));
    if (scalar("SELECT to_regprocedure('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)') IS NULL") === "t") run(ONE_ANSWER);
    run(PRICING);
    run(TIP_ONCE);
    const flags: Record<string, boolean> = { rent_buddy_enabled: true, RENT_BUDDY_PACKAGES_ENABLED: true, RENT_BUDDY_ADMIN_ONLY_MODE: false, RENT_BUDDY_MVP_MODE: false,
      rent_buddy_exact_appointments_required: false, disable_rent_buddy_booking: false, disable_rab_bookings: false };
    exec(Object.entries(flags).map(([flag, on]) => `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on};`).join("\n"));
    exec("DELETE FROM rent_buddy_launch_controls; INSERT INTO rent_buddy_global_controls(id) VALUES(1) ON CONFLICT DO NOTHING");
    pool = new pg.Pool({ connectionString: urlOf(COPY), max: 8 });
    bridge = makeBridge(engine, { url: "https://buddy-decisions.invalid", tokens: () => signedIn });
    globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
    _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
    https.request = (() => { throw new Error("no other computer"); }) as any;
    _setTestServiceClient(bridge.client);
    invalidateFlagsCache();
    const app = express();
    app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
    for (const name of ["rentABuddy", "rentABuddySpec", "rentABuddyMarketplace", "rentABuddyRollout"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
    app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(async () => {
    await settled();
    server?.closeAllConnections();
    if (server) await new Promise((ok) => server.close(ok));
    _setTestServiceClient(null as any);
    _setTestFetch(null);
    globalThis.fetch = realFetch;
    https.request = realHttps;
    await pool?.end();
    try { onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`); } finally { useDatabase(null); }
  });
  beforeEach(() => { _resetRateLimit(); invalidateSuggestedCityCache(); });

  describe("a package for a larger group is looked at first", packages);
  describe("a new package says for how many people it is", newPackages);
  describe("available now ends when its time is over", availableNow);
  describe("an agreed price is the price that is due", prices);
  describe("extra time that meets another booking", extraTime);
  describe("the same tap again gets the same answer", sameTap);
  describe("the same package booked again is one booking", packageBookings);
  describe("a booking says for how many people it is", parties);
  describe("a tip that is sent again is one tip", tips);
});
