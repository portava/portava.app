/**
 * A change request of a Buddy booking gets one answer, and the booking changes with it or not at all (migrations 4467 and 4492):
 * through the real routes, supabase-js, PostgREST and PostgreSQL, on a copy of the database this suite is given.
 *
 * The copy starts without 4467, where the server has to refuse. Apply the recorded file and its pricing update in order.
 *
 * Two answers overlap in one of two ways. `inTurn` lets each request read the open change before the first one goes on:
 * that is how both of them used to win. `session` holds a lock, so answers wait inside the database. The exact deadline is
 * met with a clock of the suite's own in the installed function text. Synthetic people; the copy is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.js";
import { _setTestClient } from "../../lib/http.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { localDayString, localHourMinute } from "../../services/airport/AirportTime.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { productionBaseFlags, seedConfirmedCorridor, seedCuratedAirport, seedVerifiedLayoverSpecialist, startPressedLayoverApp, startSession, type PressedApp } from "./pressedLayoverApp.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";
import { gatewayClient, localGateway, type Gateway } from "./roamLocalGateway.js";

type PressedDb = Parameters<typeof startPressedLayoverApp>[0];
const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const PRICING = file("../../migrations/4492_rab_booking_change_amounts.sql");
const PRICING_BACK = file("../../../../../db/rollback/2026-12-29-4492-rab-booking-change-amounts-rollback.sql");
const REPAIR = file("../../migrations/4467_rab_one_change_decision.sql");
const BACK = file("../../../../../db/rollback/2026-12-28-4467-rab-one-change-decision-rollback.sql");

type Row = Record<string, any>;
type Decision = "accept" | "decline";
const STATUSES = ["requested", "scheduled", "confirmed"];
const COPY = `one_change_decision_${process.pid}`;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); try { exec(sql, { timeoutMs: 180_000 }); } finally { useDatabase(urlOf(COPY)); } };
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(what: string, holds: () => boolean | Promise<boolean>) {
  for (let n = 0; n < 1200; n++) { if (await holds()) return; await wait(25); }
  assert.fail(`never happened: ${what}`);
}

// ── The server, and the two ways to let answers overlap ─────────────────────

let gateway: Gateway, client: any, server: Server, origin = "", pool: pg.Pool;
const realFetch = globalThis.fetch;
/** Reads that match are done by the database and then kept back, until the test lets them go. */
let keep: { match: (at: URL) => boolean; held: (() => void)[] } | null = null;
/** Calls that match end without a reply: `after` the database has done them, or before they reach it. */
let lose: { match: (at: URL, method: string) => boolean; after: boolean } | null = null;

async function call(who: string, path: string, body?: unknown): Promise<{ status: number; body: Row }> {
  const res = await realFetch(origin + path, {
    method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Row };
}
const readsRequest = (at: URL) => at.pathname === "/buddy_booking_change_requests" && at.searchParams.has("id");
/** Every one has read what it answers before the first goes on. Then they finish one after the other, or all at once. */
async function inTurn<T>(sends: (() => Promise<T>)[], atOnce = false, match = readsRequest): Promise<T[]> {
  const kept = (keep = { match, held: [] as (() => void)[] }), sent: Promise<T>[] = [];
  try {
    for (const send of sends) {
      const n = kept.held.length;
      sent.push(send());
      await until("the request is read", () => kept.held.length > n);
    }
  } finally { keep = null; if (sent.length < sends.length) kept.held.forEach((go) => go()); }
  const out: T[] = [];
  for (const [i, go] of kept.held.entries()) { go(); if (!atOnce) out.push(await sent[i]!); }
  return atOnce ? Promise.all(sent) : out;
}
/** Something happens after one request has read what it answers, and before it goes on. */
const afterReading = async <T>(send: () => Promise<T>, happens: () => unknown, match = readsRequest): Promise<T> => (await inTurn([async () => {
  const sent = send();
  await until("it is read", () => keep!.held.length === 1);
  await happens();
  return sent;
}], false, match))[0]!;
/** A transaction that holds what `sql` locks, until `commit`. */
async function session(sql: string) {
  const c = await pool.connect(), commit = async () => { if (walls.delete(commit)) { await c.query("COMMIT"); c.release(); } };
  walls.add(commit);
  await c.query("BEGIN"); await c.query(sql);
  const { pid } = (await c.query("SELECT pg_backend_pid() AS pid")).rows[0];
  /** An answer stands still behind this very transaction. */
  const holds = () => until("an answer waits for this lock", async () => Number((await pool.query("SELECT count(*) FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))", [pid])).rows[0].count) > 0);
  return { also: (more: string) => c.query(more), commit, holds };
}
/**
 * An acceptance stands still at the lock of `wall` while its deadline, which `table` has, is still to come. How long it took to
 * get into the database does not count: it waits for the Buddy's profile first, and only then is the deadline set, before it
 * has read one. `left`: whether the deadline was still to come when it stood at the wall.
 */
async function heldBefore(w: World, id: string, table: "rent_buddy_bookings" | "buddy_booking_change_requests", ms: number, wall: (w: World) => string) {
  const row = `${table} WHERE id='${table === "rent_buddy_bookings" ? w.id : id}'`, profile = `SELECT 1 FROM rent_buddy_profiles WHERE id='${w.profile}' FOR UPDATE`;
  const door = await session(profile), sent = answer(w, id, "accept");
  await door.holds();
  exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE ${table} SET expires_at=clock_timestamp()+interval '${ms} milliseconds' WHERE id='${table === "rent_buddy_bookings" ? w.id : id}'; COMMIT;`);
  const was = booking(w), held = wall(w) === profile ? door : await session(wall(w));
  if (held !== door) { await door.commit(); await held.holds(); }
  const left = scalar(`SELECT expires_at>clock_timestamp() FROM ${row}`);
  const past = () => held.also(`SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))+0.05) FROM ${row}`);
  return { sent, was, left, past, commit: held.commit };
}
const walls = new Set<() => Promise<void>>();
/** That many answers stand still in the database, each waiting for a lock. */
const without = async <T>(match: (at: URL, method: string) => boolean, after: boolean, run: () => Promise<T>): Promise<T> => { lose = { match, after }; try { return await run(); } finally { lose = null; } };
const waiting = (n: number) => until(`${n} answer(s) wait for a lock`, async () => Number((await pool.query(
  "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()")).rows[0].count) === n);

// ── People, bookings and requests ────────────────────────────────────────────

/** An adult whose identity and payment account are checked, which a booking needs. */
function person(label: string): string {
  const id = seedUser(label);
  exec(`UPDATE profiles SET date_of_birth='1990-01-01',verification_level='id_verified',phone_verified_at=now() WHERE id='${id}';
    INSERT INTO identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at) VALUES('${id}','stripe','vs_${id}','live','verified',true,'PT',now());
    INSERT INTO payment_parties(kind,profile_id) VALUES('user','${id}') ON CONFLICT DO NOTHING;
    INSERT INTO rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled,provider_updated_at)
      SELECT id,'fake','acct_${id.slice(0, 8)}','US','USD','verified',true,true,now() FROM payment_parties WHERE profile_id='${id}'`);
  return id;
}
interface World { traveler: string; buddy: string; profile: string; package: string; id: string }
/** A booking of a new traveler with a new Buddy, a week from now. `over` is written past the guards. */
function world(status = "scheduled", over = ""): World {
  const w = { traveler: person("changetraveler"), buddy: person("changebuddy"), profile: randomUUID(), package: randomUUID(), id: randomUUID() };
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,display_name,city,country,status,admin_status,hourly_rate_usd,verified) VALUES('${w.profile}','${w.buddy}','Synthetic Buddy','Lisbon','PT','active','active',40,true);
    INSERT INTO rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,admin_review_status) VALUES('${w.package}','${w.profile}','Synthetic walk','city',2,80,'approved');
    INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,total_usd,status,expires_at,rab_meeting_label)
      VALUES('${w.id}','${w.profile}','${w.traveler}','Lisbon','city',current_date+7,'10:00',2,40,'${status}',now()+interval '40 hours','Rossio');${over && `BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET ${over} WHERE id='${w.id}'; COMMIT;`}`);
  return w;
}
const day = (n: number) => scalar(`SELECT (current_date+${n})::text`)!;
/** Each field: what is asked, the column, what the booking then has, and another change of the same column by somebody else. */
const FIELDS: Record<string, { ask: (w: World) => Row; column: string; then: (w: World) => unknown; meanwhile: string }> = {
  date: { ask: () => ({ date: day(9) }), column: "booking_date", then: () => day(9), meanwhile: "current_date+8" },
  start_time: { ask: () => ({ start_time: "11:30" }), column: "start_time", then: () => "11:30:00", meanwhile: "'15:00'" },
  duration_h: { ask: () => ({ duration_h: 2.5 }), column: "duration_h", then: () => 2.5, meanwhile: "3" },
  service: { ask: (w) => ({ service_id: w.package }), column: "package_id", then: (w) => w.package, meanwhile: "'%package%'" },
  price_usd: { ask: () => ({ price_usd: 55.5 }), column: "total_usd", then: () => 55.5, meanwhile: "60" },
};
const raise = (w: World, field = "start_time", value: Row = FIELDS[field]!.ask(w), who = w.traveler) =>
  call(who, `/bookings/${w.id}/change-request`, { changeField: field, proposedValue: value, reason: "Because." });
async function asked(w: World, field = "start_time", value?: Row): Promise<string> {
  const r = await raise(w, field, value ?? FIELDS[field]!.ask(w));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.changeRequest.id;
}
const suggest = (w: World, body: Row, who = w.traveler) => call(who, `/bookings/${w.id}/suggest`, body);
const answer = (w: World, id: string, decision: Decision, who = w.buddy) => call(who, `/bookings/${w.id}/respond-change-request`, { changeRequestId: id, decision });
const addTime = (w: World, hours: number, who = w.traveler) => call(who, `/bookings/${w.id}/add-time`, { hours });
/** An extra of the Buddy for 15 USD, which the traveler adds to the booking. */
function extras(w: World, who = w.traveler, category = "") {
  const id = randomUUID();
  exec(`INSERT INTO rent_buddy_addons(id,buddy_id,title,price_usd,category) VALUES('${id}','${w.profile}','Synthetic extra',15,NULLIF('${category}',''))`);
  return call(who, `/bookings/${w.id}/addons`, { addonIds: [id] });
}
const list = async (w: World, who = w.buddy) => (await call(who, `/bookings/${w.id}/change-requests`)).body.changeRequests as Row[];
const booking = (w: World) => rows<Row>(`SELECT * FROM rent_buddy_bookings WHERE id='${w.id}'`)[0]!;
const request = (id: string) => rows<Row>(`SELECT * FROM buddy_booking_change_requests WHERE id='${id}'`)[0]!;
/** A request as an older server filed it, without the checks of the new one. */
function stored(w: World, field: string, value: Row): string {
  const id = randomUUID(), key = { service: "service_id" }[field] ?? field;
  exec(`INSERT INTO buddy_booking_change_requests(id,booking_id,requested_by,change_field,current_value,proposed_value)
    SELECT '${id}',id,'${w.traveler}','${field}',jsonb_build_object('${key}',${FIELDS[field]!.column}),'${JSON.stringify(value)}' FROM rent_buddy_bookings WHERE id='${w.id}'`);
  return id;
}
/** What the history says about changes that were asked for. */
const history = (w: World) => rows<Row>(`SELECT event,actor_user_id AS by,metadata FROM buddy_booking_events WHERE booking_id='${w.id}' AND event IN ('change_request_raised','changes_suggested') ORDER BY created_at`);
const open = (w: World) => rows<Row>(`SELECT id FROM buddy_booking_change_requests WHERE booking_id='${w.id}' AND status='pending'`).map((r) => r.id as string);
const expire = (id: string) => exec(`UPDATE buddy_booking_change_requests SET created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE id='${id}'`);
const said = (r: { status: number; body: Row }) => [r.status, r.body.decision ?? r.body.error];
const REFUSED = { decided: [409, "change_request_decided"], expired: [409, "change_request_expired"], stale: [409, "change_request_stale"] };

/** What the history and the notices say about answers. The history is written behind the reply, so a missing entry is waited for. */
async function told(w: World, expected: { by: string; to: string; decision: Decision } | null): Promise<void> {
  const read = () => ({
    events: rows<Row>(`SELECT event,actor_user_id AS by FROM buddy_booking_events WHERE booking_id='${w.id}' AND event IN ('change_request_approved','change_request_declined')`),
    notices: rows<Row>(`SELECT event_type,user_id AS to FROM notifications WHERE action_url LIKE '%/${w.id}' AND event_type IN ('rent_buddy.change_request_accepted','rent_buddy.change_request_declined')`),
  });
  if (expected) await until("the answer is in the history", () => read().events.length > 0);
  await wait(120);
  const accepted = expected?.decision === "accept";
  assert.deepEqual(read(), expected ? {
    events: [{ event: accepted ? "change_request_approved" : "change_request_declined", by: expected.by }],
    notices: [{ event_type: `rent_buddy.change_request_${accepted ? "accepted" : "declined"}`, to: expected.to }],
  } : { events: [], notices: [] });
}
/** How many notices of a kind a person has about the booking. */
const notices = (w: World, to: string, kind: "raised" | "accepted" | "declined") =>
  Number(scalar(`SELECT count(*) FROM notifications WHERE action_url LIKE '%/${w.id}' AND user_id='${to}' AND event_type='rent_buddy.change_request_${kind}'`));
const byBuddy = (w: World, decision: Decision) => ({ by: w.buddy, to: w.traveler, decision });

/** The function with this suite's clock: the first look sees `first`, the look after the writes sees `last`. */
async function withClock<T>(first: string, last: string, run: () => Promise<T>): Promise<T> {
  const real = rows<Row>("SELECT pg_get_functiondef('public.rab_decide_booking_change'::regproc) AS text")[0]!.text as string;
  const parts = real.split("clock_timestamp()");
  assert.equal(parts.length, 3, "it looks at the clock after its locks and after its writes");
  exec(`${parts[0]}timestamptz '${first}'${parts[1]}timestamptz '${last}'${parts[2]};`);
  try { return await run(); } finally { exec(`${real};`); }
}

describe("a change to a Buddy booking has one answer (4467)", { skip }, () => {
  before(async () => {
    onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${COPY}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    if (scalar("SELECT to_regprocedure('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)') IS NOT NULL") === "t") {
      exec(PRICING_BACK);
      exec(BACK);
    }
    // The guarded writer of notices asks for the receipts of its migrations.
    for (const [name, sum] of migrationContracts.filter(([n]) => /^43(62|87)_/.test(n))) {
      exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${name}','${sum}','manual') ON CONFLICT DO NOTHING`);
    }
    pool = new pg.Pool({ connectionString: urlOf(COPY), max: 6 });
    pool.on("error", () => {});
    gateway = await localGateway(urlOf(COPY));
    client = gatewayClient(gateway.origin, gateway.service, (token) => token);
    globalThis.fetch = (async (url: any, init: any) => {
      const at = new URL(String(url?.url ?? url));
      if (at.hostname !== "127.0.0.1") throw new Error("no other computer");
      const lost = lose?.match(at, init?.method ?? "GET") ? lose : null;
      if (lost && !lost.after) throw new TypeError("fetch failed");
      const res = await realFetch(url, init);
      if (lost) { await res.text(); throw new TypeError("fetch failed"); }
      if (keep?.match(at) && (init?.method ?? "GET") === "GET") { const { held } = keep; await new Promise<void>((go) => held.push(go)); }
      return res;
    }) as typeof fetch;
    // The layover cases need an airport, a session and a certified Buddy. Everything else needs only the switch.
    layoverDb = { client, exec: async (sql: string) => { exec(sql); }, query: async (sql: string) => (await pool.query(sql)).rows,
      seedUser: async (label: string) => { const id = seedUser(label.replace(/\W/g, "").slice(0, 20)); return { id, token: id, handle: label }; },
      setFlags: async (flags: Record<string, boolean>) => { exec(Object.entries(flags).map(([f, on]) => `INSERT INTO feature_flags(flag,enabled) VALUES('${f}',${on}) ON CONFLICT(flag) DO UPDATE SET enabled=${on};`).join("\n")); },
    } as unknown as PressedDb;
    await productionBaseFlags(layoverDb);
    await layoverDb.setFlags({ rent_buddy_enabled: true, RENT_BUDDY_ADMIN_ONLY_MODE: false, RENT_BUDDY_MVP_MODE: false, layover_buddy_specialist_enabled: true,
      layover_decision_persistence_enabled: true, layover_canonical_snapshot_enabled: true });
    layoverApp = await startPressedLayoverApp(layoverDb);
    exec("DELETE FROM rent_buddy_city_rollouts WHERE city='Lisbon'; INSERT INTO rent_buddy_city_rollouts(city,country,status) VALUES('Lisbon','PT','public_mvp')");
    _setTestServiceClient(client);
    _setTestClient(client, true);
    const app = express();
    app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
    app.use("/api", (await import("../../routes/rentABuddy.js")).default, (await import("../../routes/rentABuddyMarketplace.js")).default, (await import("../../routes/rentABuddySpec.js")).default);
    server = await new Promise<Server>((ok) => { const s = app.listen(0, "127.0.0.1", () => ok(s)); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rent-a-buddy`;
  });
  // A case that failed half way holds nothing back from the next one.
  afterEach(async () => { keep?.held.forEach((go) => go()); keep = lose = null; for (const commit of [...walls]) await commit(); });
  after(async () => {
    keep?.held.forEach((go) => go());
    server?.closeAllConnections();
    if (server) await new Promise((ok) => server.close(ok));
    await layoverApp?.close();
    _setTestServiceClient(null);
    globalThis.fetch = realFetch;
    await gateway?.stop();
    await pool?.end();
    try { onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`); } finally { useDatabase(null); }
  });
  const installed = (yes: boolean) => until(yes ? "the gateway sees 4467" : "the gateway sees that 4467 is gone", async () =>
    ((await client.rpc("rab_decide_booking_change", { p_actor: null, p_booking: null, p_request: null, p_decision: null })).error === null) === yes);

  it("before the migration is installed the server refuses, and nothing is changed or filed", async () => {
    const w = world(), id = randomUUID(), was = booking(w);
    exec(`INSERT INTO buddy_booking_change_requests(id,booking_id,requested_by,change_field,current_value,proposed_value) VALUES('${id}','${w.id}','${w.traveler}','start_time','{"start_time":"10:00:00"}','{"start_time":"11:30"}')`);
    for (const r of [await answer(w, id, "accept"), await answer(w, id, "decline"), await raise(w, "date")]) assert.deepEqual([...said(r), r.body.retryable], [503, "precondition_unavailable", true]);
    assert.deepEqual([booking(w), request(id).status, open(w)], [was, "pending", [id]]);
    await told(w, null);
    // A suggestion works with 4372 alone, and the server writes its line of the history.
    assert.equal((await suggest(w, { proposedDate: day(9), message: "Sooner." }, w.buddy)).status, 201);
    await until("the suggestion is in the history", () => history(w).length > 0);
    assert.deepEqual(history(w), [{ event: "changes_suggested", by: w.buddy, metadata: { proposed_date: day(9), proposed_time: null, proposed_duration_h: null, message: "Sooner." } }]);
    // Also when the reply was lost: the text of 4372 has not written the line.
    const lost = world(), r = await without((at) => at.pathname === "/rpc/rab_suggest_booking_changes", true, () => suggest(lost, { proposedTime: "13:00" }));
    await wait(120);
    assert.deepEqual([r.status, history(lost).map((h) => [h.event, h.by]), notices(lost, lost.buddy, "raised")], [201, [["changes_suggested", lost.traveler]], 1]);
  });

  it("the file closes what is overdue or doubled, keeps the newest, and may be applied again", async () => {
    const w = world(), ids = [1, 2, 3, 4].map(() => randomUUID());
    exec([["date", "26 hours", "-2 hours"], ["start_time", "3 hours", "21 hours"], ["start_time", "2 hours", "22 hours"], ["duration_h", "2 hours", "22 hours"]].map(([field, age, left], i) =>
      `INSERT INTO buddy_booking_change_requests(id,booking_id,requested_by,change_field,proposed_value,created_at,expires_at) VALUES('${ids[i]}','${w.id}','${w.traveler}','${field}','{}',now()-interval '${age}',now()+interval '${left}');`).join("\n"));
    const earlier = () => scalar("SELECT string_agg(md5(pg_get_functiondef(oid)),',') FROM pg_proc WHERE proname='rb_approve_booking_change'"), was = earlier();
    exec(REPAIR);
    assert.deepEqual(ids.map((id) => request(id).status), ["expired", "expired", "pending", "pending"]);
    exec(REPAIR);
    assert.deepEqual(ids.map((id) => request(id).status), ["expired", "expired", "pending", "pending"]);
    const guardsPrice = () => scalar("SELECT strpos(prosrc,'price_settled') > 0 FROM pg_proc WHERE oid='public.rab_change_refusal'::regproc");
    assert.equal(guardsPrice(), "f");
    exec(PRICING);
    exec(PRICING);
    assert.equal(guardsPrice(), "t");
    assert.deepEqual(ids.map((id) => request(id).status), ["expired", "expired", "pending", "pending"]);
    assert.equal(earlier(), was, "an earlier function for approving a change is left as it is");
    assert.match(psql(`INSERT INTO buddy_booking_change_requests(booking_id,change_field) VALUES('${w.id}','start_time')`).stderr, /buddy_booking_change_requests_one_open/);
    for (const role of ["anon", "authenticated"]) for (const fn of ["rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)", "rab_raise_booking_change(uuid,uuid,text,jsonb,text)"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE')`), "f", `${role} ${fn}`);
    }
    await installed(true);
  });

  describe("an ordinary request", () => {
    for (const status of STATUSES) it(`${status}: every field is changed by an acceptance, and nothing else on the booking`, async () => {
      for (const [field, f] of Object.entries(FIELDS)) {
        const w = world(status), was = booking(w), id = await asked(w, field), now = f.then(w);
        assert.deepEqual([booking(w), open(w)], [was, [id]], field);
        const r = await answer(w, id, "accept");
        assert.deepEqual([r.status, r.body], [200, { ok: true, decision: "accept", changeRequestId: id }], field);
        const is = booking(w), done = request(id);
        assert.deepEqual(is, { ...was, [f.column]: now, ...(field === "price_usd" ? { deposit_usd: now, cash_balance_usd: 0 } : {}), updated_at: is.updated_at }, field); // the parts of a price are the price: here all of it is paid in the app
        assert.deepEqual([done.status, done.responded_by, done.current_value, done.responded_at <= done.expires_at], ["approved", w.buddy, { [Object.keys(f.ask(w))[0]!]: was[f.column] }, true], field);
      }
      const w = world(status), was = booking(w);
      assert.equal((await suggest(w, { proposedLocation: "Cais do Sodré" }, w.buddy)).status, 201);
      assert.equal((await answer(w, open(w)[0]!, "accept", w.traveler)).status, 200);
      assert.deepEqual(booking(w), { ...was, rab_meeting_label: "Cais do Sodré", updated_at: booking(w).updated_at });
      await told(w, { by: w.traveler, to: w.buddy, decision: "accept" });
    });

    it("declined, the booking is as it was, and the note is kept", async () => {
      for (const status of STATUSES) {
        const w = world(status), was = booking(w), id = await asked(w);
        const r = await call(w.buddy, `/bookings/${w.id}/respond-change-request`, { changeRequestId: id, decision: "decline", responseNote: "Too early." });
        assert.deepEqual([...said(r), booking(w), request(id).status, request(id).response_note], [200, "decline", was, "declined", "Too early."]);
        await told(w, byBuddy(w, "decline"));
      }
    });

    it("the raised request is answered as it is stored, with the present value of the booking", async () => {
      const w = world(), r = await raise(w, "price_usd");
      assert.equal(r.status, 201);
      assert.deepEqual(r.body.changeRequest, request(r.body.changeRequest.id));
      assert.deepEqual([r.body.changeRequest.current_value, r.body.changeRequest.status, r.body.changeRequest.reason], [{ price_usd: 40 }, "pending", "Because."]);
    });
  });

  describe("several answers to one request", () => {
    for (const status of STATUSES) for (const [first, second] of [["accept", "decline"], ["decline", "accept"], ["accept", "accept"], ["decline", "decline"]] as Decision[][]) {
      it(`${status}: ${first} before ${second}, both after the same read: the first stands, the second is refused`, async () => {
        const w = world(status), was = booking(w), id = await asked(w);
        const [won, lost] = await inTurn([() => answer(w, id, first!), () => answer(w, id, second!)]);
        assert.deepEqual([said(won!), said(lost!), lost!.body.requestStatus], [[200, first], REFUSED.decided, first === "accept" ? "approved" : "declined"]);
        assert.deepEqual([request(id).status, booking(w).start_time], first === "accept" ? ["approved", "11:30:00"] : ["declined", was.start_time]);
        await told(w, byBuddy(w, first!));
      });
    }

    it("all at once: one wins, and the booking is what that one says", async () => {
      for (let round = 0; round < 4; round++) {
        const w = world(), id = await asked(w), decisions: Decision[] = ["accept", "decline", "accept", "decline"];
        const out = await inTurn(decisions.map((d) => () => answer(w, id, d)), true), winners = out.filter((r) => r.status === 200);
        assert.equal(winners.length, 1, JSON.stringify(out.map(said)));
        for (const r of out) if (r.status !== 200) assert.deepEqual(said(r), REFUSED.decided);
        const won = winners[0]!.body.decision as Decision;
        assert.deepEqual([request(id).status, booking(w).start_time], won === "accept" ? ["approved", "11:30:00"] : ["declined", "10:00:00"]);
        await told(w, byBuddy(w, won));
      }
    });

    it("both inside the database at the same time: they wait for each other, and one wins", async () => {
      const w = world(), id = await asked(w), wall = await session(`SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`);
      const first = answer(w, id, "accept"); await waiting(1);
      const second = answer(w, id, "decline"); await waiting(2);
      await wall.commit();
      const out = [said(await first), said(await second)];
      assert.deepEqual(out.map(([s]) => s).sort(), [200, 409], JSON.stringify(out));
      await told(w, byBuddy(w, out[0]![0] === 200 ? "accept" : "decline"));
    });

    it("of different people only the other party can answer", async () => {
      const w = world(), id = await asked(w), stranger = seedUser("changestranger");
      const [own, other] = await Promise.all([answer(w, id, "accept", w.traveler), answer(w, id, "accept", stranger)]);
      assert.deepEqual([own!.status, other!.status, request(id).status, booking(w).start_time], [403, 403, "pending", "10:00:00"]);
      const all = await Promise.all([w.traveler, stranger, w.buddy].map((who) => answer(w, id, "accept", who)));
      assert.deepEqual(all.map((r) => r.status), [403, 403, 200]);
      await told(w, byBuddy(w, "accept"));
      // The database looks as well, also when the route did not.
      const next = await asked(w, "duration_h"), ask = (who: string) => client.rpc("rab_decide_booking_change", { p_actor: who, p_booking: w.id, p_request: next, p_decision: "accept" });
      assert.deepEqual([(await ask(w.traveler)).data.outcome, (await ask(stranger)).data.outcome, open(w)], ["own_request", "forbidden", [next]]);
    });

    it("sent again, an answer changes nothing and says how the request was answered", async () => {
      for (const decision of ["accept", "decline"] as const) {
        const w = world(), id = await asked(w);
        assert.equal((await answer(w, id, decision)).status, 200);
        const was = [booking(w), request(id)];
        for (const again of [decision, decision === "accept" ? "decline" : "accept"] as const) assert.deepEqual(said(await answer(w, id, again)), REFUSED.decided);
        assert.deepEqual([booking(w), request(id)], was);
        await told(w, byBuddy(w, decision));
      }
      const w = world();
      for (const nobody of [randomUUID(), "not-an-id"]) assert.deepEqual(said(await answer(w, nobody, "accept")), [404, "not_found"]);
      assert.deepEqual(said(await answer(world(), await asked(w), "accept")), [404, "not_found"], "a request of another booking");
    });

    it("two requests for different fields are both accepted at the same moment, and neither undoes the other", async () => {
      const w = world(), time = await asked(w), hours = await asked(w, "duration_h");
      const out = await inTurn([() => answer(w, time, "accept"), () => answer(w, hours, "accept")], true);
      assert.deepEqual([out.map((r) => r.status), booking(w).start_time, booking(w).duration_h], [[200, 200], "11:30:00", 2.5]);
    });
  });

  describe("the booking changed in the meantime", () => {
    for (const status of STATUSES) it(`${status}: cancelled between the read and the acceptance, or while it waits, nothing is changed`, async () => {
      for (const when of ["after the read", "during the acceptance"]) {
        const w = world(status), id = await asked(w), cancel = `UPDATE rent_buddy_bookings SET status='cancelled_by_traveler' WHERE id='${w.id}'`;
        let r: { status: number; body: Row };
        if (when === "after the read") {
          r = await afterReading(() => answer(w, id, "accept"), () => exec(cancel));
        } else {
          const wall = await session(cancel), sent = answer(w, id, "accept");
          await waiting(1); await wall.commit();
          r = await sent;
        }
        assert.deepEqual([...said(r), booking(w).start_time, request(id).status], [409, "invalid_transition", "10:00:00", "pending"], when);
        await told(w, null);
        assert.equal((await answer(w, id, "decline")).status, 200, "it can still be declined");
      }
    });

    it("another value than the one the request was raised on: refused for every field, and it can only be declined", async () => {
      for (const [field, f] of Object.entries(FIELDS)) {
        const w = world(), id = await asked(w, field, field === "service" ? { service_id: w.package } : undefined);
        exec(`UPDATE rent_buddy_bookings SET ${f.column}=${f.meanwhile.replace("%package%", w.package)} WHERE id='${w.id}'`);
        const was = booking(w);
        assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), request(id).status], [...REFUSED.stale, was, "pending"], field);
        await told(w, null);
        assert.deepEqual([...said(await answer(w, id, "decline")), booking(w)], [200, "decline", was], field);
      }
    });

    it("a day that the Buddy blocked after it was looked at", async () => {
      const w = world(), id = await asked(w, "date"), was = booking(w);
      const r = await afterReading(() => answer(w, id, "accept"), () =>
        exec(`INSERT INTO buddy_availability_exceptions(buddy_id,exception_date,end_date,exception_type) VALUES('${w.profile}',current_date+8,current_date+10,'vacation')`),
      (at) => at.pathname === "/buddy_availability_exceptions");
      assert.deepEqual([...said(r), booking(w), request(id).status], [409, "buddy_unavailable", was, "pending"]);
      assert.match(r.body.message, /on vacation/);
      assert.deepEqual(said(await answer(w, id, "accept")), [409, "buddy_unavailable"]);
    });

    for (const [where, lock] of [["the Buddy's schedule", (w: World) => `SELECT pg_advisory_xact_lock(hashtextextended('${w.profile}',4023))`],
      ["its own write", () => "LOCK TABLE rent_buddy_bookings IN SHARE MODE"], ["the write of the answer", () => "LOCK TABLE buddy_booking_change_requests IN SHARE MODE"]] as const) {
      it(`a day that the Buddy blocks while the acceptance waits for ${where}`, async () => {
        const w = world(), id = await asked(w, "date"), was = booking(w), wall = await session(lock(w)), sent = answer(w, id, "accept");
        await waiting(1);
        exec(`INSERT INTO buddy_availability_exceptions(buddy_id,exception_date,end_date,exception_type) VALUES('${w.profile}',current_date+8,current_date+10,'vacation')`);
        await wall.commit();
        const r = await sent;
        assert.deepEqual([...said(r), booking(w), request(id).status], [409, "buddy_unavailable", was, "pending"]);
        assert.match(r.body.message, /on vacation/);
        await told(w, null);
        assert.deepEqual([...said(await answer(w, id, "decline")), booking(w)], [200, "decline", was]);
      });
    }

    it("a waiting booking past its own deadline is not changed any more", async () => {
      const w = world("requested"), id = await asked(w);
      exec(`UPDATE rent_buddy_bookings SET expires_at=now()-interval '1 minute' WHERE id='${w.id}'`);
      assert.deepEqual([...said(await answer(w, id, "accept")), booking(w).start_time, request(id).status], [422, "request_expired", "10:00:00", "pending"]);
      assert.deepEqual(said(await raise(w, "date")), [422, "request_expired"]);
      assert.equal((await answer(w, id, "decline")).status, 200);
    });

    it("a waiting booking whose day is over, or whose offer was taken back, is not changed any more, whatever its deadline says", async () => {
      const past = "booking_date=current_date-3";
      for (const over of [past, `${past}, expires_at=NULL`, "rab_quote_retired=true"]) for (const status of ["pending", "requested"]) {
        const w = world(status, over), was = booking(w), id = randomUUID();
        assert.deepEqual([...said(await raise(w, "date")), open(w)], [422, "request_expired", []], over);
        exec(`INSERT INTO buddy_booking_change_requests(id,booking_id,requested_by,change_field,current_value,proposed_value) VALUES('${id}','${w.id}','${w.traveler}','date','{"date":"${was.booking_date}"}','{"date":"${day(9)}"}')`);
        assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), request(id).status], [422, "request_expired", was, "pending"], over);
        await told(w, null);
        assert.equal((await answer(w, id, "decline")).status, 200);
      }
      // Once it is agreed on there is no such window.
      const w = world("scheduled", past), id = await asked(w, "date");
      assert.deepEqual([(await answer(w, id, "accept")).status, booking(w).booking_date], [200, day(9)]);
    });

    for (const [where, lock] of [["the booking", (w: World) => `SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`], ["its own write", () => "LOCK TABLE rent_buddy_bookings IN SHARE MODE"],
      ["the write of the answer", () => "LOCK TABLE buddy_booking_change_requests IN SHARE MODE"]] as const) {
      it(`a waiting booking whose deadline passes while the acceptance waits for ${where} is not changed`, async () => {
        const w = world("requested"), id = await asked(w), { sent, was, left, past, commit } = await heldBefore(w, id, "rent_buddy_bookings", 2500, lock);
        await past(); await commit();
        assert.deepEqual([left, ...said(await sent), booking(w), request(id).status], ["t", 422, "request_expired", was, "pending"]);
        await told(w, null);
      });
    }

    it("the two people of the booking are not the ones of the request any more", async () => {
      const w = world(), id = await asked(w), other = world("requested"), was = booking(w);
      exec(`UPDATE buddy_booking_change_requests SET requested_by='${other.traveler}' WHERE id='${id}'`);
      assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), request(id).status], [...REFUSED.stale, was, "pending"], "nobody on the booking asks for it now");
      await told(w, null);
      // The booking goes to another Buddy while the answer of the first one waits for it.
      const x = world(), late = await asked(x), wall = await session(`SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET buddy_id='${other.profile}' WHERE id='${x.id}'`);
      const sent = answer(x, late, "accept");
      await waiting(1); await wall.commit();
      assert.deepEqual([...said(await sent), booking(x).start_time, booking(x).buddy_id, request(late).status], [...REFUSED.stale, "10:00:00", other.profile, "pending"]);
      await told(x, null);
    });

    it("an exact appointment stays as it is, and so does the request", async () => {
      const w = world("scheduled", "rab_quote_version=1, rab_zone='UTC', rab_starts_at=((current_date+7)+time '10:00') AT TIME ZONE 'UTC'"), was = booking(w), id = await asked(w);
      assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), request(id).status], [409, "appointment_review_required", was, "pending"]);
      await told(w, null);
    });

    it("a value that no booking can have is refused, not half applied", async () => {
      for (const [field, value] of [["start_time", {}], ["start_time", { start_time: "now" }], ["duration_h", { duration_h: "long" }], ["duration_h", { duration_h: 0 }], ["price_usd", { price_usd: "NaN" }], ["service", { service_id: "walk" }], ["service", { service_id: randomUUID() }]] as [string, Row][]) {
        const w = world(), was = booking(w);
        assert.deepEqual([...said(await raise(w, field, value)), open(w)], [409, "change_not_possible", []], JSON.stringify(value));
        const id = stored(w, field, value);
        assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), request(id).status], [409, "change_request_unusable", was, "pending"], JSON.stringify(value));
      }
    });
  });

  describe("new terms that the booking cannot have are refused when they are raised, suggested and accepted, and nothing is changed", () => {
    /** The same refusal at each of the three doors. `how`: what a suggestion of it says, where there is one. */
    async function refusedEverywhere(w: World, field: string, value: Row, how: Row | null, words: RegExp) {
      const was = booking(w), sends = [raise(w, field, value), ...(how ? [suggest(w, how, w.buddy)] : [])];
      for (const r of await Promise.all(sends)) { assert.deepEqual(said(r), [409, "change_not_possible"], JSON.stringify([value, r.body])); assert.match(r.body.message, words); }
      assert.deepEqual([open(w), history(w)], [[], []]);
      const id = stored(w, field, value), r = await answer(w, id, "accept");
      assert.deepEqual([...said(r), booking(w), request(id).status], [409, "change_request_unusable", was, "pending"], JSON.stringify(value));
      assert.match(r.body.message, words);
      await told(w, null);
      assert.equal((await answer(w, id, "decline")).status, 200);
    }

    it("the package that was bought with the booking is not exchanged, and one of another Buddy is not taken", async () => {
      for (const status of STATUSES) {
        const w = world(status), other = world(), bought = randomUUID(), second = randomUUID();
        exec(`INSERT INTO rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,admin_review_status) VALUES('${second}','${w.profile}','Synthetic second walk','city',2,90,'approved');
          INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,package_id,city,category,booking_date,start_time,duration_h,total_usd,status) VALUES('${bought}','${w.profile}','${w.traveler}','${w.package}','Lisbon','city',current_date+12,'10:00',2,80,'${status}')`);
        await refusedEverywhere({ ...w, id: bought }, "service", { service_id: second }, null, /bought with this booking/);
        await refusedEverywhere(w, "service", { service_id: other.package }, null, /does not offer/);
        const id = await asked(w, "service", { service_id: second });
        assert.deepEqual([said(await answer(w, id, "accept")), booking(w).package_id], [[200, "accept"], second], "a booking without a package can get one of its own Buddy");
      }
    });

    it("a package that nobody can book now is not taken either: switched off, or not approved", async () => {
      for (const now of ["is_active=false", "admin_review_status='pending'", "admin_review_status='disabled'"]) {
        const w = world(), id = await asked(w, "service", { service_id: w.package });
        exec(`UPDATE rent_buddy_packages SET ${now} WHERE id='${w.package}'`);
        assert.deepEqual([...said(await answer(w, id, "accept")), booking(w).package_id], [409, "change_request_unusable", null], now);
        assert.deepEqual(said(await call(w.buddy, `/bookings/${w.id}/change-request`, { changeField: "service", proposedValue: { service_id: w.package } })), [409, "change_not_possible"], now);
      }
    });

    it("a day that is over everywhere", async () => {
      for (const status of STATUSES) for (const n of [-2, -30]) await refusedEverywhere(world(status), "date", { date: day(n) }, { proposedDate: day(n), proposedTime: "13:00" }, /day is over/);
      const w = world(), id = await asked(w, "date", { date: day(0) });
      assert.deepEqual([(await answer(w, id, "accept")).status, booking(w).booking_date], [200, day(0)], "today can be asked for");
      // The last moment is the end of the day at UTC-12, as for a waiting booking (4372).
      const refusal = (at: string) => scalar(`SELECT coalesce(rab_change_refusal(b,'date','{"date":"2027-03-10"}','${at}'),'none') FROM rent_buddy_bookings b WHERE id='${w.id}'`);
      assert.deepEqual(["2027-03-11 11:59:59.999999Z", "2027-03-11 12:00Z"].map(refusal), ["none", "day_over"]);
    });

    it("a day that ends while the acceptance waits", async () => {
      const w = world(), id = await asked(w, "date", { date: day(0) }), was = booking(w), ends = `(current_date+1)::timestamp AT TIME ZONE 'UTC'+interval '12 hours'`;
      exec(`UPDATE buddy_booking_change_requests SET expires_at=now()+interval '9 days' WHERE id='${id}'`);
      const r = await withClock(scalar(`SELECT (${ends}-interval '1 microsecond')::text`)!, scalar(`SELECT (${ends})::text`)!, () => answer(w, id, "accept"));
      assert.deepEqual([...said(r), booking(w), request(id).status], [409, "change_request_unusable", was, "pending"]);
      await told(w, null);
    });

    it("24:00, however it is written", async () => {
      for (const start_time of ["24:00", "24:00:00", "24:00+02", "24:00-11:00", "23:59:60", "23:59:59.9999999", "25:00"]) await refusedEverywhere(world(), "start_time", { start_time }, { proposedTime: start_time }, /cannot be put on the booking/);
      const w = world(), id = await asked(w, "start_time", { start_time: "23:59" });
      assert.deepEqual([(await answer(w, id, "accept")).status, booking(w).start_time], [200, "23:59:00"]);
    });
  });

  it("a booking that cannot be read is not called missing", async () => {
    const w = world(), id = await asked(w), sends = [() => suggest(w, { proposedTime: "13:00" }), () => raise(w, "date"), () => answer(w, id, "accept")];
    for (const send of sends) {
      const r = await without((at, method) => method === "GET" && at.pathname === "/rent_buddy_bookings", false, send);
      assert.deepEqual([...said(r), r.body.retryable], [503, "precondition_unavailable", true]);
    }
    assert.deepEqual([open(w), booking(w).start_time], [[id], "10:00:00"]);
    // Nor is the Buddy a stranger, or left untold, when their profile cannot be read.
    for (const send of [() => call(w.buddy, `/bookings/${w.id}/suggest`, { proposedTime: "13:00" }), () => call(w.traveler, `/bookings/${w.id}/change-request`, { changeField: "price_usd", proposedValue: { price_usd: 50 } }), () => answer(w, id, "accept")]) {
      const r = await without((at, method) => method === "GET" && at.pathname === "/rent_buddy_profiles", false, send);
      assert.deepEqual([...said(r), r.body.retryable], [503, "precondition_unavailable", true]);
    }
    assert.deepEqual([open(w), booking(w).start_time], [[id], "10:00:00"]);
    for (const nowhere of [randomUUID(), "not-an-id"]) for (const send of [() => suggest({ ...w, id: nowhere }, { proposedTime: "13:00" }), () => call(w.traveler, `/bookings/${nowhere}/change-request`, { changeField: "price_usd", proposedValue: { price_usd: 50 } }),
      () => call(w.buddy, `/bookings/${nowhere}/respond-change-request`, { changeRequestId: id, decision: "accept" })]) assert.deepEqual(said(await send()), [404, "not_found"], nowhere);
  });

  it("a time at which the Buddy has another booking is refused in words, and nothing is changed", async () => {
    const w = world(), other = randomUUID();
    exec(`INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,total_usd,status)
      VALUES('${other}','${w.profile}','${seedUser("changeother")}','Lisbon','city',current_date+7,'14:00',2,40,'scheduled')`);
    const was = booking(w), id = await asked(w, "start_time", { start_time: "13:00" });
    assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), request(id).status], [409, "schedule_conflict", was, "pending"]);
    assert.deepEqual(said(await answer(w, id, "decline")), [200, "decline"], "it can still be declined");
  });

  it("a failure between the booking and the answer leaves both as they were, and nobody is told", async () => {
    exec(`CREATE FUNCTION fixture_answer_fails() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF (SELECT start_time FROM public.rent_buddy_bookings WHERE id=NEW.booking_id) IS DISTINCT FROM '11:30'::time THEN RAISE EXCEPTION 'the booking was not written first'; END IF;
        RAISE EXCEPTION 'fixture: the answer cannot be stored'; END $$;
      CREATE TRIGGER fixture_answer_fails BEFORE UPDATE ON buddy_booking_change_requests FOR EACH ROW WHEN (NEW.status='approved') EXECUTE FUNCTION fixture_answer_fails()`);
    const failed: [World, string][] = [];
    try {
      for (const status of STATUSES) {
        const w = world(status), was = booking(w), id = await asked(w), before = request(id), r = await answer(w, id, "accept");
        assert.deepEqual([...said(r), booking(w), request(id)], [500, "db_error", was, before], status);
        await told(w, null);
        failed.push([w, id]);
      }
    } finally { exec("DROP TRIGGER fixture_answer_fails ON buddy_booking_change_requests; DROP FUNCTION fixture_answer_fails()"); }
    for (const [w, id] of failed) {
      assert.deepEqual([(await answer(w, id, "accept")).status, booking(w).start_time], [200, "11:30:00"], "the same request can be answered once it works again");
      await told(w, byBuddy(w, "accept"));
    }
  });

  describe("no reply came back from the database", () => {
    const deciding = (at: URL) => at.pathname === "/rpc/rab_decide_booking_change", unread = (at: URL, method: string) => method === "GET" && readsRequest(at);

    it("an answer that was written counts, and is told once", async () => {
      for (const status of STATUSES) for (const decision of ["accept", "decline"] as const) {
        const w = world(status), id = await asked(w), r = await without(deciding, true, () => answer(w, id, decision));
        assert.deepEqual([r.status, r.body], [200, { ok: true, decision, changeRequestId: id }]);
        assert.deepEqual([request(id).status, booking(w).start_time], decision === "accept" ? ["approved", "11:30:00"] : ["declined", "10:00:00"]);
        await told(w, byBuddy(w, decision));
        assert.deepEqual(said(await answer(w, id, decision)), REFUSED.decided);
        // The first answer stands. The reply to the second one is lost, and it is still not a second answer.
        await without(deciding, true, () => answer(w, id, decision));
        const other = decision === "accept" ? "decline" : "accept";
        assert.deepEqual(said(await without(deciding, true, () => answer(w, id, other))), REFUSED.decided);
        await told(w, byBuddy(w, decision));
      }
    });

    it("an answer that never arrived is not called a refusal, nothing is changed or told, and it can be sent again", async () => {
      const w = world(), id = await asked(w), was = booking(w);
      for (const decision of ["accept", "decline"] as const) assert.deepEqual(said(await without(deciding, false, () => answer(w, id, decision))), [504, "no_answer"]);
      assert.deepEqual([booking(w), request(id).status], [was, "pending"]);
      await told(w, null);
      assert.deepEqual(said(await answer(w, id, "accept")), [200, "accept"]);
      await told(w, byBuddy(w, "accept"));
    });

    it("written past the deadline, it says so", async () => {
      const w = world(), id = await asked(w), was = booking(w);
      expire(id);
      assert.deepEqual([...said(await without(deciding, true, () => answer(w, id, "accept"))), booking(w)], [...REFUSED.expired, was]);
      await told(w, null);
    });

    it("when the request cannot be read afterwards either, nobody is told that it failed, and the history has it", async () => {
      const w = world(), id = await asked(w);
      let decided = false;
      const r = await without((at, method) => { decided ||= deciding(at); return deciding(at) || (decided && unread(at, method)); }, true, () => answer(w, id, "accept"));
      assert.deepEqual([...said(r), booking(w).start_time, request(id).status], [504, "no_answer", "11:30:00", "approved"]);
      assert.deepEqual(rows(`SELECT event,actor_user_id AS by FROM buddy_booking_events WHERE booking_id='${w.id}' AND event LIKE 'change_request_a%'`), [{ event: "change_request_approved", by: w.buddy }]);
    });
  });

  it("the history has the answer from the same transaction: when it cannot be stored, nothing is changed", async () => {
    exec(`CREATE FUNCTION fixture_history_fails() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture: no history'; END $$;
      CREATE TRIGGER fixture_history_fails BEFORE INSERT ON buddy_booking_events FOR EACH ROW WHEN (NEW.event IN ('change_request_approved','change_request_declined')) EXECUTE FUNCTION fixture_history_fails()`);
    const w = world(), id = await asked(w), was = [booking(w), request(id)];
    try { for (const decision of ["accept", "decline"] as const) assert.deepEqual([...said(await answer(w, id, decision)), [booking(w), request(id)]], [500, "db_error", was]); }
    finally { exec("DROP TRIGGER fixture_history_fails ON buddy_booking_events; DROP FUNCTION fixture_history_fails()"); }
    await told(w, null);
    assert.equal((await call(w.buddy, `/bookings/${w.id}/respond-change-request`, { changeRequestId: id, decision: "accept", responseNote: "Fine." })).status, 200);
    assert.deepEqual(rows(`SELECT actor_user_id,event,from_status,to_status,metadata FROM buddy_booking_events WHERE booking_id='${w.id}' AND event='change_request_approved'`),
      [{ actor_user_id: w.buddy, event: "change_request_approved", from_status: "scheduled", to_status: "scheduled", metadata: { change_request_id: id, change_field: "start_time", decision: "accept", response_note: "Fine." } }]);
  });

  describe("every answer is told, however soon it follows another one", () => {
    it("two changes of one booking, accepted one after the other", async () => {
      const w = world(), time = await asked(w), hours = await asked(w, "duration_h");
      for (const id of [time, hours]) assert.equal((await answer(w, id, "accept")).status, 200);
      assert.deepEqual([notices(w, w.traveler, "accepted"), notices(w, w.buddy, "raised")], [2, 2]);
    });

    it("declined, asked again and declined again", async () => {
      const w = world();
      for (const n of [1, 2]) {
        assert.equal((await answer(w, await asked(w), "decline")).status, 200);
        assert.deepEqual([notices(w, w.traveler, "declined"), notices(w, w.buddy, "raised")], [n, n]);
      }
    });

    it("a suggestion of a day and a time is one notice, and so is one that replaces it; after an answer the next one is told", async () => {
      const w = world();
      assert.equal((await suggest(w, { proposedDate: day(9), proposedTime: "13:00" })).status, 201);
      assert.equal((await suggest(w, { proposedDate: day(10), proposedTime: "14:00" })).status, 201);
      assert.equal(notices(w, w.buddy, "raised"), 1);
      for (const id of open(w)) assert.equal((await answer(w, id, "decline")).status, 200);
      assert.equal(notices(w, w.traveler, "declined"), 2);
      for (const proposedTime of ["15:00", "16:00"]) assert.equal((await suggest(w, { proposedTime })).status, 201);
      assert.equal(notices(w, w.buddy, "raised"), 2);
    });
  });

  /** Another writer in its own transaction, which PostgreSQL does not choose to end when two of them wait for each other. */
  async function other(sql: string) {
    const c = await pool.connect();
    await c.query("BEGIN; SET LOCAL deadlock_timeout='60s'");
    return { run: (async () => { try { await c.query(sql); await c.query("COMMIT"); } finally { c.release(); } })() };
  }
  const deadlocks = () => until("PostgreSQL counted it", async () => Number((await pool.query("SELECT pg_stat_clear_snapshot(), deadlocks FROM pg_stat_database WHERE datname=current_database()")).rows[0].deadlocks) > ended);
  let ended = 0;
  const countDeadlocks = async () => { ended = Number((await pool.query("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()")).rows[0].deadlocks); };

  it("an acceptance that PostgreSQL ends because the Buddy sets their turnover at the same moment is made after it", async () => {
    const w = world(), id = await asked(w), wall = await session(`SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`);
    await countDeadlocks();
    const sent = answer(w, id, "accept"); await waiting(1); // it has the profile
    const turnover = await other(`SELECT rab_set_turnover('${w.profile}',1,600,900)`); await waiting(2); // it has the schedule, and wants the profile
    await wall.commit();
    assert.deepEqual([said(await sent), booking(w).start_time, request(id).status], [[200, "accept"], "11:30:00", "approved"]);
    await turnover.run; await deadlocks();
    assert.equal(scalar(`SELECT rab_turnover_seconds FROM rent_buddy_profiles WHERE id='${w.profile}'`), "900");
    await told(w, byBuddy(w, "accept"));
  });

  it("a turnover that PostgreSQL ends because a change is accepted at the same moment is saved after it", async () => {
    const w = world(), id = await asked(w), admin = seedUser("changeadmin"), wall = await session(`SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`);
    exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
    await countDeadlocks();
    const sent = answer(w, id, "accept"); await waiting(1); // it has the profile
    const turnover = call(admin, "/admin/turnover-policy", { buddyId: w.profile, sourceVersion: 1, beforeSeconds: 600, afterSeconds: 900 });
    await waiting(2); // it has the schedule, and wants the profile. It waits longer than the acceptance will, so it is the one that is ended
    await wall.commit();
    assert.deepEqual([said(await sent), await turnover], [[200, "accept"], { status: 200, body: { sourceVersion: 1 } }]);
    await deadlocks();
    assert.equal(scalar(`SELECT rab_turnover_seconds FROM rent_buddy_profiles WHERE id='${w.profile}'`), "900");
    assert.deepEqual([booking(w).start_time, request(id).status], ["11:30:00", "approved"]);
  });

  it("ended every time, or stopped by a limit on the wait, nothing is changed and it may be sent again", async () => {
    exec("CREATE SEQUENCE fixture_tries; GRANT USAGE ON fixture_tries TO service_role");
    for (const [code, tries] of [["40P01", 3], ["55P03", 1], ["57014", 1]] as const) {
      const w = world(), id = await asked(w), was = [booking(w), request(id)];
      exec(`ALTER SEQUENCE fixture_tries RESTART; CREATE FUNCTION fixture_answer_ends() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM nextval('public.fixture_tries'); RAISE EXCEPTION USING ERRCODE='${code}', MESSAGE='fixture'; END $$;
        CREATE TRIGGER fixture_answer_ends BEFORE UPDATE ON buddy_booking_change_requests FOR EACH ROW EXECUTE FUNCTION fixture_answer_ends()`);
      let r: { status: number; body: Row };
      try { r = await answer(w, id, "accept"); } finally { exec("DROP TRIGGER fixture_answer_ends ON buddy_booking_change_requests; DROP FUNCTION fixture_answer_ends()"); }
      assert.deepEqual([...said(r), r.body.retryable, Number(scalar("SELECT last_value FROM fixture_tries")), [booking(w), request(id)]], [503, "precondition_unavailable", true, tries, was], code);
      await told(w, null);
    }
    exec("DROP SEQUENCE fixture_tries");
  });

  describe("what an administrator has closed is closed for a change as it is for a booking", () => {
    const limit = (who: (w: World) => string, set: string) => (w: World) => exec(`INSERT INTO rent_buddy_user_limits(user_id) VALUES('${who(w)}') ON CONFLICT DO NOTHING; UPDATE rent_buddy_user_limits SET ${set} WHERE user_id='${who(w)}'`);
    const page = (set: string) => (w: World) => exec(`UPDATE rent_buddy_profiles SET ${set} WHERE id='${w.profile}'`);
    const lisbon = (status: string) => exec(`UPDATE rent_buddy_city_rollouts SET status='${status}' WHERE city='Lisbon'`);
    const traveler = (w: World) => w.traveler, buddy = (w: World) => w.buddy;
    const NOT_NOW = [409, "booking_party_unavailable"], LIMITED = [403, "access_limited"];
    /**
     * Who is refused how: the traveler, and the Buddy. Nobody is told what an administrator has decided about the other one.
     * Never with buddy_unavailable: for a change that is a day the Buddy has blocked, and the app advises another day.
     */
    const CLOSED: [string, (w: World) => unknown, unknown[], unknown[], (() => void)?][] = [
      ["the page is suspended", page("status='suspended',admin_status='disabled'"), NOT_NOW, [403, "forbidden"]],
      ["the page is on hold after a report", page("risk_hold=true,admin_status='disabled'"), NOT_NOW, [403, "forbidden"]],
      ["the Buddy is suspended for risk", limit(buddy, "rent_buddy_disabled=true"), NOT_NOW, LIMITED],
      ["the Buddy may not work", limit(buddy, "buddy_disabled=true"), NOT_NOW, LIMITED],
      ["the identity check of the Buddy does not hold any more", (w) => exec(`UPDATE identity_verifications SET status='canceled' WHERE user_id='${w.buddy}'`), NOT_NOW, NOT_NOW],
      ["Rent a Buddy is closed for the traveler", limit(traveler, "rent_buddy_disabled=true"), LIMITED, NOT_NOW],
      ["the traveler may not book", limit(traveler, "traveler_booking_disabled=true"), LIMITED, NOT_NOW],
      ["the city is closed", () => lisbon("suspended"), [403, "city_not_available"], [403, "city_not_available"], () => lisbon("public_mvp")],
      ["the category is closed in the city", () => exec("INSERT INTO rent_buddy_launch_controls(country_code,city,category,enabled) VALUES('PT','Lisbon','city',false)"),
        [403, "location_unavailable"], [403, "location_unavailable"], () => exec("DELETE FROM rent_buddy_launch_controls")],
    ];
    for (const [what, close, forTraveler, forBuddy, open_] of CLOSED) it(`${what}: no change is asked for, suggested or accepted; less of it, and a refusal, stay possible`, async () => {
      const w = world(), theirs = await asked(w, "duration_h", { duration_h: 3 }), moved = stored(w, "date", { date: day(9) }), was = booking(w);
      const price = (await raise(w, "price_usd", { price_usd: 200 }, w.buddy)).body.changeRequest.id as string;
      close(w);
      // What is closed is said first, also about a day that the Buddy has blocked: another day would not help.
      exec(`INSERT INTO buddy_availability_exceptions(buddy_id,exception_date,end_date,exception_type) VALUES('${w.profile}',current_date+8,current_date+10,'vacation')`);
      try {
        for (const [who, no] of [[w.traveler, forTraveler], [w.buddy, forBuddy]] as const) {
          assert.deepEqual(said(await raise(w, "start_time", { start_time: "11:30" }, who)), no, "asked for");
          assert.deepEqual(said(await suggest(w, { proposedDurationH: 10, message: "The whole day." }, who)), no, "suggested");
          assert.deepEqual([said(await suggest(w, { proposedDate: day(9) }, who)), said(await suggest(w, { proposedDate: day(12) }, who))], [no, no], "another day");
          assert.deepEqual(said(await raise(w, "date", { date: day(9) }, who)), no, "another day asked for");
          // An hour later is not less, also when it comes with a shorter time.
          assert.deepEqual(said(await suggest(w, { proposedTime: "12:00", proposedDurationH: 1 }, who)), no, "suggested with less");
          assert.deepEqual(said(await addTime(w, 1, who)), no, "time added");
        }
        assert.deepEqual(said(await extras(w)), forTraveler, "an extra added");
        assert.deepEqual([said(await answer(w, theirs, "accept")), said(await answer(w, moved, "accept")), said(await answer(w, price, "accept", w.traveler))], [forBuddy, forBuddy, forTraveler], "accepted");
        assert.deepEqual([booking(w), open(w).sort()], [was, [theirs, moved, price].sort()]);
        assert.deepEqual([notices(w, w.buddy, "raised"), notices(w, w.traveler, "raised")], [1, 1], "only the two from before");
        assert.deepEqual([said(await answer(w, theirs, "decline")), said(await answer(w, price, "decline", w.traveler))], [[200, "decline"], [200, "decline"]]);
        for (const [who, other_] of [[w.traveler, w.buddy], [w.buddy, w.traveler]] as const) {
          const less = who === w.traveler ? ["duration_h", { duration_h: 1.5 }] as const : ["price_usd", { price_usd: 30 }] as const;
          const r = await raise(w, less[0], less[1], who);
          assert.equal(r.status, 201, JSON.stringify(r.body));
          assert.deepEqual(said(await answer(w, r.body.changeRequest.id, "accept", other_)), [200, "accept"]);
        }
        assert.deepEqual([booking(w).duration_h, booking(w).total_usd], [1.5, 30]);
      } finally { open_?.(); }
    });

    it("the longest booking of an account holds for the length that the change leads to", async () => {
      const w = world(), long = await asked(w, "duration_h", { duration_h: 8 }), no = "Max booking duration for your account is 120 minutes.";
      limit(traveler, "max_booking_duration_minutes=120")(w);
      const refused = await raise(w, "duration_h", { duration_h: 8 });
      assert.deepEqual([...said(refused), refused.body.message], [...LIMITED, no]);
      assert.deepEqual([said(await suggest(w, { proposedDurationH: 8 })), said(await suggest(w, { proposedDurationH: 8 }, w.buddy))], [LIMITED, NOT_NOW]);
      const byTheBuddy = await answer(w, long, "accept");
      assert.deepEqual(said(byTheBuddy), NOT_NOW);
      assert.doesNotMatch(JSON.stringify(byTheBuddy.body), /120|limit|account/, "the limit of the traveler is not told to the Buddy");
      assert.equal(booking(w).duration_h, 2);
      assert.equal((await raise(w, "start_time", { start_time: "11:30" })).status, 201, "two hours at another time are within it");
    });

    it("a length or a price that the server cannot read as a number is taken by no door: the database reads \"1_0\" as 10", async () => {
      const w = world(), was = booking(w);
      for (const limited of [false, true]) {
        if (limited) limit(traveler, "max_booking_duration_minutes=180")(w);
        for (const [field, value] of [["duration_h", "1_0"], ["duration_h", "+0x10"], ["price_usd", "1_0"], ["price_usd", "2_00"]] as const) {
          const terms = { [field]: value };
          for (const who of [w.traveler, w.buddy]) assert.deepEqual([...said(await raise(w, field, terms, who)), open(w)], [409, "change_not_possible", []], `${field} ${value}`);
          const id = stored(w, field, terms);
          assert.deepEqual([...said(await answer(w, id, "accept")), request(id).status, booking(w)], [409, "change_request_unusable", "pending", was], `${field} ${value}`);
          assert.deepEqual(said(await answer(w, id, "decline")), [200, "decline"]);
        }
      }
      const id = await asked(w, "duration_h", { duration_h: "2.5" });
      assert.deepEqual([said(await answer(w, id, "accept")), booking(w).duration_h], [[200, "accept"], 2.5], "a text that both read alike is taken");
    });

    it("nor does a new booking, or one that is made again, take such a length", async () => {
      const w = world("completed"), made = () => Number(scalar(`SELECT count(*) FROM rent_buddy_bookings WHERE traveler_id='${w.traveler}'`));
      const fresh = (durationH: unknown) => call(w.traveler, "/bookings", { buddyId: w.profile, bookingDate: day(15), startTime: "10:00", durationH, city: "Lisbon", category: "city", paymentMode: "full_in_app" });
      const again = (durationH: unknown) => call(w.traveler, `/bookings/${w.id}/rebook`, { bookingDate: day(12), durationH });
      limit(traveler, "max_booking_duration_minutes=120")(w);
      for (const book of [fresh, again]) for (const length of ["1_0", "+0x10", "long"]) assert.deepEqual([...said(await book(length)), made()], [400, "invalid_payload", 1], length);
      for (const book of [fresh, again]) { assert.deepEqual(said(await book("10")), LIMITED); const r = await book(2); assert.equal(r.status, 201, JSON.stringify(r.body)); }
      assert.equal(made(), 3);
    });

    for (const status of ["scheduled", "confirmed", "in_progress"]) it(`time that is added goes no further than a change would: ${status}`, async () => {
      const w = world(status), was = booking(w);
      limit(traveler, "max_booking_duration_minutes=180")(w);
      const refused = await addTime(w, 6), byTheBuddy = await addTime(w, 6, w.buddy);
      assert.deepEqual([...said(refused), refused.body.message], [...LIMITED, "Max booking duration for your account is 180 minutes."]);
      assert.deepEqual(said(byTheBuddy), NOT_NOW);
      assert.doesNotMatch(JSON.stringify(byTheBuddy.body), /180|limit|account/, "the limit of the traveler is not told to the Buddy");
      page("status='suspended',admin_status='disabled'")(w);
      assert.deepEqual([said(await addTime(w, 1, w.buddy)), said(await addTime(w, 1)), booking(w)], [[403, "forbidden"], NOT_NOW, was]);
      page("status='active',admin_status='active'")(w);
      const added = await addTime(w, 1);
      assert.deepEqual([added.status, added.body, booking(w).duration_h], [200, { ok: true, newDurationH: 3 }, 3], "three hours are within the limit");
    });

    it("the limits of an account hold for a booking that is made again, and for a package", async () => {
      const w = world("completed"), again = (durationH?: number) => call(w.traveler, `/bookings/${w.id}/rebook`, { bookingDate: day(12), durationH }), pack = () => call(w.traveler, `/packages/${w.package}/book`, { bookingDate: day(14) });
      await layoverDb.setFlags({ RENT_BUDDY_PACKAGES_ENABLED: true });
      const made = () => Number(scalar(`SELECT count(*) FROM rent_buddy_bookings WHERE traveler_id='${w.traveler}'`));
      limit(traveler, "max_booking_duration_minutes=90")(w);
      for (const r of [await again(8), await again(), await pack()]) assert.deepEqual([...said(r), r.body.message], [...LIMITED, "Max booking duration for your account is 90 minutes."]);
      limit(traveler, "max_booking_duration_minutes=120")(w);
      assert.equal(made(), 1);
      for (const r of [await again(), await pack()]) assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(made(), 3);
    });

    it("a service counts with its own category: nightlife that is closed for the traveler does not come in as a package", async () => {
      const w = world();
      exec(`UPDATE rent_buddy_packages SET category='nightlife' WHERE id='${w.package}'`);
      await layoverDb.setFlags({ RENT_BUDDY_NIGHTLIFE_ENABLED: true });
      const filed = stored(w, "service", { service_id: w.package });
      limit(traveler, "nightlife_disabled=true")(w);
      const refused = await raise(w, "service", { service_id: w.package });
      assert.deepEqual([...said(refused), refused.body.message], [...LIMITED, "Nightlife bookings are not available for your account."]);
      assert.deepEqual([said(await answer(w, filed, "accept")), booking(w).package_id], [NOT_NOW, null]);
      // The account is open again: what the Buddy is approved for holds as well, and that is said to both.
      limit(traveler, "nightlife_disabled=false")(w);
      assert.deepEqual([said(await raise(w, "service", { service_id: w.package })), said(await answer(w, filed, "accept"))], [[403, "category_not_approved"], [403, "category_not_approved"]]);
    });

    it("a layover package does not come onto an ordinary booking: that needs the check of the return deadline", async () => {
      const w = world(), was = booking(w);
      page(`category_approvals='{"layover":true}',verification_status='verified'`)(w);
      exec(`UPDATE rent_buddy_packages SET category='layover' WHERE id='${w.package}'`);
      const refused = await raise(w, "service", { service_id: w.package }), filed = stored(w, "service", { service_id: w.package }), accepted = await answer(w, filed, "accept");
      assert.deepEqual([said(refused), accepted.status, booking(w)], [[409, "layover_checkout_required"], 409, was], JSON.stringify(accepted.body));
      assert.deepEqual(said(await answer(w, await asked(w, "date", { date: day(9) }), "accept")), [200, "accept"], "another day is still possible");
    });

    /** This Buddy may work at night and at any place, and both people are checked for it. The package is a night out. */
    async function nightOut(w: World) {
      page(`new_buddy_public_only=false,category_approvals='{"nightlife":true}',nightlife_admin_approved=true,verification_status='verified'`)(w);
      exec(`UPDATE rent_buddy_packages SET category='nightlife' WHERE id='${w.package}';
        INSERT INTO rent_buddy_profiles(id,user_id,display_name,city,country,status,verification_status) VALUES('${randomUUID()}','${w.traveler}','Synthetic traveler','Lisbon','PT','pending','verified')`);
      await layoverDb.setFlags({ RENT_BUDDY_NIGHTLIFE_ENABLED: true });
    }
    const HOME = "My apartment, room 12", PRIVATE = [400, "invalid_location"];
    const fresh = (w: World, over: Row = {}) => call(w.traveler, "/bookings", { buddyId: w.profile, bookingDate: day(15), startTime: "10:00", durationH: 2, city: "Lisbon", category: "city", ...over });
    const short = (w: World, over: Row = {}) => call(w.traveler, `/buddies/${w.profile}/request`, { bookingDate: day(16), startTime: "10:00", durationH: 2, city: "Lisbon", category: "city", ...over });

    it("nightlife does not come to a private home as another service or as an extra, and the day and the length still change there", async () => {
      const w = world("scheduled", `rab_meeting_label='${HOME}'`);
      await nightOut(w);
      const was = booking(w), service = { service_id: w.package };
      assert.deepEqual(said(await fresh(w, { category: "nightlife", meetupLocation: HOME })), PRIVATE, "a new booking");
      const extra = [await extras(w, w.traveler, "nightlife"), await extras(w, w.traveler, " Nightlife")], asks = [await raise(w, "service", service), await raise(w, "service", service, w.buddy)];
      const filed = open(w)[0] ?? stored(w, "service", service), accepted = await answer(w, filed, "accept");
      assert.deepEqual({ extra: extra.map(said), asked: asks.map(said), accepted: said(accepted) }, { extra: [PRIVATE, PRIVATE], asked: [PRIVATE, PRIVATE], accepted: PRIVATE });
      assert.deepEqual([booking(w), request(filed).status], [was, "pending"]);
      // This place was allowed when the booking was made. It is not asked about again, also where a new booking could not have it.
      page("new_buddy_public_only=true")(w);
      for (const [field, value] of [["date", { date: day(9) }], ["duration_h", { duration_h: 3 }]] as const) assert.deepEqual(said(await answer(w, await asked(w, field, value), "accept")), [200, "accept"], field);
      assert.equal((await addTime(w, 1)).status, 200);
      for (const label of ["", "transport"]) { const r = await extras(w, w.traveler, label); assert.equal(r.status, 200, JSON.stringify(r.body)); }
      page("new_buddy_public_only=false")(w);
      // At a public place the night out is possible, for the same request.
      const moved = await suggest(w, { proposedLocation: "Rossio square" });
      assert.equal(moved.status, 201, JSON.stringify(moved.body));
      assert.deepEqual(said(await answer(w, open(w).find((id) => id !== filed)!, "accept")), [200, "accept"]);
      assert.deepEqual(said(await answer(w, filed, "accept")), [200, "accept"]);
      assert.deepEqual([booking(w).rab_meeting_label, booking(w).package_id], ["Rossio square", w.package]);
      assert.equal((await extras(w, w.traveler, "nightlife")).status, 200);
    });

    it("an extra counts with its own category where it is nightlife, and one that cannot be read is not taken for harmless", async () => {
      const w = world(), was = booking(w);
      await nightOut(w);
      limit(traveler, "nightlife_disabled=true")(w);
      const refused = await extras(w, w.traveler, "nightlife");
      assert.deepEqual([...said(refused), refused.body.message], [...LIMITED, "Nightlife bookings are not available for your account."]);
      const unread = await without((at) => at.pathname === "/rent_buddy_addons", false, () => extras(w));
      assert.deepEqual([...said(unread), booking(w)], [503, "precondition_unavailable", was]);
    });

    it("a length is looked at as it will be stored, with one decimal, at every door", async () => {
      const w = world(), over = "Max booking duration for your account is 183 minutes.";
      page("new_buddy_max_hours=12")(w);
      // 3.05 hours are 183 minutes, and 186 as they are stored.
      limit(traveler, "max_booking_duration_minutes=183")(w);
      const again = (durationH: unknown) => call(w.traveler, `/bookings/${w.id}/rebook`, { bookingDate: day(12), durationH });
      const doors: [string, () => Promise<{ status: number; body: Row }>][] = [
        ["a change", () => raise(w, "duration_h", { duration_h: 3.05 })], ["a suggestion", () => suggest(w, { proposedDurationH: 3.05 })], ["added time", () => addTime(w, 1.05)],
        ["a new booking", () => fresh(w, { durationH: 3.05 })], ["the short request", () => short(w, { durationH: "3.05" })],
      ];
      const answers: Row = {};
      for (const [door, send] of doors) { const r = await send(); answers[door] = [...said(r), r.body.message]; }
      assert.deepEqual(answers, Object.fromEntries(doors.map(([door]) => [door, [...LIMITED, over]])));
      const old = stored(w, "duration_h", { duration_h: 3.05 });
      assert.deepEqual([said(await answer(w, old, "accept")), booking(w).duration_h], [NOT_NOW, 2], "an older request");
      exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET status='completed' WHERE id='${w.id}'; COMMIT`);
      assert.deepEqual(said(await again(3.05)), LIMITED, "made again");
      // What is stored is three hours, and that is what is priced.
      for (const send of [() => fresh(w, { durationH: 3.04 }), () => short(w, { durationH: 3.04 }), () => again(3.04)]) { const r = await send(); assert.equal(r.status, 201, JSON.stringify(r.body)); }
      assert.deepEqual(rows<Row>(`SELECT duration_h,total_usd FROM rent_buddy_bookings WHERE traveler_id='${w.traveler}' AND id<>'${w.id}'`), Array(3).fill({ duration_h: 3, total_usd: 120 }));
      page("new_buddy_max_hours=2")(w);
      for (const book of [fresh, short]) {
        assert.deepEqual(said(await book(w, { durationH: 2.05 })), [400, "duration_exceeded"]);
        for (const none of [0.04, -3]) assert.deepEqual(said(await book(w, { durationH: none })), [400, "invalid_payload"], String(none));
      }
      assert.deepEqual(said(await again(-3)), [400, "invalid_payload"]);
      // 8.3 hours are 498 minutes, which a computer multiplies to a little more.
      page("new_buddy_max_hours=12")(w); limit(traveler, "max_booking_duration_minutes=498")(w);
      assert.equal((await fresh(w, { durationH: 8.3 })).status, 201);
    });

    it("time that is added is stored with one decimal, and as nothing it is not added", async () => {
      const w = world();
      assert.deepEqual([said(await addTime(w, 0.04)), booking(w).duration_h], [[400, "invalid_payload"], 2]);
      assert.deepEqual([(await addTime(w, 1.05)).body, booking(w).duration_h], [{ ok: true, newDurationH: 3.1 }, 3.1]);
      assert.equal((await suggest(w, { proposedDurationH: 4.05 })).status, 201);
      assert.deepEqual(request(open(w)[0]!).proposed_value, { duration_h: 4.1 });
    });

    it("the short request takes no booking that the checkout refuses, and says the same", async () => {
      const cash = { paymentMode: "deposit_plus_cash" }, night = { category: "nightlife" };
      const CASES: [string, (w: World) => unknown, Row, unknown[]][] = [
        ["cash is closed for the account", limit(traveler, "cash_balance_disabled=true"), cash, LIMITED],
        ["the account pays in the app", limit(traveler, "full_in_app_payment_required=true"), cash, LIMITED],
        ["cash is paused everywhere", () => controls("cash_balance_paused=true"), cash, [503, "cash_balance_paused"]],
        ["everybody pays in the app", () => controls("force_full_in_app=true"), cash, [403, "full_payment_required"]],
        ["everybody meets at a public place", () => controls("force_public_meetup=true"), { meetupLocation: { type: "private" } }, [403, "private_meetup_unavailable"]],
        ["nightlife is closed for the account", async (w) => { await nightOut(w); limit(traveler, "nightlife_disabled=true")(w); }, night, LIMITED],
        ["the longest booking of the account", limit(traveler, "max_booking_duration_minutes=90"), {}, LIMITED],
        ["a length that is no number", () => {}, { durationH: "1_0" }, [400, "invalid_payload"]],
        ["the longest booking of a new Buddy", () => {}, { durationH: 5 }, [400, "duration_exceeded"]],
        ["a room in place of the city", () => {}, { city: "Private hotel room" }, PRIVATE],
        ["the Buddy is not approved for nightlife", () => {}, night, [403, "category_not_approved"]],
        ["nor by an administrator", async (w) => { await nightOut(w); page("nightlife_admin_approved=false")(w); }, night, [403, "nightlife_not_approved"]],
        ["the traveler is not checked for nightlife", async (w) => { await nightOut(w); exec(`DELETE FROM rent_buddy_profiles WHERE user_id='${w.traveler}'`); }, night, [403, "verification_required"]],
        ["nightlife at a private home", nightOut, { ...night, meetupLocation: HOME }, PRIVATE],
        ["words that the policy does not allow", () => {}, { notes: "Pay outside, please." }, [400, "policy_violation"]],
      ];
      const { invalidateGcCache } = await import("../../routes/rentABuddyRollout.js"); // the server keeps these for half a minute
      const controls = (set: string) => { exec(`INSERT INTO rent_buddy_global_controls(id) VALUES(1) ON CONFLICT DO NOTHING; UPDATE rent_buddy_global_controls SET ${set}`); invalidateGcCache(); };
      exec("INSERT INTO rent_buddy_city_rollouts(city,country,status) VALUES('Private hotel room','PT','public_mvp')");
      const wrong: unknown[] = [];
      for (const [what, close, over, no] of CASES) {
        const w = world();
        await close(w);
        const made = () => Number(scalar(`SELECT count(*) FROM rent_buddy_bookings WHERE traveler_id='${w.traveler}'`));
        // Each door has its own person, because words that are not allowed also limit the account.
        const v = what.startsWith("words") ? world() : w;
        const checkout = await fresh(v, over), taken = made(), other = await short(w, over);
        controls("cash_balance_paused=false,force_full_in_app=false,force_public_meetup=false");
        assert.deepEqual([...said(checkout), taken], [...no, 1], `the checkout: ${what}`);
        if (JSON.stringify([...said(other), other.body.message, made()]) !== JSON.stringify([...no, checkout.body.message, 1])) wrong.push([what, ...said(other), other.body.message]);
      }
      assert.deepEqual(wrong, []);
    });

    it("a booking of the short request has the price, the way to pay and the start that were chosen, and the Buddy is told", async () => {
      const w = world(), r = await short(w, { paymentMode: "deposit_plus_cash", meetupLocation: "Rossio", notes: "See you there." });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const row = rows<Row>(`SELECT * FROM rent_buddy_bookings WHERE id='${r.body.booking.id}'`)[0]!;
      assert.deepEqual([row.total_usd, row.deposit_usd, row.cash_balance_usd, row.payment_mode, row.start_time, row.rab_meeting_label], [80, 0, 80, "deposit_plus_cash", "10:00:00", "Rossio"]);
      assert.equal(scalar(`SELECT count(*) FROM notifications WHERE user_id='${w.buddy}' AND event_type='rent_buddy.booking_requested' AND action_url LIKE '%/${row.id}'`), "1");
      await until("the request is in the history", () => scalar(`SELECT count(*) FROM buddy_booking_events WHERE booking_id='${row.id}' AND event='request_created' AND to_status='pending'`) === "1");
      const paid = await short(w, { bookingDate: day(17) });
      assert.deepEqual([paid.body.booking.total_usd, paid.body.booking.deposit_usd, paid.body.booking.cash_balance_usd, paid.body.booking.payment_mode], [80, 80, 0, "full_in_app"]);
      const layover = await short(w, { category: "layover", meetupLocation: "Rossio", bookingDate: day(18) });
      assert.deepEqual(said(layover), [409, "layover_checkout_required"]);
    });

    it("a page that the Buddy paused stops new bookings, and not what the two arrange about this one", async () => {
      const w = world();
      page("status='paused'")(w);
      assert.deepEqual(said(await answer(w, await asked(w), "accept")), [200, "accept"]);
      assert.equal((await suggest(w, { proposedTime: "15:00" }, w.buddy)).status, 201);
    });

    it("what cannot be read is not taken for open", async () => {
      const w = world(), id = await asked(w), was = booking(w);
      for (const table of ["/rent_buddy_bookings", "/rent_buddy_packages"]) {
        exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET package_id='${w.package}' WHERE id='${w.id}'; COMMIT`);
        const r = await without((at) => at.pathname === table && (at.searchParams.get("select") ?? "").includes(table === "/rent_buddy_packages" ? "category" : "payment_mode"), false, () => answer(w, id, "accept"));
        assert.deepEqual([...said(r), r.body.retryable], [503, "precondition_unavailable", true], table);
      }
      assert.deepEqual([booking(w).start_time, request(id).status], [was.start_time, "pending"]);
    });
  });

  describe("where one of the two has blocked the other", () => {
    const block = (from: string, to: string) => exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${from}','${to}')`);
    for (const blocker of ["traveler", "buddy"] as const) it(`the ${blocker} blocked: nobody writes to the other through a change, and declining and cancelling stay possible`, async () => {
      const w = world(), ofTraveler = await asked(w), ofBuddy = (await raise(w, "duration_h", { duration_h: 3 }, w.buddy)).body.changeRequest.id as string;
      const less = (await raise(w, "price_usd", { price_usd: 30 }, w.buddy)).body.changeRequest.id as string, was = booking(w), words = "please talk to me", before = history(w).length;
      block(w[blocker], blocker === "traveler" ? w.buddy : w.traveler);
      const counts = () => [notices(w, w.buddy, "raised"), notices(w, w.traveler, "raised")], told_ = counts();
      for (const who of [w.traveler, w.buddy]) {
        for (const r of [
          await suggest(w, { proposedTime: "15:00", message: words }, who),
          await suggest(w, { proposedLocation: words }, who),
          await call(who, `/bookings/${w.id}/change-request`, { changeField: "start_time", proposedValue: { start_time: "15:00", note: words }, reason: words }),
          await call(who, `/bookings/${w.id}/change-request`, { changeField: "price_usd", proposedValue: { price_usd: 20 }, reason: words }),
        ]) assert.deepEqual([...said(r), r.body.message], [403, "forbidden", "You cannot message this user"]);
      }
      assert.deepEqual([open(w).length, history(w).length, counts()], [3, before, told_], "nothing is filed, and nobody is told");
      // The plan of the day has words too, and time that is added is told in their chat.
      const stops = [{ name: "Rossio", notes: words }], { rab_agenda_revision: revision, rab_generation: generation } = was;
      for (const who of [w.traveler, w.buddy]) for (const [path, body] of [["route-change", { newStops: stops, reason: words }], ["agenda", { action: "propose", revision, generation, stops }]] as const) {
        const r = await call(who, `/bookings/${w.id}/${path}`, body);
        assert.deepEqual([...said(r), r.body.message], [403, "forbidden", "You cannot message this user"], path);
      }
      // Before a booking is accepted the Buddy writes the first plan of the day.
      const waits = world("requested"), planned = booking(waits);
      block(waits[blocker], blocker === "traveler" ? waits.buddy : waits.traveler);
      const route = await call(waits.buddy, `/bookings/${waits.id}/route`, { stops });
      assert.deepEqual([...said(route), route.body.message, booking(waits)], [403, "forbidden", "You cannot message this user", planned], "route");
      assert.deepEqual([(await call(w.traveler, `/bookings/${w.id}/agenda`, { action: "read" })).status, scalar(`SELECT count(*) FROM rent_buddy_route_change_requests WHERE booking_id='${w.id}'`)], [200, "0"]);
      assert.deepEqual([said(await addTime(w, 1)), said(await addTime(w, 1, w.buddy)), said(await extras(w))], [[403, "blocked"], [409, "booking_party_unavailable"], [403, "blocked"]]);
      // More is not agreed on any more, as no booking is.
      assert.deepEqual([(await answer(w, ofTraveler, "accept")).status, (await answer(w, ofBuddy, "accept", w.traveler)).status, booking(w)], [409, 403, was]);
      // An answer goes on, without what was written to it.
      const note = (id: string, decision: Decision, who: string) => call(who, `/bookings/${w.id}/respond-change-request`, { changeRequestId: id, decision, responseNote: words });
      for (const r of [await note(ofTraveler, "decline", w.buddy), await note(ofBuddy, "decline", w.traveler), await note(less, "accept", w.traveler)]) assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([ofTraveler, ofBuddy, less].map((id) => [request(id).status, request(id).response_note]), [["declined", null], ["declined", null], ["approved", null]]);
      assert.equal(scalar(`SELECT count(*) FROM (SELECT to_jsonb(n)::text AS t FROM notifications n UNION ALL SELECT to_jsonb(e)::text FROM buddy_booking_events e UNION ALL SELECT to_jsonb(c)::text FROM buddy_booking_change_requests c) x WHERE t LIKE '%${words}%'`), "0");
      const cancelled = await call(w[blocker], `/bookings/${w.id}/cancel`, { reason: "Not any more." });
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
      assert.match(booking(w).status, /^cancelled/);
    });
  });

  describe("the deadline of a request", () => {
    it("past it, the request is not shown as open, is not answered, and does not stand in the way of a new one", async () => {
      for (const status of STATUSES) for (const decision of ["accept", "decline"] as const) {
        const w = world(status), was = booking(w), id = await asked(w);
        expire(id);
        assert.deepEqual((await list(w)).map((c) => [c.id, c.status]), [[id, "expired"]]);
        assert.deepEqual([...said(await answer(w, id, decision)), booking(w), request(id).status, request(id).responded_at], [...REFUSED.expired, was, "expired", null]);
        await told(w, null);
        const again = await asked(w);
        assert.deepEqual([open(w), (await list(w)).map((c) => c.status), (await answer(w, again, "accept")).status], [[again], ["pending", "expired"], 200]);
      }
      // The same without an answer in between.
      const w = world(), id = await asked(w);
      expire(id);
      const again = await asked(w);
      assert.deepEqual([request(id).status, open(w)], ["expired", [again]]);
      const suggested = world(), old = await asked(suggested, "date");
      expire(old);
      assert.equal((await suggest(suggested, { proposedDate: day(10) }, suggested.buddy)).status, 201);
      assert.deepEqual([request(old).status, open(suggested).length], ["expired", 1]);
    });

    const at = (offset: string, id: string) => scalar(`SELECT (expires_at${offset})::text FROM buddy_booking_change_requests WHERE id='${id}'`)!;
    const JUST = "-interval '1 microsecond'";
    for (const [name, first, last, stands] of [["a microsecond before it", JUST, JUST, true], ["at the very moment", "", "", false], ["a microsecond after it", "+interval '1 microsecond'", "+interval '1 microsecond'", false],
      ["begun a microsecond before it and written at that moment", JUST, "", false]] as const) {
      it(`${name}, an answer ${stands ? "stands" : "is refused"}`, async () => {
        for (const decision of ["accept", "decline"] as const) {
          const w = world(), was = booking(w), id = await asked(w);
          const r = await withClock(at(first, id), at(last, id), () => answer(w, id, decision));
          assert.deepEqual(said(r), stands ? [200, decision] : REFUSED.expired);
          assert.equal(request(id).status, stands ? (decision === "accept" ? "approved" : "declined") : "expired");
          if (!stands || decision === "decline") assert.deepEqual(booking(w), was);
          await told(w, stands ? byBuddy(w, decision) : null);
        }
      });
    }

    for (const [where, lock] of [["the booking", (w: World) => `SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`], ["the Buddy", (w: World) => `SELECT 1 FROM rent_buddy_profiles WHERE id='${w.profile}' FOR UPDATE`],
      ["its own write", () => "LOCK TABLE rent_buddy_bookings IN SHARE MODE"], ["the write of the answer", () => "LOCK TABLE buddy_booking_change_requests IN SHARE MODE"]] as const) {
      it(`an acceptance that began in time and waited for ${where} until after it is refused; let go in time it stands`, async () => {
        for (const late of [true, false]) {
          const w = world(), id = await asked(w), { sent, was, left, past, commit } = await heldBefore(w, id, "buddy_booking_change_requests", late ? 2500 : 60_000, lock);
          if (late) await past();
          await commit();
          const r = await sent;
          assert.equal(left, "t", "it began to wait in time");
          assert.deepEqual([said(r), request(id).status], late ? [REFUSED.expired, "expired"] : [[200, "accept"], "approved"]);
          if (late) assert.deepEqual(booking(w), was);
          await told(w, late ? null : byBuddy(w, "accept"));
        }
      });
    }
  });

  describe("raising a request", () => {
    it("two at once: one is filed and announced, the other is told that one is open", async () => {
      for (let round = 0; round < 4; round++) {
        const w = world(), wall = await session(`SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`);
        const sent = [raise(w, "start_time", { start_time: "11:00" }), raise(w, "start_time", { start_time: "12:00" }, w.buddy)];
        await waiting(2); await wall.commit();
        const out = await Promise.all(sent);
        assert.deepEqual(out.map((r) => r.status).sort(), [201, 409]);
        assert.equal(out.find((r) => r.status === 409)!.body.error, "conflict");
        assert.deepEqual(open(w), [out.find((r) => r.status === 201)!.body.changeRequest.id]);
        const raised = () => rows(`SELECT 1 FROM buddy_booking_events WHERE booking_id='${w.id}' AND event='change_request_raised'`).length;
        await until("it is in the history", () => raised() > 0); await wait(80);
        assert.deepEqual([raised(), rows(`SELECT 1 FROM notifications WHERE action_url LIKE '%/${w.id}'`).length], [1, 1]);
      }
    });

    it("one open request is enough for a field, and does not stop another field", async () => {
      const w = world(), id = await asked(w), second = await raise(w, "start_time", { start_time: "12:00" }, w.buddy);
      assert.deepEqual([...said(second), second.body.message], [409, "conflict", "A pending change request for 'start_time' already exists. Respond to it before raising another."]);
      const other = await asked(w, "duration_h");
      assert.deepEqual(open(w).sort(), [id, other].sort());
      await answer(w, id, "decline");
      assert.equal((await raise(w, "start_time", { start_time: "12:00" })).status, 201);
    });

    it("a booking that was cancelled after it was read takes none", async () => {
      const w = world(), wall = await session(`UPDATE rent_buddy_bookings SET status='cancelled_by_traveler' WHERE id='${w.id}'`), sent = raise(w);
      await waiting(1); await wall.commit();
      const r = await sent;
      assert.deepEqual([...said(r), r.body.currentStatus, open(w)], [409, "invalid_transition", "cancelled_by_traveler", []]);
    });

    it("a waiting booking whose deadline passes while the request waits to be filed takes none, and nobody is told", async () => {
      const w = world("requested");
      exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET expires_at=clock_timestamp()+interval '4 seconds' WHERE id='${w.id}'; COMMIT;`);
      const wall = await session("LOCK TABLE buddy_booking_change_requests IN SHARE MODE"), sent = raise(w);
      await waiting(1);
      const left = scalar(`SELECT expires_at>clock_timestamp() FROM rent_buddy_bookings WHERE id='${w.id}'`);
      await wall.also(`SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))+0.05) FROM rent_buddy_bookings WHERE id='${w.id}'`);
      await wall.commit();
      assert.deepEqual([left, ...said(await sent), rows(`SELECT 1 FROM buddy_booking_change_requests WHERE booking_id='${w.id}'`)], ["t", 422, "request_expired", []]);
      await wait(120);
      assert.deepEqual([notices(w, w.buddy, "raised"), rows(`SELECT 1 FROM buddy_booking_events WHERE booking_id='${w.id}'`)], [0, []]);
    });

    const filing = (at: URL) => /^\/rpc\/rab_(raise|suggest)_booking_change/.test(at.pathname);
    it("the history has every request and suggestion once, and nothing of a suggested place", async () => {
      const w = world(), id = await asked(w);
      assert.equal((await suggest(w, { proposedDate: day(9), proposedDurationH: 3, proposedLocation: "Rossio Station", message: "Sooner." }, w.buddy)).status, 201);
      await wait(120);
      assert.deepEqual(history(w), [{ event: "change_request_raised", by: w.traveler, metadata: { change_field: "start_time", proposed_value: { start_time: "11:30" }, change_request_id: id } },
        { event: "changes_suggested", by: w.buddy, metadata: { proposed_date: day(9), proposed_time: null, proposed_duration_h: 3, message: "Sooner." } }]);
    });

    it("the reply was lost: what was filed counts, is in the history and is told once; what never arrived is not called filed", async () => {
      for (const [event, send] of [["change_request_raised", (w: World) => raise(w)], ["changes_suggested", (w: World) => suggest(w, { proposedTime: "13:00", proposedDate: day(9), proposedLocation: "Rossio Station", message: "Later." })]] as const) for (const status of STATUSES) {
        const w = world(status), lost = await without(filing, false, () => send(w));
        await wait(120);
        assert.deepEqual([...said(lost), open(w), history(w), notices(w, w.buddy, "raised")], [504, "no_answer", [], [], 0], "it never arrived");
        const r = await without(filing, true, () => send(w));
        await wait(120);
        assert.deepEqual([r.status, history(w).map((h) => [h.event, h.by]), notices(w, w.buddy, "raised")], [201, [[event, w.traveler]], 1], JSON.stringify(r.body));
        if (event === "change_request_raised") {
          assert.deepEqual(r.body.changeRequest, request(open(w)[0]!), "the same row as with a reply");
          assert.deepEqual(said(await send(w)), [409, "conflict"]);
        } else assert.equal(open(w).length, 3);
        assert.deepEqual([history(w).length, notices(w, w.buddy, "raised")], [1, 1]);
      }
    });

    it("the reply was lost and another change is open: that one is not taken for it", async () => {
      const w = world();
      await suggest(w, { proposedTime: "12:00" }, w.buddy);
      const [theirs] = open(w);
      for (const send of [() => raise(w), () => suggest(w, { proposedTime: "12:00" }), () => suggest(w, { proposedTime: "12:00", message: "Another reason." }, w.buddy), () => suggest(w, { proposedTime: "12:00", proposedDurationH: 3 }, w.buddy)]) {
        assert.deepEqual([...said(await without(filing, false, send)), open(w)], [504, "no_answer", [theirs]]);
      }
    });

    it("the reply was lost and the same change was asked for earlier: that one is not taken for it", async () => {
      const over = (w: World) => exec(`UPDATE buddy_booking_change_requests SET created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE booking_id='${w.id}'`);
      const moved = (w: World) => exec(`UPDATE rent_buddy_bookings SET start_time='15:00' WHERE id='${w.id}'`);
      for (const send of [(w: World) => raise(w), (w: World) => suggest(w, { proposedTime: "13:00" })]) for (const since of [over, moved, () => {}]) {
        const w = world();
        assert.equal((await send(w)).status, 201);
        since(w);
        const [earlier] = open(w);
        exec(`UPDATE notifications SET created_at=now()-interval '2 hours' WHERE user_id='${w.buddy}'`);
        assert.deepEqual([...said(await without(filing, false, () => send(w))), open(w), notices(w, w.buddy, "raised")], [504, "no_answer", [earlier], 1]);
      }
    });

    it("when it cannot be read afterwards either, nobody is told that it failed, and the history has it", async () => {
      for (const send of [(w: World) => raise(w), (w: World) => suggest(w, { proposedTime: "13:00" })]) {
        const w = world(), r = await without((at) => filing(at) || at.pathname === "/buddy_booking_change_requests", true, () => send(w));
        assert.deepEqual([...said(r), open(w).length, history(w).length], [504, "no_answer", 1, 1]);
      }
    });

    it("an open request about a value that the booking does not have any more is closed, and does not stand in the way", async () => {
      for (const [field, f] of Object.entries(FIELDS)) {
        const w = world(), id = await asked(w, field, field === "service" ? { service_id: w.package } : undefined);
        assert.deepEqual(said(await raise(w, field, f.ask(w), w.buddy)), [409, "conflict"], "it can still be accepted");
        exec(`UPDATE rent_buddy_bookings SET ${f.column}=${f.meanwhile.replace("%package%", w.package)} WHERE id='${w.id}'`);
        assert.deepEqual(said(await answer(w, id, "accept")), REFUSED.stale);
        const again = await asked(w, field);
        assert.deepEqual([request(id).status, open(w), (await answer(w, again, "accept")).status, booking(w)[f.column]], ["expired", [again], 200, f.then(w)], field);
      }
    });

    it("an open request for a value that the booking cannot have is closed too, and does not stand in the way", async () => {
      for (const [field, value] of [["date", { date: day(-2) }], ["start_time", { start_time: "24:00" }], ["service", { service_id: world().package }]] as [string, Row][]) {
        const w = world(), id = stored(w, field, value);
        assert.deepEqual(said(await answer(w, id, "accept")), [409, "change_request_unusable"]);
        const again = await asked(w, field);
        assert.deepEqual([request(id).status, open(w), (await answer(w, again, "accept")).status], ["expired", [again], 200], field);
      }
    });

    it("a newer suggestion takes the place of an open one, and the old one cannot be accepted any more", async () => {
      const w = world(), id = await asked(w);
      assert.equal((await suggest(w, { proposedTime: "13:00", proposedLocation: "Rossio Station" })).status, 201);
      const now = await list(w);
      assert.deepEqual(now.filter((c) => c.status === "pending").map((c) => [c.changeField, c.proposedValue]).sort(), [["meeting_place", { meeting_place: "Rossio Station" }], ["start_time", { start_time: "13:00" }]]);
      assert.deepEqual([...said(await answer(w, id, "accept")), booking(w).start_time], [...REFUSED.stale, "10:00:00"]);
      const out = await Promise.all(["14:00", "15:00", "16:00"].map((proposedTime) => suggest(w, { proposedTime })));
      assert.deepEqual([out.map((r) => r.status), open(w).length], [[201, 201, 201], 2], "suggestions at once: the last one is open");
    });

    it("a stranger files nothing, also when the route did not look", async () => {
      const w = world(), ask = (who: string) => client.rpc("rab_raise_booking_change", { p_actor: who, p_booking: w.id, p_field: "start_time", p_proposed: { start_time: "12:00" } });
      assert.deepEqual([(await ask(seedUser("changestranger"))).data.outcome, open(w)], ["forbidden", []]);
      assert.deepEqual([(await ask(w.buddy)).data.outcome, open(w).length], ["ok", 1]);
    });

    it("a suggestion records the value that the booking has when it is stored, and can then be accepted", async () => {
      const w = world(), kept = (keep = { match: (at: URL) => at.pathname === "/rent_buddy_bookings" && /^id,.*rab_meeting_label/.test(at.searchParams.get("select") ?? ""), held: [] as (() => void)[] });
      const id = await asked(w), hours = await asked(w, "duration_h"), date = await asked(w, "date");
      const sent = suggest(w, { proposedTime: "13:00", proposedDurationH: 4, proposedDate: day(10) }, w.buddy);
      await until("the suggestion has read the booking", () => kept.held.length === 1); keep = null;
      for (const change of [id, hours, date]) assert.equal((await answer(w, change, "accept")).status, 200);
      kept.held[0]!();
      assert.equal((await sent).status, 201);
      const stored = open(w).map(request);
      assert.deepEqual(Object.fromEntries(stored.map((c) => [c.change_field, c.current_value])), { start_time: { start_time: "11:30:00" }, duration_h: { duration_h: 2.5 }, date: { date: day(9) } });
      for (const c of stored) assert.deepEqual(said(await answer(w, c.id, "accept", w.traveler)), [200, "accept"], c.change_field);
      assert.deepEqual([booking(w).start_time, booking(w).duration_h, booking(w).booking_date], ["13:00:00", 4, day(10)]);
    });

    it("the other person's suggestion for the same field takes its place too, and only the newer one can be accepted", async () => {
      const w = world();
      await suggest(w, { proposedTime: "13:00" }, w.buddy);
      const [first] = open(w);
      assert.equal((await suggest(w, { proposedTime: "14:00" })).status, 201);
      const [second] = open(w);
      assert.deepEqual([request(first!).status, open(w).length, request(second!).requested_by], ["expired", 1, w.traveler]);
      assert.deepEqual(said(await answer(w, first!, "accept", w.traveler)), REFUSED.stale);
      assert.deepEqual([said(await answer(w, second!, "accept")), booking(w).start_time], [[200, "accept"], "14:00:00"]);
    });

    it("an old place does not come back: of two suggested places only the newer one can be accepted", async () => {
      const w = world();
      await suggest(w, { proposedLocation: "Rossio Station" });
      const [old] = open(w);
      await suggest(w, { proposedLocation: "Cais do Sodré" });
      const [newer] = open(w);
      const out = await inTurn([() => answer(w, newer!, "accept"), () => answer(w, old!, "accept")]);
      assert.deepEqual([out.map(said), booking(w).rab_meeting_label], [[[200, "accept"], REFUSED.stale], "Cais do Sodré"]);
    });
  });

  // With `layover_constraints_enabled` the traveler is asked about bags and airport changes first, and no meeting is offered until that is answered.
  for (const asks of [false, true]) describe(`a layover booking, ${asks ? "after the question about bags" : "without the question about bags"}`, () => {
    let airport = false, was = false;
    before(async () => { was = scalar("SELECT enabled FROM feature_flags WHERE flag='layover_constraints_enabled'") === "true"; await layoverDb.setFlags({ layover_constraints_enabled: asks }); });
    after(() => layoverDb.setFlags({ layover_constraints_enabled: was }));
    /** A certified booking of one hour, made by the real checkout. */
    async function layover(): Promise<World> {
      if (!airport) {
        exec("DELETE FROM rent_buddy_city_rollouts WHERE city='Singapore'; INSERT INTO rent_buddy_city_rollouts(city,country,status) VALUES('Singapore','SG','public_mvp')");
        await seedCuratedAirport(layoverApp, layoverDb);
        airport = true;
      }
      const traveler = await layoverDb.seedUser("layovertraveler"), buddy = await layoverDb.seedUser("layoverbuddy"), profile = randomUUID();
      for (const u of [traveler, buddy]) await seedVerifiedLayoverSpecialist(layoverDb, u);
      await seedConfirmedCorridor(layoverDb, traveler.id);
      const stay = await startSession(layoverApp, traveler, { wantsToLeave: true }, { departsInH: 12 });
      if (asks) {
        const told = await layoverApp.call("PUT", `/api/airport/sessions/${stay.id}/constraints`, traveler, { baggageMode: "CARRY_ON_ONLY", recheckRequired: false, airportChangeRequired: false });
        assert.equal(told.status, 200, told.raw);
      }
      exec(`INSERT INTO rent_buddy_profiles(id,user_id,display_name,city,country,categories,status,admin_status,verified,verification_status,buddy_level,hourly_rate_usd)
        VALUES('${profile}','${buddy.id}','Synthetic specialist','Singapore','SG',ARRAY['layover'],'active','active',true,'verified','trusted',25)`);
      let start = Math.ceil(Date.now() / 60_000) * 60_000 + 3_600_000;
      while ([1, 2, 3, 4, 5, 23].includes(localHourMinute("Asia/Singapore", new Date(start)).hour)) start += 3_600_000;
      const when = new Date(start), hm = localHourMinute("Asia/Singapore", when), date = localDayString("Asia/Singapore", when);
      exec(`INSERT INTO rent_buddy_availability(buddy_id,date,is_available,time_slots) VALUES('${profile}','${date}',true,ARRAY['morning','afternoon','evening','latenight'])`);
      const made = await call(traveler.id, "/bookings", { buddyId: profile, layoverSessionId: stay.id, bookingDate: date, startTime: `${String(hm.hour).padStart(2, "0")}:${String(hm.minute).padStart(2, "0")}`,
        durationH: 1, groupSize: 1, city: "Singapore", category: "layover", notes: "I land at ten.", meetupLocation: "Public airport arrivals hall" });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      return { traveler: traveler.id, buddy: buddy.id, profile, package: "", id: made.body.booking.id };
    }
    const link = (w: World) => rows<Row>(`SELECT * FROM layover_buddy_booking_links WHERE booking_id='${w.id}'`)[0]!;
    const half = (w: World) => asked(w, "duration_h", { duration_h: 0.5 });

    it("is changed with its certified time in one step, and has one answer", async () => {
      for (const [first, second] of [["accept", "decline"], ["decline", "accept"], ["accept", "accept"]] as Decision[][]) {
        const w = await layover(), was = booking(w), id = await half(w);
        const [won, lost] = await inTurn([() => answer(w, id, first!), () => answer(w, id, second!)]);
        assert.deepEqual([said(won!), said(lost!)], [[200, first], REFUSED.decided], JSON.stringify([won, lost]));
        assert.deepEqual([booking(w), request(id).status], [{ ...was, ...(first === "accept" ? { duration_h: 0.5, updated_at: booking(w).updated_at } : {}) }, first === "accept" ? "approved" : "declined"]);
        assert.ok(request(id).responded_at < request(id).expires_at);
        await told(w, byBuddy(w, first!));
      }
    });

    it("past the deadline, or waiting for the Buddy until then, neither the booking nor its certified time is changed", async () => {
      for (const wall of [null, (w: World) => `SELECT 1 FROM rent_buddy_profiles WHERE id='${w.profile}' FOR UPDATE`, (w: World) => `SELECT 1 FROM layover_buddy_booking_links WHERE booking_id='${w.id}' FOR UPDATE`]) {
        const w = await layover(), id = await half(w), was = [booking(w), link(w)];
        let r: { status: number; body: Row };
        if (!wall) { expire(id); r = await answer(w, id, "accept"); }
        else {
          r = await afterReading(() => answer(w, id, "accept"), async () => {
            exec(`UPDATE buddy_booking_change_requests SET expires_at=clock_timestamp()+interval '4 seconds' WHERE id='${id}'`);
            const lock = await session(wall(w));
            void (async () => { await waiting(1); await lock.also(`SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))+0.05) FROM buddy_booking_change_requests WHERE id='${id}'`); await lock.commit(); })();
          });
        }
        assert.deepEqual([...said(r), booking(w), link(w), request(id).status], [...REFUSED.expired, ...was, "expired"]);
        await told(w, null);
      }
    });

    it("in time by the database's clock, an acceptance stands although the server's own clock is ahead", async () => {
      const w = await layover(), id = await half(w), real = Date.now;
      exec(`UPDATE buddy_booking_change_requests SET expires_at=clock_timestamp()+interval '1 minute' WHERE id='${id}'`);
      Date.now = () => real() + 120_000;
      let r: { status: number; body: Row };
      try { r = await answer(w, id, "accept"); } finally { Date.now = real; }
      assert.deepEqual([...said(r), booking(w).duration_h, request(id).status], [200, "accept", 0.5, "approved"], JSON.stringify(r.body));
    });

    it("other terms than the certified ones, a guard that refuses or a failed answer: all of it stays as it was", async () => {
      const w = await layover(), id = await half(w), certified = (at: URL) => at.pathname === "/layover_buddy_booking_links";
      // Certified for the hour that was read. By the time it is applied the booking has another one.
      const r = await afterReading(() => answer(w, id, "accept"), () => exec(`UPDATE rent_buddy_bookings SET start_time=start_time+interval '1 minute' WHERE id='${w.id}'`), certified);
      const was = [booking(w), link(w)];
      assert.deepEqual([...said(r), request(id).status, booking(w).duration_h], [...REFUSED.stale, "pending", 1]);
      exec(`CREATE FUNCTION fixture_answer_fails() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture: the answer cannot be stored'; END $$;
        CREATE TRIGGER fixture_answer_fails BEFORE UPDATE ON buddy_booking_change_requests FOR EACH ROW WHEN (NEW.status='approved') EXECUTE FUNCTION fixture_answer_fails()`);
      try { assert.deepEqual([...said(await answer(w, id, "accept")), booking(w), link(w), request(id).status], [409, "layover_change_not_applied", ...was, "pending"]); }
      finally { exec("DROP TRIGGER fixture_answer_fails ON buddy_booking_change_requests; DROP FUNCTION fixture_answer_fails()"); }
      // The guard of 3894 runs at the end of a transaction. Here its refusal has to undo the answer as well.
      const uncertified = await client.rpc("rab_decide_booking_change", { p_actor: w.buddy, p_booking: w.id, p_request: id, p_decision: "accept",
        p_layover: { date: was[0]!.booking_date, startTime: was[0]!.start_time, hours: 1, earliestStartsAt: link(w).earliest_start_at, endsBy: new Date(Date.parse(link(w).earliest_start_at) + 60_000).toISOString(), certification: {} } });
      assert.match(uncertified.error.message, /layover_buddy_certified_deadline/);
      assert.deepEqual([booking(w), link(w), request(id).status], [...was, "pending"]);
      await told(w, null);
      assert.deepEqual([(await answer(w, id, "accept")).status, booking(w).duration_h], [200, 0.5]);
    });

    it("without a certificate no time is changed, also when the route did not ask for one", async () => {
      const w = await layover(), id = await half(w), was = [booking(w), link(w)];
      const r = await client.rpc("rab_decide_booking_change", { p_actor: w.buddy, p_booking: w.id, p_request: id, p_decision: "accept" });
      assert.deepEqual([r.data?.outcome, booking(w), link(w), request(id).status], ["layover_not_certified", ...was, "pending"]);
    });

    it("a new place that waits for the certified time until after the deadline is refused", async () => {
      const w = await layover();
      await suggest(w, { proposedLocation: "Jewel, by the waterfall" }, w.buddy);
      const [id] = open(w), was = booking(w);
      exec(`UPDATE buddy_booking_change_requests SET expires_at=clock_timestamp()+interval '4 seconds' WHERE id='${id}'`);
      const wall = await session(`SELECT 1 FROM layover_buddy_booking_links WHERE booking_id='${w.id}' FOR UPDATE`), sent = answer(w, id!, "accept", w.traveler);
      await waiting(1);
      await wall.also(`SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))+0.05) FROM buddy_booking_change_requests WHERE id='${id}'`);
      await wall.commit();
      assert.deepEqual([...said(await sent), booking(w), request(id!).status], [...REFUSED.expired, was, "expired"]);
      await told(w, null);
    });

    it("takes the Buddy's profile for itself before the booking, so two of these do not wait for each other", async () => {
      const w = await layover(), id = await half(w), wall = await session(`SELECT 1 FROM rent_buddy_profiles WHERE id='${w.profile}' FOR SHARE`), sent = answer(w, id, "accept");
      await waiting(1);
      assert.equal(psql(`SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE NOWAIT`).stderr, "", "it does not hold the booking yet");
      await wall.commit();
      assert.deepEqual(said(await sent), [200, "accept"]);
    });

    it("an acceptance that PostgreSQL ends because a paid extra is added at the same moment is made after it", async () => {
      const w = await layover(), id = await half(w), extra = randomUUID();
      exec(`INSERT INTO rent_buddy_addons(id,buddy_id,title,price_usd,is_active,admin_approved) VALUES('${extra}','${w.profile}','Synthetic extra',10,true,true)`);
      const wall = await session(`SELECT 1 FROM rent_buddy_addons WHERE id='${extra}' FOR UPDATE`);
      await countDeadlocks();
      const added = await other(`SELECT rab_attach_booking_addons('${w.id}','${w.traveler}',ARRAY['${extra}']::uuid[])`); await waiting(1); // it has the booking
      const sent = answer(w, id, "accept"); await waiting(2); // it has the profile, and wants the booking
      const before = scalar(`SELECT total_usd FROM rent_buddy_bookings WHERE id='${w.id}'`);
      await wall.commit();
      assert.deepEqual([said(await sent), booking(w).duration_h, request(id).status], [[200, "accept"], 0.5, "approved"]);
      await added.run; await deadlocks();
      assert.equal(Number(booking(w).total_usd), Number(before) + 10);
      await told(w, byBuddy(w, "accept"));
    });

    it("no time is added to it: a longer visit is checked out again, as for a change", async () => {
      const w = await layover(), was = [booking(w), link(w)];
      exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET status='scheduled' WHERE id='${w.id}'; COMMIT;`);
      for (const who of [w.traveler, w.buddy]) for (const r of [await addTime(w, 1, who), await raise(w, "duration_h", { duration_h: was[0]!.duration_h + 1 }, who)]) assert.deepEqual(said(r), [409, "layover_checkout_required"], JSON.stringify(r.body));
      assert.deepEqual([booking(w), link(w)], [{ ...was[0], status: "scheduled" }, was[1]]);
    });

    it("an answer to a quote that PostgreSQL ends because a change is accepted at the same moment is made after it", async () => {
      const w = await layover(), id = await half(w), quoted = { ...w, id: randomUUID() }, actionKey = `quote-${quoted.id}`;
      // Only a booking that is arranged takes the lock on the schedule.
      exec(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE rent_buddy_bookings SET status='scheduled' WHERE id='${w.id}';
        INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,total_usd,status,expires_at,rab_meeting_label,rab_quote_version,rab_starts_at,rab_zone)
        VALUES('${quoted.id}','${w.profile}','${w.traveler}','Singapore','city',current_date+20,'10:00',2,40,'requested',now()+interval '40 hours','Raffles Place',1,(current_date+20+time '02:00') AT TIME ZONE 'UTC','Asia/Singapore'); COMMIT;`);
      const wall = await session(`SELECT 1 FROM rent_buddy_bookings WHERE id='${w.id}' FOR UPDATE`);
      await countDeadlocks();
      const sent = answer(w, id, "accept"); await waiting(1); // it has the profile
      const quote = call(w.buddy, `/bookings/${quoted.id}/appointment-actions`, { action: "withdraw", buddyId: w.profile, quoteVersion: 1, generation: 0, actionKey });
      await waiting(2); // it has the schedule, and wants the profile. It waits longer than the acceptance will, so it is the one that is ended
      await wall.commit();
      const [change, withdrawn] = [await sent, await quote];
      assert.deepEqual([said(change), withdrawn.status, withdrawn.body.receipt?.action], [[200, "accept"], 200, "withdraw"], JSON.stringify(withdrawn.body));
      await deadlocks();
      assert.deepEqual([booking(w).duration_h, booking(quoted).status], [0.5, "declined"]);
      assert.equal(scalar(`SELECT count(*) FROM rab_action_receipts WHERE booking_id='${quoted.id}'`), "1");
    });

    it("another place is written where the checkout put it, and needs no new certificate", async () => {
      const w = await layover(), was = link(w), old = booking(w);
      assert.equal((await suggest(w, { proposedLocation: "Jewel, by the waterfall" }, w.buddy)).status, 201);
      assert.equal((await answer(w, open(w)[0]!, "accept", w.traveler)).status, 200);
      assert.deepEqual([booking(w), link(w)], [{ ...old, notes: "Public meeting place: Jewel, by the waterfall\nI land at ten.", updated_at: booking(w).updated_at }, was]);
    });
  });

  it("the way back restores what was there, the server then refuses, and the file can be applied again", async () => {
    const shape = () => scalar(`SELECT md5(string_agg(x,E'\\n' ORDER BY x)) FROM (SELECT pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'') FROM pg_proc p WHERE pronamespace='public'::regnamespace AND prokind='f' AND proname LIKE 'rab_%'
      UNION ALL SELECT indexdef FROM pg_indexes WHERE tablename='buddy_booking_change_requests') s(x)`);
    const w = world(), id = await asked(w), after = shape();
    const refusal = () => rows<Row>("SELECT pg_get_functiondef('public.rab_change_refusal'::regproc) AS body")[0]!.body as string;
    const revised = refusal();
    assert.match(psql(BACK).stderr, /is not the text of 4467/);
    exec(PRICING_BACK);
    const original = shape();
    assert.notEqual(original, after);
    const prior = refusal();
    exec(revised);
    const mixed = shape();
    for (const sql of [PRICING, PRICING_BACK]) {
      assert.match(psql(sql).stderr, /mixed pricing definitions/);
      assert.equal(shape(), mixed);
    }
    exec(prior);
    assert.equal(shape(), original);
    exec(BACK);
    const without = shape();
    assert.notEqual(without, after);
    await installed(false);
    assert.deepEqual([...said(await answer(w, id, "accept")), booking(w).start_time, request(id).status], [503, "precondition_unavailable", "10:00:00", "pending"]);
    assert.match(psql(BACK).stderr, /4467 is not installed/);
    exec(REPAIR);
    assert.equal(shape(), original);
    exec(PRICING);
    assert.equal(shape(), after);
    await installed(true);
    assert.equal((await answer(w, id, "accept")).status, 200);
    exec(PRICING_BACK); exec(BACK);
    assert.equal(shape(), without);
    exec(REPAIR); exec(PRICING);
    assert.equal(shape(), after);
    // Another text under one of its names is of something later: neither the file nor its way back writes over it.
    for (const name of ["rab_decide_booking_change", "rab_raise_booking_change", "rab_change_is_current", "rab_change_refusal"]) {
      const rewrite = (from: string, to: string) => exec(`DO $do$ BEGIN EXECUTE replace((SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='${name}'), E'\\n${from}\\n', E'\\n${to}\\n'); END $do$`);
      rewrite("BEGIN", "BEGIN -- of something later");
      const later = shape();
      assert.notEqual(later, after, name);
      assert.match(psql(PRICING).stderr, new RegExp(`${name}\\(.*is not a text this file knows`), name);
      assert.match(psql(PRICING_BACK).stderr, new RegExp(`${name}\\(.*is not the text of 4492`), name);
      assert.equal(shape(), later, name);
      rewrite("BEGIN -- of something later", "BEGIN");
      assert.equal(shape(), after, name);
    }
  });
});

let layoverDb: PressedDb, layoverApp: PressedApp;
