/**
 * The safety exit must look like an ordinary completion to everybody else.
 *
 * Owner, 2026-12-18: "Keep safety reports confidential. Only authorized
 * administrators may see the reporter's identity and report contents."
 *
 * Two bookings get the same history. One is ended through POST .../complete, the
 * other through the safety exit, also after "I feel unsafe" and after the
 * emergency phrase. Then everything the other person, a stranger and a signed-out
 * visitor can read, or be refused, is compared: the routes are taken from the
 * API's own route table, so a new one is compared the day it is added. Only ids,
 * names and points in time are evened out; whether a time is there at all is not.
 * The chat is the booking's own (4405), as accept creates it. What the person who
 * pressed the button sees of it is compared as well: the two share that screen.
 *
 * The routes, supabase-js and PostgreSQL (with the triggers of the release
 * schema) are real; PostgREST is postgrestSqlBridge. All data is synthetic, and
 * any request to another computer is refused.
 *
 * Owner, 2026-12-19: everything that reaches the other person by itself goes out 15
 * minutes after EVERY ending, and an appointment in a service plan looks the same
 * too. So each story is compared twice, at once and after the 15 minutes, with and
 * without a service plan, before and after the booked time is over. The 15 minutes
 * are read from the row the database wrote and then shortened in the database.
 *
 * What happens to the money later is part of a story too: a date that Finance sets
 * while only Finance can see the case, then a cash report or a bank dispute that
 * both people see. An administrator can be one of the two, and is then answered
 * like the other person and not like Finance.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { specAliasRewrite } from "../../lib/specAliasRewrite.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { _setTestFetch } from "../../lib/push.js";
import { PushRetryQueue } from "../../lib/pushRetryQueue.js";
import { sendDueEndingNotices, tickOnce } from "../../lib/rentBuddyEndingNotices.js";
import { runBuddyRequestSweep } from "../../lib/rentBuddyRequestSweeper.js";
import { recoverNotificationDispatches } from "../../services/notifications/NotificationDispatch.js";
import { planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.js";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.js";
import { HAVE_DB, LOCAL_DB_URL, atEnd, exec, idList, keepFlags, keepOnlyTheseRows, rows, scalar, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 8 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
let running = 0;
let lastWork = 0;
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    running++;
    const c = await pool!.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); running--; lastWork = Date.now(); }
  },
};
/** Waits until the work that a request leaves behind has finished. */
async function quiet(ms = 150): Promise<void> {
  lastWork = Date.now();
  while (running > 0 || Date.now() - lastWork < ms) await new Promise((ok) => setTimeout(ok, 20));
}

let server: Server, origin: string, bridge: Bridge;
let reads: string[] = [];
let writes: Array<[string, string]> = [];
const people: Record<string, string> = {};
/** The switches that this process reads as "on". The stored ones belong to every suite and are not touched. */
const switchedOn = new Set(["eq.rent_buddy_enabled"]);
/** What the routes wrote into the log as an error. */
const logged: Array<{ fields: Row; text: string }> = [];
/** The three people of the story that is being told. */
let ours: string[] = [];
const realFetch = globalThis.fetch;
const realHttps = https.request;

/** GET routes left out, each with its reason. */
const NOT_READ = [
  /\/stream$/, // stays open
  /\/admin\/|^\/internal\//, // administrators only, see rentBuddySafetyReportPrivacy.test.ts
  /key-packages\/consume/, // uses the key up
  /og-image\.png$/, // a picture of the handle; the profile it is drawn from is compared
];
/** Places, weather and the like answer the same whoever asks: only answers about people, bookings and chats are read. */
const ABOUT_PEOPLE = /:|buddy|buddies|\/me\b|\/me\/|passport|stamps|appeals|payments|suggestions/;

before(async () => {
  if (!HAVE_DB) return;
  keepOnlyTheseRows("universal_stamp_catalog"); // the first award of a stamp makes its entry and a job for its picture, which goes along
  globalThis.fetch = ((input: any, init?: any) =>
    String(input?.url ?? input).startsWith(origin) ? realFetch(input, init) : Promise.reject(new Error("no other computer"))) as typeof fetch;
  https.request = (() => { throw new Error("no other computer"); }) as any;
  bridge = makeBridge(engine, { url: "https://safety-exit.invalid", tokens: () => people });
  bridge.faults.push(({ method, target, params }) =>
    method === "GET" && target === "feature_flags" && switchedOn.has(params.get("flag") ?? "")
      ? { status: 200, body: [{ flag: params.get("flag")!.slice(3), enabled: true }] } : null);
  // "People you may know" shows ten people of the whole database, in an order made from their ids.
  // The people other suites left behind would push ours out, so it chooses among ours.
  bridge.faults.push(({ method, target, params }) => {
    if (method === "GET" && target === "profiles" && params.get("select") === "id" && params.get("account_status") === "in.(active)") params.append("id", `in.(${ours.join(",")})`);
    // So do the lists of Buddies, which are counted and cut into pages.
    if (target === "rent_buddy_profiles" && (method === "GET" || method === "HEAD") && !params.has("id") && !params.has("user_id")) params.append("user_id", `in.(${ours.join(",")})`);
    return null;
  });
  _setTestServiceClient(bridge.client);
  const { default: api } = await import("../../routes/index.js");
  const walk = (router: any) => {
    for (const layer of router.stack) {
      if (layer.handle?.stack && !layer.route) walk(layer.handle);
      for (const method of layer.route ? Object.keys(layer.route.methods) : []) {
        const path = String(layer.route.path);
        if (method === "get" && ABOUT_PEOPLE.test(path) && !NOT_READ.some((x) => x.test(path))) reads.push(path);
        if (method !== "get" && path.includes("/bookings/:bookingId") && !path.includes("/admin/")) writes.push([method.toUpperCase(), path]);
      }
    }
  };
  walk(api);
  reads = [...new Set(reads)];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error(fields: Row, text: string) { logged.push({ fields, text }); }, debug() {} }; next(); });
  app.use(specAliasRewrite);
  app.use("/api", api);
  // Behind specAliasRewrite the payout routes cannot be reached at their own address (found here, not changed), so they get one of their own.
  app.use("/payments", (await import("../../routes/rentABuddyPayments.js")).createRentABuddyPaymentsRouter());
  app.use((_err: any, _req: any, res: any, _next: any) => { res.status(500).json({ error: "threw" }); });
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => { // localDb takes out what a failed test left behind
  if (!HAVE_DB) return;
  await quiet();
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool!.end();
});

/** Removes a finished story, so that the lists of all Buddies and all people show only the next one. */
const forget = (w: World) => exec(removalOf(w.booking, w.profile, [w.traveler, w.buddy, w.stranger]), { single: true });
/** Also right for a story that was not told to its end. */
function removalOf(booking: string, profile: string, cast: readonly string[]): string {
  return [
    // The records of a service plan are kept on purpose, so the tables are cleared without their guards.
    "SET LOCAL session_replication_role = replica;",
    ...["rab_finance_followups", "rab_segment_settlements", "rab_segment_decisions", "rab_cash_reports", "rab_internal_holds", "rab_served_segments", "rab_service_members", "rent_buddy_booking_payments", "rab_ending_notices"]
      .map((t) => `DELETE FROM public.${t} WHERE booking_id='${booking}';`),
    `DELETE FROM public.rab_service_plans WHERE anchor='${booking}';`,
    `DELETE FROM public.rent_buddy_monthly_payouts WHERE recipient_ref='acct_${booking}';`,
    // A party would stay without a name when the person goes. Its accounts go first: here no foreign key keeps them from losing their owner.
    `DELETE FROM public.payment_accounts WHERE owner_id IN (SELECT id FROM public.payment_parties WHERE profile_id IN (${idList(cast)}));`,
    `DELETE FROM public.payment_parties WHERE profile_id IN (${idList(cast)});`,
    "SET LOCAL session_replication_role = origin;",
    `DELETE FROM public.message_threads WHERE id=(SELECT telegraph_thread_id FROM public.rent_buddy_bookings WHERE id='${booking}');`,
    // These keep their booking: no cascade, on purpose.
    ...["rent_buddy_safety_events", "rent_buddy_support_reports", "rent_buddy_policy_flags"].map((t) => `DELETE FROM public.${t} WHERE booking_id='${booking}';`),
    `DELETE FROM public.rent_buddy_marketplace_analytics_events WHERE user_id IN (${idList(cast)}) OR buddy_id='${profile}';`,
    `DELETE FROM public.rent_buddy_bookings WHERE id='${booking}';`,
    `DELETE FROM public.rent_buddy_profiles WHERE id='${profile}';`,
    `DELETE FROM auth.users WHERE id IN (${idList(cast)});`,
  ].join("\n");
}

/** The answers about chats: lists, messages, capabilities, context. */
const ABOUT_CHATS = /\/threads|telegraph|conversation/;

interface World { traveler: string; buddy: string; stranger: string; profile: string; booking: string; thread: string; city: string; names: Array<[string, string]> }

async function call(who: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(origin + path, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  return { status: res.status, text: await res.text() };
}

/** `plan`: the booking is a date of a service plan. `over`: its three booked hours are over. `later`: what happens after the first 15 minutes; `secret`: the money is held where only Finance sees it. */
interface Shape { plan?: boolean; over?: boolean; more?: string; later?: Array<[string, (w: World, secret: boolean) => unknown]> }
async function makeWorld({ plan, over, more }: Shape = {}): Promise<World> {
  const profile = randomUUID(), booking = randomUUID(), city = `Testville${booking.slice(0, 8)}`;
  const cast: string[] = ours = [];
  atEnd(`the story of ${booking}`, () => removalOf(booking, profile, cast));
  for (const role of ["exittraveler", "exitbuddy", "exitstranger"]) cast.push(seedUser(role));
  const [traveler, buddy, stranger] = cast as [string, string, string];
  for (const id of ours) people[id] = id;
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status,completed_count) VALUES('${profile}','${buddy}','Synthetic Buddy','${city}','active','active',4);
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,duration_h,group_size,city,category,total_usd,cash_balance_usd,payment_mode,status,started_at,created_at,updated_at)
    VALUES('${booking}','${profile}','${traveler}',CURRENT_DATE,'10:00',3,1,'${city}','food',60,40,'deposit_plus_cash','in_progress',now()-interval '${over ? 4 : 1} hour',now()-interval '1 day',now()-interval '1 hour');
    ${more ? `UPDATE public.rent_buddy_bookings SET ${more} WHERE id='${booking}';` : ""}
    ${!plan ? "" : `UPDATE public.rent_buddy_bookings SET rab_quote_version=1, rab_starts_at=started_at, rab_zone='UTC', reviewed_total_minor=6000 WHERE id='${booking}';
    INSERT INTO public.rab_service_plans(id,traveler,kind,anchor,state,initial_occurrences) VALUES('${booking}','${traveler}','team','${booking}','applied',ARRAY['${booking}'::uuid]);
    INSERT INTO public.rab_service_members VALUES('${booking}','${booking}','date');`}`, { single: true });
  const thread = scalar(`SELECT public.rab_open_booking_chat('${booking}','${buddy}')->>'threadId'`)!;
  const handles = rows<Row>(`SELECT id, handle FROM public.profiles WHERE id IN ('${traveler}','${buddy}','${stranger}')`);
  const handle = (id: string) => handles.find((r) => r.id === id)!.handle as string;
  const world: World = {
    traveler, buddy, stranger, profile, booking, thread, city,
    names: [[traveler, "<traveler>"], [buddy, "<buddy>"], [stranger, "<stranger>"], [profile, "<profile>"], [booking, "<booking>"], [thread, "<thread>"],
      [city, "<city>"], [city.toLowerCase(), "<city>"], [handle(traveler), "<traveler handle>"], [handle(buddy), "<buddy handle>"], [handle(stranger), "<stranger handle>"]],
  };
  // Made on first use, which two reads side by side would both try.
  for (const who of [traveler, buddy, stranger]) await call(who, "GET", "/api/me/preferences");
  return world;
}

/** A card payment of the whole price, with the Buddy as its recipient. Answers its id. */
function paid(w: World): string {
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.payment_parties(kind,profile_id) SELECT 'user','${w.buddy}' WHERE NOT EXISTS(SELECT FROM public.payment_parties WHERE profile_id='${w.buddy}');
    INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
      commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
    SELECT gen_random_uuid(),'${w.booking}',1,'stripe','${w.booking}','acct_${w.booking}',id,'direct','succeeded','USD',6000,6000,0,0,0,600,0,0,1000,'fixture','none','PT','PT',6000 FROM public.payment_parties WHERE profile_id='${w.buddy}'`, { single: true });
  return rows<Row>(`SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id='${w.booking}'`)[0]!.id as string;
}
/** Finance, who is `w.stranger` here, says when it will look at the booking again. */
const dated = (w: World, days: number) => exec(`SELECT public.rab_finance_followup('${w.stranger}','${w.booking}',now()+interval '${days} days')`);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIME = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g;
/** The answer without ids, names and points in time. */
function even(w: World, text: string): string {
  let out = text;
  for (const [from, to] of w.names) out = out.replaceAll(from, to);
  return out.replace(UUID, "<id>").replace(TIME, "<time>").replace(/\b1[789]\d{11}\b/g, "<time>").replace(/\b[0-9a-f]{40,64}\b/g, "<digest>");
}

/** The path with this booking's own ids, or null when the route needs something a booking does not have. */
function fill(w: World, path: string, about: string): string | null {
  const handle = w.names.find(([, n]) => n === (about === w.traveler ? "<traveler handle>" : "<buddy handle>"))![0];
  const known: Record<string, string> = {
    bookingId: w.booking, buddyId: w.profile, threadId: w.thread, city: w.city,
    userId: about, personId: about, targetUserId: about, circleOwnerId: about, ownerId: about, contributorId: about, username: handle, handle,
  };
  if (/^\/users\/:id\b/.test(path)) known.id = about;
  const out = path.replace(/:([A-Za-z]+)/g, (all, name) => known[name] ?? all);
  return /[:*{]/.test(out) ? null : out;
}

/** Lists of everybody: the rows of other suites on the same database are left out, and people without a rank have no order. */
const LISTS_EVERYBODY = /^\/(buddies|users\/suggestions|rent-a-buddy\/sections|rent-a-buddy\/available-now)$/;
function onlyOurs(w: World, text: string): string {
  const rank = (v: any) => [w.traveler, w.buddy, w.stranger].findIndex((id) => JSON.stringify(v).includes(id));
  const ours = (v: any): any =>
    Array.isArray(v) ? v.filter((x) => typeof x !== "object" || w.names.some(([id]) => JSON.stringify(x).includes(id))).map(ours).sort((a, b) => rank(a) - rank(b))
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ours(x)])) : v;
  return JSON.stringify(ours(JSON.parse(text)));
}

const driven = new Set<string>();
/** Every GET answer that one person, or nobody in particular, gets. */
async function everythingReadBy(w: World, who: string | null, about: string[]): Promise<Record<string, string>> {
  const seen: Record<string, string> = {};
  const paths = new Set<string>();
  for (const route of reads) {
    for (const person of about) {
      const path = fill(w, route, person);
      if (!path) continue;
      driven.add(route);
      paths.add(`/api${path}`);
      if (path.startsWith("/rent-a-buddy/bookings/")) paths.add(`/api${path.replace("/rent-a-buddy/bookings/", "/buddy-bookings/")}`);
      if (path.startsWith("/me/buddy-bookings")) paths.add("/api/ME/buddy-bookings");
    }
  }
  // The export counts the settings rows that some of the other reads create, so it is read when they are there.
  const EXPORT = "/api/me/export";
  const queue = [...paths].filter((p) => p !== EXPORT);
  const read = async (path: string) => {
    const r = await call(who, "GET", path);
    seen[even(w, path)] = `${r.status} ${even(w, LISTS_EVERYBODY.test(path.slice(4)) ? onlyOurs(w, r.text) : r.text)}`;
  };
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let path = queue.shift(); path; path = queue.shift()) await read(path);
  }));
  await quiet();
  if (paths.has(EXPORT)) await read(EXPORT);
  await quiet();
  return seen;
}

/** One body that satisfies as many of the booking routes as possible. */
const body = (w: World, other: string) => ({
  targetUserId: other, hours: 1, confirmed: true, stayConnected: true, stops: [], reason: "other", rating: 5, body: "fine", comment: "fine",
  changeField: "start_time", proposedValue: { start_time: "11:00" }, accept: false, decision: "declined", checkinType: "check_ok", category: "other",
  details: "words", amountUsd: 5, tipUsd: 5, addons: [], message: "hello", proposedTime: "11:00", action: "view", startDate: "2027-01-02", bookingDate: "2027-01-02",
});
/** The other person presses every button a booking has, the ones that close it last. */
async function everyButton(w: World, who: string, other: string): Promise<string[]> {
  const late = (p: string) => (/traveler-confirm$/.test(p) ? 1 : /\/dispute$/.test(p) ? 2 : 0);
  const answers: string[] = [];
  for (const [method, route] of [...writes].sort((a, b) => late(a[1]) - late(b[1]))) {
    const path = fill(w, route.replace(/:(changeId|consentId)/, w.booking), other);
    if (!path) { answers.push(`${route} not driven`); continue; }
    for (const url of [path, path.replace("/rent-a-buddy/bookings/", "/buddy-bookings/")]) {
      const r = await call(who, method, `/api${url}`, body(w, other));
      answers.push(even(w, `${method} ${url} ${r.status} ${r.text}`));
    }
    await quiet(30);
  }
  await quiet();
  return answers;
}

/** The 15 minutes are over for this booking: what is due is sent, as the server does every few seconds. */
async function waited(w: World): Promise<void> {
  exec(`UPDATE public.rab_ending_notices SET available_at=now()-interval '1 second' WHERE booking_id='${w.booking}'`);
  const pass = await sendDueEndingNotices(bridge.client);
  assert.equal(pass.failed, 0);
  await quiet();
}
const waiting = (w: World) => rows<Row>(`SELECT n.*, extract(epoch FROM n.available_at-b.completed_at)::int AS after_s FROM public.rab_ending_notices n JOIN public.rent_buddy_bookings b ON b.id=n.booking_id WHERE b.id='${w.booking}' ORDER BY n.from_session DESC`);
const noticesOf = (userId: string) => rows<Row>(`SELECT event_type FROM public.notifications WHERE user_id='${userId}' ORDER BY event_type`).map((n) => n.event_type as string);
const messagesIn = (w: World) => rows<Row>(`SELECT subtype FROM public.messages WHERE thread_id='${w.thread}' ORDER BY created_at, id`).map((m) => m.subtype as string);

type Person = "traveler" | "buddy";
/** Everything everybody else can read or be refused, after a session of this history. */
async function story(ender: Person, signals: string[], ending: "complete" | "safety/end-early", shape: Shape = {}) {
  const w = await makeWorld(shape);
  const me = w[ender], other = ender === "traveler" ? w.buddy : w.traveler;
  const on = (p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
  for (const signal of signals) assert.equal((await call(me, "POST", on(signal), { details: "he would not let me leave" })).status, 200);
  const ended = await call(me, "POST", on(ending), ending === "complete" ? {} : { reason: "unsafe_behavior" });
  assert.equal(ended.status, 200, ended.text);
  await quiet();
  const both = [w.traveler, w.buddy];
  const own = async () => Object.fromEntries(Object.entries(await everythingReadBy(w, me, [other])).filter(([path]) => ABOUT_CHATS.test(path)));
  const seen: Record<string, unknown> = { "the other person, at once": await everythingReadBy(w, other, [me]) };
  seen["the chat of the person who ended it"] = await own();
  // What a message or a notice would have shown, also where no route reads it.
  seen["sent at once"] = { notices: noticesOf(other).join(), messages: messagesIn(w).join(), waiting: JSON.stringify(waiting(w).map((n) => [n.ended_status, n.from_session, Math.abs(n.after_s - 900) <= 5])) };
  await waited(w);
  seen["sent after 15 minutes"] = { notices: noticesOf(other).join(), messages: messagesIn(w).join(), waiting: JSON.stringify(waiting(w)) };
  for (const [what, happens] of shape.later ?? []) {
    await happens(w, ending !== "complete");
    await quiet();
    seen[`the other person, ${what}`] = await everythingReadBy(w, other, [me]);
    const mine = await call(me, "GET", on("segment-settlement")); // the same account of the money for both
    seen[`the person who ended it, ${what}`] = { "segment-settlement": even(w, `${mine.status} ${mine.text}`) };
  }
  seen["the other person"] = await everythingReadBy(w, other, [me]);
  seen["a stranger"] = await everythingReadBy(w, w.stranger, both);
  seen["a signed-out visitor"] = await everythingReadBy(w, null, both);
  seen["the other person's buttons"] = await everyButton(w, other, me);
  await waited(w); // the traveller's confirmation, which is one of the buttons
  seen["the other person, afterwards"] = await everythingReadBy(w, other, [me]);
  seen["the chat of the person who ended it, afterwards"] = await own();
  // 'Delete for me', and back through the booking.
  const back: string[] = [];
  for (const who of [other, me]) for (const path of [`/api/threads/${w.thread}/leave`, on("thread"), `/api/threads/${w.thread}/messages`, "/api/me/threads"]) {
    const r = await call(who, /messages$|me\/threads$/.test(path) ? "GET" : "POST", path);
    back.push(even(w, `${who === me ? "ender" : "other"} ${path} ${r.status} ${r.text}`));
  }
  seen["leaving the chat and coming back"] = { ...back };
  forget(w);
  return seen as Record<string, Record<string, string>>;
}

/** Names what differs, so that a failure reads as a list of leaks. */
function differences(a: Record<string, Record<string, string>>, b: typeof a): string[] {
  const out: string[] = [];
  for (const who of Object.keys(a)) for (const at of new Set([...Object.keys(a[who]!), ...Object.keys(b[who]!)])) {
    const x = a[who]![at] ?? "(none)", y = b[who]![at] ?? "(none)";
    if (x === y) continue;
    let i = 0; while (x[i] === y[i]) i++;
    out.push(`${who}: ${at}\n  completed:   …${x.slice(Math.max(0, i - 80), i + 160)}\n  safety exit: …${y.slice(Math.max(0, i - 80), i + 160)}`);
  }
  return out;
}

describe("a session ended through the safety exit, and one completed normally", { skip }, () => {
  for (const ender of ["traveler", "buddy"] as const) {
    describe(`by the ${ender}`, () => {
      let ordinary: Awaited<ReturnType<typeof story>>;
      before(async () => { if (HAVE_DB) ordinary = await story(ender, [], "complete"); });

      it("the comparison looks at what it should", () => {
        const theirs = ordinary["the other person"]!, status = ender === "traveler" ? "completed" : "completed_pending_traveler_confirmation";
        assert.match(theirs["/api/buddy-bookings/<booking>"]!, new RegExp(`^200 .*"status":"${status}"`));
        const first = ordinary["the other person, at once"]!;
        assert.match(first["/api/buddy-bookings/<booking>"]!, new RegExp(`^200 .*"status":"${status}"`), "the status itself is not delayed");
        assert.doesNotMatch(JSON.stringify(first), /Booking completed|Session finished|booking_card|rent_buddy\.booking_|passport\.stamp_earned/);
        assert.deepEqual(ordinary["sent at once"], { notices: "", messages: "", waiting: JSON.stringify([[status, true, true]]) });
        assert.equal(ordinary["sent after 15 minutes"]!.waiting, "[]");
        assert.match(theirs["/api/threads/<thread>/messages"]!, ender === "traveler" ? /Booking completed/ : /Session finished!/);
        assert.match(theirs["/api/threads/<thread>/messages"]!, /booking_card/);
        assert.match(theirs["/api/me/notifications"]!, ender === "traveler" ? /rent_buddy\.booking_completed/ : /rent_buddy\.booking_pending_confirmation/);
        const chat = ordinary["the chat of the person who ended it"]!;
        assert.match(chat["/api/me/threads"]!, /"threadType":"rent_buddy_booking"/);
        for (const path of ["messages", "capabilities"]) assert.match(chat[`/api/threads/<thread>/${path}`]!, /^200 /);
        assert.equal(Object.values(ordinary["leaving the chat and coming back"]!).filter((r) => / 200 /.test(r)).length, 8);
        for (const who of ["a stranger", "a signed-out visitor"]) assert.match(ordinary[who]!["/api/rent-a-buddy/buddies/<profile>"]!, /"completedBookings":5/);
        for (const route of ["/rent-a-buddy/bookings/:bookingId/events", "/rent-a-buddy/bookings/:bookingId/segment-settlement", "/me/buddy-requests", "/me/buddy-bookings",
          "/rent-a-buddy/dashboard", "/me/threads", "/users/:username/passport", "/stamps/user/:userId", "/compass/me/context"]) assert.ok(driven.has(route), route);
        const buttons = Object.values(ordinary["the other person's buttons"]!);
        for (const button of ["tag-consent 201", "complete 409", "confirm-cash 200", "review 409", "support/report 201", `traveler-confirm ${ender === "traveler" ? 403 : 200}`]) {
          assert.ok(buttons.some((b) => b.includes(`${button} `)), button);
        }
        assert.deepEqual(buttons.filter((b) => b.endsWith("not driven")), []);
      });
      it("two normal completions give equal answers (control)", async () => {
        assert.deepEqual(differences(ordinary, await story(ender, [], "complete")), []);
      });
      const histories: string[][] = [[], ["safety/feel-unsafe"], ...(ender === "traveler" ? [["safety/emergency-phrase", "safety/feel-unsafe"]] : [])];
      for (const signals of histories) {
        it(`the safety exit${signals.length ? ` after ${signals.join(" and ")}` : ""}: nobody else can tell`, async () => {
          assert.deepEqual(differences(ordinary, await story(ender, signals, "safety/end-early")), []);
        });
      }
      for (const [name, shape] of [["after the booked time", { over: true }], ["in a service plan, before its booked time is over", { plan: true }], ["in a service plan, after its booked time", { plan: true, over: true }]] as const) {
        it(`${name}: nobody else can tell either`, async () => {
          const usual = await story(ender, [], "complete", shape);
          const theirs = usual["the other person"]!, plans = theirs["/api/rent-a-buddy/bookings/<booking>/service-plans"]!, money = theirs["/api/rent-a-buddy/bookings/<booking>/segment-settlement"]!;
          if ("plan" in shape) {
            assert.match(plans, /^200 .*"agreedMinor":/, "the plan itself is compared");
            assert.match(money, "over" in shape ? /"state":"cash_reports_open".*"dueMinor":6000|"dueMinor":6000.*"state":"cash_reports_open"/ : /"state":"decision_required"/);
          }
          assert.deepEqual(differences(usual, await story(ender, ["safety/feel-unsafe"], "safety/end-early", shape)), []);
        });
      }
    });
  }

  // The low finding of the review (a bank dispute after the hold) and the medium one (a cash report during it).
  const cash = async (w: World) => {
    const r = await call(w.buddy, "POST", `/api/rent-a-buddy/bookings/${w.booking}/cash-reports`, { transferId: randomUUID(), revision: 1, amountMinor: 1000, currency: "USD", direction: "to_buddy" });
    assert.equal(r.status, 200, r.text);
  };
  const disputed = (w: World) => exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_booking_payments SET state='disputed' WHERE booking_id='${w.booking}'`, { single: true });
  const secretly = (w: World, secret: boolean) => { if (secret) { dated(w, 2); assert.equal(hold(w)!.released_at, null); } };
  const hold = (w: World) => rows<Row>(`SELECT released_at, shown_update FROM public.rab_internal_holds WHERE booking_id='${w.booking}'`)[0];
  for (const [name, first, happens] of [
    ["a cash report while Finance holds the money", secretly, cash],
    ["a bank dispute while Finance holds the money", secretly, disputed],
    ["a bank dispute after Finance let the money go", (w: World, secret: boolean) => {
      secretly(w, secret);
      if (secret) exec(`SELECT public.rab_decide_segment('${w.stranger}','${w.booking}',6000,'in order')`);
    }, disputed],
  ] as const) {
    it(`${name}: both people see only a date that was set for it`, async () => {
      const shape: Shape = { plan: true, over: true, later: [
        ["after Finance looked at it", (w, secret) => { paid(w); return first(w, secret); }],
        ["after they could see a case", happens],
        ["after Finance set a date for it", (w) => dated(w, 3)],
        ["after Finance moved the date", (w) => dated(w, 4)],
      ] };
      const usual = await story("traveler", [], "complete", shape);
      const date = (when: string) => /"nextUpdate":("<time>"|null)/.exec(usual[`the other person, ${when}`]!["/api/rent-a-buddy/bookings/<booking>/segment-settlement"]!)?.[1];
      assert.deepEqual([date("after Finance looked at it"), date("after they could see a case"), date("after Finance set a date for it"), date("after Finance moved the date")], ["null", "null", '"<time>"', '"<time>"']);
      assert.deepEqual(differences(usual, await story("traveler", ["safety/feel-unsafe"], "safety/end-early", shape)), []);
    });
  }

  it("the date itself: the one set for the case, never an earlier one, also when Finance lowers the amount", async () => {
    const date = (w: World) => rows<Row>(`SELECT round(extract(epoch FROM (public.rab_party_segment_status('${w.booking}')->>'nextUpdate')::timestamptz-now())/86400)::int AS days`)[0]!.days;
    const exited = async () => {
      const w = await makeWorld({ plan: true, over: true });
      assert.equal((await call(w.traveler, "POST", `/api/rent-a-buddy/bookings/${w.booking}/safety/end-early`, {})).status, 200);
      await quiet();
      return w;
    };
    const w = await exited();
    dated(w, 2); assert.equal(date(w), null);
    await cash(w); assert.equal(date(w), null);
    dated(w, 3); assert.equal(date(w), 3);
    forget(w);
    const lowered = await exited();
    dated(lowered, 2);
    exec(`SELECT public.rab_decide_segment('${lowered.stranger}','${lowered.booking}',4000,'less')`);
    assert.equal(date(lowered), null, "set when only Finance could see the case");
    dated(lowered, 5); assert.equal(date(lowered), 5);
    forget(lowered);
  });

  it("a night out after which both stay in touch: nobody else can tell either", async () => {
    const more = "category='nightlife', stay_connected_traveler=true, stay_connected_buddy=true";
    // The stamp for such a night is switched off in the release; a missing one must be noticed all the same. The
    // other one is off here: two are given at the same moment, so their order is different each time.
    const NIGHT = "slug IN ('nightlife_guide','first_buddy_hosted')";
    const was = rows<Row>(`SELECT slug, is_active FROM public.stamp_definitions WHERE ${NIGHT}`);
    exec(`UPDATE public.stamp_definitions SET is_active=(slug='nightlife_guide') WHERE ${NIGHT}`);
    switchedOn.add("eq.stamp_system_v2_enabled");
    try {
      const ordinary = await story("traveler", [], "complete", { more });
      assert.match(JSON.stringify(ordinary["the other person"]), /nightlife_guide/);
      assert.deepEqual(differences(ordinary, await story("traveler", [], "safety/end-early", { more })), []);
    } finally { switchedOn.delete("eq.stamp_system_v2_enabled"); for (const d of was) exec(`UPDATE public.stamp_definitions SET is_active=${d.is_active} WHERE slug='${d.slug}'`); }
  });

  it("a session the Buddy left, decided for the traveller, is taken back like any completion", async () => {
    const admin = seedUser("exitadmin");
    people[admin] = admin;
    exec(`SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role='admin' WHERE id='${admin}'`, { single: true });
    const counted = async (ending: string) => {
      const w = await makeWorld();
      const on = (p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
      const count = () => rows<Row>(`SELECT completed_count FROM public.rent_buddy_profiles WHERE id='${w.profile}'`)[0]!.completed_count;
      const seen = [count()];
      for (const [who, path, sent] of [[w.buddy, on(ending), {}], [w.traveler, on("dispute"), { reason: "route_violation" }],
        [admin, `/api/rent-a-buddy/admin/bookings/${w.booking}/resolve-dispute`, { resolution: "refund", favorTraveler: true }]] as const) {
        const r = await call(who, "POST", path, sent);
        assert.equal(r.status, 200, `${path} ${r.text}`);
        await quiet();
        seen.push(count());
      }
      exec(`DELETE FROM public.rent_buddy_admin_actions WHERE admin_id='${admin}'`);
      forget(w);
      return seen;
    };
    assert.deepEqual([await counted("complete"), await counted("safety/end-early")], [[4, 5, 5, 4], [4, 5, 5, 4]]);
    exec(`DELETE FROM auth.users WHERE id='${admin}'`);
  });

  it("the event of a cash dispute names its row, so an old report with the same reason is never shown for it", async () => {
    const w = await makeWorld();
    const old = randomUUID();
    const r = await call(w.traveler, "POST", `/api/rent-a-buddy/bookings/${w.booking}/confirm-cash`, { confirmed: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(JSON.parse(r.text).disputed, true);
    await quiet();
    const [real] = rows<Row>(`SELECT id FROM public.rent_buddy_disputes WHERE booking_id='${w.booking}'`);
    assert.equal(rows<Row>(`SELECT metadata FROM public.buddy_booking_events WHERE booking_id='${w.booking}' AND event='dispute_opened'`)[0]!.metadata.dispute_id, real!.id);
    exec(`SET LOCAL session_replication_role = replica; INSERT INTO public.rent_buddy_disputes(id,booking_id,raised_by,reason,created_at) VALUES('${old}','${w.booking}','${w.traveler}','cash_balance_disagreement',now()+interval '1 minute')`, { single: true });
    const seen = await call(w.buddy, "GET", `/api/rent-a-buddy/bookings/${w.booking}/dispute`);
    assert.equal(JSON.parse(seen.text).dispute.id, real!.id);
    forget(w);
  });

  it("pressing both buttons, from both sides, again and again, ends the session once and tells it once", async () => {
    const w = await makeWorld();
    const on = (p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
    const buttons = [["traveler", "safety/end-early"], ["traveler", "complete"], ["buddy", "safety/end-early"], ["buddy", "complete"], ["traveler", "safety/end-early"]] as const;
    const press = () => Promise.all(buttons.map(async ([who, what]) => ({ who, what, status: (await call(w[who], "POST", on(what), what === "complete" ? undefined : {})).status })));
    const answers = [...await press(), ...await press()];
    await quiet();
    // One of them ended the session. Who ended it, and presses "Complete" as well or again, hears that it has ended, and nobody else does.
    const heard = answers.filter((r) => r.status === 200), ended = answers.filter((r) => r.status !== 200);
    assert.equal(new Set(heard.map((r) => r.who)).size, 1, JSON.stringify(answers));
    assert.ok(heard.filter((r) => r.what !== "complete").length <= 1 && ended.every((r) => r.status === 409 && !(r.what === "complete" && r.who === heard[0]!.who)), JSON.stringify(answers));
    assert.equal(waiting(w).length, 1);
    assert.deepEqual([messagesIn(w), noticesOf(w.traveler), noticesOf(w.buddy)], [[], [], []]);
    await Promise.all([waited(w), waited(w)]);
    assert.equal(rows(`SELECT id FROM public.messages WHERE thread_id='${w.thread}'`).length, 2);
    assert.equal(rows(`SELECT id FROM public.notifications WHERE user_id IN ('${w.traveler}','${w.buddy}') AND event_type LIKE 'rent_buddy.%'`).length, 1);
    assert.equal(rows(`SELECT id FROM public.buddy_booking_events WHERE booking_id='${w.booking}'`).length, 1);
    assert.equal(rows<Row>(`SELECT completed_count FROM public.rent_buddy_profiles WHERE id='${w.profile}'`)[0]!.completed_count, 5);
    forget(w);
  });
});

describe("what the two people are told after an ending waits 15 minutes", { skip }, () => {
  const on = (w: World, p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
  const press = async (w: World, who: Person, what: string, sent: unknown = {}) => {
    const r = await call(w[who], "POST", on(w, what), sent);
    assert.equal(r.status, 200, `${what}: ${r.text}`);
    await quiet();
  };
  const told = (w: World) => ({ traveler: noticesOf(w.traveler).filter((n) => n.startsWith("rent_buddy.")), buddy: noticesOf(w.buddy).filter((n) => n.startsWith("rent_buddy.")), chat: messagesIn(w) });
  const nothing = { traveler: [], buddy: [], chat: [] };
  const inInbox = (w: World) => rows(`SELECT user_id FROM public.message_thread_members WHERE thread_id='${w.thread}' AND archived_at IS NULL`).length;
  const closeWindow = (w: World) => exec(`UPDATE public.rent_buddy_bookings SET dispute_window_expires_at=now()-interval '1 minute' WHERE id='${w.booking}'`);
  const booked = (w: World) => rows<Row>(`SELECT * FROM public.rent_buddy_bookings WHERE id='${w.booking}'`)[0]!;

  it("to the second, whichever way the booking ended, also when the sweep ended it", async () => {
    const byTraveler = { traveler: [], buddy: ["rent_buddy.booking_completed"], chat: ["rent_buddy_completed", "booking_status_completed"] };
    const byBuddy = { traveler: ["rent_buddy.booking_pending_confirmation"], buddy: [], chat: ["rent_buddy_pending_confirmation", "booking_status_completed_pending_traveler_confirmation"] };
    const waits: number[] = [];
    const wait = (w: World, reached: string, fromSession: boolean) => {
      const [row, ...more] = rows<Row>(`SELECT n.*, extract(epoch FROM n.available_at-b.updated_at)::float8 AS wait_s FROM public.rab_ending_notices n JOIN public.rent_buddy_bookings b ON b.id=n.booking_id WHERE b.id='${w.booking}'`);
      assert.deepEqual([more.length, row?.ended_status, row?.from_session], [0, reached, fromSession]);
      assert.deepEqual(Object.keys(row!).sort(), ["attempts", "available_at", "booking_id", "ended_status", "from_session", "id", "lease", "told", "wait_s"], "the row has nowhere to say how it ended");
      waits.push(row!.wait_s);
    };
    for (const [who, how] of [["traveler", "complete"], ["traveler", "safety/end-early"], ["buddy", "complete"], ["buddy", "safety/end-early"]] as const) {
      const w = await makeWorld();
      await press(w, who, how);
      wait(w, who === "traveler" ? "completed" : "completed_pending_traveler_confirmation", true);
      assert.equal((await sendDueEndingNotices(bridge.client)).failed, 0);
      assert.deepEqual([told(w), inInbox(w)], [nothing, 2], "nothing before its time");
      await waited(w);
      const first = who === "traveler" ? byTraveler : byBuddy;
      assert.deepEqual([told(w), inInbox(w)], [first, who === "traveler" ? 0 : 2], `${who} ${how}`);
      const written = rows<Row>(`SELECT sender_id, msg_type, body FROM public.messages WHERE thread_id='${w.thread}' ORDER BY created_at`);
      assert.deepEqual(written.map((m) => [m.sender_id, m.msg_type]), [[w[who], "system"], [w[who], "booking_card"]]);
      const card = JSON.parse(written[1]!.body);
      assert.deepEqual([card.booking_id, card.status], [w.booking, who === "traveler" ? "completed" : "completed_pending_traveler_confirmation"]);
      const [notice] = rows<Row>(`SELECT source_id, action_url, metadata FROM public.notifications WHERE user_id='${w[who === "traveler" ? "buddy" : "traveler"]}' AND event_type LIKE 'rent_buddy.%'`);
      assert.deepEqual([notice!.source_id, notice!.action_url], [w.booking, `/rent-a-buddy/bookings/${w.booking}`]);
      if (who === "buddy") {
        // The two ways in which such a booking is closed, one after each way of ending it.
        if (how === "complete") await press(w, "traveler", "traveler-confirm");
        else { closeWindow(w); await runBuddyRequestSweep(bridge.client); await quiet(); }
        assert.equal(booked(w).status, "completed");
        wait(w, "completed", false);
        assert.equal((await sendDueEndingNotices(bridge.client)).failed, 0);
        assert.deepEqual(told(w), first, "nothing before its time");
        await waited(w);
        const done = "rent_buddy.booking_completed";
        assert.deepEqual([told(w), inInbox(w)], how === "complete"
          ? [{ traveler: first.traveler, buddy: [done], chat: [...first.chat, "rent_buddy_completed"] }, 0]
          : [{ traveler: [done, ...first.traveler], buddy: [done], chat: first.chat }, 2]);
      }
      assert.deepEqual(waiting(w), []);
      forget(w);
    }
    assert.equal(waits.length, 6);
    for (const s of waits) assert.ok(Math.abs(s - 900) < 2, `the six waits: ${waits.join(", ")}`);
  });

  it("is sent once: by two servers together, and after a server that stopped half-way", async () => {
    const w = await makeWorld();
    await press(w, "traveler", "safety/end-early");
    let refuse = true;
    const fault = ({ target }: { target: string }) => (refuse && target === "rpc/notification_insert_unless_duplicate" ? { status: 500, body: { code: "57P01", message: "the server stops" } } : null);
    bridge.faults.push(fault);
    exec(`UPDATE public.rab_ending_notices SET available_at=now()-interval '1 second' WHERE booking_id='${w.booking}'`);
    assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 0, failed: 1 });
    assert.deepEqual([told(w).buddy, told(w).chat.length, waiting(w).length], [[], 2, 1], "the chat was written, the notice was not, and the row is still there");
    assert.equal(inInbox(w), 2, "the chat is filed away when everything else is done");
    refuse = false;
    assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 0, failed: 0 }, "the row is leased for two minutes");
    exec(`UPDATE public.rab_ending_notices SET available_at=now()-interval '1 second' WHERE booking_id='${w.booking}'`);
    const passes = await Promise.all([1, 2, 3].map(() => sendDueEndingNotices(bridge.client)));
    await quiet();
    assert.equal(passes.reduce((n, p) => n + p.handled, 0), 1);
    assert.deepEqual([told(w).buddy, told(w).chat.length, waiting(w).length], [["rent_buddy.booking_completed"], 2, 0]);
    bridge.faults.splice(bridge.faults.indexOf(fault), 1);
    forget(w);
  });

  it("is dropped or corrected when the booking has changed in the meantime", async () => {
    const changed = async (who: Person, change: (w: World) => Promise<void> | void, expected: object, members?: number) => {
      const w = await makeWorld();
      await press(w, who, "safety/end-early");
      await change(w);
      await waited(w);
      const now = told(w);
      assert.deepEqual([{ ...now, chat: now.chat.sort() }, waiting(w)], [{ ...nothing, ...expected }, []]); // a dispute writes its card and its message side by side
      if (members !== undefined) assert.equal(inInbox(w), members);
      forget(w);
    };
    const set = (sql: string) => (w: World) => { exec(`SET LOCAL session_replication_role = replica; ${sql.replaceAll("$id", w.booking).replaceAll("$traveler", w.traveler).replaceAll("$buddy", w.buddy)}`, { single: true }); };
    const done = ["rent_buddy.booking_completed"], chat = ["booking_status_completed", "rent_buddy_completed"];
    // The traveller disputes. The Buddy hears of the dispute at once, as always, and of nothing else.
    await changed("buddy", (w) => press(w, "traveler", "dispute", { reason: "other", details: "words" }), { buddy: ["rent_buddy.dispute_opened"], chat: ["booking_status_disputed", "rent_buddy_disputed"] }, 2);
    // The ending was taken back.
    await changed("traveler", set("UPDATE public.rent_buddy_bookings SET status='cancelled' WHERE id='$id'"), {}, 2);
    // The traveller has confirmed already: nobody asks for it any more.
    await changed("buddy", (w) => press(w, "traveler", "traveler-confirm"), { buddy: done, chat: ["rent_buddy_completed"] }, 0);
    // Both chose to stay in touch after the end: the chat stays in the inbox.
    await changed("traveler", set("UPDATE public.rent_buddy_bookings SET stay_connected_traveler=true, stay_connected_buddy=true WHERE id='$id'"), { buddy: done, chat }, 2);
    // Deleted accounts: the person themselves is told nothing, and nothing is written in their name.
    await changed("traveler", set("UPDATE public.profiles SET account_status='deleted' WHERE id='$buddy'"), { chat });
    await changed("traveler", set("UPDATE public.profiles SET account_status='deleted' WHERE id='$traveler'"), { buddy: done });
    // A block right after the exit changes nothing, or its absence would tell the Buddy about it.
    await changed("traveler", set("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES('$traveler','$buddy')"), { buddy: done, chat }, 0);
    const w = await makeWorld();
    await press(w, "traveler", "safety/end-early");
    forget(w);
    assert.deepEqual(rows(`SELECT id FROM public.rab_ending_notices WHERE booking_id='${w.booking}'`), [], "it goes with its booking");
  });

  it("holds the money of a safety exit in a service plan where only Finance can see it", async () => {
    const finance = async (w: World) => rows<Row>(`SELECT q FROM public.rab_finance_queue() q WHERE q->>'id'='${w.booking}'`).map((r) => r.q.internal_hold as boolean);
    const decide = (w: World, due: number) => rows<Row>(`SELECT public.rab_decide_segment('${w.stranger}','${w.booking}',${due},'looked at it') AS s`)[0]!.s as Row;
    const store = supabaseBookingPaymentStore(bridge.client);
    const lastMonth = new Date(Date.now() - 32 * 86_400_000).toISOString();
    const ended = async (how: string) => {
      const w = await makeWorld({ plan: true, over: true });
      const payment = paid(w);
      await press(w, "traveler", how);
      exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET completed_at='${lastMonth}',dispute_window_expires_at='${lastMonth}' WHERE id='${w.booking}'`, { single: true });
      const plan = async () => {
        const deps = { store, now: () => new Date(), newId: randomUUID, personVerified: async () => "verified",
          provider: { id: "stripe", validateRecipient: async (ref: string) => ({ status: "ok", value: { recipientRef: ref, onboarding: "verified", payoutsEnabled: true } }) } };
        const r = await planMonthlyPayouts(deps as any, { minimumByCurrency: { USD: 100 } }, lastMonth.slice(0, 7));
        assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
        return (r.body.ineligible as Row[]).find((x) => x.paymentId === payment)?.reason ?? rows<Row>(`SELECT payout_id IS NOT NULL AS planned FROM public.rent_buddy_booking_payments WHERE id='${payment}'`)[0]!.planned;
      };
      return { w, payment, plan };
    };

    const usual = await ended("complete");
    assert.deepEqual([await finance(usual.w), await usual.plan()], [[], true], "control: an ordinary ending at that time is paid");
    forget(usual.w);

    const kept = await ended("safety/end-early");
    const aboutIt = async () => Object.fromEntries(Object.entries(await everythingReadBy(kept.w, kept.w.buddy, [kept.w.traveler])).filter(([path]) => /buddy|payments|notifications|threads/.test(path)));
    const before = await aboutIt();
    assert.match(before["/api/rent-a-buddy/bookings/<booking>/segment-settlement"]!, /"cash_reports_open"/);
    assert.deepEqual([await finance(kept.w), await kept.plan()], [[true], "segment_settlement_review"]);
    assert.throws(() => exec(`UPDATE public.rent_buddy_booking_payments SET payout_id='${randomUUID()}' WHERE id='${kept.payment}'`), /segment_payment_review_required/, "also for a server that does not ask");
    exec(`SELECT public.rab_finance_followup('${kept.w.stranger}','${kept.w.booking}',now()+interval '2 days')`);
    assert.deepEqual([decide(kept.w, 6000).state, decide(kept.w, 6000).state], ["released", "released"], "pressing twice is one decision");
    assert.deepEqual(differences({ buddy: before }, { buddy: await aboutIt() }), [], "the Buddy never sees that there was a hold");
    assert.deepEqual([await finance(kept.w), await kept.plan()], [[], true]);
    forget(kept.w);

    const lowered = await ended("safety/end-early");
    assert.throws(() => decide(lowered.w, 6001), /segment_terms_changed/);
    assert.equal(decide(lowered.w, 4000).state, "refund_due");
    assert.deepEqual([await finance(lowered.w), await lowered.plan(), booked(lowered.w).rab_settlement_hold], [[false], "segment_settlement_review", true], "from here it is the review that both can see");
    const theirs = JSON.parse((await call(lowered.w.buddy, "GET", on(lowered.w, "segment-settlement"))).text).statement;
    assert.deepEqual([theirs.dueMinor, theirs.refundDueMinor], [4000, 2000]);
    forget(lowered.w);
  });
});

describe("an administrator who is one of the two people", { skip }, () => {
  const admins: string[] = [];
  const administrator = (id: string) => { exec(`SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role='admin' WHERE id='${id}'`, { single: true }); admins.push(id); };
  /** The only administrators this process sees: the other suites leave theirs behind on the same database. */
  let active: string[] = [];
  const onlyThese = ({ method, target, params }: { method: string; target: string; params: URLSearchParams }) =>
    method === "GET" && target === "profiles" && params.get("role") === "eq.admin"
      ? { status: 200, body: active.map((id) => ({ id, account_status: "active", user_account_states: [] })) } : null;
  before(() => { if (HAVE_DB) bridge.faults.push(onlyThese); });
  after(() => {
    if (!HAVE_DB) return;
    bridge.faults.splice(bridge.faults.indexOf(onlyThese), 1);
    exec(`SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role='user' WHERE id IN (${admins.map((a) => `'${a}'`).join(",")})`, { single: true });
  });

  const lastMonth = new Date(Date.now() - 32 * 86_400_000).toISOString();
  const base = "/api/rent-a-buddy/admin/segment-settlements";
  /** A paid session of last month that the other person ended, and who the administrator is. */
  async function session(side: Person, how: "complete" | "safety/end-early"): Promise<{ w: World; payment: string; admin: string }> {
    const w = await makeWorld({ plan: true, over: true });
    const payment = paid(w);
    const ended = await call(side === "buddy" ? w.traveler : w.buddy, "POST", `/api/rent-a-buddy/bookings/${w.booking}/${how}`, {});
    assert.equal(ended.status, 200, ended.text);
    await quiet();
    exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET completed_at='${lastMonth}',dispute_window_expires_at='${lastMonth}' WHERE id='${w.booking}'`, { single: true });
    administrator(w[side]);
    return { w, payment, admin: w[side] };
  }
  /** What Finance's screens say to this administrator about this booking. */
  async function asked({ w, payment }: { w: World; payment: string }, who: string) {
    const list = await call(who, "GET", base);
    assert.equal(list.status, 200, list.text);
    const plan = await call(who, "POST", "/payments/admin/rent-a-buddy/payouts/plan", { period: lastMonth.slice(0, 7) });
    assert.equal(plan.status, 200, plan.text);
    const steps: string[] = [];
    for (const [method, path, sent] of [
      ["GET", "/evidence", undefined], ["POST", "/followup", { nextUpdate: new Date(Date.now() + 86_400_000).toISOString() }],
      ["POST", "/payout-responsibility", { paymentId: payment, payoutId: randomUUID(), revision: 1, disposition: "unresolved", reference: "seen" }],
      ["POST", "", { dueMinor: 6000, reference: "in order" }],
    ] as const) {
      const r = await call(who, method, `${base}/${w.booking}${path}`, sent);
      steps.push(even(w, `${method} ${path} ${r.status} ${r.text}`));
    }
    return {
      listed: (JSON.parse(list.text) as Row[]).filter((c) => c.id === w.booking).map((c) => c.internal_hold),
      unpaid: (JSON.parse(plan.text).ineligible as Row[]).filter((i) => i.paymentId === payment).map((i) => i.reason),
      steps,
    };
  }
  const open = (w: World) => rows(`SELECT 1 FROM public.rab_internal_holds WHERE booking_id='${w.booking}' AND released_at IS NULL`).length;

  for (const side of ["buddy", "traveler"] as const) {
    it(`as the ${side}: the hold is nowhere, and it cannot be released; a colleague sees it and decides`, async () => {
      const usual = await session(side, "complete");
      active = [usual.admin];
      const ordinary = await asked(usual, usual.admin);
      assert.deepEqual([ordinary.listed, ordinary.unpaid], [[], []]);
      assert.deepEqual(ordinary.steps.map((s) => / 404 /.test(s)), [true, true, true, true], "also where Finance has no case: a 404 only for a case would be the sign");
      forget(usual.w);

      const exit = await session(side, "safety/end-early");
      const colleague = seedUser("exitcolleague");
      people[colleague] = colleague;
      administrator(colleague);
      active = [exit.admin, colleague];
      assert.deepEqual(await asked(exit, exit.admin), ordinary);
      assert.equal(open(exit.w), 1, "still held");
      assert.deepEqual(rows(`SELECT 1 FROM public.rab_finance_followups WHERE booking_id='${exit.w.booking}'`), []);

      const theirs = await asked(exit, colleague);
      assert.deepEqual([theirs.listed, theirs.unpaid], [[true], ["segment_settlement_review"]]);
      assert.match(theirs.steps[0]!, /^GET \/evidence 200 /);
      assert.match(theirs.steps[1]!, /followup 200 /);
      assert.match(theirs.steps[3]!, / 200 .*"state":"released"/);
      assert.equal(open(exit.w), 0);
      forget(exit.w);
      exec(`DELETE FROM auth.users WHERE id='${colleague}'`);
    });
  }

  it("when nobody else is an administrator, the log and the screen say the same with and without a case", async () => {
    const said = async (how: "complete" | "safety/end-early") => {
      const { w, admin } = await session("buddy", how);
      active = [admin];
      logged.length = 0;
      await call(admin, "GET", base);
      await quiet();
      const readers = await call(admin, "GET", `${base}/readers`);
      const log = logged.map((l) => [l.text, even(w, JSON.stringify(l.fields))]);
      forget(w);
      return { log, readers: `${readers.status} ${readers.text}` };
    };
    const ordinary = await said("complete");
    assert.equal(ordinary.log.length, 1);
    assert.match(ordinary.log[0]![0]!, /ONLY active administrator/);
    assert.equal(ordinary.readers, '200 {"otherAdministrator":false}');
    assert.deepEqual(await said("safety/end-early"), ordinary);
    // With a colleague there is nothing to say.
    const { w, admin } = await session("buddy", "safety/end-early");
    active = [admin, randomUUID()];
    logged.length = 0;
    await call(admin, "GET", base);
    await quiet();
    assert.deepEqual([logged.length, (await call(admin, "GET", `${base}/readers`)).text], [0, '{"otherAdministrator":true}']);
    forget(w);
  });

  it("when the administrator's own bookings cannot be read, nothing is shown, planned or decided", async () => {
    const exit = await session("buddy", "safety/end-early");
    active = [exit.admin];
    const broken = ({ method, target, params }: { method: string; target: string; params: URLSearchParams }) =>
      method === "GET" && target === "rent_buddy_bookings" && params.get("select") === "id,traveler_id,group_lead_id,buddy_id" ? { status: 500, body: { code: "57014", message: "too slow" } } : null;
    bridge.faults.push(broken);
    try {
      for (const [method, path, sent] of [["GET", base], ["GET", `${base}/${exit.w.booking}/evidence`], ["POST", `${base}/${exit.w.booking}`, { dueMinor: 6000, reference: "in order" }],
        ["POST", "/payments/admin/rent-a-buddy/payouts/plan", { period: lastMonth.slice(0, 7) }], ["POST", "/payments/admin/rent-a-buddy/payouts/execute", { payoutIds: [randomUUID()] }]] as const) {
        const r = await call(exit.admin, method, path, sent);
        assert.equal(r.status, 500, `${path} ${r.text}`);
        assert.doesNotMatch(r.text, new RegExp(`internal_hold|${exit.payment}`));
      }
      assert.equal(open(exit.w), 1);
    } finally { bridge.faults.splice(bridge.faults.indexOf(broken), 1); }
    forget(exit.w);
  });
});

describe("the protections around an ending", { skip }, () => {
  const on = (w: World, p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
  const press = async (w: World, who: Person, what: string, sent: unknown = {}) => {
    const r = await call(w[who], "POST", on(w, what), sent);
    assert.equal(r.status, 200, `${what}: ${r.text}`);
    await quiet();
  };
  const due = (w: World) => exec(`UPDATE public.rab_ending_notices SET available_at=now()-interval '1 second' WHERE booking_id='${w.booking}'`);
  const notices = (userId: string, type: string) => noticesOf(userId).filter((n) => n === type).length;
  const DONE = "rent_buddy.booking_completed";
  /** While this is on, nothing can be written into a chat. */
  const chatBroken = ({ method, target }: { method: string; target: string }) => (method === "POST" && target === "messages" ? { status: 500, body: { code: "57P01", message: "no chat today" } } : null);
  const without = async (fault: typeof chatBroken, body: () => Promise<void>) => { bridge.faults.push(fault as any); try { await body(); } finally { bridge.faults.splice(bridge.faults.indexOf(fault as any), 1); } };

  it("a chat that cannot be written does not hold back the notice, and is tried again alone", async () => {
    const w = await makeWorld();
    await press(w, "traveler", "safety/end-early");
    due(w);
    await without(chatBroken, async () => assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 0, failed: 1 }));
    assert.deepEqual([notices(w.buddy, DONE), messagesIn(w), waiting(w).map((n) => [n.told, n.attempts])], [1, [], [[true, 1]]]);
    // The Buddy has thrown the notice away meanwhile: only a row that remembers keeps it from coming back.
    exec(`DELETE FROM public.notifications WHERE user_id='${w.buddy}'`);
    due(w);
    assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 1, failed: 0 });
    await quiet();
    assert.deepEqual([notices(w.buddy, DONE), messagesIn(w), waiting(w)], [0, ["rent_buddy_completed", "booking_status_completed"], []]);
    assert.equal(rows(`SELECT 1 FROM public.message_thread_members WHERE thread_id='${w.thread}' AND archived_at IS NULL`).length, 0);
    forget(w);
  });

  it("a chat that no longer exists is no chat", async () => {
    const w = await makeWorld();
    await press(w, "traveler", "complete");
    exec(`DELETE FROM public.message_threads WHERE id='${w.thread}'`);
    assert.equal(rows(`SELECT 1 FROM public.rent_buddy_bookings WHERE id='${w.booking}' AND telegraph_thread_id='${w.thread}'`).length, 1, "the booking still names it");
    due(w);
    assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 1, failed: 0 });
    assert.deepEqual([notices(w.buddy, DONE), waiting(w)], [1, []]);
    forget(w);
  });

  it("a row that keeps failing waits longer each time, is counted on the health page, and starts afresh with a new ending", async () => {
    const w = await makeWorld();
    const health = async () => (JSON.parse((await call(null, "GET", "/api/healthz/schedulers")).text) as Row);
    const job = async () => ((await health()).jobs as Row[]).find((j) => j.job === "rentBuddyEndingNotices")!;
    await press(w, "traveler", "complete");
    const waits: number[] = [];
    await without(chatBroken, async () => {
      for (let n = 0; n < 11; n++) {
        due(w);
        assert.equal((await sendDueEndingNotices(bridge.client)).failed, 1);
        waits.push(Math.round(Number(scalar(`SELECT extract(epoch FROM available_at-now())/60 FROM public.rab_ending_notices WHERE booking_id='${w.booking}'`))));
        if (n === 1) { await tickOnce(); assert.match((await job()).detail, /^0 bookings/, "two failures are passing trouble"); }
      }
      await tickOnce(); // nothing is due: the pass itself is fine
    });
    assert.deepEqual(waits, [2, 4, 8, 16, 32, 64, 128, 256, 360, 360, 360]);
    assert.equal(notices(w.buddy, DONE), 1);
    // The look that counts comes once a minute; the route is asked as a signed-out visitor.
    for (let n = 0; n < 12; n++) await tickOnce();
    const sick = await job();
    assert.deepEqual([sick.status, sick.consecutiveFailures], ["failing", 0]);
    assert.match(sick.detail, /^1 bookings whose follow-up after the end keeps failing/);
    assert.doesNotMatch(JSON.stringify(sick), new RegExp(`${w.booking}|${w.traveler}|${w.buddy}|safety`));
    // The same booking ends once more: a new row in every respect.
    exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id='${w.booking}'`, { single: true });
    exec(`UPDATE public.rent_buddy_bookings SET status='completed' WHERE id='${w.booking}'`);
    assert.deepEqual(waiting(w).map((n) => [n.attempts, n.told]), [[0, false]]);
    due(w);
    assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 1, failed: 0 });
    for (let n = 0; n < 12; n++) await tickOnce();
    assert.deepEqual([(await job()).status, messagesIn(w).length], ["healthy", 2]);
    forget(w);
  });

  it("a handoff sends nothing about an ending: the session goes on with somebody else", async () => {
    for (const [change, expected] of [["rab_assignment_ended_at=now()", 0], ["rab_assignment_ended_at=NULL", 1]] as const) {
      const w = await makeWorld();
      exec(`UPDATE public.rent_buddy_bookings SET status='completed',completed_at=now(),${change} WHERE id='${w.booking}'`);
      assert.equal(waiting(w).length, expected, change);
      forget(w);
    }
  });

  it("the trip entry changes 15 minutes after an ending, whichever it was, and at once after a dispute", async () => {
    const after = async (end: (w: World) => Promise<unknown> | void) => {
      const w = await makeWorld({ plan: true });
      exec(`SET LOCAL session_replication_role = replica; INSERT INTO public.rab_trip_projections(request_id,offer_id,trip_id,generation,active,pending,retry_at) VALUES('${w.booking}','${w.booking}','${randomUUID()}',1,true,false,'2000-01-01')`, { single: true });
      await end(w);
      const [row] = rows<Row>(`SELECT p.pending, extract(epoch FROM p.retry_at-b.updated_at)::int AS wait FROM public.rab_trip_projections p JOIN public.rent_buddy_bookings b ON b.id=p.offer_id WHERE p.offer_id='${w.booking}'`);
      exec(`DELETE FROM public.rab_trip_projections WHERE offer_id='${w.booking}'`);
      forget(w);
      return [row!.pending, Math.round(row!.wait / 60)];
    };
    for (const how of ["complete", "safety/end-early"]) assert.deepEqual(await after((w) => press(w, "traveler", how)), [true, 15], how);
    assert.deepEqual(await after((w) => { exec(`UPDATE public.rent_buddy_bookings SET status='disputed',updated_at=now() WHERE id='${w.booking}'`); }), [true, 0]);
  });

  it("a hold with a tax or a commission credit is not let go silently, though the amount is the agreed one", async () => {
    for (const [tax, commission, state] of [[0, 0, "released"], [100, 0, "open"], [0, 100, "open"]] as const) {
      const w = await makeWorld({ plan: true, over: true });
      const payment = paid(w);
      await press(w, "traveler", "safety/end-early");
      exec(`SET LOCAL session_replication_role = replica; INSERT INTO public.rab_segment_correction_terms(booking_id,payment_id,actor,reference,delivered_ids,tax_credit_minor,commission_credit_minor,tax_reference)
        VALUES('${w.booking}','${payment}','${w.stranger}','credit','{}',${tax},${commission},'receipt')`, { single: true });
      const said = rows<Row>(`SELECT public.rab_decide_segment('${w.stranger}','${w.booking}',6000,'credit') AS s`)[0]!.s as Row;
      const [now] = rows<Row>(`SELECT b.rab_settlement_hold AS shown, EXISTS(SELECT FROM public.rab_segment_decisions d WHERE d.booking_id=b.id) AS decided FROM public.rent_buddy_bookings b WHERE b.id='${w.booking}'`);
      assert.deepEqual([said.state === "released", now!.decided], state === "released" ? [true, false] : [false, true], `tax ${tax}, commission ${commission}: ${JSON.stringify(said)}`);
      exec(`SET LOCAL session_replication_role = replica; DELETE FROM public.rab_segment_correction_terms WHERE booking_id='${w.booking}'`, { single: true });
      forget(w);
    }
  });

  it("with stamps switched on in the database, the notice about a stamp waits 15 minutes as well", async () => {
    // Here the stored switch is used, not the one this process pretends: it is put back as it was.
    keepFlags("stamp_system_v2_enabled"); // should the last line fail
    const was = rows<Row>("SELECT enabled FROM public.feature_flags WHERE flag='stamp_system_v2_enabled'")[0];
    exec("INSERT INTO public.feature_flags(flag,enabled) VALUES('stamp_system_v2_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true");
    try {
      const seen: unknown[] = [];
      for (const how of ["complete", "safety/end-early"]) {
        const w = await makeWorld({ more: "category='nightlife'" });
        await press(w, "traveler", how);
        const stamped = rows<{ user_id: string }>(`SELECT DISTINCT user_id::text FROM public.user_stamps WHERE source_type='rent_buddy' AND source_id='${w.booking}'`).map((r) => r.user_id);
        assert.ok(stamped.length > 0, "the stamp itself is there at once");
        const told = () => [w.traveler, w.buddy].map((p) => notices(p, "passport.stamp_earned"));
        assert.deepEqual(told(), [0, 0], how);
        await waited(w);
        assert.deepEqual(told(), [w.traveler, w.buddy].map((p) => Number(stamped.includes(p))), how);
        seen.push(even(w, JSON.stringify(rows(`SELECT title, body, metadata FROM public.notifications WHERE user_id IN ('${w.traveler}','${w.buddy}') AND event_type='passport.stamp_earned' ORDER BY body, title`))));
        forget(w);
      }
      assert.equal(seen[0], seen[1]);
    } finally {
      exec(was ? `UPDATE public.feature_flags SET enabled=${was.enabled} WHERE flag='stamp_system_v2_enabled'` : "DELETE FROM public.feature_flags WHERE flag='stamp_system_v2_enabled'");
    }
  });

  it("one push: not before the 15 minutes, not refused as too old after many hours, not again by the recovery or after a retry", async () => {
    const pushes: Row[] = [], kinds: Record<string, string[]> = {};
    let refuse = 0;
    _setTestFetch((async (_url: string, init: { body: string }) => {
      if (refuse > 0) { refuse--; return new Response("{}", { status: 503 }); }
      const sent = JSON.parse(init.body) as Row[];
      pushes.push(...sent);
      return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: randomUUID() })) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch);
    try {
      for (const how of ["complete", "safety/end-early"]) for (const refused of [0, 1]) {
        const w = await makeWorld(), name = `${how}, refused ${refused}`;
        exec(`INSERT INTO public.notification_devices(user_id,push_token) VALUES('${w.buddy}','ExponentPushToken[${w.buddy}]')`);
        const all = () => pushes.filter((p) => p.to === `ExponentPushToken[${w.buddy}]`), mine = () => all().filter((p) => p.data?.eventType === "rent_buddy.booking_completed");
        const recover = async () => { await recoverNotificationDispatches(bridge.client); await new PushRetryQueue(bridge.client).processQueue(); await quiet(); };
        await press(w, "traveler", how);
        await recover();
        assert.deepEqual([all().length, noticesOf(w.buddy)], [0, []], `${name}: the recovery finds nothing before the time`);
        // The session ended nine hours ago and the server was down until now: longer than any push is kept.
        exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET completed_at=completed_at-interval '9 hours' WHERE id='${w.booking}'`, { single: true });
        exec(`UPDATE public.rab_ending_notices SET available_at=now()-interval '9 hours' WHERE booking_id='${w.booking}'`);
        refuse = refused;
        assert.deepEqual(await sendDueEndingNotices(bridge.client), { handled: 1, failed: 0 });
        await quiet();
        assert.equal(mine().length, refused ? 0 : 1, name);
        exec(`UPDATE public.push_retry_queue SET next_retry_at=now()-interval '1 second' WHERE user_id='${w.buddy}'`);
        for (let n = 0; n < 3; n++) await recover();
        assert.equal(mine().length, 1, `${name}: ${JSON.stringify(rows(`SELECT status, last_error FROM public.push_retry_queue WHERE user_id='${w.buddy}'`))}`);
        assert.equal(noticesOf(w.buddy).filter((n) => n === DONE).length, 1);
        assert.deepEqual(rows(`SELECT 1 FROM public.notification_dispatch_pending WHERE recipient_id='${w.buddy}'`), []);
        kinds[name] = all().map((p) => JSON.stringify([p.data?.eventType, p.title, p.body])).sort();
        assert.equal(new Set(kinds[name]).size, kinds[name].length, `${name}: nothing comes twice`);
        forget(w);
      }
      // With the stamps on, a stamp for the meeting is announced as well. It says no more after the safety exit than after a normal end.
      for (const refused of [0, 1]) assert.deepEqual(kinds[`safety/end-early, refused ${refused}`], kinds[`complete, refused ${refused}`]);
    } finally { _setTestFetch(null); }
  });
});

describe("the chat of a service plan after it ended", { skip }, () => {
  const on = (w: World, p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
  const CHAT = "telegraph.message";
  /** What one person can do with the chat, as status codes. */
  async function can(w: World, who: string, other: string) {
    const inbox = JSON.parse((await call(who, "GET", "/api/me/threads")).text).threads as Row[];
    const before = noticesOf(other).filter((n) => n === CHAT).length;
    const text = `hello ${randomUUID()}`;
    const button = (await call(who, "POST", on(w, "thread"))).status;
    const wrote = (await call(who, "POST", `/api/threads/${w.thread}/messages`, { body: text })).status;
    await quiet();
    const read = await call(who, "GET", `/api/threads/${w.thread}/messages`);
    return {
      inbox: inbox.some((t) => t.id === w.thread), button, wrote, read: read.status, sees: read.text.includes(text),
      othersNotices: noticesOf(other).filter((n) => n === CHAT).length - before,
      othersPage: (await call(other, "GET", `/api/threads/${w.thread}/messages`)).text.includes(text),
    };
  }
  const IN = { inbox: true, button: 200, wrote: 201, read: 200, sees: true };
  const OUT = { inbox: false, button: 409, wrote: 403, read: 403, sees: false, othersNotices: 0, othersPage: false };

  for (const ender of ["traveler", "buddy"] as const) for (const over of [false, true]) {
    it(`ended by the ${ender} ${over ? "after" : "before"} the booked time: the same chat after both endings`, async () => {
      const seen: unknown[] = [];
      for (const how of ["complete", "safety/end-early"]) {
        const w = await makeWorld({ plan: true, over });
        const ended = await call(w[ender], "POST", on(w, how), {});
        assert.equal(ended.status, 200, ended.text);
        await quiet();
        const at: Row = {};
        for (const when of ["at once", "after 15 minutes"]) {
          if (when !== "at once") await waited(w);
          exec(`DELETE FROM public.notifications WHERE user_id IN ('${w.traveler}','${w.buddy}') AND event_type='${CHAT}'`); // several messages become one notice
          at[`${when}: buddy`] = await can(w, w.buddy, w.traveler);
          at[`${when}: traveler`] = await can(w, w.traveler, w.buddy);
        }
        for (const person of ["traveler", "buddy"] as const) {
          const left = (await call(w[person], "POST", `/api/threads/${w.thread}/leave`)).status;
          const while_ = (await call(w[person], "GET", `/api/threads/${w.thread}/messages`)).status;
          const back = (await call(w[person], "POST", on(w, "thread"))).status;
          const again = (await call(w[person], "GET", `/api/threads/${w.thread}/messages`)).status;
          at[`${person} leaves and comes back`] = [left, while_, back, again];
        }
        seen.push(at);
        forget(w);
      }
      const [ordinary, safety] = seen as [Row, Row];
      assert.deepEqual(safety, ordinary);
      // And what it is: after the booked time nobody is put out. Before it the Buddy is, and the booking opens the
      // chat for nobody any more, after every ending.
      for (const when of ["at once", "after 15 minutes"]) {
        assert.deepEqual(ordinary[`${when}: buddy`], over ? { ...IN, othersNotices: 1, othersPage: true } : OUT, when);
        assert.deepEqual(ordinary[`${when}: traveler`], { ...IN, button: over ? 200 : 409, othersNotices: over ? 1 : 0, othersPage: over }, when);
      }
      for (const person of ["traveler", "buddy"]) assert.deepEqual(ordinary[`${person} leaves and comes back`], over ? [200, 403, 200, 200] : [200, 403, 409, 403], person);
    });
  }
});
