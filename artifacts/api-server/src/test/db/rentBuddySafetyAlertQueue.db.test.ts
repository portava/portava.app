/**
 * Rent-a-Buddy safety alerts, from the body each button sends to what an
 * administrator reads, is told and does, on the real schema.
 *
 * The routes, the notification service, supabase-js and PostgreSQL are real;
 * PostgREST is postgrestSqlBridge. The Rent-a-Buddy flag is answered "on" for
 * this process only, because the flag row is shared with every other suite.
 * All data is synthetic.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { DISTRESS_CHECKINS } from "../../lib/rentBuddyDistress.js";
import { SAFETY_ALERT_TIERS } from "../../lib/rentBuddySafetyAlerts.js";
import { startSafetySignalRedriveScheduler, stopSafetySignalRedriveScheduler } from "../../lib/safetySignalRedriveScheduler.js";
import { specAliasRewrite } from "../../lib/specAliasRewrite.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { _forgetAlertProgress, _setAlertLimits, alertNoticeId, repeatUntoldAlerts, storeSafetyAlert, tellAdministrators } from "../../services/notifications/buddySafetyAlertNotifier.js";
import { alertOffAppCase } from "../../services/notifications/offAppCaseNotifier.js";
import { HAVE_DB, LOCAL_DB_URL, atEnd, exec, idList, rows, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 4 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool!.connect();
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

/** adminA and adminB work the queue; adminBuddy is an administrator AND the Buddy of the second profile. */
let traveler: string, buddy: string, stranger: string, adminA: string, adminB: string, adminBuddy: string;
let profile: string, adminProfile: string, booking: string;
let bridge: Bridge, server: Server, origin: string;
const bookings: string[] = [];
const errors: string[] = [];
/** Everything logged as an error, in full. */
const logged: string[] = [];
const log = { error(o: object, m: string) { errors.push(m); logged.push(JSON.stringify([o, m])); } };
const readOfAdmins: string[] = [];

function book(profileId: string): string {
  const id = randomUUID();
  bookings.push(id);
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,duration_h,group_size,city,category,total_usd,cash_balance_usd,payment_mode,status,started_at,updated_at)
    VALUES('${id}','${profileId}','${traveler}',DATE '2026-12-20' + ${bookings.length},'10:00',3,1,'Testville','city',60,40,'deposit_plus_cash','in_progress',now(),now()-interval '1 hour');`, { single: true });
  return id;
}

before(async () => {
  if (!HAVE_DB) return;
  atEnd("the bookings", () => {
    const ids = idList(bookings);
    const who = idList([traveler, buddy, stranger, adminA, adminB, adminBuddy]);
    return [
      `SET LOCAL session_replication_role = replica;`,
      `DELETE FROM public.notification_dispatch_pending WHERE notification_id IN (SELECT id FROM public.notifications WHERE source_type='rent_buddy_safety_event' OR user_id IN (${who}));`,
      `DELETE FROM public.notifications WHERE source_type='rent_buddy_safety_event' OR user_id IN (${who});`,
      `DELETE FROM public.rent_buddy_admin_actions WHERE admin_id IN (${who});`,
      `DELETE FROM public.rent_buddy_admin_access_logs WHERE admin_id IN (${who});`,
      `DELETE FROM public.rent_buddy_review_notes WHERE booking_id IN (${ids});`,
      `DELETE FROM public.reports WHERE reporter_id IN (${who});`, `DELETE FROM public.posts WHERE author_id IN (${who});`,
      `DELETE FROM public.user_account_states WHERE user_id IN (${who});`, `DELETE FROM public.rent_buddy_city_rollouts WHERE city='Testville';`,
      ...["rent_buddy_reviews", "rent_buddy_support_reports", "rent_buddy_disputes", "rent_buddy_safety_events", "rent_buddy_safety_checkins", "rent_buddy_policy_flags", "buddy_booking_events"]
        .map((t) => `DELETE FROM public.${t} WHERE booking_id IN (${ids});`),
      `DELETE FROM public.moderation_reports WHERE reporter_id IN (${who});`,
      // Replica mode suppresses the 4406 booking cascade. Clear only this suite's delayed notices.
      `DELETE FROM public.rab_ending_notices WHERE booking_id IN (${ids});`,
      `DELETE FROM public.rent_buddy_bookings WHERE id IN (${ids});`,
      `DELETE FROM public.rent_buddy_profiles WHERE id IN (${idList([profile, adminProfile])});`,
      `SET LOCAL session_replication_role = origin;`,
      `DELETE FROM auth.users WHERE id IN (${who});`,
    ].join("\n");
  });
  traveler = seedUser("satraveler"); buddy = seedUser("sabuddy"); stranger = seedUser("sastranger");
  adminA = seedUser("saadmina"); adminB = seedUser("saadminb"); adminBuddy = seedUser("saadminbuddy");
  profile = randomUUID(); adminProfile = randomUUID();
  exec(`SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role='admin' WHERE id IN ('${adminA}','${adminB}','${adminBuddy}');
    UPDATE public.profiles SET display_name='Synthetic Traveller' WHERE id='${traveler}';
    UPDATE public.profiles SET display_name='Synthetic Buddy' WHERE id='${buddy}';
    UPDATE public.profiles SET display_name='Admin A' WHERE id='${adminA}';
    INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status,created_at) VALUES
      ('${profile}','${buddy}','Synthetic Buddy','Testville','active','active',now()),
      ('${adminProfile}','${adminBuddy}','Synthetic Admin Buddy','Testville','active','active',now()-interval '1 second');`, { single: true });
  const people = Object.fromEntries([traveler, buddy, stranger, adminA, adminB, adminBuddy].map((id) => [id, id]));
  bridge = makeBridge(engine, { url: "https://safety-alert.invalid", tokens: () => people });
  bridge.faults.push(({ method, target, params }) =>
    method === "GET" && target === "feature_flags" && params.get("flag") === "eq.rent_buddy_enabled"
      ? { status: 200, body: [{ flag: "rent_buddy_enabled", enabled: true }] } : null);
  _setTestServiceClient(bridge.client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { info() {}, warn() {}, debug() {}, ...log };
    next();
  });
  // The whole API as the server mounts it: a route that nobody registers is not there.
  const { default: api } = await import("../../routes/index.js");
  const walk = (router: any) => {
    for (const layer of router.stack) {
      if (layer.handle?.stack && !layer.route) walk(layer.handle);
      if (layer.route?.methods.get && String(layer.route.path).includes("/admin/")) readOfAdmins.push(String(layer.route.path));
    }
  };
  walk(api);
  app.use(specAliasRewrite);
  app.use("/api", api);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  if (!HAVE_DB) return;
  _forgetAlertProgress();
  _resetRateLimit();
  errors.length = logged.length = 0;
  // The bookings of the tests before are over. An alert notes every other meeting of now of the person, and nobody on one of those is told.
  if (bookings.length > 0) exec(`SET LOCAL session_replication_role = replica;
    UPDATE public.rent_buddy_bookings SET status='completed', started_at=now()-interval '5 days', completed_at=now()-interval '5 days'+interval '3 hours' WHERE id IN (${bookings.map((b) => `'${b}'`).join(",")});`, { single: true });
  booking = book(profile);
});

after(async () => {
  if (!HAVE_DB) return;
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  await pool!.end();
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Row };
}
const EVENTS = "/api/rent-a-buddy/admin/safety/events";
const press = (who: string, path: string, body: Row = {}, at = booking) => call(who, "POST", `/api/rent-a-buddy/bookings/${at}/safety/${path}`, body);
const act = (who: string, id: string, action: string, note?: string) => call(who, "PATCH", `${EVENTS}/${id}`, { action, note });
const events = (at = booking) => rows<Row>(`SELECT * FROM public.rent_buddy_safety_events WHERE booking_id='${at}'`);
const notices = (id: string) => rows<Row>(`SELECT * FROM public.notifications WHERE source_type='rent_buddy_safety_event' AND source_id='${id}'`);
/** Every page of a list, as an administrator's screen loads it. */
async function all(who: string, status = "open"): Promise<Row[]> {
  const out: Row[] = [];
  for (let next: string | null = "", n = 0; next !== null && n < 40; n++) {
    const r = await call(who, "GET", `${EVENTS}?status=${status}${next ? `&after=${encodeURIComponent(next)}` : ""}`);
    assert.equal(r.status, 200, r.text);
    out.push(...r.body.events);
    next = r.body.next;
  }
  return out;
}
async function until<T>(read: () => T, ok: (v: T) => boolean): Promise<T> {
  let v = read();
  for (let n = 0; n < 100 && !ok(v); n++) { await new Promise((r) => setTimeout(r, 50)); v = read(); }
  return v;
}
const forUs = (list: Row[]) => list.filter((n) => [traveler, buddy, stranger, adminA, adminB, adminBuddy].includes(n.user_id));
function store(type: string, ageSeconds: number, at = booking, actor = traveler, reference?: Date): string {
  const id = randomUUID();
  exec(`INSERT INTO public.rent_buddy_safety_events(id,booking_id,actor_user_id,target_user_id,event_type,event_status,created_at)
    VALUES('${id}','${at}','${actor}','${buddy}','${type}','open',${reference ? `'${reference.toISOString()}'::timestamptz` : "now()"}-interval '${ageSeconds} seconds');`);
  return id;
}
async function withFault<T>(fault: Parameters<Bridge["faults"]["push"]>[0], run: () => Promise<T>): Promise<T> {
  bridge.faults.push(fault);
  try { return await run(); } finally { bridge.faults.splice(bridge.faults.indexOf(fault), 1); }
}
// 500 and not 503: supabase-js repeats a 503 read by itself for seven seconds.
/** Runs `change` right before the first call that `when` picks. */
const justBefore = (when: (q: any) => boolean, change: () => void) => { let done = false; return (q: any) => { if (!done && when(q)) { done = true; change(); } return null; }; };
const failing = (method: string, target: string) => (r: { method: string; target: string }) =>
  r.method === method && r.target === target ? { status: 500, body: { code: "57014", message: "canceling statement" } } : null;

/** The same client, but a call that `hangs` picks, by its table and the words it asks for, never answers. */
const hanging = (hangs: (table: string, asked: unknown[]) => boolean) => {
  const watched = (builder: any, table: string, asked: unknown[]): any => new Proxy(builder, {
    get: (target, key) => {
      const value = target[key];
      if (key === "then") return hangs(table, asked) ? () => {} : value.bind(target);
      return typeof value !== "function" ? value : (...args: any[]) => watched(value.apply(target, args), table, [...asked, ...args.flat()]);
    },
  });
  return new Proxy(bridge.client, { get: (client: any, key) => key !== "from" ? client[key] : (table: string) => watched(client.from(table), table, []) });
};
/** The same client, but what is inserted into this table reaches the database only after a while. */
const slowInsert = (slow: string, ms: number) => new Proxy(bridge.client, { get: (client: any, key) => key !== "from" ? client[key] : (table: string) => table !== slow ? client.from(table) : {
  insert: (row: Row) => ({ then: (ok: any, no: any) => new Promise((done) => setTimeout(done, ms)).then(() => client.from(table).insert(row)).then(ok, no) }),
} });
async function through<T>(client: unknown, run: () => Promise<T>): Promise<T> {
  _setTestServiceClient(client as any);
  try { return await run(); } finally { _setTestServiceClient(bridge.client); }
}

describe("what an administrator reads", { skip }, () => {
  const buttons: Array<[string, () => string, string, Row, string]> = [
    ["the emergency phrase", () => traveler, "emergency-phrase", {}, "emergency_phrase_triggered"],
    ["\"I feel unsafe\"", () => traveler, "feel-unsafe", {}, "feel_unsafe"],
    ["the Buddy's emergency button", () => buddy, "feel-unsafe", { details: "Emergency button pressed from Safety Tools." }, "feel_unsafe"],
    ["an early end by the traveller", () => traveler, "end-early", { reason: "unsafe_behavior" }, "end_early"],
    ["an early end by the Buddy", () => buddy, "end-early", { reason: "Safety concern: he followed me" }, "end_early"],
    ["a distress check-in", () => traveler, "checkin", { checkinType: "uncomfortable", response: "uncomfortable" }, "comfort_check_distress"],
  ];
  for (const [name, reporter, path, body, type] of buttons) {
    it(`${name}: the words, both people, the city and the time`, async () => {
      const sent = await press(reporter(), path, body);
      assert.equal(sent.status, 200, sent.text);
      const [stored] = events();
      assert.equal(stored!.event_type, type);
      for (const who of [traveler, buddy, stranger]) {
        assert.equal((await call(who, "GET", EVENTS)).status, 403);
        assert.equal((await call(who, "GET", `${EVENTS}/count`)).status, 403);
        assert.equal((await act(who, stored!.id, "take")).status, 403);
      }
      const alert = (await all(adminA)).find((e) => e.id === stored!.id)!;
      const other = reporter() === traveler ? buddy : traveler;
      assert.deepEqual([alert.reporter.id, alert.reporter.role, alert.other_person.id, alert.other_person.role],
        [reporter(), reporter() === traveler ? "traveler" : "buddy", other, other === traveler ? "traveler" : "buddy"]);
      assert.equal(alert.reporter.name, reporter() === traveler ? "Synthetic Traveller" : "Synthetic Buddy");
      assert.ok(alert.reporter.handle && alert.other_person.handle, "the way to contact them");
      assert.deepEqual([alert.booking.city, alert.booking.booking_date, alert.booking.start_time.slice(0, 5)], ["Testville", new Date(Date.UTC(2026, 11, 20 + bookings.length)).toISOString().slice(0, 10), "10:00"]);
      for (const said of [body.details, body.reason, body.response]) if (said) assert.ok(JSON.stringify(alert.metadata).includes(said));
      const logged = rows<Row>(`SELECT * FROM public.rent_buddy_admin_access_logs WHERE resource_id='${stored!.id}'`);
      assert.deepEqual(logged.map((l) => [l.admin_id, l.resource, l.reason]), [[adminA, "safety_alert", "read"]]);
    });
  }

  it("the urgency list names every kind the database knows", () => {
    const known = rows<{ v: string }>(`SELECT unnest(enum_range(NULL::public.rent_buddy_safety_event_type))::text AS v`).map((r) => r.v);
    assert.deepEqual(SAFETY_ALERT_TIERS.flat().sort(), known.sort());
  });

  it("the most urgent kind is first, then the newest, and a page loses nothing when a colleague takes an alert", async () => {
    // Separate database calls can take longer than the one-second gap between ages.
    const reference = new Date();
    const alert = (kind: string, age: number) => store(kind, age, booking, traveler, reference);
    const low = alert("venue_scam_complaint", 1);
    const oldUrgent = alert("feel_unsafe", 500);
    const middle = Array.from({ length: 30 }, (_, n) => alert("end_early", 10 + n));
    const newUrgent = alert("emergency_phrase_triggered", 5);
    const mine = new Set([low, oldUrgent, newUrgent, ...middle]);
    const order = (await all(adminA)).map((e) => e.id).filter((id) => mine.has(id));
    assert.deepEqual(order, [newUrgent, oldUrgent, ...middle, low]);

    const first = await call(adminA, "GET", EVENTS);
    assert.ok(first.body.next);
    assert.equal(first.body.events.length, 25);
    assert.equal((await act(adminB, newUrgent, "take")).status, 200);
    const rest: string[] = [];
    for (let next = first.body.next; next;) {
      const r = await call(adminA, "GET", `${EVENTS}?after=${encodeURIComponent(next)}`);
      rest.push(...r.body.events.map((e: Row) => e.id)); next = r.body.next;
    }
    const seen = [...first.body.events.map((e: Row) => e.id), ...rest].filter((id: string) => mine.has(id));
    assert.deepEqual(seen, order);
  });

  it("the count is measured, and a failed read is an error and never an empty list or a nought", async () => {
    store("feel_unsafe", 1);
    const n = await call(adminA, "GET", `${EVENTS}/count`);
    const [real] = rows<Row>(`SELECT count(*) FILTER (WHERE event_status='open')::int AS open, count(*) FILTER (WHERE event_status='open' AND event_type IN ('feel_unsafe','emergency_phrase_triggered'))::int AS urgent, count(*) FILTER (WHERE event_status='reviewing')::int AS reviewing FROM public.rent_buddy_safety_events`);
    const { held_long, ...counted } = n.body;
    assert.deepEqual(counted, real);
    assert.equal(typeof held_long, "number");
    // "profiles" by a list of ids is the read of the names; the administrator's own role is read by one id.
    for (const table of ["rent_buddy_safety_events", "rent_buddy_bookings", "rent_buddy_profiles", "rent_buddy_admin_actions", "profiles"]) {
      const down = failing("GET", table);
      const r = await withFault((q: any) => (table !== "profiles" || q.params.get("id")?.startsWith("in.") ? down(q) : null), () => call(adminA, "GET", EVENTS));
      assert.deepEqual([r.status, r.body.events, r.body.total], [500, undefined, undefined], table);
    }
    for (const [method, table] of [["GET", "rent_buddy_safety_events"], ["HEAD", "rent_buddy_safety_events"], ["GET", "rent_buddy_bookings"], ["GET", "rent_buddy_profiles"]] as const) {
      const r = await withFault(failing(method, table), () => call(adminA, "GET", `${EVENTS}/count`));
      assert.deepEqual([r.status, r.body.open], [500, undefined], `${method} ${table}`);
    }
  });

  it("an alert somebody took more than an hour ago is marked and counted", async () => {
    const held = async () => (await call(adminB, "GET", `${EVENTS}/count`)).body.held_long as number;
    const id = store("feel_unsafe", 7200);
    const before = await held();
    assert.equal((await act(adminA, id, "take")).status, 200);
    const alert = async () => (await all(adminB, "reviewing")).find((e) => e.id === id)!;
    assert.deepEqual([await held() - before, (await alert()).held_long], [0, false], "taken just now, however old the alert is");
    exec(`UPDATE public.rent_buddy_admin_actions SET created_at=now()-interval '61 minutes' WHERE target_id='${id}'`);
    assert.deepEqual([await held() - before, (await alert()).held_long], [1, true]);
    assert.equal((await act(adminB, id, "release")).status, 200);
    assert.equal((await act(adminB, id, "take")).status, 200);
    assert.deepEqual([await held() - before, (await alert()).held_long], [0, false], "a new person has an hour of their own");
    assert.equal((await act(adminB, id, "resolve", "done")).status, 200);
  });

  it("refuses a status or a cursor it does not know", async () => {
    for (const q of ["status=closed", "after=2", "after=0~now~x", `after=${encodeURIComponent("0~2026-12-18T00:00:00Z),id.gt.(~" + randomUUID())}`]) {
      assert.equal((await call(adminA, "GET", `${EVENTS}?${q}`)).status, 400, q);
    }
  });

});

describe("an administrator who is a person of the case", { skip }, () => {
  const even = (text: string) => text.replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g, "<time>").replace(/"(ts|timestamp|uptime|latencyMs|durationMs|ms)":[\d.]+/g, '"$1":0');
  /** Every answer the administrator's GET routes give, with the ids of this story filled in. */
  async function everything(who: string, at: string, city: string): Promise<Map<string, string>> {
    const people: Record<string, string[]> = { userId: [traveler, adminBuddy], bookingId: [at], id: [city], city: ["Testville"] };
    const paths = new Set<string>();
    for (const route of readOfAdmins) {
      let filled = [route];
      for (const [name, values] of Object.entries(people)) filled = filled.flatMap((p) => (p.includes(`:${name}`) ? values.map((v) => p.replace(new RegExp(`:${name}\\b`, "g"), v)) : [p]));
      for (const p of filled) if (!/[:*{]/.test(p)) paths.add(p);
    }
    for (const status of ["open", "reviewing", "resolved"]) paths.add(`/rent-a-buddy/admin/safety/events?status=${status}`);
    for (const q of ["?view=all", "?status=open&type=user"]) paths.add(`/admin/reports${q}`);
    for (const q of ["?status=open", "?status=reviewing"]) paths.add(`/admin/moderation/reports${q}`);
    for (const status of ["dismissed", "actioned"]) paths.add(`/admin/moderation/reports?status=${status}`);
    for (const p of [`/admin/users?handle=${handleOf(adminBuddy)}`, "/rent-a-buddy/admin/support/reports?status=resolved", "/rent-a-buddy/admin/safety/flags?status=confirmed", "/admin/trust/reviews?status=resolved"]) paths.add(p);
    for (const status of ["watch", "under_review"]) paths.add(`/rent-a-buddy/admin/risk-review?status=${status}`);
    paths.add("/admin/events?reported=true");
    for (const status of ["dismissed", "escalated"]) paths.add(`/rent-a-buddy/admin/safety/flags?status=${status}`);
    const seen = new Map<string, string>();
    const queue = [...paths].filter((p) => !/stream|health|metrics$|access-log|audit|jobs/.test(p) || p.includes("rollout/cities"));
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let path = queue.shift(); path; path = queue.shift()) {
        const res = await fetch(`${origin}/api${path}`, { headers: { authorization: `Bearer ${who}`, connection: "close" } });
        seen.set(path, even(`${res.status} ${await res.text()}`));
      }
    }));
    return seen;
  }
  const handleOf = (id: string) => rows<Row>(`SELECT handle FROM public.profiles WHERE id='${id}'`)[0]!.handle as string;
  const changed = (a: Map<string, string>, b: Map<string, string>) => [...a.keys()].filter((k) => a.get(k) !== b.get(k)).sort();

  it("nothing they can read changes when the other person reports them; a colleague reads all of it", async () => {
    const own = book(adminProfile), city = randomUUID(), post = randomUUID();
    exec(`INSERT INTO public.rent_buddy_city_rollouts(id,city,status) VALUES('${city}','Testville','disabled');
      INSERT INTO public.posts(id,author_id,content) VALUES('${post}','${adminBuddy}','synthetic post');`);
    const before = await everything(adminBuddy, own, city), colleague = await everything(adminA, own, city);

    for (const [path, body] of [["safety/feel-unsafe", { details: "he grabbed my arm" }], ["safety/emergency-phrase", {}], ["check-in", { checkinType: "uncomfortable" }],
      ["safety/checkin", { checkinType: "unsafe" }], ["support/report", { category: "harassment", details: "he grabbed my arm" }], ["report", { reason: "harassment", details: "he grabbed my arm" }]] as const) {
      const r = await call(traveler, "POST", `/api/rent-a-buddy/bookings/${own}/${path}`, body);
      assert.ok(r.status < 300, `${path} ${r.text}`);
    }
    for (const [subjectType, subjectId] of [["user", adminBuddy], ["buddy_listing", adminProfile], ["post", post], ["user", stranger]]) {
      const r = await call(traveler, "POST", "/api/moderation/report", { subjectType, subjectId, category: "harassment", details: "he grabbed my arm" });
      assert.ok(r.status < 300, r.text);
    }
    exec(`SET LOCAL session_replication_role = replica;
      INSERT INTO public.rent_buddy_policy_flags(source_type,category,severity,booking_id,flagged_user_id,reporter_user_id) VALUES('report','harassment','high','${own}','${adminBuddy}','${traveler}');
      INSERT INTO public.rent_buddy_disputes(booking_id,raised_by,reason) VALUES('${own}','${traveler}','harassment');
      INSERT INTO public.moderation_reports(reporter_id,subject_type,subject_id,category,details) VALUES('${stranger}','post','${post}','spam','the owner was never recorded');
      INSERT INTO public.reports(reporter_id,target_type,target_id,reason_code) VALUES('${stranger}','user','${adminBuddy}','harassment'),('${stranger}','post','${post}','spam'),('${traveler}','user','${stranger}','spam');`, { single: true });
    const told = () => events(own).filter((e) => forUs(notices(e.id)).length === 2).map((e) => e.event_type).sort();
    assert.deepEqual(await until(told, (t) => t.length === 2), ["emergency_phrase_triggered", "feel_unsafe"], "the colleagues have been told");

    const routes = ["/rent-a-buddy/admin/safety/events?status=open", "/rent-a-buddy/admin/safety/events/count", "/rent-a-buddy/admin/bookings", `/rent-a-buddy/admin/bookings/${own}/sensitive`,
      "/rent-a-buddy/admin/support/reports", "/rent-a-buddy/admin/safety/flags", "/rent-a-buddy/admin/analytics", "/rent-a-buddy/admin/marketplace/analytics", "/rent-a-buddy/admin/buddy-reports",
      `/admin/rent-buddy/rollout/cities/${city}/metrics`, "/admin/moderation/reports", "/admin/reports", "/admin/reports?view=all", "/admin/media/reported",
      `/admin/users/${adminBuddy}/summary`, `/admin/users/${traveler}/summary`, `/admin/users/${adminBuddy}/moderation-summary`];
    // The compass dashboard counts all safety notices of the platform (SOS, Safe Return and these) in one number, without a person or a booking.
    assert.deepEqual(changed(before, await everything(adminBuddy, own, city)).filter((k) => k !== "/admin/compass/dashboard"), []);
    const read = changed(colleague, await everything(adminA, own, city));
    routes.push("/admin/notification-delivery-attempts");
    for (const route of routes) assert.ok(read.includes(route), `a colleague reads it in ${route}; changed: ${read}`);
    const mine = (await call(adminBuddy, "GET", "/api/rent-a-buddy/admin/bookings")).body.bookings as Row[];
    assert.deepEqual(mine.filter((b) => [own, booking].includes(b.id)).map((b) => [b.id === own, b.safetyStatus, b.safetyStatusHidden]).sort(), [[false, "normal", undefined], [true, null, true]]);
  });

  it("an off-app case: an administrator who is the Buddy, or who travels with that Buddy, reads nothing of it, whatever a colleague decides", async () => {
    const own = book(adminProfile), alsoTheirs = book(adminProfile), city = randomUUID(), caseOf = () => rows<Row>(`SELECT * FROM public.rent_buddy_policy_flags WHERE flagged_user_id='${adminBuddy}' AND category='off_app_solicitation'`);
    const wrote = (at: string, n: number) => exec(`INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,metadata) SELECT '${at}','${adminBuddy}','off_app_solicitation_warning','{"excerpt":"write to my whatsapp","visibility":"admin_only"}' FROM generate_series(1,${n});`);
    // `stranger` is an administrator here, and the traveller of the second booking.
    exec(`SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role='admin' WHERE id='${stranger}'; UPDATE public.rent_buddy_bookings SET traveler_id='${stranger}' WHERE id='${alsoTheirs}';
      INSERT INTO public.rent_buddy_city_rollouts(id,city,status) VALUES('${city}','Testville','disabled');`, { single: true });
    try {
      const views = async () => [await everything(adminBuddy, own, city), await everything(stranger, own, city), await everything(adminA, own, city)] as const;
      // The compass dashboard counts every notice of the platform, without a person, a booking or a word.
      const theirs = (a: Map<string, string>, b: Map<string, string>) => changed(a, b).filter((k) => k !== "/admin/compass/dashboard");
      const before = await views();
      wrote(own, 2); wrote(alsoTheirs, 1);
      const hit = { buddyUserId: adminBuddy, bookingId: own, messageId: randomUUID(), excerpt: "write to my whatsapp", offenceCount: 3 };
      await alertOffAppCase(bridge.client, log, hit);
      const [opened] = caseOf();
      const told = rows<Row>(`SELECT user_id FROM public.notifications WHERE source_type='rent_buddy_policy_flag' AND source_id='${opened!.id}' ORDER BY 1`).map((n) => n.user_id);
      assert.deepEqual([told.includes(adminA), told.includes(adminB), told.includes(adminBuddy), told.includes(stranger), errors.filter((m) => /off-app/.test(m))], [true, true, false, false, []]);
      const opens = await views();
      assert.deepEqual([theirs(before[0], opens[0]), theirs(before[1], opens[1])], [[], []], "open");
      const seen = changed(before[2], opens[2]);
      for (const path of ["/rent-a-buddy/admin/safety/flags", "/rent-a-buddy/admin/marketplace/analytics", "/admin/notification-delivery-attempts", `/admin/rent-buddy/rollout/cities/${city}/metrics`]) assert.ok(seen.includes(path), `a colleague reads it in ${path}; changed: ${seen}`);
      for (const [action, status] of [["escalate", "escalated"], ["dismiss", "dismissed"]]) {
        for (const who of [adminBuddy, stranger]) assert.equal((await call(who, "POST", `/api/rent-a-buddy/admin/safety/flags/${opened!.id}/${action}`)).status, 404);
        assert.equal((await call(adminA, "POST", `/api/rent-a-buddy/admin/safety/flags/${opened!.id}/${action}`, { notes: "synthetic" })).status, 200);
        const decided = await views();
        assert.deepEqual([theirs(before[0], decided[0]), theirs(before[1], decided[1])], [[], []], status);
        assert.ok(changed(opens[2], decided[2]).includes(`/rent-a-buddy/admin/safety/flags?status=${status}`));
      }
      // Who the administrator is cannot be compared with the bookings: the list fails, and does not show the case.
      const unread = await withFault((q: any) => (q.method === "GET" && q.target === "buddy_booking_events" && /actor_user_id/.test(q.params.get("select") ?? "") ? { status: 500, body: { code: "57014", message: "canceling statement" } } : null),
        () => call(stranger, "GET", "/api/rent-a-buddy/admin/safety/flags?status=dismissed"));
      assert.equal(unread.status, 500);
    } finally {
      exec(`DELETE FROM public.notification_dispatch_pending WHERE notification_id IN (SELECT id FROM public.notifications WHERE source_type='rent_buddy_policy_flag'); DELETE FROM public.notifications WHERE source_type='rent_buddy_policy_flag';
        DELETE FROM public.rent_buddy_policy_flags WHERE flagged_user_id='${adminBuddy}'; DELETE FROM public.rent_buddy_city_rollouts WHERE id='${city}';
        SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role='user' WHERE id='${stranger}'; UPDATE public.rent_buddy_bookings SET traveler_id='${traveler}' WHERE id='${alsoTheirs}';`, { single: true });
    }
  });

  it("nothing they can read says that a colleague handled a report about them, who it was, or what was noted", async () => {
    const NOTE = `what the colleague wrote ${randomUUID()}`, own = book(adminProfile), post = randomUUID(), trip = randomUUID(), city = randomUUID();
    const trust = (q: any) => (q.method === "GET" && q.target === "feature_flags" && q.params.get("flag") === "eq.trust_engine_enabled" ? { status: 200, body: { enabled: true } } : null);
    exec(`INSERT INTO public.posts(id,author_id,content) VALUES('${post}','${adminBuddy}','synthetic post');
      INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES('${trip}','${adminBuddy}','synthetic trip','Testville');`);
    assert.equal((await press(traveler, "feel-unsafe", {}, own)).status, 200);
    assert.equal((await call(traveler, "POST", `/api/rent-a-buddy/bookings/${own}/support/report`, { category: "harassment" })).status, 201);
    const support = rows<Row>(`SELECT id FROM public.rent_buddy_support_reports WHERE booking_id='${own}'`)[0]!.id;
    const flag = randomUUID(), legacy = Array.from({ length: 5 }, () => randomUUID()), modern = Array.from({ length: 4 }, () => randomUUID());
    exec(`SET LOCAL session_replication_role = replica;
      INSERT INTO public.rent_buddy_policy_flags(id,source_type,category,booking_id,flagged_user_id) VALUES('${flag}','report','harassment','${own}','${adminBuddy}');
      INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code) VALUES ${legacy.map((id, n) => `('${id}','${stranger}','${["user", "profile", "post", "post", "trip"][n]}','${[adminBuddy, adminBuddy, post, post, trip][n]}','spam')`).join(",")};
      INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES ${modern.map((id, n) => `('${id}','${stranger}','${["user", "user", "post", "user"][n]}','${n === 2 ? post : adminBuddy}','${adminBuddy}','spam')`).join(",")};`, { single: true });
    try {
      const before = await everything(adminBuddy, own, city);
      const ok = async (method: string, path: string, body: Row) => { const a = await call(adminA, method, path, body); assert.ok(a.status < 300, `${path} ${a.text}`); };
      await withFault(trust, async () => {
        for (const e of events(own)) { await ok("PATCH", `${EVENTS}/${e.id}`, { action: "take" }); await ok("PATCH", `${EVENTS}/${e.id}`, { action: "resolve", note: NOTE }); }
        await ok("PATCH", `/api/rent-a-buddy/admin/support/reports/${support}`, { status: "resolved", adminNotes: NOTE });
        await ok("POST", `/api/rent-a-buddy/admin/safety/flags/${flag}/confirm`, { notes: NOTE });
        await ok("POST", `/api/rent-a-buddy/admin/users/${adminBuddy}/risk-status`, { status: "watch", note: NOTE });
        await ok("POST", `/api/admin/reports/${legacy[0]}/resolve`, { action: NOTE, notes: NOTE, upheld: true });
        await ok("POST", `/api/admin/reports/${legacy[1]}/resolve`, { action: "warn", notes: NOTE }); // the name of a measure, and none was taken
        await ok("POST", `/api/admin/reports/${legacy[2]}/dismiss`, { notes: NOTE });
        await ok("POST", `/api/admin/trips/${trip}/report-resolve`, { resolution: "accepted", reason: NOTE });
        for (const [n, decision] of ["dismissed", "actioned"].entries()) await ok("POST", `/api/admin/moderation/reports/${modern[n]}/review`, { decision, note: NOTE });
        const ledger = randomUUID(); exec(`INSERT INTO public.trust_events(id,user_id,event_type,source_type,category,status,metadata) VALUES('${ledger}','${adminBuddy}','message_report_confirmed','moderation','communication','pending_review','{"reason":"${NOTE}"}')`);
        exec(`INSERT INTO public.trust_reviews(user_id,review_type,source_event_id,notes,metadata) VALUES('${adminBuddy}','gaming_suspected','${ledger}','${NOTE}','{"reportId":"${legacy[0]}"}');`);
        assert.deepEqual(changed(before, await everything(adminBuddy, own, city)).filter((k) => k !== "/admin/compass/dashboard"), [], "answers to reports");

        // Measures may be seen; not why, not by whom, and not that a report led to them.
        await ok("POST", `/api/admin/users/${adminBuddy}/warn`, { reason: NOTE, report_id: modern[3] });
        await ok("PATCH", `/api/admin/users/${adminBuddy}/moderation-action`, { action_type: "message_limit", reason: NOTE });
        await ok("POST", `/api/admin/reports/${legacy[3]}/hide-content`, { reason: NOTE });
        exec(`INSERT INTO public.trust_restrictions(user_id,restriction_type,reason) VALUES('${adminBuddy}','hosting_restricted','${NOTE}');
          INSERT INTO public.trust_caps(user_id,category,ceiling_score,reason_code,source_event_id) SELECT user_id,'communication',40,'${NOTE}',id FROM public.trust_events WHERE user_id='${adminBuddy}';
          INSERT INTO public.user_account_states(user_id,state,reason,set_by) VALUES('${adminBuddy}','restricted','${NOTE}','${adminA}');`);
      });
      const mine = await everything(adminBuddy, own, city);
      const said = [NOTE, ...legacy, ...modern, support, flag];
      const tells = [...mine].filter(([path, text]) => !path.includes("/admin/users/" + traveler) && said.some((w) => text.includes(w))).map(([path]) => path);
      assert.deepEqual(tells, []);
      const summary = JSON.parse(mine.get(`/admin/users/${adminBuddy}/summary`)!.slice(4));
      assert.deepEqual(summary.moderationActions.map((a: Row) => [a.action_type, a.reason, a.performed_by]).sort(), [["content_removed", null, null], ["message_limit", null, null], ["warn", null, null]]);
      assert.deepEqual([summary.accountStates, summary.trustRestrictions].map((l: Row[]) => l.map((x) => [x.state ?? x.restriction_type, x.reason])), [[["restricted", null]], [["hosting_restricted", null]]]);
      assert.deepEqual(JSON.parse(mine.get(`/admin/users/${adminBuddy}/moderation-summary`)!.slice(4)).moderationActions, summary.moderationActions);

      const caps = JSON.parse(mine.get(`/admin/trust/users/${adminBuddy}`)!.slice(4)).caps as Row[];
      assert.ok(caps.some((c) => c.category === "communication") && caps.every((c) => c.reasonCode === null && c.sourceEventId === null), "a ceiling may be seen, not why");

      const colleague = await everything(adminA, own, city);
      assert.ok(JSON.stringify(JSON.parse(colleague.get(`/admin/trust/users/${adminBuddy}`)!.slice(4)).caps).includes(NOTE));
      for (const path of [`/admin/users/${adminBuddy}/summary`, `/admin/users/${adminBuddy}/moderation-summary`, `/admin/users?handle=${handleOf(adminBuddy)}`, `/admin/trust/users/${adminBuddy}`, "/admin/trust/events/pending", "/admin/trust/reviews", "/admin/trust/gaming-flags", "/admin/reports?view=all", "/rent-a-buddy/admin/risk-review?status=watch"]) {
        assert.ok(said.some((w) => colleague.get(path)!.includes(w)), `a colleague reads it in ${path}`);
      }
    } finally {
      exec(`DELETE FROM public.user_account_states WHERE user_id='${adminBuddy}'; DELETE FROM public.trust_restrictions WHERE user_id='${adminBuddy}'; DELETE FROM public.moderation_actions WHERE target_user_id='${adminBuddy}'; DELETE FROM public.trust_caps WHERE user_id='${adminBuddy}'; DELETE FROM public.trust_reviews WHERE user_id='${adminBuddy}'; DELETE FROM public.trust_events WHERE user_id='${adminBuddy}';
        DELETE FROM public.reports WHERE reporter_id='${stranger}'; DELETE FROM public.trips WHERE id='${trip}'; UPDATE public.rent_buddy_profiles SET risk_review_status='normal', risk_review_note=NULL WHERE id='${adminProfile}';`);
    }
  });

  it("in the record of another person, the answer to a report that is kept from them is left out, and a measure says no reason", async () => {
    const own = book(adminProfile), legacy = randomUUID(), modern = randomUUID(), free = randomUUID(); // the traveller is the other person on a booking of theirs
    assert.ok(own);
    exec(`INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code) VALUES('${legacy}','${traveler}','user','${stranger}','spam'),('${free}','${buddy}','user','${stranger}','spam');
      INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES('${modern}','${traveler}','user','${stranger}','${stranger}','spam');
      INSERT INTO public.moderation_actions(target_user_id,performed_by,action_type,reason,metadata) VALUES
        ('${stranger}','${adminA}','report_dismissed','kept note','{"report_id":"${legacy}","report_table":"reports"}'),('${stranger}','${adminA}','report_actioned','kept note','{"report_id":"${modern}"}'),
        ('${stranger}','${adminA}','warn','kept note','{"report_id":"${modern}","report_table":"moderation_reports"}'),('${stranger}','${adminA}','report_resolved','open note','{"report_id":"${free}","report_table":"reports"}');`);
    for (const path of ["summary", "moderation-summary"]) {
      const actions = async (who: string) => ((await call(who, "GET", `/api/admin/users/${stranger}/${path}`)).body.moderationActions as Row[]).map((a) => [a.action_type, a.reason, a.performed_by]).sort();
      assert.deepEqual(await actions(adminBuddy), [["report_resolved", "open note", adminA], ["warn", null, null]], path);
      assert.equal((await actions(adminA)).filter(([, reason]) => reason === "kept note").length, 3, path);
      const blind = await withFault(failing("GET", "moderation_actions"), () => call(adminA, "GET", `/api/admin/users/${stranger}/${path}`));
      assert.deepEqual([blind.status, blind.body.moderationActions], [500, undefined], path);
      // The measures were read, and the reports they cite were not: which of them to leave out is unknown.
      const half = await withFault(failing("GET", "moderation_reports"), () => call(adminBuddy, "GET", `/api/admin/users/${stranger}/${path}`));
      assert.equal(half.status, 500, half.text);
      assert.match(half.body.message, /moderationActions could not be read/);
      assert.doesNotMatch(half.text, /kept note|open note/);
    }
    exec(`DELETE FROM public.moderation_actions WHERE target_user_id='${stranger}'; DELETE FROM public.reports WHERE id IN ('${legacy}','${free}');`);
  });

  it("a report that arrives between the two reads is not in the list either", async () => {
    const post = randomUUID(), trip = randomUUID(), event = randomUUID();
    exec(`SET LOCAL session_replication_role = replica; INSERT INTO public.posts(id,author_id,content) VALUES('${post}','${adminBuddy}','synthetic post');
      INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES('${trip}','${adminBuddy}','synthetic trip','Testville');
      INSERT INTO public.events(id,host_id,title) VALUES('${event}','${adminBuddy}','synthetic event');`, { single: true });
    const cases: Array<[string, string, string, string, (b: Row) => number | null]> = [
      ["/api/admin/reports", "reports", "user", adminBuddy, (b) => b.total], ["/api/admin/reports?view=all", "reports", "post", post, (b) => b.total],
      [`/api/admin/users/${stranger}/summary`, "reports", "post", post, () => null], [`/api/admin/users/${stranger}/moderation-summary`, "reports", "user", adminBuddy, () => null],
      ["/api/admin/media/reported", "reports", "post", post, (b) => b.pagination.total], ["/api/admin/trips", "reports", "trip", trip, (b) => b.total],
      ["/api/admin/events?reported=true", "reports", "event", event, (b) => b.total], ["/api/admin/moderation/reports", "moderation_reports", "user", adminBuddy, (b) => b.total],
    ];
    for (const [path, table, type, id, total] of cases) {
      const before = await call(adminBuddy, "GET", path), late = randomUUID();
      assert.equal(before.status, 200, before.text);
      // The read of the list is the one that asks for more than who and what.
      const arrives = justBefore((q) => q.method === "GET" && q.target === table && /severity|category/.test(q.params.get("select")), () => exec(table === "reports"
        ? `INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code) VALUES('${late}','${stranger}','${type}','${id}','spam')`
        : `INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES('${late}','${stranger}','${type}','${id}','${id}','spam')`));
      const after = await withFault(arrives, () => call(adminBuddy, "GET", path));
      assert.deepEqual([after.status, total(after.body), after.text.includes(late)], [200, total(before.body), false], path);
      assert.equal(rows(`SELECT 1 FROM public.${table} WHERE id='${late}'`).length, 1, "it did arrive");
      const colleague = await call(adminA, "GET", path);
      assert.ok(colleague.text.includes(late) || colleague.text.includes(id), `a colleague reads it in ${path}`);
      exec(`DELETE FROM public.${table} WHERE id='${late}'`);
    }
    exec(`SET LOCAL session_replication_role = replica; DELETE FROM public.trips WHERE id='${trip}'; DELETE FROM public.events WHERE id='${event}';`, { single: true });
  });

  it("the number of people somebody restricted does not count what a report made", async () => {
    const count = async (who: string) => (await call(who, "GET", `/api/admin/users/${traveler}/summary`)).body.restrictCount;
    const before = await count(adminBuddy);
    const r = await call(traveler, "POST", "/api/reports", { target_type: "user", target_id: adminBuddy, reason_code: "harassment" });
    assert.ok(r.status < 300, r.text);
    assert.equal(rows(`SELECT 1 FROM public.user_restrictions WHERE restrictor_id='${traveler}' AND restricted_id='${adminBuddy}'`).length, 1);
    assert.deepEqual([await count(adminBuddy), await count(adminA)], [before, before]);
    exec(`INSERT INTO public.user_restrictions(restrictor_id,restricted_id) VALUES('${traveler}','${stranger}')`);
    assert.equal(await count(adminBuddy), before + 1, "what the person did themselves counts");
    exec(`DELETE FROM public.user_restrictions WHERE restrictor_id='${traveler}'; DELETE FROM public.user_interaction_cooldowns WHERE target_user_id='${traveler}'; DELETE FROM public.reports WHERE reporter_id='${traveler}';`);
  });

  it("the risk scan: whoever runs it does not raise their own status, is told nothing, and a colleague's scan does it", async () => {
    const own = book(adminProfile), at = book(profile);
    exec(`DELETE FROM public.rent_buddy_safety_events WHERE target_user_id IN ('${buddy}','${adminBuddy}')`); // what the other tests left
    const status = (id: string) => rows<Row>(`SELECT risk_review_status FROM public.rent_buddy_profiles WHERE id='${id}'`)[0]!.risk_review_status;
    for (const [where, whom] of [[own, adminBuddy], [own, adminBuddy], [at, buddy], [at, buddy]]) exec(`INSERT INTO public.rent_buddy_safety_events(booking_id,actor_user_id,target_user_id,event_type,event_status) VALUES('${where}','${traveler}','${whom}','harassment_reported','open')`);
    const unread = (q: any) => (q.method === "GET" && q.target === "rent_buddy_profiles" && /risk_review_status/.test(q.params.get("select")) ? { status: 500, body: { code: "57014", message: "down" } } : null);
    const scan = (who: string) => call(who, "POST", "/api/rent-a-buddy/admin/run-risk-scan", {});
    const blind = [await withFault(unread, () => scan(adminBuddy)), await withFault(unread, () => scan(adminA))].map((r) => r.body.skipped.map((s: Row) => s.userId));
    assert.deepEqual(blind.map((l) => [l.includes(adminBuddy), l.includes(buddy)]), [[false, true], [true, true]]);
    // The scan breaks off after it found both and raised one: the partial answer names the Buddy, and not the one who reads it.
    const breaks = (q: any) => (q.method === "GET" && q.target === "rent_buddy_safety_events" && q.params.get("event_type") === "eq.off_app_payment_attempt" ? { status: 500, body: { code: "57014", message: "down" } } : null);
    for (const [who, whom] of [[adminBuddy, [buddy]], [adminA, [adminBuddy]]] as const) {
      const partial = await withFault(breaks, () => scan(who));
      assert.deepEqual([partial.status, partial.body.error, partial.body.flagged.map((f: Row) => f.userId)], [500, "scan_incomplete", whom], partial.text);
      assert.ok(who === adminA || !partial.text.includes(adminBuddy));
      const both = await withFault((q: any) => breaks(q) ?? unread(q), () => scan(who));
      assert.deepEqual([both.status, both.body.skipped.map((s: Row) => s.userId).includes(adminBuddy)], [500, who === adminA]);
    }
    exec(`UPDATE public.rent_buddy_profiles SET risk_review_status='normal', risk_review_note=NULL WHERE id IN ('${profile}','${adminProfile}')`);
    errors.length = 0;
    const mine = await scan(adminBuddy);
    assert.equal(mine.status, 200, mine.text);
    assert.ok(!mine.text.includes(adminBuddy) && mine.text.includes(buddy));
    assert.deepEqual([status(adminProfile), status(profile)], ["normal", "under_review"]);
    assert.match(errors.join(" | "), /a COLLEAGUE has to run the scan/);
    const theirs = await scan(adminA);
    assert.ok(theirs.body.flagged.some((f: Row) => f.userId === adminBuddy));
    const review = async (who: string) => (await call(who, "GET", "/api/rent-a-buddy/admin/risk-review?status=under_review")).body.profiles.map((p: Row) => p.user_id);
    assert.deepEqual([(await review(adminA)).includes(adminBuddy), (await review(adminBuddy)).includes(adminBuddy), (await review(adminBuddy)).includes(buddy)], [true, false, true]);
    exec(`UPDATE public.rent_buddy_profiles SET risk_review_status='normal', risk_review_note=NULL WHERE id IN ('${profile}','${adminProfile}'); DELETE FROM public.rent_buddy_safety_events WHERE booking_id IN ('${own}','${at}')`);
  });

  it("the one who leads the group is a person of the booking", async () => {
    exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET group_lead_id='${adminBuddy}' WHERE id='${booking}'`, { single: true });
    const id = store("feel_unsafe", 1);
    assert.ok(!(await all(adminBuddy)).some((e) => e.id === id));
    assert.equal((await act(adminBuddy, id, "take")).status, 404);
    await tellAdministrators(bridge.client, id, log);
    assert.deepEqual(forUs(notices(id)).map((n) => n.user_id).sort(), [adminA, adminB].sort());
  });

  it("reports on their own trip and event: not listed, and not closed by their own hand", async () => {
    const trip = randomUUID(), event = randomUUID(), ids = [randomUUID(), randomUUID()];
    exec(`SET LOCAL session_replication_role = replica;
      INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES('${trip}','${adminBuddy}','synthetic trip','Testville'); INSERT INTO public.events(id,host_id,title) VALUES('${event}','${adminBuddy}','synthetic event');
      INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code) VALUES('${ids[0]}','${stranger}','trip','${trip}','spam'),('${ids[1]}','${stranger}','event','${event}','spam');`, { single: true });
    for (const [path, id] of [["/api/admin/trips", trip], ["/api/admin/events?reported=true", event]]) {
      assert.deepEqual([(await call(adminBuddy, "GET", path!)).text.includes(id!), (await call(adminA, "GET", path!)).text.includes(id!)], [false, true], path);
    }
    const closed = async (who: string) => {
      const t = await call(who, "POST", `/api/admin/trips/${trip}/report-resolve`, { resolution: "accepted" });
      const e = await call(who, "PATCH", `/api/admin/events/${event}/moderate`, { action: "hide" });
      assert.deepEqual([t.status, e.status], [200, 200], t.text + e.text);
      return [t.body.resolvedCount, e.body.reportsResolved, ...ids.map((id) => rows<Row>(`SELECT status FROM public.reports WHERE id='${id}'`)[0]!.status)];
    };
    assert.deepEqual(await closed(adminBuddy), [0, 0, "open", "open"]);
    exec(`UPDATE public.events SET visibility='public' WHERE id='${event}'`);
    assert.deepEqual(await closed(adminA), [1, 1, "resolved", "resolved"]);
    exec(`SET LOCAL session_replication_role = replica; DELETE FROM public.moderation_actions WHERE target_user_id='${adminBuddy}'; DELETE FROM public.reports WHERE id IN ('${ids.join("','")}'); DELETE FROM public.trips WHERE id='${trip}'; DELETE FROM public.event_activity_log WHERE event_id='${event}'; DELETE FROM public.events WHERE id='${event}';`, { single: true });
  });

  it("what cannot be checked: the reporter is hidden while the owner of the content is unknown, a support report is not changed, and the number of reports on oneself is never one", async () => {
    const post = randomUUID(), id = randomUUID();
    exec(`SET LOCAL session_replication_role = replica; INSERT INTO public.posts(id,author_id,content) VALUES('${post}','${buddy}','synthetic post');
      INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,category,details) VALUES('${id}','${stranger}','post','${post}','spam','words of the reporter');
      INSERT INTO public.reports(reporter_id,target_type,target_id,reason_code) VALUES('${stranger}','user','${adminBuddy}','spam');`, { single: true });
    const list = async () => (await call(adminBuddy, "GET", "/api/admin/moderation/reports?subject_type=post")).body.reports.find((r: Row) => r.id === id);
    assert.equal((await list()).reporter_id, stranger);
    const unknown = await withFault(failing("GET", "posts"), list);
    assert.deepEqual([unknown.reporter_id, unknown.details, unknown.ownerUnknown], [null, null, true]);

    assert.equal((await call(traveler, "POST", `/api/rent-a-buddy/bookings/${booking}/support/report`, { category: "harassment" })).status, 201);
    const support = rows<Row>(`SELECT id FROM public.rent_buddy_support_reports WHERE booking_id='${booking}'`)[0]!.id;
    const blind = await withFault(failing("GET", "rent_buddy_support_reports"), () => call(adminBuddy, "PATCH", `/api/rent-a-buddy/admin/support/reports/${support}`, { status: "resolved" }));
    assert.equal(blind.status, 500);
    assert.equal(rows<Row>(`SELECT status FROM public.rent_buddy_support_reports WHERE id='${support}'`)[0]!.status, "open");

    const count = async (who: string) => (await call(who, "GET", `/api/admin/users?handle=${handleOf(adminBuddy)}`)).body.openReports;
    const real = rows<Row>(`SELECT count(*)::int AS n FROM public.reports WHERE target_id='${adminBuddy}' AND status='open'`)[0]!.n;
    assert.deepEqual([await count(adminBuddy), await count(adminA), real > 0], [null, real, true]);
    exec(`DELETE FROM public.reports WHERE reporter_id='${stranger}'`);
  });

  it("they cannot act on it either, and are told that it does not exist", async () => {
    const own = book(adminProfile);
    assert.equal((await press(traveler, "feel-unsafe", {}, own)).status, 200);
    assert.equal((await call(traveler, "POST", `/api/rent-a-buddy/bookings/${own}/support/report`, { category: "harassment" })).status, 201);
    const alert = events(own)[0]!.id, report = rows<Row>(`SELECT id FROM public.rent_buddy_support_reports WHERE booking_id='${own}'`)[0]!.id;
    const flag = randomUUID(), about = randomUUID(), legacy = randomUUID(), post = randomUUID();
    exec(`SET LOCAL session_replication_role = replica; INSERT INTO public.posts(id,author_id,content) VALUES('${post}','${adminBuddy}','synthetic post');
      INSERT INTO public.rent_buddy_policy_flags(id,source_type,category,booking_id,flagged_user_id) VALUES('${flag}','report','harassment','${own}','${adminBuddy}');
      INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES('${about}','${stranger}','user','${adminBuddy}','${adminBuddy}','spam');
      INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code) VALUES('${legacy}','${stranger}','user','${adminBuddy}','spam');`, { single: true });
    const steps = (a: string, r: string, f: string, m: string, l: string): Array<[string, string, Row]> => [
      ["PATCH", `${EVENTS}/${a}`, { action: "take" }], ["PATCH", `/api/rent-a-buddy/admin/support/reports/${r}`, { status: "resolved" }],
      ...["dismiss", "confirm", "escalate"].map((x): [string, string, Row] => ["POST", `/api/rent-a-buddy/admin/safety/flags/${f}/${x}`, {}]),
      ["POST", `/api/admin/moderation/reports/${m}/review`, { decision: "dismissed" }],
      ["POST", `/api/admin/reports/${l}/resolve`, { action: "none" }], ["POST", `/api/admin/reports/${l}/dismiss`, {}], ["POST", `/api/admin/reports/${l}/hide-content`, {}],
      ["POST", `/api/admin/media/${l}/moderate`, { target: "report", action: "reject" }],
      ["GET", `/api/admin/moderation/reports/${m}/content/post/${post}/removal`, {}],
    ];
    const none = steps(randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID());
    for (const [n, [method, path, body]] of steps(alert, report, flag, about, legacy).entries()) {
      const refused = await call(adminBuddy, method, path, body), missing = await call(adminBuddy, ...none[n]!);
      assert.deepEqual([refused.status, refused.text], [404, missing.text], `${path}: the same answer, word for word`);
      assert.equal(missing.status, 404, path);
    }
    const removal = (id: string) => fetch(`${origin}/api/admin/moderation/reports/${id}/content/post/${post}/removal`, {
      method: "POST", headers: { authorization: `Bearer ${adminBuddy}`, "content-type": "application/json", "idempotency-key": randomUUID(), connection: "close" },
      body: JSON.stringify({ reason: "synthetic", expected_content_token: "0".repeat(64), expected_report_token: "0".repeat(64) }) }).then(async (a) => [a.status, await a.text()]);
    const gone = await removal(randomUUID());
    assert.deepEqual([gone[0], await removal(about)], [404, gone]);
    assert.equal(events(own)[0]!.event_status, "open");
    for (const table of ["rent_buddy_support_reports", "rent_buddy_policy_flags", "moderation_reports", "reports"]) {
      for (const row of rows<Row>(`SELECT status FROM public.${table} WHERE id IN ('${report}','${flag}','${about}','${legacy}')`)) assert.equal(row.status, "open", table);
    }
    assert.equal((await act(adminA, alert, "take")).status, 200);
    assert.equal((await call(adminA, "PATCH", `/api/rent-a-buddy/admin/support/reports/${report}`, { status: "resolved" })).status, 200);
  });

  it("an alert that names them is theirs to leave alone even when the booking is not", async () => {
    const reporter = store("feel_unsafe", 1, booking, adminBuddy), target = store("harassment_reported", 1);
    exec(`UPDATE public.rent_buddy_safety_events SET target_user_id='${adminBuddy}' WHERE id='${target}'`);
    const seen = (await all(adminBuddy)).map((e) => e.id);
    assert.ok(!seen.includes(reporter) && !seen.includes(target));
    for (const id of [reporter, target]) assert.equal((await act(adminBuddy, id, "take")).status, 404);
    exec(`UPDATE public.rent_buddy_safety_events SET event_type='feel_unsafe' WHERE id='${target}'`);
    for (const id of [reporter, target]) {
      exec(`UPDATE public.rent_buddy_safety_events SET event_status='resolved' WHERE booking_id='${booking}' AND id<>'${id}'; UPDATE public.rent_buddy_safety_events SET event_status='open' WHERE id='${id}'`);
      await tellAdministrators(bridge.client, id, log);
      assert.deepEqual(forUs(notices(id)).map((n) => n.user_id).sort(), [adminA, adminB].sort());
    }
  });

  it("when their own bookings cannot be read, the list is refused and every safety flag is left out", async () => {
    const fault = (q: any) => (q.method === "GET" && q.target === "rent_buddy_bookings" && q.params.has("traveler_id") ? { status: 500, body: { code: "57014", message: "canceling statement" } } : null);
    await withFault(fault, async () => {
      for (const path of [EVENTS, `${EVENTS}/count`, "/api/rent-a-buddy/admin/support/reports", "/api/rent-a-buddy/admin/safety/flags", "/api/rent-a-buddy/admin/analytics", "/api/rent-a-buddy/admin/buddy-reports", "/api/admin/moderation/reports", "/api/admin/reports"]) {
        assert.equal((await call(adminA, "GET", path)).status, 500, path);
      }
      const list = await call(adminA, "GET", "/api/rent-a-buddy/admin/bookings");
      assert.equal(list.status, 200);
      for (const b of list.body.bookings) assert.deepEqual([b.safetyStatus, b.safetyStatusHidden], [null, true]);
    });
  });

  it("nobody else can read it: the log says so, loudly", async () => {
    const own = book(adminProfile);
    assert.equal((await press(traveler, "feel-unsafe", {}, own)).status, 200);
    const alone = (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin"
      ? { status: 200, body: [{ id: adminBuddy, account_status: "active", user_account_states: [] }, { id: adminA, account_status: "deleted", user_account_states: [] }] } : null);
    await withFault(alone, async () => {
      assert.equal((await call(adminBuddy, "GET", EVENTS)).status, 200);
      await until(() => errors.join(" | "), (said) => /NO OTHER active administrator/.test(said)); // the notice to nobody is logged too, before or after it
    });
    assert.match(errors.join(" | "), /NO OTHER active administrator/);
  });
});

describe("working an alert to its end", { skip }, () => {
  it("take, resolve with a note, reopen: who did it and when is kept, and the note is not where the reported person can read it", async () => {
    const id = store("feel_unsafe", 1);
    assert.equal((await act(adminA, id, "take")).status, 200);
    const held = (await all(adminB, "reviewing")).find((e) => e.id === id)!;
    assert.deepEqual([held.history[0].by, held.history[0].by_me, held.history[0].action], ["Admin A", false, "safety_alert_taken"]);
    assert.equal((await act(adminB, id, "resolve", "done")).status, 409, "a colleague holds it");
    assert.equal((await act(adminA, id, "resolve", "  ")).status, 400, "closing needs a note");
    assert.equal((await act(adminA, id, "resolve", "Called her. She is safe.")).status, 200);
    const done = (await all(adminA, "resolved")).find((e) => e.id === id)!;
    assert.deepEqual([done.history[0].note, done.history[0].by_me], ["Called her. She is safe.", true]);
    assert.deepEqual([events()[0]!.event_status, events()[0]!.admin_notes], ["resolved", null]);
    assert.equal((await act(adminB, id, "reopen")).status, 200);
    assert.equal(events()[0]!.event_status, "open");
    assert.deepEqual(rows<Row>(`SELECT action FROM public.rent_buddy_admin_actions WHERE target_id='${id}' ORDER BY created_at`).map((r) => r.action),
      ["safety_alert_taken", "safety_alert_resolved", "safety_alert_reopened"]);
  });

  it("two administrators at once: one takes it, the other is told, and one is in the log", async () => {
    const id = store("emergency_phrase_triggered", 1);
    const both = await Promise.all([act(adminA, id, "take"), act(adminB, id, "take")]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const log = rows<Row>(`SELECT admin_id FROM public.rent_buddy_admin_actions WHERE target_id='${id}'`);
    assert.deepEqual(log.map((l) => l.admin_id), [both[0]!.status === 200 ? adminA : adminB]);
  });

  const status = (id: string) => rows<Row>(`SELECT event_status FROM public.rent_buddy_safety_events WHERE id='${id}'`)[0]!.event_status;
  const history = (id: string) => rows<Row>(`SELECT action, admin_id FROM public.rent_buddy_admin_actions WHERE target_id='${id}' ORDER BY created_at`).map((r) => [r.action.replace("safety_alert_", ""), r.admin_id === adminA ? "A" : "B"]);
  const closes = (q: any) => q.method === "PATCH" && q.target === "rent_buddy_safety_events" && q.body?.event_status === "resolved";

  it("closing does not override a colleague who took it in between", async () => {
    const id = store("feel_unsafe", 1);
    assert.equal((await act(adminA, id, "take")).status, 200);
    const colleague = justBefore(closes, () => exec(`
      INSERT INTO public.rent_buddy_admin_actions(admin_id,target_type,target_id,action,created_at) VALUES('${adminB}','safety_event','${id}','safety_alert_released',clock_timestamp());
      INSERT INTO public.rent_buddy_admin_actions(admin_id,target_type,target_id,action,created_at) VALUES('${adminB}','safety_event','${id}','safety_alert_taken',clock_timestamp()+interval '1 ms');`));
    const r = await withFault(colleague, () => act(adminA, id, "resolve", "done"));
    assert.deepEqual([r.status, r.body.ok], [409, undefined]);
    assert.equal(status(id), "reviewing");
    assert.deepEqual(history(id), [["taken", "A"], ["released", "B"], ["taken", "B"]], "no trace of a close that did not happen");
    assert.equal((await act(adminB, id, "resolve", "called her")).status, 200);
  });

  it("a close that cannot be checked is undone, and one that cannot be undone is said", async () => {
    const id = store("feel_unsafe", 1);
    assert.equal((await act(adminA, id, "take")).status, 200);
    let closed = false;
    const blind = (q: any) => { if (closes(q)) closed = true; return closed && q.method === "GET" && q.target === "rent_buddy_admin_actions" ? { status: 500, body: { code: "57014", message: "down" } } : null; };
    assert.equal((await withFault(blind, () => act(adminA, id, "resolve", "done"))).status, 500);
    assert.deepEqual([status(id), history(id)], ["reviewing", [["taken", "A"]]]);
    closed = false;
    const stuck = (q: any) => blind(q) ?? (closed && q.method === "PATCH" && q.body?.event_status === "reviewing" ? { status: 500, body: { code: "57014", message: "down" } } : null);
    const r = await withFault(stuck, () => act(adminA, id, "resolve", "done"));
    assert.equal(r.status, 500);
    assert.match(r.body.message, /reads as closed/);
    assert.match(errors.join(" | "), /could NOT BE UNDONE/);
  });

  it("whoever lost the race is never the one who holds it, even when their row cannot be removed", async () => {
    const id = store("feel_unsafe", 1);
    // The loser's row is written first and the colleague is marked as the one who took it.
    const winner = justBefore((q) => q.method === "PATCH" && q.target === "rent_buddy_safety_events", () => exec(`
      INSERT INTO public.rent_buddy_admin_actions(admin_id,target_type,target_id,action,details,created_at) VALUES('${adminB}','safety_event','${id}','safety_alert_taken','{"confirmed":true}',clock_timestamp()-interval '1 second');
      UPDATE public.rent_buddy_safety_events SET event_status='reviewing' WHERE id='${id}'`));
    const r = await withFault((q: any) => winner(q) ?? failing("DELETE", "rent_buddy_admin_actions")(q), () => act(adminA, id, "take"));
    assert.equal(r.status, 409);
    assert.deepEqual(history(id), [["taken", "B"], ["taken", "A"]], "the row stayed, and it is the newer one");
    assert.match(errors.join(" | "), /could not be removed/);
    const shown = (await all(adminA, "reviewing")).find((e) => e.id === id)!;
    assert.deepEqual(shown.history.map((h: Row) => h.by_me), [false], "the list names the colleague only");
    assert.equal((await act(adminA, id, "resolve", "mine")).status, 409);
    assert.equal(status(id), "reviewing");
    assert.equal((await act(adminB, id, "resolve", "called her")).status, 200);
  });

  it("two steps of which neither is marked: nobody closes it until it is put back", async () => {
    const id = store("feel_unsafe", 1);
    for (const who of [adminA, adminB]) exec(`INSERT INTO public.rent_buddy_admin_actions(admin_id,target_type,target_id,action,details,created_at) VALUES('${who}','safety_event','${id}','safety_alert_taken','{"confirmed":false}',clock_timestamp())`);
    exec(`UPDATE public.rent_buddy_safety_events SET event_status='reviewing' WHERE id='${id}'`);
    for (const who of [adminA, adminB]) assert.equal((await act(who, id, "resolve", "done")).status, 409);
    assert.equal((await act(adminA, id, "release")).status, 200);
    assert.equal((await act(adminA, id, "take")).status, 200);
    assert.equal((await act(adminB, id, "resolve", "done")).status, 409);
    assert.equal((await act(adminA, id, "resolve", "done")).status, 200);
  });

  it("an alert that reads as taken always has who took it", async () => {
    const id = store("feel_unsafe", 1);
    const lost = justBefore((q) => q.method === "PATCH" && q.target === "rent_buddy_safety_events", () => exec(`UPDATE public.rent_buddy_safety_events SET event_status='reviewing' WHERE id='${id}'`));
    const r = await withFault((q: any) => lost(q) ?? failing("PATCH", "rent_buddy_safety_events")(q), () => act(adminA, id, "take")); // written, and the answer was lost
    assert.equal(r.status, 500);
    assert.deepEqual([status(id), history(id)], ["reviewing", [["taken", "A"]]]);
    assert.equal((await act(adminB, id, "resolve", "done")).status, 409);
  });

  it("every step is in the access log", async () => {
    const id = store("feel_unsafe", 1);
    for (const [action, note] of [["take"], ["release"], ["take"], ["resolve", "done"], ["reopen"]]) assert.equal((await act(adminA, id, action!, note)).status, 200);
    assert.deepEqual(rows<Row>(`SELECT reason FROM public.rent_buddy_admin_access_logs WHERE resource_id='${id}' AND admin_id='${adminA}' AND resource='safety_alert' ORDER BY created_at`).map((l) => l.reason),
      ["take", "release", "take", "resolve", "reopen"]);
  });

  it("an action that cannot be logged, read or written changes nothing and says so", async () => {
    const id = store("feel_unsafe", 1);
    for (const [method, table] of [["POST", "rent_buddy_admin_actions"], ["PATCH", "rent_buddy_safety_events"], ["GET", "rent_buddy_bookings"], ["GET", "rent_buddy_safety_events"]] as const) {
      const r = await withFault(failing(method, table), () => act(adminA, id, "take"));
      assert.deepEqual([r.status, r.body.ok], [500, undefined], `${method} ${table}`);
      assert.equal(events()[0]!.event_status, "open", `${method} ${table}`);
    }
    assert.equal(rows(`SELECT 1 FROM public.rent_buddy_admin_actions WHERE target_id='${id}'`).length, 0);
    assert.equal((await act(adminA, randomUUID(), "take")).status, 404);
    assert.equal((await act(adminA, "nonsense", "take")).status, 404);
    assert.equal((await act(adminA, id, "delete")).status, 400);
    assert.equal((await act(adminA, id, "constructor")).status, 400);
  });
});

describe("the notice to administrators", { skip }, () => {
  it("one per alert and administrator, without a word about it, and a repeat adds none", async () => {
    assert.equal((await press(buddy, "end-early", { reason: "Safety concern: he followed me" })).status, 200);
    const id = events()[0]!.id as string;
    const list = forUs(await until(() => notices(id), (n) => forUs(n).length === 3));
    assert.deepEqual(list.map((n) => n.user_id).sort(), [adminA, adminB, adminBuddy].sort());
    for (const n of list) {
      assert.deepEqual([n.event_type, n.body, n.priority, n.action_url, n.actor_id], ["rent_buddy.safety_alert_open", "A Buddy safety alert is open.", "urgent", "/(rent-a-buddy)/admin/safety-alerts", null]);
      assert.doesNotMatch(JSON.stringify(n), /Testville|Synthetic|followed|end_early/);
      for (const person of [traveler, buddy, booking]) assert.ok(!JSON.stringify(n).includes(person));
    }
    _forgetAlertProgress(); // a second instance, or a restart
    exec(`UPDATE public.rent_buddy_safety_events SET created_at=now()-interval '40 seconds' WHERE id='${id}'`);
    await Promise.all([repeatUntoldAlerts(bridge.client), repeatUntoldAlerts(bridge.client)]);
    assert.equal(forUs(notices(id)).length, 3);
  });

  it("is not sent to an administrator who is on the booking, whichever of the two reports", async () => {
    for (const reporter of [traveler, adminBuddy]) {
      const own = book(adminProfile);
      assert.equal((await press(reporter, "feel-unsafe", {}, own)).status, 200);
      const list = forUs(await until(() => notices(events(own)[0]!.id), (n) => forUs(n).length >= 2));
      assert.deepEqual(list.map((n) => n.user_id).sort(), [adminA, adminB].sort());
    }
  });

  it("is not sent to an administrator who is on another booking of now of the person who presses, and is not in their list", async () => {
    const beside = book(adminProfile);
    for (const path of ["feel-unsafe", "emergency-phrase"]) {
      const at = book(profile);
      assert.equal((await press(traveler, path, {}, at)).status, 200);
      const alert = events(at)[0]!;
      assert.ok(alert.metadata.about.others.some((o: Row) => o.booking_id === beside), path);
      const telling = await tellAdministrators(bridge.client, alert.id, log); // after the one that the route started
      assert.deepEqual([telling.complete, telling.concerned.includes(adminBuddy)], [true, true], path);
      assert.deepEqual(forUs(notices(alert.id)).map((n) => n.user_id).sort(), [adminA, adminB].sort(), path);
      assert.deepEqual([(await all(adminBuddy)).some((e) => e.id === alert.id), (await all(adminA)).some((e) => e.id === alert.id)], [false, true], path);
    }
  });

  it("who is on the booking cannot be read: the person is answered, nobody is told, it is logged and then repeated", async () => {
    // The route reads the booking too, so only the notifier's read of the Buddy's account is refused.
    const fault = ({ method, target, params }: any) => method === "GET" && target === "rent_buddy_profiles" && params.get("id")?.startsWith("in.")
      ? { status: 500, body: { code: "57014", message: "canceling statement" } } : null;
    let id = "";
    await withFault(fault, async () => {
      assert.equal((await press(traveler, "feel-unsafe")).status, 200);
      id = events()[0]!.id;
      await until(() => errors.length, (n) => n > 0);
      assert.match(errors.join(" | "), /NO administrator could be told/);
      assert.equal(notices(id).length, 0);
    });
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000);
    assert.equal(forUs(notices(id)).length, 3);
  });

  it("a notice the database refuses does not fail or hold up the request, and is made up later, once", async () => {
    const refuse = ({ method, target }: any) => method === "POST" && /^(rpc\/)?notif/.test(target)
      ? { status: 500, body: { code: "57014", message: "canceling statement" } } : null;
    let id = "";
    await withFault(refuse, async () => {
      assert.equal((await press(traveler, "emergency-phrase")).status, 200);
      id = events()[0]!.id;
      await until(() => errors.length, (n) => n > 0);
      assert.match(errors.join(" | "), /NOT STORED/);
    });
    assert.equal(notices(id).length, 0);
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000);
    assert.equal(forUs(notices(id)).length, 3);
    assert.ok(notices(id).some((n) => n.id === alertNoticeId(id, adminA)));
    await repeatUntoldAlerts(bridge.client, Date.now() + 31_000);
    assert.equal(forUs(notices(id)).length, 3);
  });

  it("an alert of hours ago, stored while no server was running, is told once the server runs", async () => {
    const id = store("emergency_phrase_triggered", 5 * 3600);
    await repeatUntoldAlerts(bridge.client);
    assert.equal(forUs(notices(id)).length, 3);
  });

  it("no notice for an alert that is taken, or of a kind that only waits in the list", async () => {
    const taken = store("feel_unsafe", 40);
    assert.equal((await act(adminA, taken, "take")).status, 200);
    const quiet = store("venue_scam_complaint", 40);
    const old = store("feel_unsafe", 7 * 86_400 + 60, book(profile)), stillNew = store("feel_unsafe", 7 * 86_400 - 600, book(profile));
    await repeatUntoldAlerts(bridge.client);
    assert.deepEqual([taken, quiet, old].map((id) => notices(id).length), [0, 0, 0]);
    assert.equal(forUs(notices(stillNew)).length, 3, "an alert is worth a push for seven days");
  });

  it("only administrators whose account is active and unrestricted are told", async () => {
    const who = { adminA: adminA, adminB: adminB, adminBuddy: adminBuddy };
    const inForce = (state: string, until: string) => `INSERT INTO public.user_account_states(user_id,state,expires_at) VALUES('${adminA}','${state}',${until});`;
    const cases: Array<[string, string, boolean]> = [
      ["banned", inForce("banned", "NULL"), false], ["suspended", inForce("suspended", "now()+interval '1 day'"), false], ["restricted", inForce("restricted", "NULL"), false],
      ["a suspension that is over", inForce("suspended", "now()-interval '1 day'"), true], ["active", inForce("active", "NULL"), true],
      ...["deactivated", "pending_deletion", "deleted"].map((s): [string, string, boolean] => [s, `UPDATE public.profiles SET account_status='${s}' WHERE id='${adminA}';`, false]),
    ];
    for (const [name, sql, told] of cases) {
      exec(`SET LOCAL session_replication_role = replica; ${sql}`, { single: true });
      const id = store("feel_unsafe", 1, book(profile));
      assert.equal((await tellAdministrators(bridge.client, id, log)).complete, true, name);
      assert.deepEqual(forUs(notices(id)).map((n) => n.user_id).sort(), (told ? Object.values(who) : [adminB, adminBuddy]).sort(), name);
      exec(`SET LOCAL session_replication_role = replica; DELETE FROM public.user_account_states WHERE user_id='${adminA}'; UPDATE public.profiles SET account_status='active' WHERE id='${adminA}';`, { single: true });
    }
  });

  it("an account state that cannot be read, or nobody left, is a loud error that is repeated", async () => {
    const admins = (answer: { status: number; body: unknown }) => (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin" ? answer : null);
    const answers: Array<[string, { status: number; body: unknown }, RegExp]> = [
      ["refused", { status: 500, body: { code: "57014", message: "canceling statement" } }, /NO administrator could be told/],
      ["without the state", { status: 200, body: [{ id: adminA, account_status: "active", user_account_states: null }] }, /NO administrator could be told/],
      ["nobody", { status: 200, body: [] }, /there is NO administrator who may be told/],
      ["only a deleted one", { status: 200, body: [{ id: adminA, account_status: "deleted", user_account_states: [] }] }, /there is NO administrator who may be told/],
    ];
    for (const [name, answer, said] of answers) {
      _forgetAlertProgress(); errors.length = 0;
      const at = book(profile), id = store("feel_unsafe", 1, at);
      await withFault(admins(answer), async () => {
        await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
        assert.match(errors.join(" | "), said, name);
        errors.length = 0;
        await repeatUntoldAlerts(bridge.client, Date.now() + 31_000, log);
        assert.match(errors.join(" | "), said, `${name}, again`);
      });
      assert.equal(notices(id).length, 0, name);
      await repeatUntoldAlerts(bridge.client, Date.now() + 61_000, log);
      assert.equal(forUs(notices(id)).length, 3, name);
    }
  });

  const tell = (id: string) => tellAdministrators(bridge.client, id, log);
  const told = (id: string) => forUs(notices(id)).length;
  it("held back only behind an open alert of the same person, told within five minutes, that is at least as urgent; all are listed", async () => {
    const first = store("end_early", 0), same = store("comfort_check_distress", 0);
    await tell(first);
    const held = await tell(same);
    assert.deepEqual([held.complete, held.told, held.behind, told(first), told(same)], [true, [], [first], 3, 0]);
    const urgent = store("feel_unsafe", 0), less = store("end_early", 0), other = store("comfort_check_distress", 0, booking, buddy), elsewhere = store("end_early", 0, book(profile));
    for (const id of [urgent, less, other, elsewhere]) await tell(id);
    assert.deepEqual([urgent, less, other, elsewhere].map(told), [3, 0, 3, 3], "more urgent; less urgent; of the other person; another booking");
    const phrases = [store("emergency_phrase_triggered", 0), store("emergency_phrase_triggered", 0)];
    for (const id of phrases) await tell(id);
    assert.deepEqual(phrases.map(told), [3, 3], "the emergency phrase is always told");
    const listed = (await all(adminA)).map((e) => e.id);
    for (const id of [first, same, urgent, less, other, ...phrases]) assert.ok(listed.includes(id));

    exec(`UPDATE public.notifications SET created_at=now()-interval '5 minutes 5 seconds' WHERE source_id IN ('${[first, urgent, ...phrases].join("','")}')`);
    const later = store("feel_unsafe", 0);
    await tell(later);
    assert.equal(told(later), 3, "five minutes are over");
    exec(`UPDATE public.rent_buddy_safety_events SET event_status='reviewing' WHERE id='${later}'`);
    const again = store("feel_unsafe", 0);
    await tell(again);
    assert.equal(told(again), 3, "no earlier alert is open");

    const at = book(profile), pair = [store("feel_unsafe", 0, at), store("feel_unsafe", 0, at)];
    await Promise.all(pair.map(tell));
    assert.equal(told(pair[0]!) + told(pair[1]!), 3, "two at the same moment");
    const last = book(profile), x = store("feel_unsafe", 0, last), y = store("feel_unsafe", 0, last);
    await tell(x);
    await withFault((q: any) => (q.method === "GET" && q.target === "notifications" && q.params.get("user_id")?.startsWith("in.") ? { status: 500, body: { code: "57014", message: "down" } } : null), () => tell(y));
    assert.equal(told(y), 3, "unknown who knows already: better twice than not at all");
  });

  it("what was held back is told when the earlier alert leaves the open list, at once and by the repeat, and never once it is closed itself", async () => {
    for (const how of ["take", "elsewhere"]) {
      const at = book(profile), first = store("feel_unsafe", 0, at), held = store("end_early", 0, at), done = store("end_early", 0, at);
      await tell(first);
      await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
      assert.deepEqual([first, held, done].map(told), [3, 0, 0], how);
      await repeatUntoldAlerts(bridge.client, Date.now() + 3_600_000, log);
      assert.deepEqual([first, held, done].map(told), [3, 0, 0], "still open: still held back");
      assert.equal((await act(adminA, done, "take")).status, 200);
      if (how === "take") {
        assert.equal((await act(adminA, first, "take")).status, 200);
        assert.equal(await until(() => told(held), (n) => n === 3), 3);
      } else { // on another server instance
        exec(`UPDATE public.rent_buddy_safety_events SET event_status='resolved' WHERE id='${first}'`);
        await repeatUntoldAlerts(bridge.client, Date.now() + 3_600_100, log);
        assert.equal(told(held), 3);
      }
      assert.equal(told(done), 0);
      exec(`UPDATE public.rent_buddy_safety_events SET event_status='resolved' WHERE booking_id='${at}'`);
    }
  });

  it("put back into the open list, it is told once more, but not to the one who put it back", async () => {
    const id = store("feel_unsafe", 0);
    await tell(id);
    const perAdmin = () => [adminA, adminB, adminBuddy].map((who) => forUs(notices(id)).filter((n) => n.user_id === who).length);
    assert.deepEqual(perAdmin(), [1, 1, 1]);
    assert.equal((await act(adminA, id, "take")).status, 200);
    assert.equal((await act(adminA, id, "release")).status, 200);
    assert.deepEqual(await until(perAdmin, (n) => n[1] === 2 && n[2] === 2), [1, 2, 2]);
    assert.equal((await act(adminB, id, "take")).status, 200);
    assert.equal((await act(adminB, id, "resolve", "done")).status, 200);
    assert.equal((await act(adminBuddy, id, "reopen")).status, 200);
    assert.deepEqual(await until(perAdmin, (n) => n[0] === 2 && n[1] === 3), [2, 3, 2]);
    _forgetAlertProgress(); // a restart
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
    assert.deepEqual(perAdmin(), [2, 3, 2], "a repeat adds none");
  });

  it("whether it was put back cannot be read: it is logged and tried again, and then told once more", async () => {
    const id = store("feel_unsafe", 0);
    await tell(id);
    const perAdmin = () => [adminA, adminB, adminBuddy].map((who) => forUs(notices(id)).filter((n) => n.user_id === who).length);
    assert.equal((await act(adminA, id, "take")).status, 200);
    errors.length = 0;
    await withFault(failing("GET", "rent_buddy_admin_actions"), async () => {
      assert.equal((await act(adminA, id, "release")).status, 200);
      await until(() => errors.length, (n) => n > 0);
      assert.match(errors.join(" | "), /could not be read whether the alert was put back/);
      const blind = await tellAdministrators(bridge.client, id, log);
      assert.deepEqual([blind.complete, perAdmin()], [false, [1, 1, 1]], "not told, and not taken for told");
      const fresh = store("emergency_phrase_triggered", 0, book(profile));
      assert.equal((await tellAdministrators(bridge.client, fresh, log)).told.length >= 3, true, "a new one is told all the same");
    });
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
    assert.deepEqual(perAdmin(), [1, 2, 2], "told once the history can be read, and not to the one who put it back");
  });

  it("the list of sent notices leaves out those about their own bookings, however many there are, and counts as much", async () => {
    const own = book(adminProfile), list = async (who: string, query = "") => {
      const r = await call(who, "GET", `/api/admin/notification-delivery-attempts?limit=200${query}`);
      assert.equal(r.status, 200, r.text);
      return { total: r.body.total as number, notices: (r.body.attempts as Row[]).map((a) => a.notification_id) };
    };
    const before = [await list(adminBuddy), await list(adminA)].map((l) => l.total);
    const send = (event: string, n: number) => {
      const ids = Array.from({ length: n }, () => randomUUID());
      exec(`INSERT INTO public.notifications(id,user_id,category,event_type,title,body,source_type,source_id) VALUES ${ids.map((id) => `('${id}','${adminA}','safety','rent_buddy.safety_alert_open','synthetic','synthetic','rent_buddy_safety_event','${event}')`).join(",")};
        INSERT INTO public.notification_delivery_attempts(notification_id,user_id,channel,status) VALUES ${ids.map((id) => `('${id}','${adminA}','push','sent')`).join(",")};`);
      return ids;
    };
    const free = send(store("feel_unsafe", 60), 3), kept = send(store("feel_unsafe", 60, own), 3);
    const shows = async (count: number) => {
      const mine = await list(adminBuddy, "&channel=push"), theirs = await list(adminA, "&channel=push");
      assert.deepEqual([free.every((id) => mine.notices.includes(id)), kept.some((id) => mine.notices.includes(id)), kept.some((id) => theirs.notices.includes(id))], [true, false, true]);
      assert.deepEqual([(await list(adminBuddy)).total - before[0]!, (await list(adminA)).total - before[1]!], [3, 3 + count]);
    };
    await shows(3);
    kept.push(...send(events(own)[0]!.id, 170)); // more than one address holds
    await shows(173);
    for (const table of ["rent_buddy_safety_events", "notifications"]) {
      assert.ok((await withFault(failing("GET", table), () => call(adminBuddy, "GET", "/api/admin/notification-delivery-attempts"))).status >= 500, table);
    }
    exec(`DELETE FROM public.notification_delivery_attempts WHERE notification_id IN ('${[...free, ...kept].join("','")}'); DELETE FROM public.notifications WHERE id IN ('${[...free, ...kept].join("','")}');`);
  });

  it("an administrator appointed or reactivated later is told of an alert that is still open; so is the first one after nobody was left", async () => {
    const id = store("feel_unsafe", 0);
    const set = (sql: string) => exec(`SET LOCAL session_replication_role = replica; ${sql}`, { single: true });
    // The administrators other suites left in the database are not counted.
    const ours = (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin" ? { status: 200, body: rows<Row>(`
      SELECT id, account_status, '[]'::jsonb AS user_account_states FROM public.profiles WHERE role='admin' AND id IN ('${[adminA, adminB, adminBuddy, stranger].join("','")}')`) } : null);
    set(`UPDATE public.profiles SET account_status='deactivated' WHERE id IN ('${adminA}','${adminBuddy}')`);
    const pass = (later: number) => withFault(ours, () => repeatUntoldAlerts(bridge.client, Date.now() + later, log));
    const who = () => forUs(notices(id)).map((n) => n.user_id).sort();
    try {
      await pass(11_000);
      assert.deepEqual(who(), [adminB]);
      set(`UPDATE public.profiles SET role='admin' WHERE id='${stranger}'`);
      await pass(0);
      assert.deepEqual(who(), [adminB, stranger].sort(), "appointed");
      // Everybody who was told is gone, and nobody is left.
      set(`UPDATE public.profiles SET role='user' WHERE id='${stranger}'; UPDATE public.profiles SET account_status='deleted' WHERE id='${adminB}'`);
      for (let n = 1; n < 3; n++) {
        errors.length = 0;
        await pass(n * 901_000);
        assert.match(errors.join(" | "), /there is NO administrator who may be told/, `pass ${n}`);
      }
      set(`UPDATE public.profiles SET account_status='active' WHERE id='${adminA}'`);
      await pass(3 * 901_000);
      assert.ok(who().includes(adminA), "reactivated");
    } finally { set(`UPDATE public.profiles SET role='user' WHERE id='${stranger}'; UPDATE public.profiles SET account_status='active' WHERE id IN ('${adminA}','${adminB}','${adminBuddy}')`); }
    await pass(4 * 901_000);
    assert.equal(who().filter((w) => w !== stranger).length, 3);
  });

  it("an alert that is stored late carries the time it was raised, not the time of storing", async () => {
    const pressedFrom = Date.now();
    const outcome = await withFault(failing("POST", "rent_buddy_safety_events"), () =>
      storeSafetyAlert(bridge.client, log, { booking_id: booking, actor_user_id: traveler, target_user_id: buddy, event_type: "feel_unsafe", metadata: {} }));
    const pressedUntil = Date.now();
    assert.deepEqual([outcome, events().length], ["kept", 0]);
    await new Promise((r) => setTimeout(r, 1_500));
    const storedFrom = Date.now();
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
    assert.equal(events().length, 1);
    const raised = new Date(events()[0]!.created_at).getTime();
    assert.ok(raised >= pressedFrom && raised <= pressedUntil, `raised ${raised - pressedFrom} ms after the press, stored ${storedFrom - pressedFrom} ms after it`);
  });

  for (const [name, waitMs, outcome] of [["after the wait for it has ended", 300, "kept"], ["while it is still waited for", 10_000, "stored"]] as const) {
    it(`a first attempt that is only slow and arrives ${name} also carries the time it was raised`, async () => {
      const pressedFrom = Date.now();
      const stored = storeSafetyAlert(slowInsert("rent_buddy_safety_events", 1_500), log, { booking_id: booking, actor_user_id: traveler, target_user_id: buddy, event_type: "feel_unsafe", metadata: {} }, waitMs);
      const pressedUntil = Date.now();
      assert.equal(await stored, outcome);
      const [alert] = await until(() => events(), (e) => e.length > 0);
      const raised = new Date(alert!.created_at).getTime();
      assert.ok(Date.now() - pressedFrom >= 1_500, "it arrived late");
      assert.ok(raised >= pressedFrom && raised <= pressedUntil, `raised ${raised - pressedFrom} ms after the press`);
      // Tried again from memory, it is the same alert with the same time.
      await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
      assert.deepEqual(events().map((e) => [e.id, e.created_at]), [[alert!.id, alert!.created_at]]);
    });
  }

  it("an alert that is refused only after a long wait is stored later with the time before that wait", async () => {
    const pressedFrom = Date.now();
    const stored = withFault(failing("POST", "rent_buddy_safety_events"), () =>
      storeSafetyAlert(slowInsert("rent_buddy_safety_events", 1_200), log, { booking_id: booking, actor_user_id: traveler, event_type: "feel_unsafe", metadata: {} }, 10_000));
    const pressedUntil = Date.now();
    assert.deepEqual([await stored, events().length], ["kept", 0]);
    assert.ok(Date.now() - pressedFrom >= 1_200, "it was waited for");
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
    const raised = new Date(events()[0]!.created_at).getTime();
    assert.ok(raised >= pressedFrom && raised <= pressedUntil, `raised ${raised - pressedFrom} ms after the press`);
  });

  it("a kept alert whose booking is gone is given up, loudly and once", async () => {
    const gone = randomUUID();
    assert.equal(await storeSafetyAlert(bridge.client, log, { booking_id: gone, actor_user_id: traveler, event_type: "feel_unsafe", metadata: {} }), "kept");
    errors.length = 0;
    await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
    assert.match(errors.join(" | "), /NEVER STORED/);
    errors.length = 0;
    await repeatUntoldAlerts(bridge.client, Date.now() + 61_000, log);
    assert.deepEqual(errors, []);
  });

  it("a call that never answers holds up neither the other alerts nor the next pass", async () => {
    await repeatUntoldAlerts(bridge.client, Date.now(), log); // the alerts of the other tests are done
    const stuck = store("feel_unsafe", 20), other = store("feel_unsafe", 20, book(profile));
    _setAlertLimits({ attemptMs: 1500 });
    try {
      const at = rows<Row>(`SELECT booking_id FROM public.rent_buddy_safety_events WHERE id='${stuck}'`)[0]!.booking_id;
      const half = hanging((table, asked) => table === "rent_buddy_bookings" && asked.includes(at)); // and never by the order of the alerts
      const startedAt = Date.now();
      assert.equal(await repeatUntoldAlerts(half, Date.now(), log), true);
      assert.ok(Date.now() - startedAt < 20_000);
      assert.deepEqual([forUs(notices(stuck)).length, forUs(notices(other)).length], [0, 3]);
      assert.match(logged.join(" | "), /reading whom the alert concerns: no answer within 750 ms/); // half of the attempt: the other half is for a notice that names nobody
      _setAlertLimits();
      assert.equal(await repeatUntoldAlerts(bridge.client, Date.now() + 31_000, log), true);
      assert.deepEqual([forUs(notices(stuck)).length, forUs(notices(other)).length], [3, 3]);
      _setAlertLimits({ attemptMs: 1500 });
      assert.equal(await repeatUntoldAlerts(hanging((table) => table === "rent_buddy_safety_events"), Date.now(), log), false, "the list itself");
      _setAlertLimits();
      assert.equal(await repeatUntoldAlerts(bridge.client, Date.now(), log), true);
    } finally { _setAlertLimits(); }
  });

  it("an untold alert behind many others is found", async () => {
    const id = store("feel_unsafe", 3 * 3600);
    const at = book(profile);
    const many = Array.from({ length: 7 }, (_, n) => store("feel_unsafe", 60 + n, at));
    exec(`UPDATE public.rent_buddy_safety_events SET created_at=(SELECT min(created_at) FROM public.rent_buddy_safety_events WHERE booking_id='${at}') WHERE booking_id='${at}'`); // the same instant
    _setAlertLimits({ page: 3 });
    try {
      const asked: string[] = [];
      const seen = (q: any) => { if (q.method === "GET" && q.target === "rent_buddy_safety_events" && q.params.get("limit") === "3") asked.push(String(q.params.get("or"))); return null; };
      await withFault(seen, () => repeatUntoldAlerts(bridge.client, Date.now(), log));
      assert.ok(asked.length >= 3, "page after page");
      assert.equal(forUs(notices(id)).length, 3);
      assert.equal(many.reduce((n, m) => n + forUs(notices(m)).length, 0), 3);
    } finally { _setAlertLimits(); }
  });

  it("the safety re-drive loop of the server runs the repeat", async () => {
    const id = store("feel_unsafe", 40);
    startSafetySignalRedriveScheduler({ startupDelayMs: 1, intervalMs: 60_000 });
    try { assert.equal(forUs(await until(() => notices(id), (n) => forUs(n).length === 3)).length, 3); } finally { stopSafetySignalRedriveScheduler(); }
  });

});

describe("a distress check-in", { skip }, () => {
  const ROUTES = [["safety/checkin", (_r: Row) => ({ ok: true })], ["check-in", (r: Row) => ({ checkin: r.body.checkin })]] as const;
  for (const [route, answer] of ROUTES) {
    it(`POST …/${route}: every distress word makes one alert, the others none`, async () => {
      const send = (who: string, body: Row, at = booking) => call(who, "POST", `/api/rent-a-buddy/bookings/${at}/${route}`, body);
      const taken = route === "check-in" ? DISTRESS_CHECKINS.filter((w) => w !== "unsafe") : DISTRESS_CHECKINS; // the second route has never known "unsafe" as a type
      for (const word of taken) {
        for (const [who, other] of [[traveler, buddy], [buddy, traveler]] as const) {
          const at = book(profile);
          const r = await send(who, { checkinType: word, response: "Testville" }, at);
          assert.deepEqual([r.status < 300, r.body], [true, answer(r)], word);
          const [alert, ...more] = events(at);
          assert.deepEqual([alert!.event_type, alert!.event_status, alert!.actor_user_id, alert!.target_user_id, alert!.metadata, more],
            ["comfort_check_distress", "open", who, word === "end_early" || (route === "check-in" && ["contact_support", "start_safe_return"].includes(word)) ? null : other, { checkin_type: word, response: "Testville" }, []], word);
          assert.ok((await all(adminA)).some((e) => e.id === alert!.id));
        }
      }
      const byAnswer = book(profile);
      assert.ok((await send(traveler, { checkinType: "check_ok", response: "unsafe" }, byAnswer)).status < 300);
      assert.equal(events(byAnswer).length, 1);
      for (const quiet of [{ checkinType: "arrival", response: "Testville" }, { checkinType: "check_ok", response: "ok" }, { checkinType: "comfort_30min" }]) {
        assert.ok((await send(traveler, quiet)).status < 300);
      }
      assert.equal(events().length, 0);
    });

    it(`POST …/${route}: an alert that is refused changes nothing in the answer; it is logged and stored later`, async () => {
      const words = "he will not let me leave";
      const r = await withFault(failing("POST", "rent_buddy_safety_events"), () => call(traveler, "POST", `/api/rent-a-buddy/bookings/${booking}/${route}`, { checkinType: "uncomfortable", response: words }));
      assert.deepEqual([r.status < 300, r.body], [true, answer(r)]);
      assert.equal(rows(`SELECT 1 FROM public.rent_buddy_safety_checkins WHERE booking_id='${booking}'`).length, 1);
      assert.match(errors.join(" | "), /the alert was NOT STORED/);
      assert.ok(!logged.join().includes(words));
      assert.equal(events().length, 0);
      await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log);
      assert.deepEqual(events().map((e) => e.metadata.response), [words]);
      assert.equal(forUs(await until(() => notices(events()[0]!.id), (n) => forUs(n).length === 3)).length, 3);
    });
  }
});

describe("a distress check-in that meets trouble", { skip }, () => {
  const nameOfBuddy = (table: string, asked: unknown[]) => table === "rent_buddy_profiles" && asked.length === 3 && asked[0] === "user_id" && asked[2] === profile;
  const distress = () => call(traveler, "POST", `/api/rent-a-buddy/bookings/${booking}/check-in`, { checkinType: "uncomfortable" });
  it("the Buddy's account does not answer: the alert is stored without the other person, in time, and it is logged", async () => {
    const startedAt = Date.now();
    const r = await through(hanging(nameOfBuddy), distress);
    assert.ok(r.status < 300);
    assert.ok(Date.now() - startedAt >= 1_400);
    assert.deepEqual(events().map((e) => [e.event_type, e.target_user_id]), [["comfort_check_distress", null]], "stored before the person was answered");
    assert.match(errors.join(" | "), /the other person could not be read/);
  });

  it("the read and the storing share one limit of three seconds", async () => {
    const startedAt = Date.now();
    const r = await through(hanging((table, asked) => nameOfBuddy(table, asked) || table === "rent_buddy_safety_events"), distress);
    const took = Date.now() - startedAt;
    assert.ok(r.status < 300);
    const limit = Number(/no answer within (\d+) ms/.exec(logged.find((l) => l.includes("NOT STORED")) ?? "")?.[1]);
    assert.ok(limit > 500 && limit <= 1_500, `${limit} ms: what the read left of the three seconds`);
    assert.ok(took >= 2_900, `${took} ms`);
  });

  for (const route of ["safety/checkin", "check-in"]) it(`POST …/${route}: an answer the database cannot keep as it is, is kept without the unreadable character`, async () => {
    const r = await call(traveler, "POST", `/api/rent-a-buddy/bookings/${booking}/${route}`, { checkinType: "uncomfortable", response: "he\0 is here \ud83d" });
    assert.ok(r.status < 300, r.text);
    assert.deepEqual(rows<Row>(`SELECT response FROM public.rent_buddy_safety_checkins WHERE booking_id='${booking}'`).map((c) => c.response), ["he is here \uFFFD"]);
    assert.deepEqual(events().map((e) => e.metadata.response), ["he is here \uFFFD"]);
  });

  it("\"I feel unsafe\" and the phrase do not replace the stronger flag of the booking", async () => {
    const flag = () => rows<Row>(`SELECT safety_status FROM public.rent_buddy_bookings WHERE id='${booking}'`)[0]!.safety_status;
    for (const [before, path, after] of [["normal", "feel-unsafe", "uncomfortable"], ["normal", "emergency-phrase", "check_requested"], ["emergency", "feel-unsafe", "emergency"], ["emergency", "emergency-phrase", "emergency"]]) {
      exec(`UPDATE public.rent_buddy_bookings SET safety_status='${before}' WHERE id='${booking}'`);
      assert.equal((await press(traveler, path!)).status, 200);
      assert.equal(flag(), after, `${before} ${path}`);
    }
  });
});

describe("the safety exit and its report", { skip }, () => {
  const WORDS = "Other: he grabbed my arm";
  const exit = (who: string, reason: string, at = booking) => press(who, "end-early", { reason }, at);
  const status = (at = booking) => rows<Row>(`SELECT status FROM public.rent_buddy_bookings WHERE id='${at}'`)[0]!.status;
  const refused = failing("POST", "rent_buddy_safety_events");
  const exitRecorded = (at = booking) => until(() => rows(`SELECT 1 FROM public.buddy_booking_events WHERE booking_id='${at}' AND event='ended_early'`).length, (n) => n === 1);

  for (const [name, leaver, other, ended] of [["traveller", () => traveler, () => buddy, "completed"], ["Buddy", () => buddy, () => traveler, "completed_pending_traveler_confirmation"]] as const) {
    it(`the report of the ${name} is refused: the session ends, they are told, and pressing again stores their words once`, async () => {
      const first = await withFault(refused, () => exit(leaver(), WORDS));
      assert.deepEqual([first.status, first.body.error, first.body.status, first.body.ok], [500, "report_not_stored", ended, undefined]);
      assert.equal(status(), ended);
      assert.ok(!logged.join().includes("grabbed"), "the person's words are not in the log");
      await exitRecorded();
      const ofOther = () => rows<Row>(`SELECT event_type FROM public.notifications WHERE user_id='${other()}' ORDER BY created_at`);
      await new Promise((ok) => setTimeout(ok, 500));
      const heard = ofOther();
      const stillDown = await withFault(refused, () => exit(leaver(), WORDS));
      assert.deepEqual([stillDown.status, stillDown.body.error], [500, "report_not_stored"]);

      const again = await exit(leaver(), WORDS);
      assert.deepEqual([again.status, again.body], [200, { ok: true, status: ended }]);
      assert.deepEqual(events().map((e) => [e.event_type, e.actor_user_id, e.target_user_id, e.metadata.reason]), [["end_early", leaver(), null, WORDS]]);
      const third = await exit(leaver(), "something else");
      assert.deepEqual([third.status, third.body.reportStored], [409, true]);
      await repeatUntoldAlerts(bridge.client, Date.now() + 11_000, log); // what was kept in memory is the same alert
      assert.equal(events().length, 1);
      assert.equal(forUs(await until(() => notices(events()[0]!.id), (n) => forUs(n).length === 3)).length, 3);
      assert.deepEqual(ofOther(), heard, "the repeat sent the other person nothing");
    });

    it(`the other person learns nothing by pressing it after the ${name} left, and their own words are kept`, async () => {
      const answers: string[] = [];
      for (const how of ["complete", "exit", "exit without a stored report", "exit after a phrase"]) {
        const at = book(profile);
        if (how === "exit after a phrase") exec(`UPDATE public.rent_buddy_bookings SET safety_status='emergency' WHERE id='${at}'`);
        if (how === "complete" || how === "exit after a phrase") assert.equal((await call(leaver(), "POST", `/api/rent-a-buddy/bookings/${at}/complete`)).status, 200);
        else {
          const r = how === "exit" ? await exit(leaver(), WORDS, at) : await withFault(refused, () => exit(leaver(), WORDS, at));
          assert.equal(r.status, how === "exit" ? 200 : 500);
          await exitRecorded(at);
        }
        const broken = await withFault(refused, () => exit(other(), "my own words", at));
        const pressed = [broken, await exit(other(), "my own words", at), await exit(other(), "my own words", at)];
        answers.push(JSON.stringify(pressed.map((r) => [r.status, r.body])));
        assert.deepEqual(events(at).filter((e) => e.actor_user_id === other()).map((e) => [e.event_type, e.metadata.reason]), [["end_early", "my own words"]]);
      }
      assert.deepEqual(answers, Array(4).fill(answers[0]));
      assert.deepEqual(JSON.parse(answers[0]!).map((a: any) => [a[0], a[1].error, a[1].reportStored]), [[409, "invalid_transition", false], [409, "invalid_transition", true], [409, "invalid_transition", true]]);
    });
  }

  it("a second tap while the first is being stored is not a missing report, and makes no second alert", async () => {
    const first = through(hanging((table) => table === "rent_buddy_safety_events"), async () => {
      const pressed = exit(traveler, WORDS);
      await until(status, (s) => s === "completed");
      return pressed.then((r) => r); // answered after three seconds
    });
    await until(status, (s) => s === "completed");
    _setTestServiceClient(bridge.client);
    const second = await exit(traveler, WORDS);
    assert.deepEqual([second.status, second.body.error, "reportStored" in second.body, events().length], [409, "invalid_transition", false, 0], "nobody knows yet whether it is stored");
    const r = await first;
    assert.deepEqual([r.status, r.body.error], [500, "report_not_stored"]);
    assert.deepEqual([(await exit(traveler, WORDS)).status, events().length], [200, 1]);
  });

  it("the reason that was missing the first time is stored by pressing again, and never replaced", async () => {
    assert.equal((await press(traveler, "end-early", {})).status, 200);
    assert.equal(events()[0]!.metadata.reason ?? null, null);
    const down = await withFault(failing("PATCH", "rent_buddy_safety_events"), () => exit(traveler, WORDS));
    assert.deepEqual([down.status, down.body.reportStored], [409, false]);
    assert.ok(!logged.join().includes("grabbed"));
    const again = await exit(traveler, WORDS);
    assert.deepEqual([again.status, again.body.reportStored, events().length, events()[0]!.metadata.reason], [409, true, 1, WORDS]);
    assert.equal((await exit(traveler, "something else")).status, 409);
    assert.equal(events()[0]!.metadata.reason, WORDS);
  });

  it("nothing is stored for a session that never took place", async () => {
    for (const s of ["requested", "scheduled", "declined"]) {
      exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET status='${s}' WHERE id='${booking}'`, { single: true });
      const r = await exit(traveler, WORDS);
      assert.deepEqual([r.status, r.body.reportStored], [409, undefined], s);
    }
    assert.equal(events().length, 0);
  });

  it("a database that never answers does not hold the person up", async () => {
    const never = { from: () => ({ insert: () => new Promise(() => {}) }) } as any;
    const startedAt = Date.now();
    assert.equal(await storeSafetyAlert(never, log, { booking_id: booking, actor_user_id: traveler, event_type: "end_early", metadata: { reason: WORDS } }, 50), "kept");
    assert.ok(Date.now() - startedAt < 2_000);
  });
});

describe("other words nobody read", { skip }, () => {
  it("the private review note reaches Review moderation, and a failed read of it fails the list", async () => {
    const review = randomUUID();
    exec(`SET LOCAL session_replication_role = replica;
      INSERT INTO public.rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,body) VALUES('${review}','${booking}','${traveler}','${buddy}','traveler',2,'It was fine');
      INSERT INTO public.rent_buddy_review_notes(review_id,booking_id,author_id,note) VALUES('${review}','${booking}','${traveler}','He asked for my room number');`, { single: true });
    const r = await call(adminA, "GET", "/api/rent-a-buddy/admin/reviews?page=1");
    assert.equal(r.status, 200, r.text);
    const mine = r.body.reviews.find((x: Row) => x.id === review);
    assert.deepEqual(mine.private_notes.map((n: Row) => n.note), ["He asked for my room number"]);
    assert.equal((await call(buddy, "GET", "/api/rent-a-buddy/admin/reviews?page=1")).status, 403);
    // An administrator who IS the person reviewed reads the same with a note and without one.
    exec(`UPDATE public.rent_buddy_reviews SET reviewee_id='${adminBuddy}' WHERE id='${review}'`);
    const own = async () => (await call(adminBuddy, "GET", "/api/rent-a-buddy/admin/reviews?page=1")).body.reviews.find((x: Row) => x.id === review);
    const noted = await own();
    assert.deepEqual([noted.private_notes, noted.about_you], [[], true]);
    exec(`DELETE FROM public.rent_buddy_review_notes WHERE review_id='${review}'`);
    assert.deepEqual(await own(), noted);
    const failed = await withFault(failing("GET", "rent_buddy_review_notes"), () => call(adminA, "GET", "/api/rent-a-buddy/admin/reviews?page=1"));
    assert.deepEqual([failed.status, failed.body.reviews], [500, undefined]);
  });

  it("the words of a second \"Report this listing\" join the open report; if they cannot, they become a report", async () => {
    const report = (category: string, details?: string) => call(traveler, "POST", "/api/moderation/report", { subjectType: "buddy_listing", subjectId: profile, category, details });
    exec(`DELETE FROM public.moderation_reports WHERE reporter_id='${traveler}'`);
    const mine = () => rows<Row>(`SELECT * FROM public.moderation_reports WHERE reporter_id='${traveler}' ORDER BY created_at`);
    const first = await report("spam", "first words");
    assert.equal(first.status, 201, first.text);
    const second = await report("safety_concern", "second words");
    assert.deepEqual([second.status, second.body.reportId], [200, first.body.reportId]);
    await report("safety_concern", "second words"); // a double tap
    assert.equal(mine().length, 1);
    assert.match(mine()[0]!.details, /^first words\n\n\[Added [^\]]+ UTC\] \(safety_concern\)\nsecond words$/);
    const list = await call(adminA, "GET", "/api/admin/moderation/reports?status=open&subject_type=buddy_listing");
    assert.ok(list.body.reports.find((r: Row) => r.id === first.body.reportId).details.includes("second words"));

    await Promise.all([report("spam", "words three"), report("spam", "words four")]);
    const text = mine().map((r) => r.details).join("\n");
    for (const w of ["first words", "second words", "words three", "words four"]) assert.ok(text.includes(w), w);

    const [older, newest] = [randomUUID(), randomUUID()];
    exec(`INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,category,details,created_at) VALUES
      ('${older}','${traveler}','buddy_listing','${adminProfile}','spam','older',now()-interval '2 minutes'),('${newest}','${traveler}','buddy_listing','${adminProfile}','spam','newer',now()-interval '1 minute');`);
    const two = await call(traveler, "POST", "/api/moderation/report", { subjectType: "buddy_listing", subjectId: adminProfile, category: "spam", details: "words six" });
    assert.deepEqual([two.status, two.body.reportId], [200, newest], "of two open reports the newest takes the words");

    const before = mine().length;
    const refused = await withFault(failing("PATCH", "moderation_reports"), () => report("spam", "words five"));
    assert.equal(refused.status, 201, refused.text);
    assert.equal(mine().length, before + 1);
  });
});
