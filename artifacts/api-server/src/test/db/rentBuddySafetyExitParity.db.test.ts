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
 * NOT covered: an appointment in a service plan. There the safety flag alone
 * holds the payment and takes the Buddy out of the chat (the database function
 * rab_plan_end_segment). That is a decision about money and is left as it is.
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
import { HAVE_DB, LOCAL_DB_URL, exec, rows, scalar, seedUser } from "./localDb.js";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.js";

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

let server: Server, origin: string;
let reads: string[] = [];
let writes: Array<[string, string]> = [];
const people: Record<string, string> = {};
/** The switches that this process reads as "on". The stored ones belong to every suite and are not touched. */
const switchedOn = new Set(["eq.rent_buddy_enabled"]);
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
  globalThis.fetch = ((input: any, init?: any) =>
    String(input?.url ?? input).startsWith(origin) ? realFetch(input, init) : Promise.reject(new Error("no other computer"))) as typeof fetch;
  https.request = (() => { throw new Error("no other computer"); }) as any;
  const bridge = makeBridge(engine, { url: "https://safety-exit.invalid", tokens: () => people });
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
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use(specAliasRewrite);
  app.use("/api", api);
  app.use((_err: any, _req: any, res: any, _next: any) => { res.status(500).json({ error: "threw" }); });
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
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
function forget(w: World): void {
  const who = `'${w.traveler}','${w.buddy}','${w.stranger}'`;
  exec([
    `DELETE FROM public.message_threads WHERE id='${w.thread}';`,
    // These keep their booking: no cascade, on purpose.
    ...["rent_buddy_safety_events", "rent_buddy_support_reports", "rent_buddy_policy_flags"].map((t) => `DELETE FROM public.${t} WHERE booking_id='${w.booking}';`),
    `DELETE FROM public.rent_buddy_bookings WHERE id='${w.booking}';`,
    `DELETE FROM public.rent_buddy_profiles WHERE id='${w.profile}';`,
    `DELETE FROM auth.users WHERE id IN (${who});`,
  ].join("\n"), { single: true });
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

async function makeWorld(more = ""): Promise<World> {
  const traveler = seedUser("exittraveler"), buddy = seedUser("exitbuddy"), stranger = seedUser("exitstranger");
  const profile = randomUUID(), booking = randomUUID(), city = `Testville${booking.slice(0, 8)}`;
  ours = [traveler, buddy, stranger];
  for (const id of ours) people[id] = id;
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status,completed_count) VALUES('${profile}','${buddy}','Synthetic Buddy','${city}','active','active',4);
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,duration_h,group_size,city,category,total_usd,cash_balance_usd,payment_mode,status,started_at,created_at,updated_at)
    VALUES('${booking}','${profile}','${traveler}',CURRENT_DATE,'10:00',3,1,'${city}','food',60,40,'deposit_plus_cash','in_progress',now()-interval '1 hour',now()-interval '1 day',now()-interval '1 hour');
    ${more ? `UPDATE public.rent_buddy_bookings SET ${more} WHERE id='${booking}';` : ""}`, { single: true });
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

type Person = "traveler" | "buddy";
/** Everything everybody else can read or be refused, after a session of this history. */
async function story(ender: Person, signals: string[], ending: "complete" | "safety/end-early", more = "") {
  const w = await makeWorld(more);
  const me = w[ender], other = ender === "traveler" ? w.buddy : w.traveler;
  const on = (p: string) => `/api/rent-a-buddy/bookings/${w.booking}/${p}`;
  for (const signal of signals) assert.equal((await call(me, "POST", on(signal), { details: "he would not let me leave" })).status, 200);
  const ended = await call(me, "POST", on(ending), ending === "complete" ? {} : { reason: "unsafe_behavior" });
  assert.equal(ended.status, 200, ended.text);
  await quiet();
  const both = [w.traveler, w.buddy];
  const own = async () => Object.fromEntries(Object.entries(await everythingReadBy(w, me, [other])).filter(([path]) => ABOUT_CHATS.test(path)));
  const seen: Record<string, unknown> = { "the other person": await everythingReadBy(w, other, [me]) };
  seen["the chat of the person who ended it"] = await own();
  seen["a stranger"] = await everythingReadBy(w, w.stranger, both);
  seen["a signed-out visitor"] = await everythingReadBy(w, null, both);
  seen["the other person's buttons"] = await everyButton(w, other, me);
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
    });
  }

  it("a night out after which both stay in touch: nobody else can tell either", async () => {
    const more = "category='nightlife', stay_connected_traveler=true, stay_connected_buddy=true";
    // The stamp for such a night is switched off in the release; a missing one must be noticed all the same. The
    // other one is off here: two are given at the same moment, so their order is different each time.
    const NIGHT = "slug IN ('nightlife_guide','first_buddy_hosted')";
    const was = rows<Row>(`SELECT slug, is_active FROM public.stamp_definitions WHERE ${NIGHT}`);
    exec(`UPDATE public.stamp_definitions SET is_active=(slug='nightlife_guide') WHERE ${NIGHT}`);
    switchedOn.add("eq.stamp_system_v2_enabled");
    try {
      const ordinary = await story("traveler", [], "complete", more);
      assert.match(JSON.stringify(ordinary["the other person"]), /nightlife_guide/);
      assert.deepEqual(differences(ordinary, await story("traveler", [], "safety/end-early", more)), []);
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
    const press = () => Promise.all([
      call(w.traveler, "POST", on("safety/end-early"), {}), call(w.traveler, "POST", on("complete")),
      call(w.buddy, "POST", on("safety/end-early"), {}), call(w.buddy, "POST", on("complete")), call(w.traveler, "POST", on("safety/end-early"), {}),
    ]);
    const answers = [...await press(), ...await press()];
    await quiet();
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, ...Array(9).fill(409)]);
    assert.equal(rows(`SELECT id FROM public.messages WHERE thread_id='${w.thread}'`).length, 2);
    assert.equal(rows(`SELECT id FROM public.notifications WHERE user_id IN ('${w.traveler}','${w.buddy}') AND event_type LIKE 'rent_buddy.%'`).length, 1);
    assert.equal(rows(`SELECT id FROM public.buddy_booking_events WHERE booking_id='${w.booking}'`).length, 1);
    assert.equal(rows<Row>(`SELECT completed_count FROM public.rent_buddy_profiles WHERE id='${w.profile}'`)[0]!.completed_count, 5);
    forget(w);
  });
});
