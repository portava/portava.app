/**
 * What was decided meanwhile stands: a new price while the old one is being checked out, a switch-off of location and what
 * follows it, a trust flag that was reviewed, and a gem that was merged. Real: services, the location route, supabase-js,
 * triggers and functions of PostgreSQL. PostgREST is postgrestSqlBridge. The payment provider is the fake one in memory.
 *
 * Twice, on copies of the database this suite is given: without 4501 and with it. The last part looks at 4501 itself.
 * `during` lets something happen at the moment the first request is about to send the named statement, after everything it
 * has read. Synthetic people; the copies are dropped.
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
import { clearCompassProfileCache } from "../../compass/CompassProfileService.js";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { mergeDuplicate } from "../../services/hiddenGems/HiddenGemModerationService.js";
import { recordAdminVerification } from "../../services/hiddenGems/HiddenGemVerificationService.js";
import { createFakePaymentProvider } from "../../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider, intentHandle } from "../../services/payments/PaymentProvider.js";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.js";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.js";
import { startBookingCheckout } from "../../services/payments/bookingPayments/checkout.js";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.js";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.js";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.js";
import { runGamingDetectionScan } from "../../services/trust/TrustGamingDetectionService.js";
import { createMemoryLedger } from "../helpers/memoryBookingPayments.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const OFF_TIME = file("../../migrations/4501_location_off_time.sql");
const OFF_TIME_BACK = file("../../../../../db/rollback/2026-12-29-4501-location-off-time-rollback.sql");
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const count = (what: string) => Number(scalar(`SELECT count(*) FROM ${what}`));
const installed = () => scalar("SELECT to_regprocedure('public.note_location_off()') IS NOT NULL") === "t";
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", busy = 0;
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, refusal: RegExp | null = null;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql, { timeoutMs: 180_000 }); };
const copyOf = (name: string) => {
  onServer(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${name}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(name));
};
const drop = (name: string) => { try { onServer(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); } finally { useDatabase(null); } };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    if (refusal && statements.some((s) => refusal!.test(s))) throw Object.assign(new Error("synthetic: the database refused"), { code: "57014" });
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
async function during<A, B>(at: RegExp, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
  let other: Promise<B> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await pause(1); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean): Promise<void> {
  copyOf(copy);
  if (withMigration !== installed()) run(withMigration ? OFF_TIME : OFF_TIME_BACK);
  exec("INSERT INTO feature_flags(flag,enabled) VALUES('trust_gaming_detection_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true");
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://overtaken.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express().set("trust proxy", true);
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use("/api", (await import("../../routes/location.js")).default, (await import("../../routes/compassHome.js")).default, (await import("../../routes/adminMedia.js")).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  drop(copy);
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };

// ── A new price while the old one is being checked out ───────────────────────

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
const fake = createFakePaymentProvider({ env: LOCAL }), tax = createFakeTaxProvider({ env: LOCAL });
/** A confirmed booking of 80 that is paid in the app, and the open request of the Buddy for 60. */
async function pricedBooking() {
  const [traveler, buddyUser] = [person("pricetraveler"), person("pricebuddy")] as [string, string], b = randomUUID(), id = randomUUID();
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,display_name,bio,city,country,status,admin_status,hourly_rate_usd,verified,verification_status,categories,languages)
      VALUES('${b}','${buddyUser}','Synthetic Buddy','A synthetic person who shows the old town on foot.','Lisbon','US','active','active',40,true,'verified',ARRAY['city'],ARRAY['en']);
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,cash_balance_usd,payment_mode,status)
      VALUES('${id}','${b}','${traveler}','Lisbon','US','city',current_date+7,'10:00',2,80,80,0,'full_in_app','confirmed')`);
  const deps: PaymentSliceDeps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }), tax,
    store: supabaseBookingPaymentStore(bridge.client), ledger: createMemoryLedger(),
    paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified",
    newId: () => randomUUID(), now: () => new Date(),
  };
  const account = await startRecipientOnboarding(deps, { userId: buddyUser, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  assert.equal(account.httpStatus, 200, JSON.stringify(account.body));
  fake.control.setRecipientOnboarding(String(account.body["recipientRef"]), "verified");
  const asked = JSON.parse(scalar(`SELECT rab_raise_booking_change('${buddyUser}','${id}','price_usd','{"price_usd":60}'::jsonb)`)!);
  assert.equal(asked.outcome, "ok", JSON.stringify(asked));
  const accept = `SELECT rab_decide_booking_change('${traveler}','${id}','${asked.request.id}','accept') AS said`;
  return { id, accept, agree: async () => JSON.parse(scalar(accept)!).outcome as string, checkout: () => startBookingCheckout(deps, { bookingId: id, actorUserId: traveler }),
    price: () => Number(scalar(`SELECT total_usd FROM rent_buddy_bookings WHERE id='${id}'`)),
    attempts: () => rows<Row>(`SELECT service_minor::int AS price,state,provider_cancel_owed AS owed FROM rent_buddy_booking_payments WHERE booking_id='${id}' ORDER BY attempt_no`),
    /** What the provider would still let the payer pay. */
    payable: async () => {
      const left = [];
      for (const p of rows<Row>(`SELECT intent_ref,charge_model,recipient_ref FROM rent_buddy_booking_payments WHERE booking_id='${id}' AND intent_ref IS NOT NULL`)) {
        const r = await deps.provider.getPaymentIntent(intentHandle({ intentRef: p.intent_ref, chargeModel: p.charge_model, recipientRef: p.recipient_ref }));
        if (r.status === "ok" && r.value.state !== "canceled") left.push(r.value.amount.amountMinor);
      }
      return left;
    } };
}
const STORES_PAYMENT = /INSERT INTO public\."rent_buddy_booking_payments"/;

function prices() {
  it("a checkout that read the price before a new one was accepted opens no payment for the old one", async () => {
    const k = await pricedBooking();
    const [late, agreed] = await during(STORES_PAYMENT, k.checkout, k.agree);
    assert.deepEqual([agreed, k.price()], ["ok", 60]);
    assert.deepEqual([late.httpStatus, late.body["error"], late.body["clientSecret"]], [409, "price_revision_superseded", undefined], JSON.stringify(late.body));
    assert.deepEqual([k.attempts(), await k.payable()], [[{ price: 8000, state: "canceled", owed: false }], []]);
    const next = await k.checkout();
    assert.equal(next.httpStatus, 201, JSON.stringify(next.body));
    assert.deepEqual(k.attempts().map((p) => [p.price, p.state]), [[8000, "canceled"], [6000, "awaiting_payment"]]);
  });
  it("the payment waits for an acceptance that is still being stored, and then goes by its price", async () => {
    const k = await pricedBooking(), other = new pg.Client(urlOf(scalar("SELECT current_database()")!));
    await other.connect();
    try {
      await other.query("BEGIN");
      let waited = false;
      const [late] = await during(STORES_PAYMENT, k.checkout, async () => {
        assert.equal((await other.query(k.accept)).rows[0].said.outcome, "ok");
        const pid = (await other.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        // Not awaited here: the payment is stored only after this returns.
        void (async () => {
          for (let i = 0; i < 2000 && !waited; i += 1) { await pause(5); waited = (await other.query("SELECT EXISTS(SELECT FROM pg_locks l WHERE NOT l.granted AND $1=ANY(pg_blocking_pids(l.pid))) AS n", [pid])).rows[0].n; }
          await other.query("COMMIT");
        })();
      });
      assert.deepEqual([waited, late.httpStatus, late.body["error"]], [true, 409, "price_revision_superseded"], JSON.stringify(late.body));
      assert.deepEqual([k.price(), await k.payable()], [60, []]);
    } finally { await other.end(); }
  });
  it("once a payment for the old price is stored, the new price is not accepted", async () => {
    const k = await pricedBooking();
    const [paid, agreed] = await during(/UPDATE public\."rent_buddy_booking_payments"/, k.checkout, k.agree);
    assert.deepEqual([agreed, k.price(), paid.httpStatus, k.attempts()[0]!.state], ["price_settled", 80, 201, "awaiting_payment"]);
  });
}

// ── Location that is switched off and on ─────────────────────────────────────

function located() {
  const u = person("located");
  const send = async (body: Row, from?: string): Promise<Answer> => {
    const res = await realFetch(`${origin}/me/location-state`, { method: "POST", headers: { authorization: `Bearer ${u}`, "content-type": "application/json", ...(from ? { "x-forwarded-for": from } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Row };
  };
  const ago = (at?: number) => (at === undefined ? {} : { askedAgoMs: Date.now() - at });
  return { u, send, off: (more: Row = {}) => send({ source: "none", permissionStatus: "denied", coords: null, ...more }),
    city: () => send({ source: "manual_city", manualCity: "Paris", manualCountry: "France" }),
    /** A position of now, asked for `at`. */
    fix: (at?: number) => send({ source: "gps", permissionStatus: "granted", coords: { lat: 10.12345, lng: 20.54321, accuracyMeters: 5, observedAt: new Date().toISOString(), ...ago(at) }, place: { city: "Rome", country: "Italy" }, manualCity: null, manualCountry: null }),
    row: () => one(`SELECT lat IS NOT NULL AS position,permission_status AS permission,manual_city AS city FROM user_location_state WHERE user_id='${u}'`) };
}
type Located = ReturnType<typeof located>;
const OFF = { position: false, permission: "denied", city: null }, ON = { position: true, permission: "granted", city: null };

function location(withMigration: boolean) {
  it("a position from before a switch-off is not stored, and one from after it is", async () => {
    const l = located(), before = Date.now();
    await pause(40);
    assert.equal((await l.off()).status, 200);
    const old = await l.fix(before);
    assert.deepEqual([old.status, old.body.observation, l.row()], [200, "withdrawn_ignored", OFF]);
    await pause(5);
    assert.equal((await l.fix()).body.observation, "written");
    assert.deepEqual(l.row(), ON);
    assert.equal((await l.city()).status, 200);
    assert.deepEqual(l.row(), { ...ON, city: "Paris" }, "a city that is picked after it");
    const first = located();
    assert.equal((await first.city()).status, 200);
    assert.deepEqual(first.row(), { position: false, permission: null, city: "Paris" });
  });
  if (!withMigration) return;

  it("a switch-off that is stored slowly does not count against a position that was asked for after it", async () => {
    const l = located();
    let asked = 0;
    await during(/"feature_flags"/, l.off, async () => { await pause(5); asked = Date.now(); await pause(5); });
    const on = await l.fix(asked);
    assert.deepEqual([on.body.observation, l.row()], ["written", ON], JSON.stringify(on.body));
  });
  it("a switch-off that says how long ago it was decided counts from then, and one that says nothing usable from its arrival", async () => {
    const [l, early] = [located(), located()] as [Located, Located], now = Date.now();
    await l.off({ switchedOffAgoMs: 3_000 });
    assert.equal((await l.fix(now - 5_000)).body.observation, "withdrawn_ignored", "asked for before it");
    assert.deepEqual(l.row(), OFF);
    assert.equal((await l.fix(now - 1_000)).body.observation, "written");
    assert.deepEqual(l.row(), ON);
    for (const switchedOffAgoMs of [-5_000, "5000", null]) {
      await early.off({ switchedOffAgoMs });
      assert.equal((await early.fix(now)).body.observation, "withdrawn_ignored", String(switchedOffAgoMs));
    }
  });
  it("a city picked on another phone does not make a position count as switched off", async () => {
    const l = located();
    await l.off();
    await pause(5);
    const asked = Date.now();
    await pause(40);
    assert.equal((await l.city()).status, 200);
    const on = await l.fix(asked);
    assert.deepEqual([on.body.observation, on.body.manualCityKept, l.row()], ["written", true, { ...ON, city: "Paris" }], JSON.stringify(on.body));
  });
  it("a city picked meanwhile does not let a position through that was asked for before the switch-off", async () => {
    const l = located(), before = Date.now();
    await pause(40);
    await l.off();
    await l.city();
    assert.equal((await l.fix(before)).body.observation, "withdrawn_ignored");
    assert.deepEqual(l.row(), { ...OFF, city: "Paris" });
    // The same when the city is picked while the switch-off is on its way.
    const m = located(), early = Date.now();
    await pause(40);
    await during(/(UPDATE|INSERT INTO) public\."user_location_state"/, m.city, m.off);
    assert.equal((await m.fix(early)).body.observation, "withdrawn_ignored");
    assert.deepEqual(m.row(), { ...OFF, city: "Paris" });
  });
  it("an older switch-off that arrives late does not move the time of a newer one back", async () => {
    const l = located(), now = Date.now();
    await l.off({ switchedOffAgoMs: 1_000 });
    await l.off({ switchedOffAgoMs: 60_000 });
    assert.equal((await l.fix(now - 30_000)).body.observation, "withdrawn_ignored");
    assert.deepEqual(l.row(), OFF);
  });
  it("switching it on again does not let a position through that was asked for before the switch-off", async () => {
    const l = located(), before = Date.now();
    await pause(40);
    await l.off();
    await pause(5);
    await l.fix();
    const stored = scalar(`SELECT last_known_at FROM user_location_state WHERE user_id='${l.u}'`);
    await pause(5);
    assert.equal((await l.fix(before)).body.observation, "withdrawn_ignored");
    assert.deepEqual([l.row(), scalar(`SELECT last_known_at FROM user_location_state WHERE user_id='${l.u}'`)], [ON, stored]);
  });

  /** `slow` hangs just before it is stored, and `then` happens meanwhile. The pauses are longer than a request is on its way here. */
  const held = (slow: () => Promise<Answer>, then: () => Promise<Answer>) => during(/(UPDATE|INSERT INTO) public\."user_location_state"/, slow, then);
  it("a switch-off that is stored after a later position does not remove it, and still counts against an earlier one", async () => {
    // With a city of the same phone in the same request, too; and as the first save of this person, or not.
    for (const [more, known] of [[{}, false], [{}, true], [{ source: "manual_city", manualCity: "Paris", manualCountry: "France" }, true],
      [{ source: "manual_city", manualCity: "Paris", manualCountry: "France", switchedOffAgoMs: 20 }, true]] as const) {
      const l = located(), before = Date.now();
      if (known) await l.fix();
      await pause(40);
      const [off, on] = await held(() => l.off(more), async () => { await pause(40); const asked = Date.now(); await pause(40); return l.fix(asked); });
      assert.deepEqual([on.body.observation, off.status, off.body.ok, l.row()], ["written", 200, true, ON], JSON.stringify([off.body, known, more]));
      assert.equal((await l.fix(before)).body.observation, "withdrawn_ignored", "asked for before the switch-off");
      await pause(40);
      assert.equal((await l.off()).body.observation, "no_fix");
      assert.deepEqual(l.row(), OFF, "a later switch-off removes it");
    }
  });
  it("a switch-off that is stored after a position from before it removes that position", async () => {
    const l = located(), before = Date.now();
    await pause(40);
    await held(l.off, () => l.fix(before));
    assert.deepEqual(l.row(), OFF);
    // The time of the position is not known, as an earlier server left it: the switch-off counts.
    const m = located();
    await held(m.off, async () => { await pause(40); const on = await m.fix(); exec(`UPDATE user_location_state SET lat=11 WHERE user_id='${m.u}'`); return on; });
    assert.deepEqual(m.row(), OFF);
  });
  it("a position that does not say when it was asked for does not outlast a switch-off or a city that is being stored", async () => {
    // As the app in use sends it, and with times that say nothing.
    for (const time of [{}, { askedAgoMs: -5_000 }, { askedAgoMs: "5000" }, { askedAgoMs: null }]) {
      const late = (l: Located) => async () => { await pause(40); return l.send({ source: "gps", permissionStatus: "granted", coords: { lat: 10.12345, lng: 20.54321, ...time } }); };
      const l = located(), m = located();
      const [off, on] = await held(l.off, late(l));
      assert.deepEqual([on.body.observation, off.body.observation, l.row()], ["written", "no_fix", OFF], JSON.stringify(time));
      const [, there] = await held(m.city, late(m));
      assert.deepEqual([there.body.observation, m.row()], ["written", { ...ON, city: "Paris" }], JSON.stringify(time));
    }
  });
  it("a withdrawal that is sent after the permission is back counts against a position from before it", async () => {
    const l = located(), before = Date.now();
    await pause(40);
    await l.off({ permissionStatus: "granted" });
    assert.equal((await l.fix(before)).body.observation, "withdrawn_ignored");
    assert.deepEqual(l.row(), { ...OFF, permission: "granted" });
  });
  it("and does not count against one that was asked for since then, when it says how long ago it was decided", async () => {
    // As the app sends both once the connection is back. Whichever is stored first, the position stays.
    for (const positionFirst of [false, true]) {
      const l = located(), asked = Date.now() - 2_000;
      await l.fix(asked - 60_000);
      const withdraw = () => l.off({ permissionStatus: "granted", switchedOffAgoMs: Date.now() - asked + 40_000 });
      if (!positionFirst) { await withdraw(); assert.deepEqual(l.row(), { ...OFF, permission: "granted" }); }
      assert.equal((await l.fix(asked)).body.observation, "written");
      if (positionFirst) await withdraw();
      assert.deepEqual(l.row(), ON);
      assert.equal((await l.fix(asked - 50_000)).body.observation, "withdrawn_ignored", "asked for before the switch-off");
    }
  });
  const PORTO = { source: "manual_city", manualCity: "Porto", manualCountry: "Portugal", place: { city: "Porto", country: "Portugal", countryCode: "PT" } };
  for (const [what, city, stays] of [["a city that is picked", PORTO, "Porto"], ["a city that is cleared", { manualCity: null, manualCountry: null }, null]] as const) {
    it(`${what} in the request of an older switch-off counts as if it came alone, beside the position that was asked for in between`, async () => {
      const all = (l: Located) => one(`SELECT lat,lng,permission_status,source,manual_city,manual_country,manual_selected_at IS NOT NULL AS picked,city,country,country_code FROM user_location_state WHERE user_id='${l.u}'`);
      // The permission is back on this phone, or it is still gone here and the position is that of another phone.
      for (const permissionStatus of ["granted", "denied"]) {
        const together = located(), alone = located(), now = Date.now();
        for (const l of [together, alone]) {
          assert.equal((await l.fix(now - 30_000)).body.observation, "written");
          if (!stays) await l.city(); // picked on another phone
        }
        const said = await together.off({ permissionStatus, switchedOffAgoMs: Date.now() - now + 60_000, ...city });
        assert.equal((await alone.send(city)).status, 200);
        assert.deepEqual([said.status, said.body.observation, together.row()], [200, "outdated_ignored", { ...ON, city: stays }], permissionStatus);
        assert.deepEqual(all(together), all(alone), permissionStatus);
        assert.equal((await together.fix(now - 90_000)).body.observation, "withdrawn_ignored", "asked for before the switch-off");
        assert.deepEqual(together.row(), { ...ON, city: stays }, permissionStatus);
        await together.off({ permissionStatus });
        assert.deepEqual(together.row(), { position: false, permission: permissionStatus, city: stays }, "a later switch-off removes the position");
      }
    });
  }
  /** The cities that are compared with the network address, which is in Berlin, while `what` runs. */
  async function compared(l: Located, what: () => Promise<Answer>): Promise<{ said: Answer; cities: string[]; asked: number }> {
    const none = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async (url: unknown) => { assert.match(String(url), /ip-api\.com/); asked += 1; return new Response(JSON.stringify({ status: "success", city: "Berlin" })); }) as typeof fetch;
    try {
      const said = await what();
      await settled();
      return { said, asked, cities: rows<Row>(`SELECT details->>'reportedCity' AS city FROM location_trust_events WHERE user_id='${l.u}' AND event_type='ip_city_mismatch'`).map((r) => r.city) };
    } finally { globalThis.fetch = none; }
  }
  const FROM = "203.0.113.9";
  it("a picked city that is stored beside a later position, or after a switch-off, is compared with the network address as if it came alone", async () => {
    const [alone, beside, after] = [located(), located(), located()] as [Located, Located, Located], now = Date.now();
    for (const l of [alone, beside]) await l.fix(now - 30_000);
    await after.off();
    const answers = [
      await compared(alone, () => alone.send(PORTO, FROM)),
      await compared(beside, () => beside.send({ ...PORTO, permissionStatus: "granted", coords: null, switchedOffAgoMs: Date.now() - now + 60_000 }, FROM)),
      await compared(after, () => after.send({ ...PORTO, permissionStatus: "granted", coords: { lat: 1, lng: 2, observedAt: new Date().toISOString(), askedAgoMs: Date.now() - now + 60_000 } }, FROM)),
    ];
    assert.deepEqual(answers.map((a) => a.said.body.observation), ["no_fix", "outdated_ignored", "withdrawn_ignored"]);
    assert.deepEqual([alone, beside, after].map((l) => l.row().city), ["Porto", "Porto", "Porto"]);
    assert.deepEqual(answers.map((a) => [a.asked, a.cities]), Array(3).fill([1, ["Porto"]]));
  });
  it("a city that was not stored is not compared with the network address", async () => {
    // Picked before a position that was stored first: alone, and in the request of an older switch-off.
    for (const more of [{}, { permissionStatus: "granted", coords: null, switchedOffAgoMs: 60_000 }]) {
      const l = located();
      await l.fix(Date.now() - 30_000);
      const slow = await compared(l, async () => (await held(() => l.send({ ...PORTO, ...more }, FROM), async () => { await pause(40); const asked = Date.now(); await pause(40); return l.fix(asked); }))[0]);
      assert.deepEqual([slow.said.body.observation, l.row(), slow.asked], ["outdated_ignored", ON, 0], JSON.stringify(more));
    }
    // The place of a position that was refused.
    const m = located(), before = Date.now();
    await pause(40);
    await m.off();
    const refused = await compared(m, () => m.send({ source: "gps", permissionStatus: "granted", coords: { lat: 1, lng: 2, observedAt: new Date().toISOString(), askedAgoMs: Date.now() - before }, place: { city: "Rome", country: "Italy" } }, FROM));
    assert.deepEqual([refused.said.body.observation, refused.asked], ["withdrawn_ignored", 0]);
  });
  it("Compass Home has a city that was picked in the request of an older switch-off at once", async () => {
    const l = located(), now = Date.now(), none = globalThis.fetch;
    // A calm day, so that Home is complete and is kept for the next time.
    globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch;
    const home = async () => { const r = await realFetch(`${origin}/compass/home?tzOffsetMinutes=0`, { headers: { authorization: `Bearer ${l.u}` } }); clearCompassProfileCache(); return await r.json() as Row; };
    exec("INSERT INTO feature_flags(flag,enabled) VALUES('COMPASS_ENABLED',true) ON CONFLICT (flag) DO UPDATE SET enabled=true"); invalidateFlagsCache();
    try {
      await l.fix(now - 30_000);
      assert.equal((await home()).city, "Rome");
      exec(`UPDATE user_location_state SET city='Turin' WHERE user_id='${l.u}'`);
      assert.equal((await home()).city, "Rome", "Home is kept");
      assert.equal((await l.off({ ...PORTO, permissionStatus: "granted", switchedOffAgoMs: Date.now() - now + 60_000 })).body.observation, "outdated_ignored");
      assert.equal((await home()).city, "Porto");
    } finally { globalThis.fetch = none; }
  });
  it("a switch-off whose time could not be stored is an error, also with a city in the request, and counts once it is sent again", async () => {
    const l = located(), now = Date.now(), both = () => l.off({ ...PORTO, permissionStatus: "granted", switchedOffAgoMs: Date.now() - now + 60_000 });
    await l.fix(now - 30_000);
    refusal = /UPDATE public\."user_location_state"[^;]*\{"location_off_at":"[^"]*"\}/;
    try { const refused = await both(); assert.deepEqual([refused.status, refused.body.error], [500, "db_error"], JSON.stringify(refused.body)); } finally { refusal = null; }
    assert.equal((await both()).body.observation, "outdated_ignored");
    assert.deepEqual(l.row(), { ...ON, city: "Porto" });
    assert.equal((await l.fix(now - 90_000)).body.observation, "withdrawn_ignored", "asked for before the switch-off");
  });
  it("a city that is stored slowly does not come back over a position that was asked for after it was picked", async () => {
    const l = located();
    const [, on] = await held(l.city, async () => { await pause(40); const asked = Date.now(); await pause(40); return l.fix(asked); });
    assert.deepEqual([on.body.observation, l.row()], ["written", ON]);
    // The same when the position is stored after the city. One from before the pick leaves the city.
    const m = located();
    let asked = 0;
    await held(m.city, async () => { await pause(40); asked = Date.now(); await pause(40); return { status: 0, body: {} }; });
    assert.equal((await m.fix(asked)).body.manualCityKept, undefined);
    assert.deepEqual(m.row(), ON);
    const n = located(), before = Date.now();
    await pause(40);
    await held(n.city, () => n.fix(before));
    assert.deepEqual(n.row(), { ...ON, city: "Paris" });
  });
}

// ── Trust flags that were reviewed ───────────────────────────────────────────

const scan = () => runGamingDetectionScan(bridge.client as any);
const PATTERNS: [string, (who: string) => { some: (n: number, ago?: string) => void }][] = [
  ["checkin_cluster", (who) => ({ some: (n, ago = "0") => exec(`INSERT INTO plan_attendance_events(user_id,event_type,created_at) SELECT '${who}','checked_in_successfully',now()-interval '${ago}' FROM generate_series(1,${n})`) })],
  ["rapid_jump", (who) => ({ some: (n, ago = "0") => exec(`INSERT INTO trust_events(user_id,event_type,category,delta,severity,source_type,source_id,status,created_at) SELECT '${who}','plan_attended','plan_attendance',5,'minor','plan',gen_random_uuid(),'applied',now()-interval '${ago}' FROM generate_series(1,${n})`) })],
];
const flags = (who: string, pattern: string, more = "") => count(`trust_reviews WHERE user_id='${who}' AND review_type='gaming_suspected' AND metadata->>'pattern'='${pattern}' ${more}`);
const review = (who: string, status = "dismissed") => exec(`UPDATE trust_reviews SET status='${status}',resolved_at=now() WHERE user_id='${who}' AND status='open'`);

function trust() {
  for (const [pattern, of] of PATTERNS) {
    it(`${pattern}: a flag that was reviewed does not come back from the same events, and does from a newer one`, async () => {
      for (const status of ["dismissed", "resolved"]) {
        const who = person("flagged"), { some } = of(who);
        some(8);
        await scan();
        assert.equal(flags(who, pattern), 1);
        review(who, status);
        await scan(); // it reads the last minute again
        assert.equal(flags(who, pattern), 1, "nothing new happened");
        some(1);
        await scan();
        assert.equal(flags(who, pattern), 2, "something new happened");
      }
    });
    it(`${pattern}: nor while the scan repeats a longer time because of somebody else`, async () => {
      const who = person("flagged"), other = person("flaggedother");
      of(who).some(8, "10 hours");
      of(other).some(8, "10 hours");
      exec("DELETE FROM scheduler_watermarks WHERE job LIKE 'trust_gaming_%'");
      refusal = new RegExp(`INSERT INTO public\\."trust_reviews"[^]*${other}`);
      try { await scan(); } finally { refusal = null; }
      assert.deepEqual([flags(who, pattern), flags(other, pattern)], [1, 0]);
      review(who);
      await scan();
      assert.deepEqual([flags(who, pattern), flags(other, pattern)], [1, 1], "the one that could not be stored is made up for");
    });
    it(`${pattern}: a review of another pattern says nothing about it, and what cannot be read is asked again`, async () => {
      const who = person("flagged");
      of(who).some(8);
      exec(`INSERT INTO trust_reviews(user_id,review_type,status,resolved_at,metadata) VALUES('${who}','gaming_suspected','resolved',now()+interval '1 minute','{"pattern":"mutual_ring"}')`);
      const marks = () => JSON.stringify(rows("SELECT job,processed_through FROM scheduler_watermarks WHERE job LIKE 'trust_gaming_%' ORDER BY job"));
      const earlier = marks();
      refusal = /SELECT(?=[^]*"trust_reviews")(?=[^]*resolved_at)/;
      try { await scan(); } finally { refusal = null; }
      assert.deepEqual([flags(who, pattern), JSON.parse(marks()).find((m: Row) => m.job.includes(pattern === "rapid_jump" ? "jump" : "cluster"))?.processed_through],
        [0, JSON.parse(earlier).find((m: Row) => m.job.includes(pattern === "rapid_jump" ? "jump" : "cluster"))?.processed_through]);
      await scan();
      assert.equal(flags(who, pattern), 1);
    });
  }
  it("checkin_cluster: a review of one place says nothing about another, and one from before the place was kept counts for all", async () => {
    const who = person("flagged"), trip = () => { const [t, g] = [randomUUID(), randomUUID()]; exec(`INSERT INTO trips(id,owner_id,title,destination_city) VALUES('${t}','${who}','Synthetic trip','Goa'); INSERT INTO plan_geofences(id,trip_id) VALUES('${g}','${t}')`); return g; };
    const at = (place: string, n: number) => exec(`INSERT INTO plan_attendance_events(user_id,event_type,geofence_id) SELECT '${who}','checked_in_successfully','${place}' FROM generate_series(1,${n})`);
    const [here, there] = [trip(), trip()], places = () => rows<Row>(`SELECT metadata->>'geofenceId' AS place FROM trust_reviews WHERE user_id='${who}' ORDER BY created_at`).map((r) => r.place);
    at(here, 8);
    await scan();
    at(there, 8);
    review(who);
    await scan();
    assert.deepEqual(places(), [here, there]);
    review(who);
    await scan();
    assert.deepEqual(places(), [here, there]);
    const old = person("flagged");
    exec(`INSERT INTO plan_attendance_events(user_id,event_type,geofence_id) SELECT '${old}','late_check_in','${here}' FROM generate_series(1,8);
      INSERT INTO trust_reviews(user_id,review_type,status,resolved_at,metadata) VALUES('${old}','gaming_suspected','dismissed',now(),'{"pattern":"checkin_cluster","checkinCount":8,"limit":5}')`);
    await scan();
    assert.equal(flags(old, "checkin_cluster"), 1);
  });
}

// ── Gems that were merged ────────────────────────────────────────────────────

function gems() {
  const gem = (status = "pending") => {
    const id = randomUUID();
    exec(`INSERT INTO hidden_gems(id,name,category,city,country,latitude,longitude,status,submitted_by) VALUES('${id}','Quiet cove','beach','Goa','India',15.5,73.75,'${status}','${person("gemowner")}')`);
    return { id, now: () => one<Row>(`SELECT status::text,merged_into,verification_level::text AS level,(SELECT count(*)::int FROM hidden_gem_verifications WHERE gem_id='${id}') AS decisions FROM hidden_gems WHERE id='${id}'`) };
  };
  it("deciding about a gem from an old list does not bring it back once it is merged", async () => {
    const right = gem("active"), admin = person("gemadmin");
    for (const result of ["approved", "rejected", "hidden"] as const) {
      const g = gem(), merged = { status: "merged", merged_into: right.id, level: "unverified", decisions: 0 };
      assert.equal(await mergeDuplicate(bridge.client as any, g.id, right.id), "merged");
      assert.equal(await recordAdminVerification(bridge.client as any, g.id, admin, result), false, result);
      assert.deepEqual(g.now(), merged, result);
      // Merged at the very moment of the decision.
      const h = gem();
      const [decided] = await during(/UPDATE public\."hidden_gems"/, () => recordAdminVerification(bridge.client as any, h.id, admin, result), () => mergeDuplicate(bridge.client as any, h.id, right.id));
      assert.deepEqual([decided, h.now().status, h.now().merged_into], [false, "merged", right.id], result);
      const other = gem();
      assert.equal(await recordAdminVerification(bridge.client as any, other.id, admin, result), true);
      assert.equal(other.now().status, result === "approved" ? "active" : "hidden", "any other gem is decided as before");
    }
  });
  it("nor does deciding about it from the media review", async () => {
    const right = gem("active"), admin = person("mediaadmin");
    exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    const decide = async (id: string, action: string): Promise<Answer> => {
      const res = await realFetch(`${origin}/admin/media/${id}/moderate`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ action, target: "hidden_gem" }) });
      return { status: res.status, body: await res.json() as Row };
    };
    const audits = (id: string) => count(`moderation_actions WHERE metadata->>'target_id'='${id}'`);
    for (const action of ["approve", "reject", "flag"]) {
      const g = gem();
      assert.equal(await mergeDuplicate(bridge.client as any, g.id, right.id), "merged");
      const late = await decide(g.id, action);
      assert.deepEqual([late.status, late.body.error, g.now().status, g.now().merged_into, audits(g.id)], [404, "not_found", "merged", right.id, 0], action);
      // Merged at the very moment of the decision.
      const h = gem();
      const [moment] = await during(/UPDATE public\."hidden_gems"/, () => decide(h.id, action), () => mergeDuplicate(bridge.client as any, h.id, right.id));
      assert.deepEqual([moment.status, h.now().status, audits(h.id)], [404, "merged", 0], action);
      const other = gem();
      assert.equal((await decide(other.id, action)).status, 200);
      assert.deepEqual([other.now().status, audits(other.id)], [action === "approve" ? "active" : "hidden", 1], "any other gem is decided as before");
    }
  });
}

for (const [name, copy, withMigration] of [["without 4501", "overtaken_without", false], ["with 4501", "overtaken_with", true]] as const) {
  describe(`what was decided meanwhile stands: ${name}`, { skip }, () => {
    before(() => open(copy, withMigration));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    location(withMigration);
    if (withMigration) { prices(); trust(); gems(); }
  });
}

// ── The file itself ──────────────────────────────────────────────────────────

describe("migration 4501", { skip }, () => {
  const COPY = "overtaken_migration";
  const refused = (sql: string, words: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0, "it was expected to refuse"); assert.match(r.stderr, words); };
  const structure = () => JSON.stringify(rows(`SELECT p.oid::regprocedure::text AS name,md5(pg_get_functiondef(p.oid)) AS body,coalesce(p.proacl::text,'') AS acl FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname='note_location_off'
    UNION ALL SELECT attname::text,format_type(atttypid,atttypmod),'' FROM pg_attribute WHERE attrelid='public.user_location_state'::regclass AND attnum>0 AND NOT attisdropped
    UNION ALL SELECT tgname::text,pg_get_triggerdef(oid),'' FROM pg_trigger WHERE NOT tgisinternal AND tgrelid='public.user_location_state'::regclass ORDER BY 1`));
  const kept = () => JSON.stringify(rows("SELECT user_id,lat,permission_status,manual_city,updated_at FROM user_location_state ORDER BY user_id"));
  const offAt = (u: string) => scalar(`SELECT coalesce(to_char(location_off_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI'),'none') FROM user_location_state WHERE user_id='${u}'`);
  /** What a server writes that does not know the column. */
  const older = (u: string, more: Row) => {
    const cols = Object.keys(more);
    exec(`INSERT INTO user_location_state(user_id,${cols.join(",")}) VALUES('${u}',${Object.values(more).join(",")}) ON CONFLICT (user_id) DO UPDATE SET ${cols.map((c) => `${c}=EXCLUDED.${c}`).join(",")}`);
  };
  const off = (at: string) => ({ permission_status: "'denied'", lat: "NULL", lng: "NULL", updated_at: `'${at}+00'` });
  let earlier = "", stored = "", a = "", b = "", c = "";

  before(() => {
    copyOf(COPY);
    if (installed()) run(OFF_TIME_BACK);
    [a, b, c] = [seedUser("offa"), seedUser("offb"), seedUser("offc")] as [string, string, string];
    exec(`INSERT INTO user_location_state(user_id,permission_status,lat,lng,updated_at) VALUES('${a}','denied',NULL,NULL,'2026-03-01 10:00+00'),('${b}','granted',1,2,'2026-03-01 10:00+00'),('${c}','unavailable',NULL,NULL,'2026-03-02 10:00+00')`);
    [earlier, stored] = [structure(), kept()];
  });
  after(() => drop(COPY));

  it("gives those who have it switched off their time, changes nothing else, and runs a second time", () => {
    run(OFF_TIME);
    assert.deepEqual([offAt(a), offAt(b), offAt(c), kept()], ["2026-03-01 10:00", "none", "2026-03-02 10:00", stored]);
    const now = structure();
    run(OFF_TIME);
    assert.deepEqual([structure(), kept(), offAt(a)], [now, stored, "2026-03-01 10:00"]);
  });
  it("keeps the time for a server that does not know the column", () => {
    older(a, { manual_city: "'Paris'", updated_at: "'2026-03-05 10:00+00'" });
    assert.equal(offAt(a), "2026-03-01 10:00", "a city is no switch-off");
    older(a, off("2026-03-06 10:00"));
    assert.equal(offAt(a), "2026-03-06 10:00");
    older(a, off("2026-03-04 10:00"));
    assert.equal(offAt(a), "2026-03-06 10:00", "never back");
    older(b, off("2026-03-07 10:00"));
    older(b, { permission_status: "'granted'", lat: "1", lng: "2", updated_at: "'2026-03-08 10:00+00'" });
    assert.equal(offAt(b), "2026-03-07 10:00", "it stays when it is switched on again");
    const first = seedUser("offfirst");
    older(first, off("2026-03-09 10:00"));
    assert.equal(offAt(first), "2026-03-09 10:00");
  });
  it("keeps the time of a position, and gives none to a position whose server does not name it", () => {
    const askedAt = (u: string) => scalar(`SELECT coalesce(to_char(position_asked_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI'),'none') FROM user_location_state WHERE user_id='${u}'`);
    const at = "'2026-03-10 10:00+00'", place = { permission_status: "'granted'", lat: "1", lng: "2", last_known_at: at, updated_at: at }, u = seedUser("askedat");
    older(u, place);
    assert.equal(askedAt(u), "none");
    older(u, { ...place, lat: "3", position_asked_at: at });
    assert.equal(askedAt(u), "2026-03-10 10:00");
    older(u, { manual_city: "'Paris'", updated_at: "'2026-03-11 10:00+00'" });
    older(u, { permission_status: "'granted'", updated_at: "'2026-03-11 10:00+00'" });
    assert.equal(askedAt(u), "2026-03-10 10:00", "it is still the same position");
    older(u, { ...place, lat: "4" });
    assert.equal(askedAt(u), "none", "another one");
    older(u, { ...place, position_asked_at: at });
    exec(`UPDATE user_location_state SET location_off_at='2026-03-09 10:00+00' WHERE user_id='${u}'`);
    exec(`UPDATE user_location_state SET location_off_at='2026-03-08 10:00+00' WHERE user_id='${u}'`);
    assert.deepEqual([askedAt(u), offAt(u)], ["2026-03-10 10:00", "2026-03-09 10:00"]);
    older(u, off("2026-03-12 10:00"));
    assert.deepEqual([askedAt(u), offAt(u)], ["none", "2026-03-12 10:00"]);
  });
  it("is run by the server alone", () => {
    for (const role of ["anon", "authenticated"]) assert.equal(scalar(`SELECT has_function_privilege('${role}','public.note_location_off()','EXECUTE')`), "f", role);
  });
  it("does not write over a text it does not know, and is not undone under one", () => {
    exec("CREATE OR REPLACE FUNCTION public.note_location_off() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$");
    refused(OFF_TIME, /PRECONDITION FAILED \(4501\): note_location_off is not a text this file knows/);
    refused(OFF_TIME_BACK, /is not the text of 4501/);
    exec("DROP FUNCTION public.note_location_off() CASCADE");
    run(OFF_TIME);
  });
  it("the way back leaves the earlier structure and every row, and removes the receipt", () => {
    const now = kept();
    exec("INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('4501_location_off_time.sql',repeat('0',64),'backfill') ON CONFLICT DO NOTHING");
    run(OFF_TIME_BACK);
    assert.deepEqual([structure(), kept(), count("schema_migration_ledger WHERE filename='4501_location_off_time.sql'")], [earlier, now, 0]);
    refused(OFF_TIME_BACK, /4501 is not installed/);
    run(OFF_TIME);
  });
});
