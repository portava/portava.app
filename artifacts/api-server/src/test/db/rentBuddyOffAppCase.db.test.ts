/**
 * A Buddy who keeps writing words like "my whatsapp" in a booking's chat, from the
 * message to the administrator who decides, on the real schema.
 *
 * Owner, 2026-12-19: the third such message alerts the administrators and one of
 * them decides. The Buddy is not suspended by the server.
 *
 * The routes, the notification service, supabase-js and PostgreSQL are real;
 * PostgREST is postgrestSqlBridge. The Rent-a-Buddy flag is answered "on" for this
 * process only. That an administrator who is the Buddy, or who is on one of the
 * bookings, reads nothing of it is in rentBuddySafetyAlertQueue.db.test.ts, which
 * compares every administrator's list. All data is synthetic.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { startSafetySignalRedriveScheduler, stopSafetySignalRedriveScheduler } from "../../lib/safetySignalRedriveScheduler.js";
import { _setAlertLimits } from "../../services/notifications/buddySafetyAlertNotifier.js";
import { _forgetOffAppProgress, alertOffAppCase, offAppCaseId, tellUntoldOffAppCases } from "../../services/notifications/offAppCaseNotifier.js";
import { HAVE_DB, LOCAL_DB_URL, exec, rows, seedUser } from "./localDb.js";
import { everyStep } from "../helpers/endOfSuite.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;
type Fault = Parameters<Bridge["faults"]["push"]>[0];

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 4 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
let busy = 0;
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    busy++;
    const c = await pool!.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); busy--; }
  },
};
/** Until nothing has been asked of the database for a while: the work after an answer is done. */
async function quiet(): Promise<void> {
  let still = 0;
  for (let n = 0; still < 12 && n < 600; n++) { await new Promise((r) => setTimeout(r, 20)); still = busy === 0 ? still + 1 : 0; }
  if (still < 12) throw new Error("the database never came to rest");
}

let traveler: string, buddy: string, adminA: string, adminB: string, gone: string, profile: string;
let booking: string, chat: string;
let bridge: Bridge, server: Server, origin: string;
const users: string[] = [], profiles: string[] = [], bookings: string[] = [], chats: string[] = [];
const logged: Array<{ fields: Row; text: string }> = [];
/** Words that no id, time or number can contain by chance (they have letters beyond f), so that a search for them finds only the words. */
const SECRET = "zebra-quartz";
/** What the log says about the case. Other parts of sending a message have their own lines. */
const errors = () => logged.filter((l) => /off-app/i.test(l.text)).map((l) => l.text);

const log = { error: (fields: Row, text: string) => { logged.push({ fields, text }); } };

function user(name: string): string { const id = seedUser(name); users.push(id); return id; }
const replica = (sql: string) => exec(`SET LOCAL session_replication_role = replica; ${sql}`, { single: true });

/** One more booking of this Buddy with its chat. */
function book(who = traveler, city = "Testville"): [string, string] {
  const id = randomUUID(), thread = randomUUID();
  bookings.push(id); chats.push(thread);
  replica(`INSERT INTO public.message_threads(id,thread_type,created_by) VALUES('${thread}','rent_buddy_booking','${buddy}');
    INSERT INTO public.message_thread_members(thread_id,user_id) VALUES('${thread}','${buddy}'),('${thread}','${who}');
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,duration_h,group_size,city,category,total_usd,cash_balance_usd,payment_mode,status,telegraph_thread_id)
    VALUES('${id}','${profile}','${who}',DATE '2026-12-20' + ${bookings.length},'10:00',3,1,'${city}','city',60,40,'deposit_plus_cash','confirmed','${thread}');`);
  return [id, thread];
}

before(async () => {
  if (!HAVE_DB) return;
  traveler = user("oatraveler"); adminA = user("oaadmina"); adminB = user("oaadminb"); gone = user("oagone");
  replica(`UPDATE public.profiles SET role='admin' WHERE id IN ('${adminA}','${adminB}','${gone}');
    UPDATE public.profiles SET account_status='deactivated' WHERE id='${gone}';`);
  bridge = makeBridge(engine, { url: "https://off-app.invalid", tokens: () => Object.fromEntries(users.map((id) => [id, id])) });
  bridge.faults.push(({ method, target, params }) =>
    method === "GET" && target === "feature_flags" && params.get("flag") === "eq.rent_buddy_enabled"
      ? { status: 200, body: [{ flag: "rent_buddy_enabled", enabled: true }] } : null);
  _setTestServiceClient(bridge.client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { info() {}, warn() {}, debug() {}, error: (fields: Row, text: string) => { logged.push({ fields, text }); } };
    next();
  });
  const { default: api } = await import("../../routes/index.js");
  app.use("/api", api);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

/** Every test has a Buddy of its own, so that a case of another one is never its case. */
beforeEach(async () => {
  if (!HAVE_DB) return;
  await quiet();
  _resetRateLimit();
  _forgetOffAppProgress();
  logged.length = 0;
  buddy = user("oabuddy"); profile = randomUUID(); profiles.push(profile);
  replica(`INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status) VALUES('${profile}','${buddy}','Synthetic Buddy','Testville','active','active');`);
  [booking, chat] = book();
});

after(async () => {
  if (!HAVE_DB) return;
  // Every step runs, also when the database never came to rest: that is said at the end.
  await everyStep(quiet, () => server.closeAllConnections(), () => new Promise((ok) => server.close(ok)), () => _setTestServiceClient(null as any), removed, () => pool!.end());
});
function removed(): void {
  const list = (ids: string[]) => ids.map((id) => `'${id}'`).join(",");
  replica(`DELETE FROM public.notification_dispatch_pending WHERE notification_id IN (SELECT id FROM public.notifications WHERE source_type='rent_buddy_policy_flag' OR user_id IN (${list(users)}));
    DELETE FROM public.notifications WHERE source_type='rent_buddy_policy_flag' OR user_id IN (${list(users)});
    DELETE FROM public.rent_buddy_city_rollouts WHERE city LIKE 'Testville %';
    DELETE FROM public.rent_buddy_admin_actions WHERE admin_id IN (${list(users)}); DELETE FROM public.trust_events WHERE user_id IN (${list(users)});
    DELETE FROM public.rent_buddy_policy_flags WHERE booking_id IN (${list(bookings)}); DELETE FROM public.buddy_booking_events WHERE booking_id IN (${list(bookings)});
    DELETE FROM public.message_edits WHERE message_id IN (SELECT id FROM public.messages WHERE thread_id IN (${list(chats)})); DELETE FROM public.messages WHERE thread_id IN (${list(chats)}); DELETE FROM public.message_thread_members WHERE thread_id IN (${list(chats)});
    DELETE FROM public.rent_buddy_bookings WHERE id IN (${list(bookings)}); DELETE FROM public.message_threads WHERE id IN (${list(chats)});
    DELETE FROM public.rent_buddy_profiles WHERE id IN (${list(profiles)});
    SET LOCAL session_replication_role = origin; DELETE FROM auth.users WHERE id IN (${list(users)});`);
}

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${origin}/api${path}`, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Row };
}
let word = 0;
/** One message of the Buddy with such words, in full: the answer and the work after it. */
async function hit(text = `Just text my whatsapp, number ${++word}.`, thread = chat): Promise<void> {
  const r = await call(buddy, "POST", `/threads/${thread}/messages`, { body: text });
  assert.equal(r.status, 201, r.text);
  await quiet();
}
/** `n` messages from before, as the server recorded them. */
const earlier = (n: number, at = booking) => { for (let i = 0; i < n; i++) exec(`INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,metadata,created_at)
  VALUES('${at}','${buddy}','off_app_solicitation_warning','{"excerpt":"earlier ${i}","visibility":"admin_only"}',now()-interval '${i + 1} hours');`); };
const cases = () => rows<Row>(`SELECT * FROM public.rent_buddy_policy_flags WHERE flagged_user_id='${buddy}' ORDER BY created_at`);
const notices = (id: string) => rows<Row>(`SELECT * FROM public.notifications WHERE source_type='rent_buddy_policy_flag' AND source_id='${id}' AND user_id IN (${users.map((u) => `'${u}'`).join(",")}) ORDER BY user_id`);
const told = (id: string) => notices(id).map((n) => n.user_id);
const state = () => rows<Row>(`SELECT status, admin_status, risk_hold, updated_at FROM public.rent_buddy_profiles WHERE id='${profile}'`)[0]!;
const decide = async (id: string, action: string) => { const r = await call(adminA, "POST", `/rent-a-buddy/admin/safety/flags/${id}/${action}`, { notes: "synthetic" }); assert.equal(r.status, 200, r.text); };
const listed = async (status = "open") => {
  const r = await call(adminA, "GET", `/rent-a-buddy/admin/safety/flags?status=${status}`);
  assert.equal(r.status, 200, r.text);
  return (r.body.flags as Row[]).filter((f) => f.flagged_user_id === buddy);
};
async function withFault<T>(fault: Fault, run: () => Promise<T>): Promise<T> {
  bridge.faults.push(fault);
  try { return await run(); } finally { bridge.faults.splice(bridge.faults.indexOf(fault), 1); }
}
// 500 and not 503: supabase-js repeats a 503 read by itself for seven seconds.
const failing = (method: string, target: string, when: (q: any) => boolean = () => true): Fault => (q: any) =>
  q.method === method && q.target === target && when(q) ? { status: 500, body: { code: "57014", message: "canceling statement: my whatsapp" } } : null;

/** The same client, but a call that `picks` chooses, by its table and what it asks, reaches the database only when `opened` is done. */
function held(picks: (table: string, asked: unknown[]) => boolean, opened: Promise<void>): any {
  const watched = (builder: any, table: string, asked: unknown[]): any => new Proxy(builder, {
    get: (target, key) => {
      const value = target[key];
      if (key === "then") return picks(table, asked) ? (ok: any, no: any) => opened.then(() => value.call(target, ok, no)) : value.bind(target);
      return typeof value !== "function" ? value : (...args: any[]) => watched(value.apply(target, args), table, [...asked, key, ...args.flat()]);
    },
  });
  return new Proxy(bridge.client, { get: (client: any, key) => key !== "from" ? client[key] : (table: string) => watched(client.from(table), table, []) });
}
function gate(): { opened: Promise<void>; open: () => void } { let open!: () => void; const opened = new Promise<void>((ok) => { open = ok; }); return { opened, open }; }
async function until<T>(read: () => T, ok: (v: T) => boolean): Promise<T> {
  let v = read();
  for (let n = 0; n < 100 && !ok(v); n++) { await new Promise((done) => setTimeout(done, 50)); v = read(); }
  return v;
}
/** Runs a request while every read and write of the cases waits; the request must be answered all the same. */
async function answeredFirst(run: () => Promise<{ status: number; text: string }>): Promise<{ status: number; text: string }> {
  const { opened, open } = gate();
  _setTestServiceClient(held((table) => table === "rent_buddy_policy_flags", opened));
  try {
    const answer = await Promise.race([run(), new Promise<null>((ok) => setTimeout(() => ok(null), 8_000))]);
    assert.ok(answer, "the sender waits for the alert");
    await quiet();
    assert.deepEqual(cases(), [], "answered before there is a case");
    return answer;
  } finally { open(); _setTestServiceClient(bridge.client); await until(cases, (c) => c.length > 0); await quiet(); }
}
const warnings = () => rows<Row>(`SELECT * FROM public.buddy_booking_events WHERE event='off_app_solicitation_warning' AND actor_user_id='${buddy}' ORDER BY created_at`);

describe("a Buddy who keeps asking to pay or talk outside the app", { skip }, () => {
  it("the third message opens one case and tells every active administrator once; the Buddy stays as they are", async () => {
    const was = state();
    await hit(); await hit();
    assert.deepEqual(cases(), [], "two messages are not enough");
    await hit("Third time: write to my whatsapp please");
    const [opened, ...more] = cases();
    assert.deepEqual(more, []);
    assert.deepEqual([opened!.status, opened!.category, opened!.severity, opened!.source_type, opened!.booking_id, opened!.reporter_user_id, opened!.matched_text_excerpt],
      ["open", "off_app_solicitation", "high", "message", booking, null, "Third time: write to my whatsapp please"]);
    assert.deepEqual(told(opened!.id), [adminA, adminB].sort(), "each active administrator, and not the deactivated one");
    await hit(); await hit();
    assert.equal(cases().length, 1);
    assert.deepEqual(told(opened!.id), [adminA, adminB].sort(), "the messages after it alert nobody again");
    assert.deepEqual(state(), was);
    assert.deepEqual(rows(`SELECT event, count(*)::int AS n FROM public.buddy_booking_events WHERE booking_id='${booking}' GROUP BY 1`), [{ event: "off_app_solicitation_warning", n: 5 }]);
    assert.deepEqual(errors(), []);
  });

  it("the notice names nobody, quotes nothing, says the number and opens the queue; it is not an emergency", async () => {
    earlier(2); await hit(`my whatsapp is ${SECRET}`);
    for (const n of notices(cases()[0]!.id)) {
      assert.deepEqual([n.title, n.body], ["A Buddy to review", "3 messages of a Buddy ask to pay or talk outside the app. Please decide in Safety Flags."]);
      assert.deepEqual([n.category, n.priority, n.action_url], ["rent_buddy", "important", "/(rent-a-buddy)/admin/flags"]);
      assert.doesNotMatch(JSON.stringify(n), new RegExp(`${SECRET}|whatsapp|Synthetic|${buddy}|${traveler}|${booking}`));
    }
  });

  it("the administrator reads the Buddy, the booking, the number and the words, and what comes later is added", async () => {
    earlier(2); await hit(`my whatsapp is ${SECRET}`);
    const [second, chat2] = book(); await hit("pay me directly on the day", chat2);
    const [flag] = await listed();
    assert.deepEqual(flag!.offApp.buddy, { id: profile, name: "Synthetic Buddy", city: "Testville", status: "active", adminStatus: "active" });
    assert.equal(flag!.offApp.count, 4);
    assert.deepEqual(flag!.offApp.messages.map((m: Row) => [m.bookingId, m.excerpt]),
      [[second, "pay me directly on the day"], [booking, `my whatsapp is ${SECRET}`], [booking, "earlier 0"], [booking, "earlier 1"]]);
    assert.ok(flag!.offApp.messages.every((m: Row) => Number.isFinite(Date.parse(m.at))));
    assert.deepEqual([flag!.bookingId, flag!.flaggedUserId, flag!.sourceType, flag!.matchedTextExcerpt, Number.isFinite(Date.parse(flag!.createdAt))], [booking, buddy, "message", `my whatsapp is ${SECRET}`, true]);
  });

  it("the Buddy and the traveller read nothing of it", async () => {
    earlier(1); await hit();
    // Without `updatedAt`: reading these pages moves it, the case does not (the first test compares it).
    const reads = async () => Promise.all([buddy, traveler].flatMap((who) => ["/me/notifications", "/me/notifications/unread-count", "/me/threads", `/threads/${chat}/messages`, "/rent-a-buddy/me/profile", "/rent-a-buddy/me/eligibility", "/rent-a-buddy/dashboard",
        "/rent-a-buddy/dashboard/requests", "/rent-a-buddy/bookings", `/rent-a-buddy/bookings/${booking}`, `/rent-a-buddy/bookings/${booking}/events`, `/rent-a-buddy/buddies/${profile}`]
      .map(async (path) => { const r = await call(who, "GET", path); return [path, r.status, r.text.replace(/"updatedAt":"[^"]*"/g, "")]; })));
    const before = await reads();
    assert.ok(before.filter(([, status]) => status === 200).length === before.length, JSON.stringify(before.map(([p, s]) => [p, s])));
    earlier(1); await replicaCase();
    assert.deepEqual(await reads(), before);
    for (const who of [buddy, traveler]) assert.deepEqual([(await call(who, "GET", "/rent-a-buddy/admin/safety/flags")).status, told(cases()[0]!.id).includes(who)], [403, false]);
  });
  /** The case as the third message opens it, without a message that the chat would show. */
  async function replicaCase(): Promise<void> {
    await alertOffAppCase(bridge.client, log,
      { buddyUserId: buddy, bookingId: booking, messageId: randomUUID(), excerpt: "my whatsapp", offenceCount: 3 });
    assert.deepEqual([cases().length, told(cases()[0]!.id).length, errors().length], [1, 2, 0]);
  }

  it("two messages at the same moment give one case and one notice each", async () => {
    earlier(2);
    const [, chat2] = book(), [, chat3] = book();
    const sent = await Promise.all([chat, chat2, chat3].map((c) => call(buddy, "POST", `/threads/${c}/messages`, { body: "my whatsapp" })));
    assert.deepEqual(sent.map((r) => r.status), [201, 201, 201]);
    await quiet();
    assert.equal(cases().length, 1);
    assert.deepEqual(told(cases()[0]!.id), [adminA, adminB].sort());
    assert.deepEqual(errors(), []);
  });

  it("a second server that opened the case a moment earlier: still one", async () => {
    earlier(2);
    let theirs = false;
    await withFault((q: any) => {
      if (!theirs && q.method === "POST" && q.target === "rent_buddy_policy_flags") {
        theirs = true;
        exec(`INSERT INTO public.rent_buddy_policy_flags(id,booking_id,flagged_user_id,source_type,category,severity) VALUES('${offAppCaseId(buddy)}','${booking}','${buddy}','message','off_app_solicitation','high');`);
      }
      return null;
    }, () => hit());
    assert.equal(theirs, true);
    assert.deepEqual(cases().map((c) => c.id), [offAppCaseId(buddy)]);
    assert.deepEqual([told(cases()[0]!.id), errors()], [[adminA, adminB].sort(), []]);
  });

  for (const action of ["dismiss", "confirm"]) it(`after an administrator closed it (${action}), the next message alerts again, with the number; the closed case keeps its own`, async () => {
    earlier(2); await hit();
    const first = cases()[0]!.id;
    await decide(first, action);
    await hit();
    const [, second, ...more] = cases();
    assert.deepEqual([more, second!.status], [[], "open"]);
    assert.deepEqual(told(second!.id), [adminA, adminB].sort());
    assert.match(notices(second!.id)[0]!.body, /^4 messages of a Buddy/);
    await hit();
    assert.equal(cases().length, 2, "and again only once");
    assert.equal((await listed())[0]!.offApp.count, 5);
    assert.equal((await listed(action === "dismiss" ? "dismissed" : "resolved"))[0]!.offApp.count, 3);
    assert.deepEqual([state().status, errors()], ["active", []]);
  });

  it("an escalated case is still open: nobody is told again", async () => {
    earlier(2); await hit();
    await decide(cases()[0]!.id, "escalate");
    await hit();
    assert.deepEqual([cases().length, told(cases()[0]!.id).length], [1, 2]);
    assert.equal((await listed("escalated"))[0]!.offApp.count, 4);
  });

  it("a decision that could not be stored is not answered with ok, and the case stays open", async () => {
    earlier(2); await hit();
    const id = cases()[0]!.id;
    for (const action of ["dismiss", "confirm", "escalate"]) {
      const r = await withFault(failing("PATCH", "rent_buddy_policy_flags"), () => call(adminA, "POST", `/rent-a-buddy/admin/safety/flags/${id}/${action}`));
      assert.deepEqual([r.status, cases()[0]!.status], [500, "open"], action);
    }
    const r = await withFault(failing("PATCH", "rent_buddy_profiles"), () => call(adminA, "POST", `/rent-a-buddy/admin/buddies/${profile}/suspend`));
    assert.deepEqual([r.status, state().status], [500, "active"]);
    assert.deepEqual(rows(`SELECT action FROM public.rent_buddy_admin_actions WHERE target_id IN ('${id}','${profile}')`), [], "nor recorded as done");
  });

  it("the administrator can suspend with the button that exists", async () => {
    earlier(2); await hit();
    const [flag] = await listed();
    const r = await call(adminA, "POST", `/rent-a-buddy/admin/buddies/${flag!.offApp.buddy.id}/suspend`, { reason: "synthetic" });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([state().status, state().admin_status], ["suspended", "disabled"]);
    assert.deepEqual([(await listed())[0]!.offApp.buddy.status], ["suspended"]);
  });

  const broken: Array<[string, Fault, RegExp]> = [
    ["the case cannot be stored", failing("POST", "rent_buddy_policy_flags"), /it is NOT CONFIRMED that the case is stored, and this message told no administrator/],
    ["the cases cannot be read", failing("GET", "rent_buddy_policy_flags"), /it is NOT CONFIRMED that the case is stored/],
    ["the administrators cannot be read", failing("GET", "profiles", (q) => q.params.get("role") === "eq.admin"), /it is NOT CONFIRMED that the administrators were told/],
    ["the bookings with such messages cannot be read", failing("GET", "buddy_booking_events", (q) => /booking_id/.test(q.params.get("select") ?? "")), /it is NOT CONFIRMED that the administrators were told/],
    ["the people of the booking cannot be read", failing("GET", "rent_buddy_bookings", (q) => /traveler_id/.test(q.params.get("select") ?? "")), /it is NOT CONFIRMED that the administrators were told/],
    ["the stored notices cannot be read", failing("GET", "notifications", (q) => (q.params.get("id") ?? "").startsWith("in.")), /it is NOT CONFIRMED that the administrators were told/],
    ["the number of messages cannot be read", failing("HEAD", "buddy_booking_events"), /offense count read FAILED/],
  ];
  for (const [name, fault, says] of broken) it(`${name}: an error in the log without the words, nobody is told, and the next message makes up for it`, async () => {
    earlier(2);
    await withFault(fault, () => hit(`my whatsapp is ${SECRET}`));
    assert.equal(cases().flatMap((c) => told(c.id)).length, 0);
    assert.match(errors().join(" | "), says);
    assert.doesNotMatch(JSON.stringify(logged.filter((l) => /off-app case/.test(l.text))), new RegExp(`${SECRET}|whatsapp`));
    logged.length = 0;
    await hit();
    assert.deepEqual([cases().length, told(cases()[0]!.id), errors()], [1, [adminA, adminB].sort(), []]);
  });

  it("a notice that one administrator did not get is an error, and is made up for without a second one for the other", async () => {
    earlier(2);
    const refuse = `CREATE OR REPLACE FUNCTION public.zz_offapp_refuse() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'refused'; END $f$;
      CREATE TRIGGER zz_offapp_refuse BEFORE INSERT ON public.notifications FOR EACH ROW WHEN (NEW.user_id='${adminB}') EXECUTE FUNCTION public.zz_offapp_refuse();`;
    exec(refuse);
    try { await hit(); } finally { await everyStep(quiet, () => exec("DROP TRIGGER zz_offapp_refuse ON public.notifications; DROP FUNCTION public.zz_offapp_refuse();")); }
    const id = cases()[0]!.id;
    assert.deepEqual(told(id), [adminA]);
    assert.match(errors().join(" | "), /the notice was NOT STORED for these administrators/);
    assert.deepEqual(logged.find((l) => /NOT STORED/.test(l.text))!.fields.missing, [adminB]);
    await hit();
    assert.deepEqual([cases().length, told(id)], [1, [adminA, adminB].sort()]);
  });

  it("no administrator is left who may be told: an error, the case waits in the queue, and the next message tells the first one who is there", async () => {
    earlier(2);
    const nobody: Fault = (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin" ? { status: 200, body: [] } : null);
    await withFault(nobody, () => hit());
    assert.deepEqual([cases().length, told(cases()[0]!.id).length], [1, 0]);
    assert.match(errors().join(" | "), /there is NO administrator who may be told/);
    await hit();
    assert.equal(told(cases()[0]!.id).length, 2);
  });

  it("an administrator who travels with this Buddy is not told, also when the case was opened on another booking", async () => {
    const [other] = book(adminB);
    earlier(1, other); earlier(1); await hit();
    assert.deepEqual([cases()[0]!.booking_id, told(cases()[0]!.id)], [booking, [adminA]]);
  });

  it("what the list cannot read is said to be unreadable, and never nought or nobody", async () => {
    earlier(2); await hit();
    const [flag] = await withFault(failing("GET", "buddy_booking_events", (q) => /metadata/.test(q.params.get("select") ?? "")), () => listed());
    assert.deepEqual([flag!.offApp.count, flag!.offApp.messages, flag!.offApp.buddy.id], [null, null, profile]);
    assert.match(errors().join(" | "), /its messages could not be read/);
    const [again] = await withFault(failing("GET", "rent_buddy_profiles", (q) => /admin_status/.test(q.params.get("select") ?? "")), () => listed());
    assert.deepEqual([again!.offApp.count, again!.offApp.buddy], [3, null]);
  });

  it("another open flag about the same Buddy is not taken for the case", async () => {
    earlier(2);
    exec(`INSERT INTO public.rent_buddy_policy_flags(booking_id,flagged_user_id,source_type,category,severity) VALUES('${booking}','${buddy}','message','off_app_payment','medium');`);
    await hit();
    assert.deepEqual(cases().map((c) => c.category), ["off_app_payment", "off_app_solicitation"]);
    assert.deepEqual([told(cases()[0]!.id), told(cases()[1]!.id)], [[], [adminA, adminB].sort()]);
  });

  it("the Buddy's message is answered before the case is stored and told", async () => {
    earlier(2);
    assert.equal((await answeredFirst(() => call(buddy, "POST", `/threads/${chat}/messages`, { body: "my whatsapp" }))).status, 201);
    assert.deepEqual(told(cases()[0]!.id), [adminA, adminB].sort());
  });

  it("an administrator on one of more than a hundred bookings with such a message is not told", async () => {
    const [other] = book(adminB);
    // Read in the order of their ids: the one that matters is last.
    exec(`INSERT INTO public.buddy_booking_events(id,booking_id,actor_user_id,event,metadata) SELECT md5('${buddy}'||n)::uuid,'${booking}','${buddy}','off_app_solicitation_warning','{"excerpt":"many"}' FROM generate_series(1,100) n;
      INSERT INTO public.buddy_booking_events(id,booking_id,actor_user_id,event,metadata) SELECT ('ffffffff-ffff-4fff-bfff-'||substr(md5('${buddy}'),1,12))::uuid,'${other}','${buddy}','off_app_solicitation_warning','{"excerpt":"last"}';`);
    await hit();
    assert.deepEqual(told(cases()[0]!.id), [adminA]);
  });

  it("the city's check of open flags is not passed for an administrator from whom a case was left out, or could not be checked", async () => {
    const city = randomUUID(), here = `Testville ${city}`, [opened] = book(traveler, here), [elsewhere] = book(adminB, `${here} elsewhere`);
    exec(`INSERT INTO public.rent_buddy_city_rollouts(id,city,status) VALUES('${city}','${here}','disabled');`);
    const seen = async (who: string) => {
      const r = await call(who, "GET", `/admin/rent-buddy/rollout/cities/${city}/metrics`);
      assert.equal(r.status, 200, r.text);
      return [r.body.graduationChecklist.noOpenCriticalFlags, r.body.safety.openPolicyFlags, Object.keys(r.body).sort().join()];
    };
    const [, , answer] = await seen(adminA);
    assert.deepEqual([await seen(adminA), await seen(adminB)], [[true, 0, answer], [true, 0, answer]]);
    earlier(1, elsewhere); earlier(1);
    await alertOffAppCase(bridge.client, log, { buddyUserId: buddy, bookingId: opened, messageId: randomUUID(), excerpt: "my whatsapp", offenceCount: 3 });
    assert.deepEqual([cases()[0]!.booking_id, told(cases()[0]!.id)], [opened, [adminA]]);
    assert.deepEqual([await seen(adminA), await seen(adminB)], [[false, 1, answer], [false, 0, answer]], "open: the answer does not say that something was left out");
    const unread = failing("GET", "buddy_booking_events", (q) => /actor_user_id/.test(q.params.get("select") ?? ""));
    assert.deepEqual(await withFault(unread, () => seen(adminB)), [false, 0, answer], "not checked");
    await decide(cases()[0]!.id, "dismiss");
    assert.deepEqual([await seen(adminA), await seen(adminB)], [[true, 0, answer], [false, 0, answer]], "and not that a colleague decided");
  });
});

describe("an open case of which an administrator does not know", { skip }, () => {
  const hitNow = (bookingId = booking) => ({ buddyUserId: buddy, bookingId, messageId: randomUUID(), excerpt: "my whatsapp", offenceCount: 3 });
  const SECOND = 1_000, MINUTE = 60_000;
  const pass = (later: number, client: any = bridge.client) => tellUntoldOffAppCases(client, Date.now() + later, log);
  const both = () => [adminA, adminB].sort();
  /** A case as it stands when nobody was told: stored, and no more. */
  async function untold(): Promise<string> {
    const nobody: Fault = (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin" ? { status: 200, body: [] } : null);
    await withFault(nobody, () => alertOffAppCase(bridge.client, log, hitNow()));
    const id = cases()[0]!.id;
    assert.deepEqual(told(id), []);
    logged.length = 0;
    return id;
  }

  it("stored after the attempt was given up: the log does not say that it is not stored, and the safety re-drive tells it, once", { timeout: 30_000 }, async () => {
    earlier(3);
    const { opened, open } = gate();
    _setAlertLimits({ attemptMs: 400 });
    try { await alertOffAppCase(held((table, asked) => table === "rent_buddy_policy_flags" && asked.includes("insert"), opened), log, hitNow()); } finally { _setAlertLimits(); }
    assert.deepEqual([cases(), errors().length], [[], 1]);
    assert.match(errors()[0]!, /it is NOT CONFIRMED that the case is stored/);
    assert.doesNotMatch(errors()[0]!, /not stored|no administrator knows/i);
    open();
    const id = (await until(cases, (c) => c.length === 1))[0]!.id;
    logged.length = 0;
    await pass(0);
    assert.deepEqual(told(id), [], "the message that opened it may still be telling");
    await pass(11 * SECOND);
    assert.deepEqual(told(id), both());
    assert.match(notices(id)[0]!.body, /^3 messages of a Buddy/);
    const first = notices(id);
    for (const later of [12 * SECOND, 31 * SECOND, 16 * MINUTE, 61 * MINUTE]) await pass(later);
    _forgetOffAppProgress(); // a restart
    await pass(62 * MINUTE);
    await quiet();
    assert.deepEqual([notices(id), cases().length, errors()], [first, 1, []]);
  });

  it("a case that was told when it was opened gets no second notice", async () => {
    earlier(2); await hit();
    const id = cases()[0]!.id, first = notices(id);
    const asked: string[] = [];
    const watch: Fault = (q: any) => { if (q.method === "HEAD" && q.target === "buddy_booking_events" && q.params.get("actor_user_id") === `eq.${buddy}`) asked.push(q.target); return null; };
    await withFault(watch, async () => { await pass(11 * SECOND); await pass(5 * MINUTE); });
    assert.deepEqual(asked, [], "nor is it looked at again soon");
    await pass(31 * MINUTE);
    _forgetOffAppProgress();
    await pass(32 * MINUTE);
    await quiet();
    assert.deepEqual([told(id), notices(id), errors()], [both(), first, []]);
  });

  it("only the administrator without a notice is told, and one who is on such a booking is not", async () => {
    const id = await untold();
    exec(`CREATE OR REPLACE FUNCTION public.zz_offapp_refuse() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'refused'; END $f$;
      CREATE TRIGGER zz_offapp_refuse BEFORE INSERT ON public.notifications FOR EACH ROW WHEN (NEW.user_id='${adminB}') EXECUTE FUNCTION public.zz_offapp_refuse();`);
    try { await pass(11 * SECOND); } finally { await everyStep(quiet, () => exec("DROP TRIGGER zz_offapp_refuse ON public.notifications; DROP FUNCTION public.zz_offapp_refuse();")); }
    const first = notices(id);
    assert.deepEqual(first.map((n) => n.user_id), [adminA]);
    assert.match(errors().join(" | "), /the notice was NOT STORED for these administrators/);
    await pass(31 * SECOND);
    await quiet();
    assert.deepEqual([told(id), notices(id).find((n) => n.user_id === adminA)], [both(), first[0]]);

    buddy = user("oabuddy"); profile = randomUUID(); profiles.push(profile);
    replica(`INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status) VALUES('${profile}','${buddy}','Synthetic Buddy','Testville','active','active');`);
    [booking, chat] = book();
    const [theirs] = book(adminB), second = await untold();
    earlier(1, theirs);
    await pass(11 * SECOND);
    assert.deepEqual(told(second), [adminA]);
  });

  it("an attempt that fails is an error without the words, and is repeated at the next point and not before", async () => {
    earlier(3);
    const id = await untold();
    const unread = failing("GET", "profiles", (q) => q.params.get("role") === "eq.admin");
    const lines = () => logged.filter((l) => l.fields.caseId === id).map((l) => l.text);
    await withFault(unread, () => pass(11 * SECOND));
    assert.match(lines().join(" | "), /it is NOT CONFIRMED that the administrators were told/);
    assert.equal(lines().length, 1);
    assert.doesNotMatch(JSON.stringify(logged), /whatsapp/);
    await pass(12 * SECOND);
    assert.deepEqual([lines().length, told(id)], [1, []]);
    await pass(31 * SECOND);
    assert.deepEqual(told(id), both());
    const down = await withFault(failing("GET", "rent_buddy_policy_flags"), () => pass(0));
    assert.deepEqual([down, /the open cases could not be read/.test(errors().join(" | "))], [false, true]);
  });

  it("a call that never answers ends with the limit, and the next pass goes on", async () => {
    const id = await untold();
    _setAlertLimits({ attemptMs: 800 });
    try {
      const startedAt = Date.now();
      assert.equal(await pass(11 * SECOND, held((table) => table === "rent_buddy_policy_flags", new Promise(() => {}))), false);
      assert.equal(await pass(11 * SECOND, held((table, asked) => table === "buddy_booking_events" && asked.includes(buddy), new Promise(() => {}))), true);
      assert.ok(Date.now() - startedAt < 15_000);
      assert.deepEqual(told(id), []);
    } finally { _setAlertLimits(); }
    await pass(31 * SECOND);
    assert.deepEqual(told(id), both());
  });

  for (const action of ["dismiss", "escalate"]) it(`a case that an administrator found in the queue and decided (${action}) is not told any more`, async () => {
    const id = await untold();
    await decide(id, action);
    await pass(11 * SECOND); await pass(16 * MINUTE);
    assert.deepEqual(told(id), []);
  });

  it("who becomes an administrator while the case is open is told; the others are not told again", async () => {
    earlier(2); await hit();
    const id = cases()[0]!.id, first = notices(id), late = user("oaadminc");
    try {
      replica(`UPDATE public.profiles SET role='admin' WHERE id='${late}';`);
      await pass(31 * MINUTE);
      await quiet();
      assert.deepEqual(told(id), [adminA, adminB, late].sort());
      assert.deepEqual(notices(id).filter((n) => n.user_id !== late), first);
    } finally { replica(`UPDATE public.profiles SET role='user' WHERE id='${late}';`); }
  });

  it("a case behind a hundred others, and an old one, is found", async () => {
    exec(`INSERT INTO public.rent_buddy_policy_flags(id,booking_id,flagged_user_id,source_type,category,severity,created_at)
      SELECT md5('${booking}'||n)::uuid,'${booking}','${buddy}','message','off_app_solicitation','high',now()-interval '40 days' FROM generate_series(1,103) n;`);
    const nobody: Fault = (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin" ? { status: 200, body: [] } : null);
    try {
      await withFault(nobody, () => pass(0));
      const ours = new Set(cases().map((c) => c.id));
      assert.equal(new Set(logged.map((l) => l.fields.caseId).filter((id) => ours.has(id))).size, 103);
    } finally { exec(`DELETE FROM public.rent_buddy_policy_flags WHERE booking_id='${booking}'`); }
  });

  it("the safety re-drive loop of the server runs it", async () => {
    const id = await untold();
    exec(`UPDATE public.rent_buddy_policy_flags SET created_at=now()-interval '40 seconds' WHERE id='${id}'`);
    startSafetySignalRedriveScheduler({ startupDelayMs: 1, intervalMs: 60_000 });
    try { assert.deepEqual(await until(() => told(id), (t) => t.length === 2), both()); } finally { stopSafetySignalRedriveScheduler(); }
  });
});

describe("a message that is edited into one with such words", { skip }, () => {
  async function send(text: string, who = buddy, thread = chat): Promise<string> {
    const r = await call(who, "POST", `/threads/${thread}/messages`, { body: text });
    assert.equal(r.status, 201, r.text);
    await quiet();
    return rows<Row>(`SELECT id FROM public.messages WHERE thread_id='${thread}' AND sender_id='${who}' ORDER BY created_at DESC, id LIMIT 1`)[0]!.id;
  }
  const doors: Array<[string, (id: string, thread: string) => string]> = [
    ["the edit the app uses", (id, thread) => `/threads/${thread}/messages/${id}`],
    ["the older edit", (id) => `/messages/${id}`],
  ];
  for (const [name, path] of doors) {
    const edit = async (id: string, text: string, who = buddy, thread = chat) => {
      const r = await call(who, "PATCH", path(id, thread), { body: text });
      assert.deepEqual([r.status, r.body.body], [200, text], r.text);
      await quiet();
      return r;
    };

    it(`${name}: it counts like one that is sent, once, and is answered as before`, async () => {
      earlier(2);
      const id = await send("see you at ten");
      const harmless = await edit(id, "see you at eleven");
      assert.deepEqual([warnings().length, cases()], [2, []]);
      const flagged = await edit(id, `my whatsapp is ${SECRET}`);
      const shape = (r: { body: Row }) => ({ ...r.body, body: "", editedAt: "", ...(r.body.versionHistory ? { versionHistory: { ...r.body.versionHistory, version: 0 } } : {}) });
      assert.deepEqual(shape(flagged), shape(harmless));
      const [opened, ...more] = cases();
      assert.deepEqual([more, opened!.status, opened!.source_id, opened!.matched_text_excerpt, told(opened!.id)], [[], "open", id, `my whatsapp is ${SECRET}`, [adminA, adminB].sort()]);
      const own = () => warnings().filter((w) => w.metadata.message_id === id);
      assert.deepEqual([warnings().length, own().length, own()[0]!.booking_id, own()[0]!.metadata.visibility], [3, 1, booking, "admin_only"]);
      const first = notices(opened!.id);
      for (const text of ["my telegram", "see you", "my whatsapp again"]) await edit(id, text);
      assert.deepEqual([warnings().length, cases().length, notices(opened!.id)], [3, 1, first], "the same message is not counted again");
      await decide(opened!.id, "dismiss");
      await edit(id, "my whatsapp, once more");
      assert.deepEqual([warnings().length, cases().length, errors()], [3, 1, []], "nor does it open the case again");
      await edit(await send("another message"), "pay me directly");
      assert.deepEqual([warnings().length, cases().length], [4, 2], "another message does");
    });

    it(`${name}: a message that counted when it was sent does not count again, also from before the warnings had an id of their own`, async () => {
      const id = await send("my whatsapp");
      await edit(id, "my telegram");
      assert.equal(warnings().length, 1);
      const old = await send("see you");
      exec(`INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,metadata) VALUES('${booking}','${buddy}','off_app_solicitation_warning','{"message_id":"${old}"}');`);
      await edit(old, "my telegram");
      assert.deepEqual([warnings().length, cases(), errors()], [2, [], []]);
    });

    it(`${name}: the edit is answered before the case is stored and told`, async () => {
      earlier(2);
      const id = await send("see you");
      assert.equal((await answeredFirst(() => call(buddy, "PATCH", path(id, chat), { body: "my whatsapp" }))).status, 200);
      assert.deepEqual(told(cases()[0]!.id), [adminA, adminB].sort());
    });

    it(`${name}: the traveller's edit, a chat without a booking and a closed chat are as before`, async () => {
      earlier(2);
      await edit(await send("hello", traveler), "my whatsapp", traveler);
      const plain = randomUUID(); chats.push(plain);
      replica(`INSERT INTO public.message_threads(id,thread_type,created_by) VALUES('${plain}','direct','${buddy}');
        INSERT INTO public.message_thread_members(thread_id,user_id) VALUES('${plain}','${buddy}'),('${plain}','${traveler}');`);
      await edit(await send("hello", buddy, plain), "my whatsapp", buddy, plain);
      const id = await send("hello");
      replica(`UPDATE public.message_threads SET status='archived' WHERE id='${chat}';`);
      assert.equal((await call(buddy, "POST", `/threads/${chat}/messages`, { body: "my whatsapp" })).status, 403, "no message can be sent there");
      await edit(id, "my whatsapp");
      assert.deepEqual([warnings().length, cases(), errors()], [2, [], []]);
    });

    it(`${name}: when it cannot be read whether the message counts, that is an error, and the edit stands`, async () => {
      earlier(2);
      const id = await send("see you");
      for (const fault of [failing("GET", "buddy_booking_events"), failing("GET", "message_threads", (q) => q.params.get("select") === "status")]) {
        logged.length = 0;
        await withFault(fault, () => edit(id, "my whatsapp"));
        assert.match(errors().join(" | "), /it could not be read whether the edited message counts/);
        assert.deepEqual([warnings().length, cases()], [2, []]);
      }
      await edit(id, "my whatsapp");
      assert.deepEqual([warnings().length, cases().length], [3, 1], "the next edit makes up for it");
    });
  }

  it("edits at the same moment, on both ways, count once", async () => {
    earlier(2);
    const id = await send("see you");
    const all = await Promise.all([0, 1, 2, 3].map((n) => call(buddy, "PATCH", doors[n % 2]![1](id, chat), { body: `my whatsapp ${n}` })));
    assert.ok(all.some((r) => r.status === 200), JSON.stringify(all.map((r) => r.status)));
    await quiet();
    assert.deepEqual([warnings().length, cases().length, told(cases()[0]!.id), errors()], [3, 1, [adminA, adminB].sort(), []]);
  });
});
