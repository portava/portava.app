/**
 * The lists of events, and what hangs on an event, for somebody who said they are going.
 *
 * Ben answered "going" to events of Ana. That row stays when one of them blocks the other or Ben leaves the circle, so each
 * list and each thing on an event asks again whether the event is still open to him. The lists begin with what has not
 * ended. The events for a circle describe the database once src/test/db/fixtures/eventAudienceProposal.sql is applied:
 * those worlds say eventAudiences "proposed". The database of today refuses the two labels, and the part about the audiences says so.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/eventLists.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import express from "express";
import { eventsStillOpenTo } from "../compass/CompassEventAccess.js";
import { canBeSeenByViewersBatch, canViewCirclePresence, canViewCirclePresenceBatch } from "../lib/circleAccessGuard.js"; import { _resetRateLimit } from "../lib/rateLimit.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { eventWindow, openPlace, sealPlace } from "../lib/eventListWindow.js";
import { whoMayHearOfEvent } from "../lib/eventViewAccess.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestFetch } from "../lib/push.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { gateRefusesNow, GATE_SENDER_BLOCKED, RetryCheckUnreadable } from "../lib/pushRetrySafety.js";
import { CreateEventSchema, eligibleWaitlisted, UpdateEventSchema } from "../routes/events.js";
import { ANA, BEN, CAM, DAN, JOINED, world, type Row, type World } from "./helpers/circleWorld.js";
import { vocabulary } from "./helpers/enumAwareSupabase.js";

process.env.SESSION_SECRET ??= "test-only-key-of-the-event-list-cursor";
const HOUR = 3_600_000, NOW = Date.now(), at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
const uuid = (n: number) => `${String(n).padStart(8, "0")}-2222-4222-8222-222222222222`;
const EVENT = uuid(1), INVITED = uuid(2), ASKED = uuid(3), OWN = uuid(4), TRIP = uuid(5);
const DOWN = (op: { table: string }) => op.table === "blocks";
const BLOCKS = [["the host blocked", ANA, BEN], ["the guest blocked", BEN, ANA]] as const;

let server: http.Server, base = "";
before(async () => {
  const app = express(), log = { error() {}, warn() {}, info() {}, debug() {} };
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of ["events", "compassSense", "notifications", "circle", "profileTabs", "pulse"]) app.use((await import(`../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => { res.status(err.status ?? 500).json({ error: err.code ?? "internal", message: err.message }); });
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); _clearTestClient(); _setTestServiceClient(null); });

async function call(w: World, who: string, method: string, path: string, body?: Row) {
  w.as(who); _setTestClient(w.sc, true); _setTestServiceClient(w.sc); invalidateFlagsCache();
  w.writes.length = 0;
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, text, body: (text ? JSON.parse(text) : null) as any };
}

const event = (id: string, over: Row = {}): Row => ({ id, host_id: ANA, circle_id: null, trip_id: null, title: `Dinner ${id.slice(0, 8)}`, visibility: "public", state: "open", show_exact_location: false, location_name: "River Street", location_lat: 38.7123, location_lng: -9.1456, price_url: "https://dice.fm/x", starts_at: at(24), ends_at: null, updated_at: JOINED, created_at: JOINED, attendee_comments_enabled: true, ...over });
const going = (event_id: string, user_id = BEN, status = "going"): Row => ({ event_id, user_id, status });

/** The rows as a database gives them: in the order that is asked for, and only the page. The small world gives all, as stored. */
function inOrder(w: World): World {
  const from = w.sc.from;
  w.sc.from = (table: string) => {
    const query = from(table), orders: Array<[string, boolean, boolean]> = [];
    let first = 0, size = Infinity;
    const cmp = (a: Row, b: Row) => {
      for (const [c, up, nullsFirst] of orders) {
        const [x, y] = [a[c] ?? null, b[c] ?? null];
        if (x === y) continue;
        if (x === null || y === null) return (x === null) === nullsFirst ? -1 : 1;
        return (x < y ? -1 : 1) * (up ? 1 : -1);
      }
      return 0;
    };
    const q: any = new Proxy(query, { get: (t, k) => {
      if (k === "order") return (c: string, o: Row = {}) => { const up = o.ascending !== false; orders.push([c, up, o.nullsFirst ?? !up]); return q; };
      if (k === "limit") return (n: number) => { size = n; return q; };
      if (k === "range") return (a: number, b: number) => { [first, size] = [a, b - a + 1]; return q; };
      if (k === "not") return (c: string, op: string, v: string) => (op === "in" ? t.or(v.replace(/[()"]/g, "").split(",").length ? `and(${v.replace(/[()"]/g, "").split(",").map((x) => `${c}.neq.${x}`).join(",")})` : "") && q : q);
      if (k === "then") return (done: any, failed: any) => t.then((r: any) => ({ ...r, data: r.data && [...r.data].sort(cmp).slice(first, first + size) })).then(done, failed);
      return (...a: unknown[]) => { const r = t[k](...a); return r === query ? q : r; };
    } });
    return q;
  };
  return w;
}

/** Lets `answer` take over a filter of the reads of one table: with a result instead of undefined, that read ends there. */
function intercept(w: World, table: string, method: string, answer: (...args: any[]) => Row | undefined): World {
  const from = w.sc.from;
  w.sc.from = (name: string) => {
    const query = from(name);
    if (name !== table) return query;
    let settled: Row | undefined;
    const q: any = new Proxy(query, { get: (t, k) => {
      if (k === "then" && settled) return (done: any, failed: any) => Promise.resolve(settled).then(done, failed);
      return (...a: unknown[]) => { if (k === method) settled ??= answer(...a); const r = t[k](...a); return r === query ? q : r; };
    } });
    return q;
  };
  return w;
}
const FAILED = { data: null, error: { code: "57P01", message: "no answer" } };

/** Ben is going to an event of Ana, is invited to a second one and was let in to a third by request. */
function guest(over: Parameters<typeof world>[0] = {}, events: Row = {}): World {
  const w = world(over);
  w.tables.circle_memberships!.push({ user_id: ANA, other_id: BEN });
  Object.assign(w.tables, {
    feature_flags: [{ flag: "events_enabled", enabled: true }],
    events: [EVENT, INVITED, ASKED].map((id) => event(id, { visibility: id === EVENT ? "public" : "invite_only", ...events })).concat(event(OWN, { host_id: BEN })),
    event_rsvps: [going(EVENT)],
    event_invites: [{ id: "i", event_id: INVITED, inviter_id: ANA, invitee_id: BEN, status: "pending", created_at: JOINED }],
    event_activity_log: [{ id: "l", event_id: INVITED, actor_id: ANA, action: "user_invited", metadata: { inviteeId: BEN } }],
    event_join_requests: [{ id: "r", event_id: ASKED, user_id: BEN, status: "approved", created_at: JOINED }],
    event_roles: [], event_updates: [], event_posts: [], event_media: [], event_agenda_items: [], event_attendees: [], circle_context_settings: [],
  });
  return inOrder(w);
}

describe("an answer, an invitation or a request does not keep an event open", () => {
  const LISTS = [["/events/me", EVENT], ["/events/joined", EVENT], ["/events/invites", INVITED], ["/events/requests", ASKED]] as const;
  const says = (text: string, id: string) => text.includes(id) || text.includes("River Street") && !text.includes(OWN) || text.includes(`Dinner ${id.slice(0, 8)}`);
  it("control: without a block each of the four names its event", async () => {
    for (const [path, id] of LISTS) {
      const r = await call(guest(), BEN, "GET", path);
      assert.deepEqual([r.status, says(r.text, id)], [200, true], path);
    }
    assert.match((await call(guest(), BEN, "GET", "/events/me")).text, /38\.7123.*dice\.fm/, "with the place and the ticket link");
  });
  for (const [who, by, whom] of BLOCKS) it(`${who}: none of them says anything of it, and the own event stays`, async () => {
    for (const [path, id] of LISTS) {
      const w = guest();
      w.block(by, whom);
      const r = await call(w, BEN, "GET", path);
      assert.deepEqual([r.status, says(r.text, id)], [200, false], `${path}: ${r.text}`);
      assert.equal(r.text.includes(OWN), path === "/events/me");
    }
  });
  it("the blocks cannot be read: a 503, not a list without the event", async () => {
    for (const [path] of LISTS) {
      const r = await call(guest({ fail: DOWN }), BEN, "GET", path);
      assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], path);
    }
  });
  it("only own events: nothing has to be checked, so an unreadable block list does not matter", async () => {
    const w = guest({ fail: DOWN });
    w.tables.event_rsvps = [];
    const r = await call(w, BEN, "GET", "/events/me");
    assert.deepEqual([r.status, r.body.events.map((e: Row) => e.id)], [200, [OWN]]);
  });
  it("an event of a circle: a member reads it, and somebody who was removed without a block does not (as proposed)", async () => {
    for (const [path, id] of LISTS) for (const member of [true, false]) {
      const w = guest({ eventAudiences: "proposed" }, { visibility: "circle", circle_id: ANA });
      if (!member) w.tables.circle_memberships = [];
      const r = await call(w, BEN, "GET", path);
      assert.deepEqual([r.status, says(r.text, id)], [200, member], `${path}, member: ${member}`);
    }
    const down = await call(guest({ eventAudiences: "proposed", fail: (op) => op.table === "circle_memberships" }, { visibility: "circle", circle_id: ANA }), BEN, "GET", "/events/me");
    assert.equal(down.status, 503);
  });
  it("an event that is off, postponed or that a moderator bars the person from: no invitation to it", async () => {
    for (const change of [{ state: "cancelled" }, { state: "draft" }, { state: "archived" }]) {
      const w = guest();
      Object.assign(w.tables.events!.find((e) => e.id === INVITED)!, change);
      assert.deepEqual((await call(w, BEN, "GET", "/events/invites")).body.invites, [], JSON.stringify(change));
    }
    const w = guest();
    w.tables.event_roles = [{ event_id: INVITED, user_id: BEN, role: "banned" }];
    assert.deepEqual((await call(w, BEN, "GET", "/events/invites")).body.invites, []);
  });
  it("an invitation of a co-host stands on the block with the host, not on one with the co-host alone", async () => {
    const w = guest();
    w.tables.event_invites![0]!.inviter_id = CAM; w.tables.event_activity_log![0]!.actor_id = CAM;
    w.block(BEN, CAM);
    const r = await call(w, BEN, "GET", "/events/invites");
    assert.deepEqual([r.body.invites.length, r.body.invites[0].inviter, r.body.invites[0].event.id], [1, null, INVITED]);
  });
  it("a request that was refused opens nothing of an event by request; one to a public event stays", async () => {
    const w = guest();
    w.tables.event_join_requests![0]!.status = "denied";
    assert.deepEqual((await call(w, BEN, "GET", "/events/requests")).body.requests, []);
    w.tables.events!.find((e) => e.id === ASKED)!.visibility = "public";
    assert.equal((await call(w, BEN, "GET", "/events/requests")).body.requests.length, 1);
  });
  it("a request that waits stays in the list, and opens no more than the event page does", async () => {
    const asked = async (over: Row, change: (w: World) => void = () => {}) => {
      const w = guest({ eventAudiences: "proposed" }, over);
      w.tables.event_join_requests![0]!.status = "pending";
      change(w);
      const list = await call(w, BEN, "GET", "/events/requests"), page = await call(w, BEN, "GET", `/events/${ASKED}`);
      assert.equal(list.status, 200);
      return { rows: list.body.requests as Row[], text: list.text, page: page.status === 200 ? (page.body.locked ? "locked" : "open") : page.status };
    };
    for (const over of [{ visibility: "invite_only" }, { visibility: "friends_only" }, { visibility: "circle", circle_id: DAN }, { visibility: "invite_only", state: "draft" }]) {
      const r = await asked(over);
      assert.deepEqual([r.page, r.rows], ["locked", [{ id: "r", eventId: ASKED, status: "pending", message: null, createdAt: JOINED, event: null }]], JSON.stringify(over));
      assert.doesNotMatch(r.text, /Dinner|River|38\.7|dice/);
    }
    for (const over of [{ visibility: "public" }, { visibility: "circle", circle_id: ANA }]) {
      const r = await asked(over);
      assert.deepEqual([r.page, r.rows[0]!.event.id], ["open", ASKED], JSON.stringify(over));
    }
    for (const [who, by, whom] of BLOCKS) { const r = await asked({ visibility: "invite_only" }, (w) => w.block(by, whom)); assert.deepEqual([r.page, r.rows], [404, []], who); }
    const approved = await asked({ visibility: "invite_only" }, (w) => { w.tables.event_join_requests![0]!.status = "approved"; w.tables.event_rsvps!.push(going(ASKED)); }); // the approval stores the answer too
    assert.deepEqual([approved.page, approved.rows[0]!.event.id], ["open", ASKED]);
  });
  it("the pages of the events somebody joined stay full, however many of them are closed", async () => {
    const w = guest(), many = Array.from({ length: 230 }, (_, i) => event(uuid(100 + i), { host_id: i % 2 ? CAM : ANA, starts_at: at(-400 + i) }));
    w.tables.events = many;
    w.tables.event_rsvps = many.map((e) => going(e.id));
    w.block(CAM, BEN);
    const pages = [];
    for (let page = 1; page <= 3; page += 1) pages.push((await call(w, BEN, "GET", `/events/joined?limit=50&page=${page}`)).body.events.map((e: Row) => e.id));
    assert.deepEqual(pages.map((p) => p.length), [50, 50, 15]);
    assert.deepEqual(pages.flat(), many.filter((e) => e.host_id === ANA).map((e) => e.id), "past ones as well, each once, by start");
  });
});

describe("Who can see me: a closed event where the others still see the person", () => {
  /** Ben goes to EVENT and shares his presence there, as the two rows of circleAccessGuard say. */
  function sharing(over: Parameters<typeof world>[0] = {}, change: Row = {}) {
    const w = guest({ eventAudiences: "proposed", ...over });
    Object.assign(w.tables.events!.find((e) => e.id === EVENT)!, change);
    w.tables.event_attendees = [{ event_id: EVENT, user_id: BEN }];
    return w;
  }
  const joined = async (w: World, more = "") => { const r = await call(w, BEN, "GET", `/events/joined${more}`); assert.equal(r.status, 200, r.text); return r.body.events as Row[]; };
  const NEUTRAL = [{ id: EVENT, title: "An event that is not open to you" }];
  const gone = (w: World) => { w.tables.circle_memberships = []; }, NAMED = [{ id: EVENT, title: "Dinner 00000001" }];
  const CLOSED: Array<[string, Row, (w: World) => void]> = [
    ...BLOCKS.map(([who, by, whom]) => [who, {}, (w: World) => w.block(by, whom)] as [string, Row, (w: World) => void]),
    ["postponed, across a block", { state: "draft" }, (w) => w.block(ANA, BEN)], ["cancelled, out of the circle", { state: "cancelled", visibility: "circle", circle_id: ANA }, gone],
    ["out of the circle", { visibility: "circle", circle_id: ANA }, gone],
  ];
  it("it is in the list as an id and a neutral title, and says nothing else", async () => {
    assert.equal((await joined(sharing()))[0]!.title, "Dinner 00000001", "control: open");
    for (const [name, change, act] of CLOSED) { const w = sharing({}, change); act(w); assert.deepEqual(await joined(w), NEUTRAL, name); }
  });
  it("it is not there when nobody sees the person: sharing turned off, no place among the guests, or the event is over", async () => {
    const off = sharing({}, { state: "draft" });
    off.tables.circle_context_settings = [{ user_id: BEN, context_type: "event", context_id: EVENT, enabled: false }];
    assert.deepEqual(await joined(off), []);
    off.tables.circle_context_settings[0]!.enabled = true;
    assert.deepEqual(await joined(off), NAMED);
    const out = sharing({}, { state: "draft" });
    out.tables.event_attendees = [];
    assert.deepEqual(await joined(out), []);
    const old = { starts_at: at(-30), ends_at: at(-24) };
    assert.deepEqual(await joined(sharing({}, { state: "cancelled", ...old })), []);
    assert.deepEqual(await joined(sharing({}, { state: "draft", ...old })), NAMED, "a postponed event is not over, whatever its old date");
  });
  it("what cannot be read is a 503, never a shorter list", async () => {
    for (const table of ["events", "event_attendees", "circle_context_settings"]) {
      let reads = 0;
      const w = sharing({ fail: (op) => op.table === table && (table !== "events" || (reads += 1) > 1) }, { state: "draft" });
      const r = await call(w, BEN, "GET", "/events/joined");
      assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], table);
    }
  });
  it("the pages hold them once each, after the open ones, and only the last page is short", async () => {
    const w = sharing(), many = Array.from({ length: 230 }, (_, i) => event(uuid(100 + i), { host_id: i % 2 ? CAM : ANA, starts_at: at(400 - i) }));
    w.tables.events = many;
    w.tables.event_rsvps = many.map((e) => going(e.id));
    w.tables.event_attendees = many.map((e) => ({ event_id: e.id, user_id: BEN }));
    w.block(CAM, BEN);
    const pages: Row[][] = [];
    for (let page = 1; page <= 5; page += 1) pages.push(await joined(w, `?limit=50&page=${page}`));
    assert.deepEqual(pages.map((p) => p.length), [50, 50, 50, 50, 30]);
    const rows = pages.flat(), closed = rows.slice(115);
    assert.ok(rows.slice(0, 115).every((e) => e.hostId === ANA || e.host_id === ANA));
    assert.deepEqual(closed, many.filter((e) => e.host_id === CAM).map((e) => ({ id: e.id, title: NEUTRAL[0]!.title })));
  });
  it("no other list of the person has such a row", async () => {
    for (const path of ["/events/me", "/events/invites", "/events/requests"]) { const w = sharing(); w.block(ANA, BEN); assert.doesNotMatch((await call(w, BEN, "GET", path)).text, /not open to you/, path); }
  });
});

describe("a list begins with what has not ended", () => {
  /** Twelve that are over, one that runs, one tomorrow and one without a date; Cam hosts and Dan follows Cam and is in Ana's circle. */
  const PAST = Array.from({ length: 12 }, (_, i) => uuid(200 + i)), [RUNS, SOON, UNDATED] = [uuid(300), uuid(301), uuid(302)];
  function months(host = CAM) {
    const w = guest();
    const make = (id: string, over: Row) => event(id, { host_id: host, circle_id: ANA, ...over });
    w.tables.events = [
      ...PAST.map((id, i) => make(id, { state: ["open", "started", "completed"][i % 3], starts_at: at(-24 * (60 - i)), ends_at: i % 2 ? at(-24 * (60 - i) + 3) : null })),
      make(UNDATED, { starts_at: null }), make(SOON, { starts_at: at(24) }), make(RUNS, { starts_at: at(-11), ends_at: null }),
    ];
    w.tables.circle_memberships!.push({ user_id: ANA, other_id: DAN });
    w.tables.user_follows = [{ follower_id: DAN, following_id: CAM }];
    w.tables.event_rsvps = w.tables.events!.map((e) => going(e.id, DAN));
    return w;
  }
  const ids = (r: { body: any }) => r.body.events.map((e: Row) => e.id);
  const VIEWS = [["/events/circles", DAN], ["/events/following", DAN], ["/events/me", DAN], ["/events/me", CAM]] as const;
  it("each list with ten places holds the one that runs, tomorrow's and the undated one, and none that is over", async () => {
    for (const [path, who] of VIEWS) assert.deepEqual(ids(await call(months(), who, "GET", `${path}?limit=10`)), [RUNS, SOON, UNDATED], `${path}, ${who === CAM ? "host" : "guest"}`);
  });
  it("those that are over have their own parameter, newest first", async () => {
    for (const [path, who] of VIEWS) assert.deepEqual(ids(await call(months(), who, "GET", `${path}?limit=5&past=true`)), PAST.slice(-5).reverse(), path);
  });
  it("an end decides before the start: over since an hour, and one of three days that goes on", async () => {
    const w = months();
    Object.assign(w.tables.events!.find((e) => e.id === RUNS)!, { starts_at: at(-3), ends_at: at(-1) });
    Object.assign(w.tables.events!.find((e) => e.id === SOON)!, { starts_at: at(-48), ends_at: at(24) });
    for (const [path, who] of VIEWS) assert.deepEqual(ids(await call(w, who, "GET", path)), [SOON, UNDATED], path);
  });
  it("without an end it counts for twelve hours", () => {
    const now = Date.parse("2026-12-23T12:00:00.000Z");
    assert.match(eventWindow(false, false, now), /ends_at\.is\.null,starts_at\.gt\.2026-12-23T00:00:00\.000Z/);
    assert.match(eventWindow(true, false, now), /ends_at\.is\.null,starts_at\.lte\.2026-12-23T00:00:00\.000Z/);
  });
  it("a host still finds the event they postponed, after those to come; it is not among those that are over", async () => {
    const w = months();
    Object.assign(w.tables.events!.find((e) => e.id === PAST[0])!, { state: "draft" });
    assert.deepEqual(ids(await call(w, CAM, "GET", "/events/me")), [RUNS, SOON, UNDATED, PAST[0]]);
    assert.ok(!ids(await call(w, CAM, "GET", "/events/me?past=true")).includes(PAST[0]));
  });
  it("twelve old drafts take no place of tomorrow's event, a draft for tomorrow stays in its order, and both kinds are found", async () => {
    const w = months();
    for (const e of w.tables.events!) if (PAST.includes(e.id)) e.state = "draft";
    w.tables.events!.push(event(uuid(303), { host_id: CAM, state: "draft", starts_at: at(30) }));
    const first = ids(await call(w, CAM, "GET", "/events/me?limit=10")) as string[];
    assert.deepEqual(first.slice(0, 4), [RUNS, SOON, uuid(303), UNDATED]);
    assert.deepEqual(first.slice(4), PAST.slice(-10).reverse(), "the latest old ones, after everything that is to come");
    const three = ids(await call(w, CAM, "GET", "/events/me?limit=3")) as string[];
    assert.deepEqual(three.slice(0, 3), [RUNS, SOON, uuid(303)]);
    assert.equal((await call(intercept(w, "events", "eq", (c, v) => (c === "state" && v === "draft" ? FAILED : undefined)), CAM, "GET", "/events/me")).status, 500, "an unread list is no empty list");
  });
  it("the lists of everything keep what is over: hosted and joined", async () => {
    for (const [path, who] of [["/events/hosting", CAM], ["/events/joined", DAN]] as const) assert.equal(ids(await call(months(), who, "GET", `${path}?limit=50`)).length, 15, path);
  });
  it("many that are over and closed do not use up the rounds: tomorrow's is in the first answer", async () => {
    const w = months();
    w.tables.events!.push(...Array.from({ length: 400 }, (_, i) => event(uuid(1000 + i), { host_id: CAM, circle_id: ANA, visibility: "invite_only", starts_at: at(-2000 + i) })));
    for (const path of ["/events/circles", "/events/following"]) assert.deepEqual(ids(await call(w, DAN, "GET", `${path}?limit=10`)), [RUNS, SOON, UNDATED], path);
  });
});

describe("the cursor", () => {
  const PATHS = ["/events/circles", "/events/following"];
  function many(rows: Row[]) {
    const w = guest();
    w.tables.events = rows.map((r, i) => event(r.id ?? uuid(400 + i), { host_id: CAM, circle_id: ANA, ...r }));
    w.tables.circle_memberships!.push({ user_id: ANA, other_id: DAN });
    w.tables.user_follows = [{ follower_id: DAN, following_id: CAM }];
    w.tables.event_rsvps = [];
    return w;
  }
  async function pages(w: World, path: string, limit: number, more = "") {
    const all: string[][] = [];
    for (let cursor = ""; all.length < 20;) {
      const r = await call(w, DAN, "GET", `${path}?limit=${limit}${more}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      assert.equal(r.status, 200, r.text);
      all.push(r.body.events.map((e: Row) => e.id));
      if (!r.body.cursor) return all;
      cursor = r.body.cursor;
    }
    throw new Error("it does not end");
  }
  it("three at the same time and two without a date, two on a page: each of them once, the undated ones last", async () => {
    for (const path of PATHS) {
      const w = many([{ starts_at: at(24) }, { starts_at: null }, { starts_at: at(24) }, { starts_at: null }, { starts_at: at(24) }]);
      assert.deepEqual((await pages(w, path, 2)).flat(), [0, 2, 4, 1, 3].map((i) => uuid(400 + i)), path);
    }
  });
  it("those that are over have pages too, and a cursor does not change the direction", async () => {
    const w = many(Array.from({ length: 5 }, (_, i) => ({ starts_at: at(-100 - (i >> 1)) })));
    assert.deepEqual((await pages(w, PATHS[0]!, 2, "&past=true")).flat(), [0, 1, 2, 3, 4].map((i) => uuid(400 + i)));
    const first = await call(w, DAN, "GET", `${PATHS[0]}?limit=2&past=true`);
    assert.equal((await call(w, DAN, "GET", `${PATHS[0]}?limit=2&cursor=${encodeURIComponent(first.body.cursor)}`)).status, 400);
  });
  it("it says nothing of a closed event, in no form", async () => {
    for (const path of PATHS) {
      const closed = Array.from({ length: 400 }, (_, i) => ({ visibility: "invite_only", starts_at: at(10 + i) }));
      const w = many([...closed, { id: uuid(900), starts_at: at(1000) }]);
      const r = await call(w, DAN, "GET", `${path}?limit=1`);
      assert.deepEqual([r.status, r.body.events, typeof r.body.cursor], [200, [], "string"]);
      const said = `${r.text} ${Buffer.from(r.body.cursor, "base64url").toString("latin1")}`;
      for (const e of w.tables.events!) assert.ok(!said.includes(e.id) && !said.includes(e.starts_at) && !said.includes(e.starts_at.slice(0, 13)));
      assert.deepEqual((await pages(w, path, 1)).flat(), [uuid(900)]);
    }
  });
  it("the old form, a bare date, still leads on; anything else is refused in plain words", async () => {
    for (const path of PATHS) {
      const w = many([{ starts_at: at(24) }, { starts_at: at(48) }]);
      for (const old of [at(24), at(24).replace("Z", "+00:00")]) assert.deepEqual((await call(w, DAN, "GET", `${path}?cursor=${encodeURIComponent(old)}`)).body.events.map((e: Row) => e.id), [uuid(401)]);
      const sealed = sealPlace({ startsAt: at(24), id: uuid(400) }, false);
      for (const bad of ["nonsense", "2026-99-99", sealed.slice(0, -2), `${sealed.slice(0, 20)}AAAA${sealed.slice(24)}`]) {
        const r = await call(w, DAN, "GET", `${path}?cursor=${bad}`);
        assert.deepEqual([r.status, r.body.error], [400, "invalid_payload"], bad);
        assert.match(r.body.message, /Load it again from the start/);
      }
      assert.deepEqual(openPlace(sealed, false), { place: { startsAt: at(24), id: uuid(400) } });
    }
  });
});

describe("posts, photos, comments and the agenda of an event", () => {
  const PHOTO = "http://127.0.0.1:9/storage/v1/object/public/post-media/b.jpg";
  const DOORS = [["GET", "posts"], ["GET", "media"], ["GET", "comments"], ["POST", "posts", { body: "Hello" }], ["POST", "media", { mediaUrl: PHOTO, mediaType: "image" }], ["POST", "comments", { body: "Hello" }], ["GET", "agenda-items"], ["POST", "agenda-items", { title: "Fado" }]] as const;
  const stored = (w: World) => ["event_posts", "event_media", "event_updates", "event_agenda_items"].reduce((n, t) => n + w.tables[t]!.length, 0);
  it("control: a guest passes each of them", async () => {
    for (const [method, what, body] of DOORS) {
      const r = await call(guest(), BEN, method, `/events/${EVENT}/${what}`, body);
      assert.ok(![403, 404, 503].includes(r.status), `${method} ${what}: ${r.text}`);
    }
  });
  it("across a block with the host, in either direction, and out of the circle: the same answer as for no event, and nothing is written", async () => {
    for (const [method, what, body] of DOORS) {
      const none = await call(guest(), BEN, method, `/events/${uuid(999)}/${what}`, body);
      assert.equal(none.status, 404);
      const worlds: Array<[string, World]> = BLOCKS.map(([who, by, whom]) => { const w = guest(); w.block(by, whom); return [who, w]; });
      const removed = guest({ eventAudiences: "proposed" }, { visibility: "circle", circle_id: ANA });
      removed.tables.circle_memberships = [];
      worlds.push(["removed from the circle", removed]);
      for (const [who, w] of worlds) {
        const r = await call(w, BEN, method, `/events/${EVENT}/${what}`, body);
        assert.deepEqual([r.status, r.body, stored(w)], [404, none.body, 0], `${who}: ${method} ${what}`);
      }
    }
  });
  it("a co-host across a block is no exception, and the host is let in", async () => {
    for (const [method, what, body] of DOORS) {
      const w = guest();
      w.tables.event_roles = [{ event_id: EVENT, user_id: BEN, role: "co_host" }];
      w.block(ANA, BEN);
      assert.equal((await call(w, BEN, method, `/events/${EVENT}/${what}`, body)).status, 404);
      assert.notEqual((await call(w, ANA, method, `/events/${EVENT}/${what}`, body)).status, 404);
    }
  });
  it("the blocks cannot be read: a 503, and nothing is written", async () => {
    for (const [method, what, body] of DOORS) {
      const w = guest({ fail: DOWN });
      const r = await call(w, BEN, method, `/events/${EVENT}/${what}`, body);
      assert.deepEqual([r.status, stored(w)], [503, 0], `${method} ${what}: ${r.text}`);
    }
  });
});

describe("the other doors of one event, across a block with its host", () => {
  const NONE = uuid(999);
  /** What a guest can do on an event, with the state it needs. Each answers as for an event that does not exist. */
  const DOORS: Array<[string, string, Row, Row?]> = [
    ["chat/join", "POST", { chat_enabled: true, chat_thread_id: "chat" }], ["memory", "POST", { state: "completed" }],
    ["requests", "POST", { visibility: "invite_only" }, {}], ["join-request", "POST", { visibility: "invite_only" }, {}],
  ];
  it("the chat, the memory and the two ways to ask to join", async () => {
    for (const [what, method, change, body = {}] of DOORS) {
      const make = () => { const w = guest(); Object.assign(w.tables.events!.find((e) => e.id === EVENT)!, change); return w; };
      const gone = make(); gone.tables.event_rsvps!.push(going(NONE)); // an answer whose event is gone
      const none = await call(gone, BEN, method, `/events/${NONE}/${what}`, body), open = await call(make(), BEN, method, `/events/${EVENT}/${what}`, body);
      assert.equal(none.status, 404, what);
      assert.ok(![404, 503].includes(open.status), `control, ${what}: ${open.text}`);
      for (const [who, by, whom] of BLOCKS) {
        const w = make();
        w.block(by, whom);
        const r = await call(w, BEN, method, `/events/${EVENT}/${what}`, body);
        assert.deepEqual([r.status, r.body, w.writes], [404, none.body, []], `${who}: ${what}`);
      }
      const down = guest({ fail: DOWN });
      Object.assign(down.tables.events!.find((e) => e.id === EVENT)!, change);
      assert.equal((await call(down, BEN, method, `/events/${EVENT}/${what}`, body)).status, 503, what);
    }
  });
  it("somebody who left the circle comes into neither the chat nor the memory", async () => {
    for (const [what, method, change] of DOORS.slice(0, 2)) {
      const w = guest({ eventAudiences: "proposed" });
      Object.assign(w.tables.events!.find((e) => e.id === EVENT)!, change, { visibility: "circle", circle_id: ANA });
      w.tables.circle_memberships = [];
      const r = await call(w, BEN, method, `/events/${EVENT}/${what}`, {});
      assert.deepEqual([r.status, w.writes], [404, []], what);
    }
  });
  it("a helper loses the lists and tools of helpers with the block, and has them again without it", async () => {
    const TOOLS = [["GET", "attendees"], ["GET", "requests"], ["GET", "waitlist"], ["GET", "cohosts"], ["GET", "activity"], ["POST", "invite", { userId: DAN }], ["POST", "close-rsvps", {}]] as Array<[string, string, Row?]>;
    for (const role of ["co_host", "moderator"]) for (const [method, what, body] of TOOLS) {
      const helper = (over = {}) => { const w = guest(over); w.tables.event_roles = [{ event_id: EVENT, user_id: BEN, role }]; w.tables.event_activity_log = []; return w; };
      const before = await call(helper(), BEN, method, `/events/${EVENT}/${what}`, body);
      if (role === "co_host") assert.ok(before.status < 300, `control, ${what}: ${before.text}`);
      for (const [who, by, whom] of BLOCKS) {
        const w = helper();
        w.block(by, whom);
        const r = await call(w, BEN, method, `/events/${EVENT}/${what}`, body);
        assert.deepEqual([[403, 404].includes(r.status), w.writes], [true, []], `${who}, ${role}: ${what}: ${r.text}`);
      }
      assert.equal((await call(helper({ fail: DOWN }), BEN, method, `/events/${EVENT}/${what}`, body)).status, 503, `${role}: ${what}`);
    }
  });
});

describe("the names of guests, inviters, reviewers and authors across a block", () => {
  /** Ana hosts; Ben reads as a helper; Cam and Dan are the others. Each answer gives the people it names. */
  const person = (p: Row | null | undefined) => (p ? [p.handle ?? null, p.displayName ?? p.name ?? null, p.avatarUrl ?? p.avatar_url ?? null] : [null, null, null]);
  const PLACES: ReadonlyArray<readonly [name: string, path: string, rows: (body: any) => Array<[string, Row | null | undefined]>]> = [
    ["the page of the event", `/events/${EVENT}`, (b) => b.goingAttendees.map((p: Row) => [p.id, p])],
    ["its guests", `/events/${EVENT}/attendees`, (b) => b.attendees.map((p: Row) => [p.userId ?? p.user_id ?? p.id, p.user ?? p.profile ?? p])],
    ["its waitlist", `/events/${EVENT}/waitlist`, (b) => (b.waitlist ?? b.entries ?? b).map((p: Row) => [p.userId ?? p.user_id ?? p.id, p.user ?? p.profile ?? p])],
    ["who asked to join", `/events/${EVENT}/requests`, (b) => b.requests.map((p: Row) => [p.userId ?? p.user_id, p.user ?? p.profile ?? p])],
    ["the own invitations", "/events/invites", (b) => b.invites.map((p: Row) => [p.id, p.inviter])],
    ["its reviews", `/events/${EVENT}/reviews`, (b) => b.reviews.map((p: Row) => [p.id, p.reviewer ?? p.user ?? p.author])],
    ["its posts", `/events/${EVENT}/posts`, (b) => b.posts.map((p: Row) => [p.id, p.author])],
    ["its comments", `/events/${EVENT}/comments`, (b) => (b.comments ?? b.updates).map((p: Row) => [p.id, p.author])],
    ["its helpers", `/events/${EVENT}/cohosts`, (b) => (b.cohosts ?? b).map((p: Row) => [p.userId ?? p.user_id, p.user ?? p.profile ?? p])],
  ];
  function crowd(over: Parameters<typeof world>[0] = {}): World {
    const w = guest(over), all = [CAM, DAN];
    for (const p of w.tables.profiles!) Object.assign(p, { handle: `h-${p.id[0]}`, name: `Name ${p.id[0]}`, display_name: `Name ${p.id[0]}`, avatar_url: `https://x/${p.id[0]}.jpg`, show_full_name: true, name_visibility: "everyone" });
    w.tables.profile_privacy_settings = w.tables.profiles!.map((p) => ({ user_id: p.id, show_full_name: true }));
    Object.assign(w.tables, {
      event_rsvps: [going(EVENT), ...all.map((id) => going(EVENT, id))],
      event_waitlist: all.map((user_id, i) => ({ id: user_id, event_id: EVENT, user_id, position: i + 1, offer_expires_at: null, created_at: JOINED })),
      event_join_requests: all.map((user_id) => ({ id: user_id, event_id: EVENT, user_id, status: "pending", created_at: JOINED })),
      event_roles: [{ event_id: EVENT, user_id: BEN, role: "co_host", permissions: {} }, ...all.map((user_id) => ({ event_id: EVENT, user_id, role: "co_host", permissions: {} }))],
      event_invites: all.map((inviter_id, i) => ({ id: inviter_id, event_id: i ? ASKED : INVITED, inviter_id, invitee_id: BEN, status: "pending", created_at: JOINED })),
      event_activity_log: all.map((actor_id, i) => ({ id: actor_id, event_id: i ? ASKED : INVITED, actor_id, action: "user_invited", metadata: { inviteeId: BEN } })),
      event_cohosts: all.map((user_id) => ({ event_id: EVENT, user_id, permissions: {}, added_by: ANA, added_at: JOINED })),
      event_reviews: all.map((reviewer_id) => ({ id: reviewer_id, event_id: EVENT, reviewer_id, user_id: reviewer_id, rating: 5, body: "Good", created_at: JOINED })),
      event_posts: all.map((author_id) => ({ id: author_id, event_id: EVENT, author_id, body: "Hi", pinned: false, created_at: JOINED })),
      event_updates: all.map((author_id) => ({ id: author_id, event_id: EVENT, author_id, body: "Hi", pinned: false, created_at: JOINED })),
    });
    w.tables.events!.find((e) => e.id === EVENT)!.state = "completed";
    return w;
  }
  const read = async (w: World, [, path, rows]: (typeof PLACES)[number]) => {
    const r = await call(w, BEN, "GET", path);
    assert.equal(r.status, 200, `${path}: ${r.text}`);
    return new Map(rows(r.body).map(([id, p]) => [id, person(p)]));
  };
  it("the host can still take the nameless guest out, or confirm that they came, by the id", async () => {
    const asked: Row[] = [], host = () => { const w = crowd({ rpc: (name, args) => { asked.push({ name, ...args }); return { data: { action: "remove", removed: true, prior_status: "going" }, error: null }; } }); w.tables.event_attendee_states = []; w.block(CAM, ANA); return w; };
    const w = host(), list = (await call(w, ANA, "GET", `/events/${EVENT}/attendees`)).body.attendees as Row[];
    const guest = list.find((p) => (p.userId ?? p.user_id ?? p.id) === CAM)!;
    assert.deepEqual(person(guest.user ?? guest.profile ?? guest), [null, null, null], "the case");
    assert.equal((await call(w, ANA, "POST", `/events/${EVENT}/attendance/${CAM}`, {})).status, 200);
    assert.ok(w.tables.event_attendee_states!.some((s) => s.user_id === CAM && s.confirmed_at));
    assert.equal((await call(host(), ANA, "DELETE", `/events/${EVENT}/attendees/${CAM}`)).status, 200);
    assert.ok(asked.some((a) => a.name === "event_manage_rsvp" && a.p_user_id === CAM && a.p_action === "remove"));
  });
  for (const place of PLACES) it(`${place[0]}: the person is there without a name, the third one as before, and unreadable blocks withhold both`, async () => {
    const before = await read(crowd(), place), named = (id: string) => before.get(id)!;
    for (const id of [CAM, DAN]) assert.ok(named(id)?.some((v) => v !== null), `control: ${JSON.stringify([...before])}`);
    for (const [by, whom] of [[BEN, CAM], [CAM, BEN]] as const) {
      const w = crowd();
      w.block(by, whom);
      const seen = await read(w, place);
      assert.deepEqual([seen.get(CAM), seen.get(DAN)], [[null, null, null], named(DAN)], `${place[0]}, ${by === BEN ? "the reader" : "the other"} blocked`);
    }
    const others = intercept(crowd(), "blocks", "in", (_c, who: string[]) => (who.includes(CAM) || who.includes(DAN) ? FAILED : undefined)); // the block with the host is answered
    const withheld = await read(others, place);
    assert.deepEqual([withheld.get(CAM), withheld.get(DAN)], [[null, null, null], [null, null, null]], "unreadable");
  });
});

describe("an event for a circle or a trip, and the labels the database has", () => {
  const proposal = (name: string) => readFileSync(new URL(`./db/fixtures/${name}.sql`, import.meta.url), "utf8");
  const TODAY = [...vocabulary().values.get("events.visibility")!], WANTED = CreateEventSchema.shape.visibility._def.innerType.options as readonly string[];
  it("the schema has three of the five, the proposal adds the other two, and its way back leaves three", () => {
    assert.deepEqual(TODAY, ["public", "friends_only", "invite_only"], "when this fails, the labels are there: remove the notes about the missing audiences");
    const added = [...proposal("eventAudienceProposal").matchAll(/^ALTER TYPE public\.event_visibility ADD VALUE IF NOT EXISTS '(\w+)';$/gm)].map((m) => m[1]);
    assert.deepEqual([...TODAY, ...added], [...WANTED]);
    assert.deepEqual(UpdateEventSchema.shape.visibility._def.innerType.options, WANTED);
    const back = /CREATE TYPE public\.event_visibility AS ENUM \(([^)]*)\)/.exec(proposal("eventAudienceRollbackProposal"))![1]!;
    assert.deepEqual(back.match(/\w+/g), TODAY);
  });
  const doors = (visibility: string) => [
    ["a new event", "POST", "/events", { title: "Dinner", visibility, circleId: ANA, tripId: TRIP }],
    ["publishing a draft", "POST", `/events/drafts/${uuid(50)}/publish`, {}],
    ["an edit", "PATCH", `/events/${OWN}`, { visibility, circleId: ANA, title: "New" }],
    ["an edit that publishes", "PATCH", `/events/${uuid(51)}`, { visibility, circleId: ANA, state: "open" }],
    ...(visibility === "circle" ? [["linking a circle", "POST", `/events/${OWN}/link-circle`, { circleId: ANA, setCircleVisibility: true }]] : []),
  ] as Array<[string, string, string, Row]>;
  function host(over: Parameters<typeof world>[0] = {}, visibility = "circle") {
    const w = guest(over);
    w.tables.event_drafts = [{ id: uuid(50), host_id: BEN, data: { title: "Dinner", startsAt: at(48), locationName: "Alfama", visibility, circleId: ANA } }];
    w.tables.events!.push(event(uuid(51), { host_id: BEN, state: "draft" }));
    w.tables.trip_members = [{ trip_id: TRIP, user_id: BEN, role: "member", status: "accepted" }]; // an event names only a trip its maker is on
    return w;
  }
  it("today: every way to choose one is refused in plain words, and nothing is stored", async () => {
    for (const visibility of ["circle", "trip"]) for (const [name, method, path, body] of doors(visibility)) {
      const w = host({}, visibility), was = structuredClone(w.tables.events);
      const r = await call(w, BEN, method, path, body);
      assert.deepEqual([r.status, r.body.error], [400, "invalid_payload"], `${name}: ${r.text}`);
      assert.match(r.body.message, new RegExp(`^An event only for a ${visibility} is not possible yet\\. Please choose somebody else who can see the event\\. Nothing was changed\\.$`));
      assert.deepEqual([w.tables.events, w.tables.event_drafts], [was, host({}, visibility).tables.event_drafts], `${name}: the draft keeps its choice, nothing else is chosen`);
      assert.doesNotMatch(r.body.message, /not.?found|no longer|unavailable|does not exist/i, "at these words an installed app sends the event again on the way without a draft");
    }
  });
  it("an edit of something else, as an older app sends it, leaves the audience alone", async () => {
    const w = host({ eventAudiences: "proposed" });
    Object.assign(w.tables.events!.find((e) => e.id === OWN)!, { visibility: "circle", circle_id: ANA });
    assert.equal((await call(w, BEN, "PATCH", `/events/${OWN}`, { title: "New" })).status, 200);
    assert.deepEqual([w.tables.events!.find((e) => e.id === OWN)!.title, w.tables.events!.find((e) => e.id === OWN)!.visibility], ["New", "circle"]);
  });
  it("today: the other choices and a link that leaves the visibility alone work", async () => {
    assert.equal((await call(host(), BEN, "POST", "/events", { title: "Dinner", visibility: "invite_only" })).status, 201);
    const w = host();
    assert.equal((await call(w, BEN, "POST", `/events/${OWN}/link-circle`, { circleId: ANA })).status, 200);
    assert.deepEqual([w.tables.events!.find((e) => e.id === OWN)!.circle_id, w.tables.events!.find((e) => e.id === OWN)!.visibility], [ANA, "public"]);
  });
  it("with the proposal applied the same requests are stored, without a new release", async () => {
    for (const visibility of ["circle", "trip"]) for (const [name, method, path, body] of doors(visibility)) {
      const w = host({ eventAudiences: "proposed" }, visibility);
      const r = await call(w, BEN, method, path, body);
      assert.ok([200, 201].includes(r.status), `${name}: ${r.text}`);
      assert.ok(w.tables.events!.some((e) => e.host_id === BEN && e.visibility === visibility), name);
    }
  });
  it("the labels cannot be asked for: try again, and nothing is stored", async () => {
    const w = host({ eventAudiences: "proposed" });
    const was = structuredClone(w.tables.events);
    intercept(w, "events", "eq", (column) => (column === "visibility" ? FAILED : undefined));
    for (const [name, method, path, body] of doors("circle")) assert.equal((await call(w, BEN, method, path, body)).status, 503, name);
    assert.deepEqual(w.tables.events, was);
  });
});

describe("the events Compass names are judged together", () => {
  const LIMITS = [{}, { visibility: "circle", circle_id: ANA }, { visibility: "invite_only" }, { visibility: "friends_only", age_min: 18 }];
  function saved(n: number, over: Parameters<typeof world>[0] = {}) {
    const w = guest({ eventAudiences: "proposed", ...over });
    w.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    w.tables.events = Array.from({ length: n }, (_, i) => event(uuid(600 + i), { host_id: i % 2 ? CAM : ANA, ...LIMITS[i % 4] }));
    w.tables.event_rsvps = w.tables.events.map((e) => going(e.id));
    return w;
  }
  it("twelve events take as many reads as four, and the answer is the one the event page gives", async () => {
    const reads: number[] = [];
    for (const n of [4, 12]) {
      const w = saved(n);
      w.block(CAM, BEN);
      w.counts.clear();
      const open = await eventsStillOpenTo(w.sc, w.tables.events as any, BEN);
      reads.push([...w.counts.values()].reduce((a, b) => a + b, 0));
      const page: string[] = [];
      for (const e of w.tables.events!) { const r = await call(w, BEN, "GET", `/events/${e.id}`); if (r.status === 200 && !r.body.locked) page.push(e.id); }
      assert.deepEqual(open!.map((e) => e.id), page);
      assert.equal(page.length, n / 2);
    }
    assert.equal(reads[0], reads[1]);
  });
  it("one thing that decides and cannot be read: null, not a shorter list", async () => {
    for (const table of ["blocks", "event_roles", "event_rsvps", "circle_memberships"]) {
      const w = saved(4, { fail: (op) => op.table === table });
      assert.equal(await eventsStillOpenTo(w.sc, w.tables.events as any, BEN), null, table);
    }
  });
});

describe("a stored reminder of a saved event names it only while it is open", () => {
  const LISTS = [["/compass/sense/nudges", "nudges"], ["/me/notifications", "notifications"]] as const;
  const NOTHING = ["Reminder about a saved event", "The details are not available right now.", null];
  function told(over: Parameters<typeof world>[0] = {}, events: Row = { visibility: "circle", circle_id: ANA, host_id: CAM }) {
    const w = guest({ eventAudiences: "proposed", ...over }, events);
    w.tables.feature_flags!.push({ flag: "COMPASS_ENABLED", enabled: true });
    const at = new Date(NOW - HOUR).toISOString(), row = (id: string, title: string, url: string) => ({ id, user_id: BEN, category: "compass", title, body: `${title} starts at 19:00.`, action_url: url, created_at: at });
    w.tables.compass_sense_nudges = [{ ...row("n1", "Rooftop", `/event/${EVENT}`), nudge_type: "saved_event_starting" }, { ...row("n2", "Rain", `/event/${EVENT}`), nudge_type: "weather" }];
    w.tables.notifications = ["sense", "live"].map((from) => ({ ...row(from, "Rooftop", `/event/${EVENT}`), event_type: `compass.${from}.saved_event_starting`, dismissed_at: null, expires_at: null, read_at: null }))
      .concat({ ...row("other", "Ana's news", `/event/${EVENT}`), event_type: "event_updated" } as never);
    return w;
  }
  for (const [path, key] of LISTS) it(`GET ${path}`, async () => {
    const shown = async (w: World) => { const r = await call(w, BEN, "GET", path); assert.equal(r.status, 200, r.text); return (r.body[key] as Row[]).sort((a, b) => Number(a.eventType === "event_updated") - Number(b.eventType === "event_updated")).map((n) => [n.title, n.body, n.actionUrl]); };
    const named = (title: string) => [title, `${title} starts at 19:00.`, `/event/${EVENT}`];
    const reminders = key === "nudges" ? 1 : 2, other = named(key === "nudges" ? "Rain" : "Ana's news");
    const all = (reminder: unknown) => [...Array(reminders).fill(reminder), other];
    assert.deepEqual(await shown(told()), all(named("Rooftop")), "a member (control)");
    for (const [by, whom] of [[ANA, BEN], [BEN, ANA], [CAM, BEN], [BEN, CAM]] as const) { const w = told(); w.block(by, whom); assert.deepEqual(await shown(w), all(NOTHING)); }
    const removed = told();
    removed.tables.circle_memberships = removed.tables.circle_memberships!.filter((r) => r.other_id !== BEN);
    assert.deepEqual(await shown(removed), all(NOTHING), "removed");
    for (const table of ["events", "blocks", "circle_memberships"]) assert.deepEqual(await shown(told({ fail: (op) => op.table === table })), all(NOTHING), `${table} unreadable`);
  });
});

describe("who may still be told about an event", () => {
  const ALL = [ANA, BEN, CAM, DAN];
  const told = async (w: World) => [...await whoMayHearOfEvent(w.sc, EVENT, ALL)].map((id) => "ABCD"["abcd".indexOf(id[0]!)]).join("");
  it("nobody across a block with the host; for a circle or a trip only who is in it", async () => {
    for (const [, by, whom] of BLOCKS) { const w = guest(); w.block(by, whom); assert.equal(await told(w), "ACD"); }
    const circle = guest({ eventAudiences: "proposed" }, { visibility: "circle", circle_id: ANA });
    assert.equal(await told(circle), "ABC");
    circle.tables.circle_memberships = circle.tables.circle_memberships!.filter((m) => m.other_id !== BEN);
    assert.equal(await told(circle), "AC");
    const others = guest({ eventAudiences: "proposed" }, { visibility: "circle", circle_id: DAN });
    assert.equal(await told(others), "AD", "its host and the circle's owner");
    const trip = guest({ eventAudiences: "proposed" }, { visibility: "trip", trip_id: TRIP });
    trip.tables.trip_members = [[BEN, "member", "accepted"], [CAM, "member", "left"], [DAN, "guest", "accepted"]].map(([user_id, role, status]) => ({ trip_id: TRIP, user_id, role, status }));
    assert.equal(await told(trip), "AB");
  });
  it("what cannot be read is thrown, never answered with a shorter or a longer list", async () => {
    for (const table of ["events", "blocks", "circle_memberships"]) await assert.rejects(told(guest({ eventAudiences: "proposed", fail: (op) => op.table === table }, { visibility: "circle", circle_id: ANA })), /unavailable/, table);
    await assert.rejects(told(guest({ eventAudiences: "proposed", fail: (op) => op.table === "trip_members" }, { visibility: "trip", trip_id: TRIP })), /unavailable/);
    const w = guest(); w.tables.events = [];
    await assert.rejects(told(w), /unavailable/, "the event is gone");
  });
  it("a free seat is offered to nobody who left the circle or the trip; while that cannot be read, to nobody", async () => {
    const row = (w: World) => w.tables.events!.find((e) => e.id === EVENT)!;
    const circle = (over: Parameters<typeof world>[0] = {}) => { const w = guest({ eventAudiences: "proposed", ...over }, { visibility: "circle", circle_id: ANA }); w.tables.circle_memberships = w.tables.circle_memberships!.filter((m) => m.other_id !== BEN); return w; };
    const w = circle();
    assert.deepEqual((await eligibleWaitlisted(w.sc, row(w), [BEN, CAM, DAN], 2)).ids, [CAM], "Ben left, Dan never was in it");
    const trip = guest({ eventAudiences: "proposed" }, { visibility: "trip", trip_id: TRIP });
    trip.tables.trip_members = [[BEN, "left"], [CAM, "accepted"]].map(([user_id, status]) => ({ trip_id: TRIP, user_id, role: "member", status }));
    assert.deepEqual((await eligibleWaitlisted(trip.sc, row(trip), [BEN, CAM], 1)).ids, [CAM]);
    const down = circle({ fail: (op) => op.table === "circle_memberships" });
    const r = await eligibleWaitlisted(down.sc, row(down), [CAM], 1);
    assert.deepEqual([r.ids, r.unavailable], [[], true]);
  });
  it("an invitation is announced to nobody who is out of the circle or across a block with the host; the answer to who invites is the same", async () => {
    const sent: string[] = [];
    _setTestFetch((async (_u: unknown, init: any) => { const all = JSON.parse(String(init.body)) as Row[]; sent.push(...all.map((m) => m.to)); return new Response(JSON.stringify({ data: all.map(() => ({ status: "ok" })) }), { status: 200, headers: { "content-type": "application/json" } }); }) as any);
    try {
      const make = (over: Parameters<typeof world>[0] = {}) => {
        const w = guest({ eventAudiences: "proposed", ...over }, { visibility: "circle", circle_id: ANA });
        w.tables.event_roles = [{ event_id: EVENT, user_id: CAM, role: "co_host" }]; w.tables.event_activity_log = []; w.tables.notifications = [];
        w.tables.feature_flags!.push({ flag: "push_notifications_enabled", enabled: true });
        Object.assign(w.tables.profiles!.find((p) => p.id === BEN)!, { expo_push_token: "ExponentPushToken[ben]" });
        return w;
      };
      const invite = async (w: World) => {
        sent.length = 0;
        const r = await call(w, CAM, "POST", `/events/${EVENT}/invite`, { userId: BEN });
        await new Promise((done) => setTimeout(done, 60));
        return [r.status, { ...r.body, inviteId: "x" }, sent.length, w.tables.notifications!.length];
      };
      const answer = [201, { ok: true, eventId: EVENT, userId: BEN, inviteId: "x", status: "pending" }];
      assert.deepEqual(await invite(make()), [...answer, 1, 1], "control: a member");
      for (const [who, by, whom] of BLOCKS) { const w = make(); w.block(by, whom); assert.deepEqual(await invite(w), [...answer, 0, 0], who); }
      const out = make(); out.tables.circle_memberships = out.tables.circle_memberships!.filter((m) => m.other_id !== BEN);
      assert.deepEqual(await invite(out), [...answer, 0, 0], "out of the circle");
      assert.deepEqual(await invite(make({ fail: (op) => op.table === "circle_memberships" })), [...answer, 0, 0], "unreadable");
    } finally { _setTestFetch(null); }
  });
  it("a reminder of a saved event that waited for a retry is asked again: closed ends it, unreadable keeps it", async () => {
    for (const from of ["sense", "live"]) {
      const notice = { user_id: BEN, category: "compass", event_type: `compass.${from}.saved_event_starting`, source_type: `compass_${from}`, source_id: `event_start:${EVENT}` };
      const ask = async (w: World) => { invalidateFlagsCache(); return gateRefusesNow(w.sc, BEN, notice as never, { title: "Dinner", body: "Dinner starts at 19:00.", data: {} }); };
      const make = (over: Parameters<typeof world>[0] = {}) => guest({ eventAudiences: "proposed", ...over }, { visibility: "circle", circle_id: ANA });
      assert.notEqual(await ask(make()), GATE_SENDER_BLOCKED, "control: a member");
      for (const [, by, whom] of BLOCKS) { const w = make(); w.block(by, whom); assert.equal(await ask(w), GATE_SENDER_BLOCKED); }
      const out = make(); out.tables.circle_memberships = [];
      assert.equal(await ask(out), GATE_SENDER_BLOCKED);
      for (const table of ["events", "blocks", "circle_memberships"]) await assert.rejects(ask(make({ fail: (op) => op.table === table })), RetryCheckUnreadable, table);
    }
  });
});

/**
 * "Find your circle": the people of an event or a trip, who is there, and where to meet. Ana is the host. Ben, Cam and Dan
 * are going, and all four have a phone. The row that says so stays when Ana and Ben are across a block.
 */
describe("the circle of an event and of a trip", () => {
  const KINDS = [["event", EVENT], ["trip", TRIP]] as const, ALL = [ANA, BEN, CAM, DAN], phone = (id: string) => `ExponentPushToken[${id[0]}]`;
  const circle = (over: Parameters<typeof world>[0] = {}, events: Row = {}) => {
    const rpc = (name: string, args: Row): Row => { // a notice is stored and given back as the database does it
      if (name !== "notification_insert_unless_duplicate") return { data: null, error: { code: "PGRST202", message: "no function" } };
      const row = { id: `n-${w.tables.notifications!.length}`, created_at: new Date().toISOString(), ...args.p_row };
      w.tables.notifications!.push(row);
      return { data: { outcome: "created", row }, error: null };
    };
    const w: World = guest({ eventAudiences: "proposed", rpc, ...over }, { chat_thread_id: "event-chat", ...events });
    w.tables.feature_flags!.push({ flag: "find_your_circle_enabled", enabled: true }, { flag: "push_notifications_enabled", enabled: true });
    for (const p of w.tables.profiles!) Object.assign(p, { handle: `h-${p.id[0]}`, expo_push_token: phone(p.id) });
    const about = (rows: (type: string, id: string) => Row[]) => KINDS.flatMap(([type, id]) => rows(type, id));
    Object.assign(w.tables, {
      event_rsvps: ALL.map((id) => going(EVENT, id)), event_attendees: ALL.map((user_id) => ({ event_id: EVENT, user_id })),
      trips: [{ id: TRIP, owner_id: ANA, title: "Lisbon", end_date: "2099-01-01" }],
      trip_members: ALL.map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === ANA ? "owner" : "member", status: "accepted" })),
      message_threads: [{ id: "event-chat", thread_type: "event" }, { id: "trip-chat", thread_type: "trip", trip_id: TRIP }], messages: [], notifications: [],
      circle_meeting_points: about((context_type, context_id) => [{ id: `m-${context_type}`, context_type, context_id, is_active: true, venue_label: "The old bridge", approximate_label: "River side", created_at: JOINED }]),
      circle_visibility_settings: ALL.map((user_id) => ({ user_id, global_enabled: true, visibility_mode: "status_only", is_paused: false, consent_version: "v1", consented_at: JOINED })),
      circle_presence: about((context_type, context_id) => ALL.map((user_id) => ({ user_id, context_type, context_id, status: "arrived", last_seen_at: at(0), stale_after_secs: 1800, is_stale: false, expires_at: null }))),
    });
    return w;
  };
  let pushed: string[] = [];
  /** The same, and who was told afterwards: "BCD" for the stored notices, and the phones that got a push. */
  async function told(w: World, who: string, method: string, path: string, body?: Row) {
    pushed = []; _resetRateLimit(); w.tables.notifications = [];
    _setTestFetch((async (_u: unknown, init: any) => { const all = [JSON.parse(String(init.body))].flat() as Row[]; pushed.push(...all.map((m) => m.to)); return new Response(JSON.stringify({ data: all.map(() => ({ status: "ok", id: "x" })) }), { status: 200, headers: { "content-type": "application/json" } }); }) as typeof fetch);
    try {
      const r = await call(w, who, method, path, body);
      await new Promise((done) => setTimeout(done, 120));
      const letters = (ids: string[]) => ids.map((id) => id[0]!.toUpperCase()).sort().join("");
      return { status: r.status, notices: letters(w.tables.notifications!.map((n) => n.user_id)), phones: letters(pushed.map((to) => to.slice("ExponentPushToken[".length))), rows: w.tables.notifications! };
    } finally { _setTestFetch(null); }
  }
  const POINT = { venueLabel: "The new bridge", approximateLabel: "Old town" };
  const CHANGES = [["POST", "meeting-point", POINT, 201], ["PATCH", "meeting-point", POINT, 200], ["DELETE", "meeting-point", undefined, 200]] as const;

  for (const [type, id] of KINDS) {
    const path = (rest: string) => `/circle/contexts/${type}/${id}/${rest}`;
    it(`${type}: control, without a block all three are told of the meeting point and of who checks in, and may read it`, async () => {
      for (const [method, rest, body, status] of CHANGES) { const r = await told(circle(), ANA, method, path(rest), body); assert.deepEqual([r.status, r.notices, r.phones], [status, "BCD", "BCD"], method); }
      const w = circle(), r = await told(w, CAM, "POST", path("check-in"), { checkinType: "arrived" });
      assert.deepEqual([r.status, r.notices, r.phones], [201, "ABD", "ABD"]);
      assert.ok(r.rows.every((n) => n.actor_id === CAM && n.metadata.context_type === type && n.metadata.context_id === id), "each notice names who and where");
      assert.equal((await call(w, BEN, "GET", path("meeting-point"))).body.meetingPoint.venueLabel, "The old bridge");
      assert.deepEqual((await call(w, BEN, "GET", path("members"))).body.members.map((m: Row) => m.userId).sort(), [ANA, CAM, DAN]);
      assert.deepEqual((await call(w, BEN, "GET", path("is-member"))).body, { isMember: true });
    });
    for (const [who, by, whom] of BLOCKS) it(`${type}, ${who}: Ben hears of nothing and reads nothing; Cam and Dan still do`, async () => {
      const make = () => { const w = circle(); w.block(by, whom); return w; };
      for (const [method, rest, body, status] of CHANGES) { const r = await told(make(), ANA, method, path(rest), body); assert.deepEqual([r.status, r.notices, r.phones], [status, "CD", "CD"], method); }
      const cams = await told(make(), CAM, "POST", path("check-in"), { checkinType: "arrived" });
      assert.deepEqual([cams.status, cams.notices, cams.phones], [201, "AD", "AD"]);
      for (const rest of ["meeting-point", "members", "who-can-see-me"]) { const r = await call(make(), BEN, "GET", path(rest)); assert.deepEqual([r.status, /bridge|River|h-/.test(r.text)], [403, false], rest); }
      assert.deepEqual((await call(make(), BEN, "GET", path("is-member"))).body, { isMember: false });
      for (const [rest, body] of [["check-in", { checkinType: "arrived" }], ["presence", { status: "active" }]] as const) { const r = await told(make(), BEN, "POST", path(rest), body); assert.deepEqual([r.status, r.notices, r.phones], [403, "", ""], rest); }
      assert.deepEqual((await call(make(), CAM, "GET", path("members"))).body.members.map((m: Row) => m.userId).sort(), [ANA, DAN], "and Ben is not shown to the others either");
      assert.deepEqual((await call(make(), CAM, "GET", path("who-can-see-me"))).body.members.map((m: Row) => m.userId).sort(), [ANA, DAN]);
      assert.equal((await call(make(), CAM, "GET", path("meeting-point"))).body.meetingPoint.venueLabel, "The old bridge");
    });
    it(`${type}: Ben keeps what is his alone: his own row, switching off, and asking for help`, async () => {
      const w = circle(); w.block(ANA, BEN);
      assert.equal((await call(w, BEN, "GET", path("my-presence"))).status, 200);
      assert.equal((await call(w, BEN, "PATCH", path("settings"), { enabled: false })).status, 200);
      assert.equal(w.tables.circle_context_settings!.find((r) => r.user_id === BEN)?.enabled, false);
      assert.equal((await call(w, BEN, "POST", path("pause"))).status, 200);
      assert.equal((await told(w, BEN, "POST", path("need-help"), {})).status, 200);
      assert.equal(w.tables.circle_presence!.find((r) => r.user_id === BEN && r.context_type === type)?.status, "needs_help");
    });
    it(`${type}: two guests across a block are not told about each other, and both hear of the host`, async () => {
      const w = circle(); w.block(DAN, CAM);
      assert.equal((await told(w, CAM, "POST", path("check-in"), { checkinType: "arrived" })).notices, "AB");
      assert.equal((await told(w, DAN, "POST", path("check-in"), { checkinType: "arrived" })).notices, "AB");
      assert.equal((await told(w, ANA, "POST", path("meeting-point"), POINT)).notices, "BCD");
    });
    it(`${type}: while the blocks cannot be read nobody is told and nothing is answered; the change itself stands`, async () => {
      const down = () => circle({ fail: DOWN });
      for (const [method, rest, body, status] of CHANGES) { const r = await told(down(), ANA, method, path(rest), body); assert.deepEqual([r.status, r.notices, r.phones], [status, "", ""], method); }
      for (const rest of ["meeting-point", "members", "who-can-see-me", "is-member"]) { const r = await call(down(), BEN, "GET", path(rest)); assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], rest); }
      const r = await told(down(), CAM, "POST", path("check-in"), { checkinType: "arrived" });
      assert.deepEqual([r.status, r.notices], [503, ""]);
      assert.equal((await call(circle({ fail: (op) => op.table === (type === "trip" ? "trips" : "events") }), BEN, "GET", path("meeting-point"))).status, 503);
    });
    it(`${type}: "I started sharing" and "I paused" go the same way`, async () => {
      for (const [who, by, whom] of BLOCKS) {
        const quiet = () => { const w = circle(); w.block(by, whom); w.tables.circle_presence = []; w.tables[type === "trip" ? "event_rsvps" : "trip_members"] = []; return w; };
        assert.equal((await told(quiet(), CAM, "POST", path("presence"), { status: "active" })).notices, "AD", who);
        assert.equal((await told(quiet(), CAM, "PATCH", "/circle/settings", { globalEnabled: false })).notices, "", "switching off is not announced");
        const on = quiet(); on.tables.circle_visibility_settings = [];
        assert.equal((await told(on, CAM, "PATCH", "/circle/settings", { globalEnabled: true, consentVersion: "v1" })).notices, "AD", who);
        const active = () => { const w = quiet(); w.tables.circle_presence = [BEN, CAM].map((user_id) => ({ user_id, context_type: type, context_id: id, status: "active" })); return w; };
        for (const route of ["/circle/pause-all", "/circle/pause-on-session-end"]) {
          assert.equal((await told(active(), CAM, "POST", route)).notices, "AD", `${who}, ${route}`);
          const w = active(), r = await told(w, BEN, "POST", route);
          assert.deepEqual([r.status, r.notices], [200, ""], `${who}, ${route}: Ben can always pause, and nobody hears of it`);
        }
      }
    });
    it(`${type}: the card in the chat says what happened and never where`, async () => {
      for (const [method, rest, body] of [["POST", "meeting-point", POINT], ["PATCH", "meeting-point", POINT], ["POST", "check-in", { checkinType: "arrived", ...POINT }]] as const) {
        const w = circle(); await told(w, ANA, method, path(rest), body);
        const cards = w.tables.messages!;
        assert.deepEqual(cards.map((m) => [m.thread_id, m.msg_type, JSON.parse(m.body)]), [[`${type}-chat`, "circle_status_card", { subtype: rest === "check-in" ? "arrived" : "meeting_point", cardSchemaVersion: 1 }]]);
      }
    });
    it(`${type}: the suggestions name nothing that is closed to somebody`, async () => {
      const titles = async (w: World) => { _resetRateLimit(); w.tables[type === "trip" ? "event_rsvps" : "trip_members"] = []; return (await call(w, BEN, "GET", "/circle/compass-suggestions")).body.cards.map((c: Row) => c.contextId); };
      assert.deepEqual(await titles(circle()), [id], "control");
      for (const [who, by, whom] of BLOCKS) { const w = circle(); w.block(by, whom); assert.deepEqual(await titles(w), [], who); }
      assert.deepEqual(await titles(circle({ fail: DOWN })), []);
    });
    it(`${type}: what other places ask for who is there gives the same answer`, async () => {
      const ask = async (w: World) => [
        [...await canViewCirclePresenceBatch(w.sc, BEN, [ANA, CAM], type, id)].filter(([, r]) => r.allowed).length, [...await canViewCirclePresenceBatch(w.sc, CAM, [ANA, BEN, DAN], type, id)].filter(([, r]) => r.allowed).length,
        [...await canBeSeenByViewersBatch(w.sc, CAM, [ANA, BEN, DAN], type, id)].filter(([, r]) => r.allowed).length, [...await canBeSeenByViewersBatch(w.sc, BEN, [CAM, DAN], type, id)].filter(([, r]) => r.allowed).length,
        (await canViewCirclePresence(w.sc, BEN, CAM, type, id)).allowed, (await canViewCirclePresence(w.sc, CAM, BEN, type, id)).allowed, (await canViewCirclePresence(w.sc, CAM, DAN, type, id)).allowed];
      assert.deepEqual(await ask(circle()), [2, 3, 3, 2, true, true, true]);
      for (const [who, by, whom] of BLOCKS) { const w = circle(); w.block(by, whom); assert.deepEqual(await ask(w), [0, 2, 2, 0, false, false, true], who); }
      const down = circle({ fail: DOWN });
      assert.deepEqual(await ask(down), [0, 0, 0, 0, false, false, false]);
      assert.equal((await canViewCirclePresence(down.sc, BEN, CAM, type, id)).reason, "unavailable", "not \"you are not in it\"");
    });
    it(`${type}: a notice that waited for a retry is asked again`, async () => {
      const notice = { user_id: BEN, actor_id: CAM, category: "trips", event_type: "circle.checkin", metadata: { context_type: type, context_id: id } };
      const ask = (w: World, over: Row = {}) => { invalidateFlagsCache(); return gateRefusesNow(w.sc, BEN, { ...notice, ...over } as never, { title: "Cam checked in", body: "arrived", data: {} }); };
      assert.notEqual(await ask(circle()), GATE_SENDER_BLOCKED, "control");
      for (const [who, by, whom] of BLOCKS) { const w = circle(); w.block(by, whom); assert.equal(await ask(w), GATE_SENDER_BLOCKED, who); }
      await assert.rejects(ask(circle({ fail: DOWN })), RetryCheckUnreadable);
      const w = circle(); w.block(BEN, ANA);
      assert.notEqual(await ask(w, { event_type: "circle.need_help_host_alert", metadata: {} }), GATE_SENDER_BLOCKED, "a call for help is not asked");
    });
  }
  it("an event of a trusted circle: who left the circle is out of it as well, and a co-host outside is in", async () => {
    const make = (over: Parameters<typeof world>[0] = {}) => { const w = circle(over, { visibility: "circle", circle_id: ANA }); w.tables.circle_memberships = [BEN, CAM].map((other_id) => ({ user_id: ANA, other_id })); return w; };
    const point = `/circle/contexts/event/${EVENT}/meeting-point`;
    assert.equal((await told(make(), ANA, "POST", point, POINT)).notices, "BC", "Dan was never in it");
    assert.equal((await call(make(), DAN, "GET", point)).status, 403);
    for (const role of ["co_host", "moderator", "banned"]) {
      const w = make(); w.tables.event_roles = [{ event_id: EVENT, user_id: DAN, role }];
      const inside = role !== "banned";
      assert.equal((await told(w, ANA, "POST", point, POINT)).notices, inside ? "BCD" : "BC", role);
      assert.equal((await call(w, DAN, "GET", point)).status, inside ? 200 : 403, role);
      w.block(DAN, ANA);
      assert.equal((await told(w, ANA, "POST", point, { venueLabel: "The next bridge" })).notices, "BC", `${role} across a block with the host`); // another point: the same one again tells nobody
    }
    assert.equal((await told(make({ fail: (op) => op.table === "event_roles" }), ANA, "POST", point, POINT)).notices, "", "who manages the event cannot be read");
  });
  it("the switch of an administrator still reaches everybody, also across a block", async () => {
    const w = circle(); w.block(ANA, BEN); w.tables.profiles!.find((p) => p.id === CAM)!.role = "admin";
    const r = await call(w, CAM, "POST", "/admin/circle/disable-context", { contextType: "event", contextId: EVENT });
    assert.deepEqual([r.status, r.body.affectedUsers], [200, 4]);
  });
});

describe("an event that was called off, for the people who are going or answered maybe", () => {
  const OFF = ["draft", "cancelled"], off = (state: string, over: Parameters<typeof world>[0] = {}, more: Row = {}) => {
    const w = guest({ eventAudiences: "proposed", ...over });
    Object.assign(w.tables.events!.find((e) => e.id === EVENT)!, { state, chat_enabled: true, chat_thread_id: "chat" }, more);
    return w;
  };
  const PAGES = [["GET", ""], ["GET", "/posts"], ["GET", "/comments"], ["GET", "/media"], ["POST", "/comments", { body: "Which day?" }], ["POST", "/chat/join", {}]] as Array<[string, string, Row?]>;
  const ask = async (w: World, [method, what, body]: (typeof PAGES)[number], who = BEN) => { const r = await call(w, who, method, `/events/${EVENT}${what}`, body); return r.body?.locked ? "locked" : r.status; };
  it("what the message about it leads to opens, for a public event and for one of a circle", async () => {
    for (const answer of ["going", "maybe"]) for (const state of OFF) for (const more of [{}, { visibility: "circle", circle_id: ANA }, { visibility: "invite_only" }]) for (const door of PAGES) {
      const answers = (now: string) => { const w = off(now, {}, more); w.tables.event_rsvps = [going(EVENT, BEN, answer)]; return ask(w, door); }, got = await answers(state), says = `${answer}, ${state}, ${JSON.stringify(more)}, ${door[0]} ${door[1]}: ${got}`;
      assert.equal(got, await answers("open"), `${says}, not what it was while it was on`);
      if (answer === "going" || door[0] === "GET") assert.ok(typeof got === "number" && got < 300, says);
    }
    const page = await call(off("draft"), BEN, "GET", `/events/${EVENT}`);
    assert.deepEqual([page.body.title, page.body.state], ["Dinner 00000001", "draft"], "it says that it is not on");
  });
  it("it stays closed to everybody else, across a block, out of the circle, and once it is archived", async () => {
    for (const door of PAGES) {
      const closed: Array<[string, World, string?]> = OFF.flatMap((state) => [
        ...BLOCKS.map(([who, by, whom]) => { const w = off(state); w.block(by, whom); return [`${state}, ${who}`, w] as [string, World]; }),
        [`${state}, somebody who is not going`, off(state), DAN] as [string, World, string],
        ...["interested", "cant_go"].map((status) => { const w = off(state); w.tables.event_rsvps = [going(EVENT, BEN, status)]; return [`${state}, ${status}`, w] as [string, World]; }),
        (() => { const w = off(state, {}, { visibility: "circle", circle_id: ANA }); w.tables.circle_memberships = []; return [`${state}, out of the circle`, w] as [string, World]; })(),
      ]);
      closed.push(["archived", off("archived")]);
      for (const [name, w, who] of closed) assert.ok([403, 404, "locked"].includes(await ask(w, door, who)), `${name}: ${door[0]} ${door[1]}`);
    }
  });
  it("whoever is told of it can open it, and nobody else: for each answer", async () => {
    const pushed: string[] = [];
    _setTestFetch((async (_u: unknown, init: any) => { const all = [JSON.parse(String(init.body))].flat() as Row[]; pushed.push(...all.map((m) => m.to)); return new Response(JSON.stringify({ data: all.map(() => ({ status: "ok" })) }), { status: 200, headers: { "content-type": "application/json" } }); }) as any);
    try {
      for (const [door, body] of [["postpone", {}], ["cancel", {}], ["updates", { body: "The gate moved", pinned: true }]] as Array<[string, Row]>) {
        for (const [answer, state] of ["going", "maybe", "interested", "cant_go"].flatMap((a) => door === "updates" ? [[a, "draft"], [a, "cancelled"]] : [[a, "open"]])) {
          const w = guest({}, { state }); pushed.length = 0;
          w.tables.event_rsvps = [going(EVENT, BEN, answer)]; w.tables.feature_flags!.push({ flag: "push_notifications_enabled", enabled: true });
          Object.assign(w.tables.profiles!.find((p) => p.id === BEN)!, { expo_push_token: "ExponentPushToken[ben]" });
          const did = await call(w, ANA, "POST", `/events/${EVENT}/${door}`, body);
          assert.ok(did.status < 300, `${door}: ${did.text}`);
          await new Promise((done) => setTimeout(done, 40));
          const told = pushed.length > 0, opens = (await call(w, BEN, "GET", `/events/${EVENT}`)).status, posts = (await call(w, BEN, "GET", `/events/${EVENT}/posts`)).status, expected = ["going", "maybe"].includes(answer!);
          assert.deepEqual([told, opens, posts], expected ? [true, 200, 200] : [false, 404, 404], `${door}, ${state}: ${answer}`);
        }
      }
    } finally { _setTestFetch(null); }
  });
  it("when the answer cannot be read it is a 503", async () => {
    for (const door of PAGES) assert.equal(await ask(off("draft", { fail: (op) => op.table === "event_rsvps" && op.kind === "select" }), door), 503, door.join(" "));
  });
  it("the lists of the person leave it out as before", async () => {
    for (const state of OFF) for (const path of ["/events/me?past=false", "/events/invites"]) assert.doesNotMatch((await call(off(state), BEN, "GET", path)).text, state === "cancelled" ? /Dinner 00000001/ : /^$/, path);
    const open = await eventsStillOpenTo(off("cancelled").sc, [event(EVENT, { state: "cancelled" })] as any, BEN);
    assert.deepEqual(open, [], "Compass does not name it");
  });
  it("without an end it is in Who can see me until half a day after its start, and not for good", async () => {
    const rows = async (state: string, starts_at: string | null) => { const w = off(state, {}, { starts_at, ends_at: null }); w.tables.event_attendees = [{ event_id: EVENT, user_id: BEN }]; return (await call(w, BEN, "GET", "/events/joined")).body.events.length; };
    assert.deepEqual([await rows("cancelled", at(5)), await rows("cancelled", at(-11)), await rows("cancelled", at(-13)), await rows("cancelled", null)], [1, 1, 0, 0]);
    assert.deepEqual([await rows("draft", at(-13)), await rows("draft", null)], [1, 1], "a postponed one stays, whatever its old date");
    const blocked = off("open", {}, { starts_at: at(-13), ends_at: null }); blocked.block(ANA, BEN); blocked.tables.event_attendees = [{ event_id: EVENT, user_id: BEN }];
    assert.equal((await call(blocked, BEN, "GET", "/events/joined")).body.events.length, 1, "one that is on goes on until somebody ends it");
  });
});

describe("a review, a reminder and an approval, across a block with the host", () => {
  const DONE = { state: "completed" }, SOON = { remindAt: at(48) };
  const DOORS = [["reviews", DONE, { rating: 5 }, "event_reviews"], ["reminders", {}, SOON, "event_reminders"]] as const;
  const make = (change: Row, over: Parameters<typeof world>[0] = {}) => {
    const w = guest(over);
    Object.assign(w.tables.events!.find((e) => e.id === EVENT)!, change);
    Object.assign(w.tables, { event_attendee_states: [{ event_id: EVENT, user_id: BEN, confirmed_at: JOINED }], event_reviews: [], event_reminders: [] });
    return w;
  };
  it("a review and a reminder: as for no event, in both directions, and nothing is written", async () => {
    for (const [what, change, body, table] of DOORS) {
      const open = make(change), done = await call(open, BEN, "POST", `/events/${EVENT}/${what}`, body);
      assert.deepEqual([done.status < 300, open.tables[table]!.length], [true, 1], `control, ${what}: ${done.text}`);
      const none = await call(make(change), BEN, "POST", `/events/${uuid(999)}/${what}`, body);
      for (const [who, by, whom] of BLOCKS) {
        const w = make(change); w.block(by, whom);
        const r = await call(w, BEN, "POST", `/events/${EVENT}/${what}`, body);
        assert.deepEqual([r.status, r.body, w.tables[table]], [404, none.body, []], `${who}: ${what}`);
      }
      const down = make(change, { fail: DOWN });
      assert.deepEqual([(await call(down, BEN, "POST", `/events/${EVENT}/${what}`, body)).status, down.tables[table]], [503, []], what);
    }
    const drafted = make({ state: "draft" });
    assert.equal((await call(drafted, DAN, "POST", `/events/${EVENT}/reminders`, SOON)).status, 404, "nobody sets a reminder for an event they cannot open");
  });
  it("both ways to approve say the same for a block, a ban and an age limit, and never what it is", async () => {
    const SAID = "This request cannot be approved, because this person cannot join the event.";
    const WAYS = [["PATCH", `requests/${BEN}`, { action: "approve" }], ["POST", `join-requests/${INVITED}/approve`, {}]] as const;
    const WHY: Array<[string, (w: World) => void]> = [...BLOCKS.map(([who, by, whom]) => [who, (w: World) => w.block(by, whom)] as [string, (w: World) => void]),
      ["banned", (w) => { w.tables.event_roles = [{ event_id: ASKED, user_id: BEN, role: "banned" }]; }], ["not verified", (w) => { w.tables.events!.find((e) => e.id === ASKED)!.verified_only = true; w.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true }); }]];
    for (const [method, path, body] of WAYS) {
      const asked = (over: Parameters<typeof world>[0] = {}) => { const w = guest(over); w.tables.event_join_requests = [{ id: INVITED, event_id: ASKED, user_id: BEN, status: "pending", created_at: JOINED }]; return w; };
      for (const [why, change] of WHY) {
        const w = asked(); change(w);
        const r = await call(w, ANA, method, `/events/${ASKED}/${path}`, body);
        assert.deepEqual([r.status, r.body.message, w.tables.event_join_requests![0]!.status], [403, SAID, "pending"], `${why}: ${path}`);
      }
      const r = await call(asked({ fail: (op) => op.table === "blocks" && op.kind === "select" }), ANA, method, `/events/${ASKED}/${path}`, body);
      assert.deepEqual([r.status, r.body.message], [503, "We could not check whether this person can join. Please try again."], path);
    }
  });
});

describe("the events on somebody's profile", () => {
  const LATEST = "2026-11-02T00:00:00.000Z";
  const PATH = "/users/cam/events";
  /** Cam said yes to EVENT of Ana and to one of Dan, and has two of their own. */
  function profile(over: Parameters<typeof world>[0] = {}, change: Row = {}) {
    const w = guest(over);
    w.tables.profiles!.forEach((p, i) => Object.assign(p, { handle: ["ana", "ben", "cam", "dan"][i], is_private: false, passport_visibility: "public" }));
    w.tables.events = [event(EVENT, { starts_at: at(4), ...change }), event(uuid(60), { host_id: DAN, starts_at: at(3) }), event(uuid(61), { host_id: CAM, starts_at: at(2) }), event(uuid(62), { host_id: CAM, starts_at: at(1) })];
    const joined = (e: Row, more: Row) => ({ event_id: e.id, user_id: CAM, event: e, "event.visibility": e.visibility, ...more });
    w.tables.event_rsvps = [joined(w.tables.events[0]!, { status: "going", created_at: JOINED })];
    w.tables.event_attendees = [joined(w.tables.events[0]!, { added_at: JOINED }), joined(w.tables.events[1]!, { added_at: JOINED })];
    return w;
  }
  const ids = async (w: World, who = BEN, more = "") => { const r = await call(w, who, "GET", PATH + more); assert.equal(r.status, 200, r.text); return { ids: r.body.items.map((e: Row) => e.eventId), next: r.body.nextCursor, text: r.text }; };
  const REST = [uuid(60), uuid(61), uuid(62)], ALL = [EVENT, ...REST];
  it("leaves out an event of a host across a block with the reader, in both directions, and keeps the others", async () => {
    assert.deepEqual((await ids(profile())).ids, ALL, "control");
    for (const [who, by, whom] of BLOCKS) { const w = profile(); w.block(by, whom); const r = await ids(w); assert.deepEqual(r.ids, REST, who); assert.doesNotMatch(r.text, /Dinner 00000001/); }
    const other = profile(); other.block(ANA, DAN);
    assert.deepEqual((await ids(other)).ids, ALL, "somebody else's block changes nothing");
  });
  it("leaves out what was called off and what the reader does not meet the limits of", async () => {
    for (const state of ["draft", "cancelled", "archived"]) assert.deepEqual((await ids(profile({}, { state }))).ids, REST, state);
    const limited = profile({}, { verified_only: true }); limited.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true });
    assert.deepEqual((await ids(limited)).ids, REST);
  });
  it("a page is filled past the host's own events that are closed, and its cursor names none of them", async () => {
    const w = profile(), closed = Array.from({ length: 5 }, (_, i) => event(uuid(70 + i), { host_id: CAM, state: "cancelled", starts_at: at(20 + i) }));
    w.tables.event_rsvps = []; w.tables.event_attendees = []; w.tables.events!.push(...closed);
    const first = await ids(w, BEN, "?limit=1");
    assert.deepEqual([first.ids, first.next], [[uuid(61)], `${at(2)}|${uuid(61)}`]);
    const second = await ids(w, BEN, `?limit=1&cursor=${encodeURIComponent(first.next)}`);
    assert.deepEqual([second.ids, second.next], [[uuid(62)], null]);
    assert.deepEqual((await ids(w, CAM, "?limit=9")).ids, [...closed.map((e) => e.id).reverse(), uuid(61), uuid(62)], "the host sees their own");
  });
  /** Only events that Cam hosts, on top of the two of the profile. */
  const hosting = (rows: Row[]) => { const w = profile(); w.tables.feature_flags!.push({ flag: "events_trust_gates_enabled", enabled: true }); w.tables.event_rsvps = []; w.tables.event_attendees = []; w.tables.events!.push(...rows.map((r, i) => event(uuid(100 + i), { host_id: CAM, ...r }))); return w; };
  const LIMITED = { age_min: 21 }, times = (n: number, row: Row) => Array.from({ length: n }, () => row);
  it("many that are closed do not make many reads: neither those that are off nor those with a limit", async () => {
    const reads = async (rows: Row[], limit: number) => { const w = hosting(rows), r = await ids(w, BEN, `?limit=${limit}`); assert.deepEqual(r.ids, REST.slice(1, 1 + limit), JSON.stringify(rows[0])); return w.counts.get("events:select")!; };
    for (const limit of [1, 9]) {
      for (const state of ["draft", "cancelled", "archived"]) assert.equal(await reads(times(300, { state, starts_at: at(30) }), limit), 1, state);
      assert.equal(await reads(times(300, { ...LIMITED, starts_at: at(30) }), limit), 7, "50 at a time");
    }
  });
  it("an open one with the same start as a closed one is not skipped, nor one without a date", async () => {
    const w = hosting([...times(50, { ...LIMITED, starts_at: at(30) }), { starts_at: at(30) }, ...times(50, { ...LIMITED, starts_at: null }), { starts_at: null }]);
    assert.deepEqual((await ids(w, BEN, "?limit=9")).ids, [uuid(150), uuid(61), uuid(62), uuid(201)]);
  });
  it("drafts without a date do not hide the others, and the host sees them last", async () => {
    const w = hosting(times(60, { state: "draft", starts_at: null }));
    assert.deepEqual((await ids(w, BEN, "?limit=20")).ids, [uuid(61), uuid(62)]);
    assert.deepEqual((await ids(w, CAM, "?limit=3")).ids, [uuid(61), uuid(62), uuid(100)]);
  });
  it("when the blocks cannot be read it is a 503, not a shorter list", async () => {
    for (const n of [2, 3, 4, 5]) { // the first is the profile's own; then two for the events of the host, one for each direction, and two for those they go to
      const r = await call(profile({ fail: (op) => op.table === "blocks" && op.n === n }), BEN, "GET", PATH);
      assert.deepEqual([r.status, r.body.error, r.body.message], [503, "degraded_unavailable", "We could not check which events you can see. Please try again."], String(n));
    }
  });
  /** Every page up to the last one. */
  async function pages(w: World, list: string, limit: number, key: string, who = BEN) {
    const all: string[][] = [], cursors: string[] = [];
    for (let cursor = ""; all.length < 40;) {
      const r = await call(w, who, "GET", `/users/cam/${list}?limit=${limit}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      assert.equal(r.status, 200, r.text);
      all.push(r.body.items.map((e: Row) => e[key]));
      if (!r.body.nextCursor) return { all, cursors };
      cursors.push(cursor = r.body.nextCursor);
    }
    throw new Error("it does not end");
  }
  it("events with the same start, and those without a date, are each on one page, the own and the others", async () => {
    const w = hosting([{ starts_at: at(30) }, { starts_at: null }, { starts_at: at(30) }, { starts_at: null }, { starts_at: at(30) }]);
    const others = [event(uuid(99), { starts_at: at(30) }), event(uuid(103), { starts_at: at(30), id: uuid(110) }), event(uuid(111), { starts_at: null })];
    w.tables.event_rsvps = others.map((e) => ({ event_id: e.id, user_id: CAM, event: e, "event.visibility": "public", status: "going", created_at: JOINED }));
    const order = [99, 100, 102, 104, 110, 61, 62, 101, 103, 111].map(uuid);
    for (const limit of [1, 2, 3, 9]) for (const who of [BEN, CAM]) assert.deepEqual((await pages(w, "events", limit, "eventId", who)).all.flat(), order, `${limit} ${who}`);
  });
  it("fifty that were read and fill the page exactly do not end the list, neither the own events nor the others", async () => {
    const some = [...times(48, { ...LIMITED, starts_at: at(30) }), { starts_at: at(30) }, { starts_at: at(30) }], shown = [[uuid(148), uuid(149)], [uuid(61), uuid(62)]];
    assert.deepEqual((await pages(hosting(some), "events", 2, "eventId")).all, shown);
    const w = hosting([]), others = some.map((r, i) => event(uuid(100 + i), r));
    w.tables.event_rsvps = others.map((e) => ({ event_id: e.id, user_id: CAM, event: e, "event.visibility": "public", status: "going", created_at: JOINED }));
    assert.deepEqual((await pages(w, "events", 2, "eventId")).all, shown);
  });
  it("the cursor of an older server, only a time, goes on after it, with the own events and the others", async () => {
    for (const [time, left] of [[at(4), REST], [at(3), REST.slice(1)], [at(2), REST.slice(2)]] as const) assert.deepEqual((await ids(profile(), BEN, `?cursor=${encodeURIComponent(time)}`)).ids, left);
  });
  it("somebody who goes to many events, most of them called off: none that is on is left out, whenever they said yes", async () => {
    const w = hosting([]), many = Array.from({ length: 130 }, (_, i) => event(uuid(500 + i), { starts_at: at(200 - i), state: i % 4 ? "cancelled" : "open" }));
    w.tables.event_rsvps = many.map((e, i) => ({ event_id: e.id, user_id: CAM, event: e, "event.visibility": "public", status: "going", created_at: at(-1000 + i) }));
    assert.deepEqual((await pages(w, "events", 20, "eventId")).all.flat(), [...many.filter((e) => e.state === "open").map((e) => e.id), uuid(61), uuid(62)]);
  });
  it("posts, stamps and trips with the same time or day are each on one page", async () => {
    const w = profile(), DAY = "2026-10-01", stamp = (awarded_at: string) => ({ user_id: CAM, stamp_type: "city", country: "PT", city: "Lisbon", visibility: "public", awarded_at });
    w.tables.passport_stamps = [JOINED, JOINED, LATEST, JOINED].map((when, i) => ({ id: uuid(10 + i), ...stamp(when) }));
    w.tables.posts = [JOINED, JOINED, LATEST, JOINED].map((created_at, i) => ({ id: uuid(20 + i), author_id: CAM, content: "x", post_status: "published", status: "active", visibility: "public", deleted_at: null, created_at }));
    w.tables.trips = [DAY, null, DAY, null, DAY].map((start_date, i) => ({ id: uuid(30 + i), owner_id: CAM, title: "T", visibility: "public", show_on_profile: true, start_date, end_date: DAY, created_at: i === 2 ? LATEST : JOINED }));
    for (const limit of [1, 2, 3]) {
      assert.deepEqual((await pages(w, "stamps", limit, "id")).all.flat(), [12, 10, 11, 13].map(uuid), `stamps ${limit}`);
      assert.deepEqual((await pages(w, "posts", limit, "id")).all.flat(), [22, 20, 21, 23].map(uuid), `posts ${limit}`);
      assert.deepEqual((await pages(w, "trips", limit, "id")).all.flat(), [32, 30, 31, 33, 34].map(uuid), `trips ${limit}`);
      assert.deepEqual((await pages(w, "trips", limit, "id", CAM)).all.flat(), [31, 33, 30, 32, 34].map(uuid), `their own trips, by the day they begin ${limit}`);
    }
    const old = await call(w, BEN, "GET", `/users/cam/stamps?cursor=${encodeURIComponent(LATEST)}`);
    assert.deepEqual(old.body.items.map((e: Row) => e.id), [10, 11, 13].map(uuid), "the cursor of an older server goes on as before");
  });
  it("circles that somebody joined at the same time are each on one page, and the cursor does not name one that is hidden", async () => {
    const w = profile(), [HIDDEN, EVE] = [uuid(800), uuid(801)];
    w.tables.profiles!.push(...[HIDDEN, EVE].map((id) => ({ id, name: "N", handle: id, account_status: "active" })));
    w.tables.circle_memberships = [DAN, HIDDEN, ANA, EVE].map((user_id) => ({ user_id, other_id: CAM, created_at: JOINED }));
    w.block(HIDDEN, BEN);
    const { all, cursors } = await pages(w, "circles", 1, "circleOwnerId");
    assert.deepEqual(all, [[], [EVE], [ANA], [DAN]]);
    for (const cursor of cursors) assert.doesNotMatch(`${cursor} ${Buffer.from(cursor, "base64url").toString("latin1")}`, /-2222-4222-|-1111-4111-|2026-/);
  });
  it("somebody who is not signed in sees what is on and has no limit", async () => {
    for (const [change, seen] of [[{}, ALL], [{ state: "cancelled" }, REST], [{ age_min: 21 }, REST], [{ verified_only: true }, REST]] as Array<[Row, string[]]>) {
      const w = profile({}, change); _setTestClient(w.sc, true); _setTestServiceClient(w.sc);
      const r = await fetch(base + PATH), body = await r.json() as any;
      assert.deepEqual([r.status, body.items.map((e: Row) => e.eventId)], [200, seen], JSON.stringify(change));
    }
  });
});

describe("how many people are there: the live feed and the suggestions count as the circle's own list does", () => {
  /** Ana's trip with Ben, Cam and Dan. All four share and were seen just now. */
  function trip(over: Parameters<typeof world>[0] = {}) {
    const w = guest({ eventAudiences: "proposed", ...over }), ALL = [ANA, BEN, CAM, DAN];
    w.tables.feature_flags!.push({ flag: "find_your_circle_enabled", enabled: true });
    Object.assign(w.tables, {
      event_rsvps: [], event_attendees: [], circle_meeting_points: [],
      trips: [{ id: TRIP, owner_id: ANA, title: "Lisbon", status: "active", start_date: at(-48).slice(0, 10), end_date: "2099-01-01", timezone: "UTC", destination_city: "Lisbon" }],
      trip_members: ALL.map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === ANA ? "owner" : "member", status: "accepted" })),
      circle_visibility_settings: ALL.map((user_id) => ({ user_id, global_enabled: true, visibility_mode: "status_only", is_paused: false, consent_version: "v1", consented_at: JOINED })),
      circle_presence: ALL.map((user_id) => ({ user_id, context_type: "trip", context_id: TRIP, status: "active", last_seen_at: at(0), updated_at: at(0), stale_after_secs: 1800, is_stale: false, expires_at: null })),
    });
    return w;
  }
  const row = (w: World, id: string) => w.tables.circle_presence!.find((p) => p.user_id === id)!;
  const setting = (w: World, id: string) => w.tables.circle_visibility_settings!.find((p) => p.user_id === id)!;
  /** What Ben is told: in the feed, null without a card; in the suggestions; and how many the list itself has. */
  async function counted(w: World) {
    _resetRateLimit();
    const feed = await call(w, BEN, "GET", "/pulse/live"), cards = await call(w, BEN, "GET", "/circle/compass-suggestions"), list = await call(w, BEN, "GET", `/circle/contexts/trip/${TRIP}/members`);
    assert.deepEqual([feed.status, cards.status], [200, 200], feed.text + cards.text);
    const item = feed.body.items.find((i: Row) => i.item_type === "circle"), card = cards.body.cards.find((c: Row) => c.cardType === "circle_active");
    if (item) assert.deepEqual(item.reason_labels, [`${item.people_count} member${item.people_count === 1 ? "" : "s"} present`]);
    return [item?.people_count ?? null, card?.metadata.activeCount ?? null, list.status === 200 ? list.body.members.length : list.status];
  }
  it("control: three people are there", async () => { assert.deepEqual(await counted(trip()), [3, 3, 3]); });
  it("whoever paused is not there, in each way to pause; when all did, there is no card", async () => {
    const WAYS: Array<[string, (w: World, id: string) => void]> = [
      ["their row", (w, id) => { row(w, id).status = "paused"; }], ["everything", (w, id) => { setting(w, id).is_paused = true; }],
      ["this trip", (w, id) => { (w.tables.circle_context_settings ??= []).push({ user_id: id, context_type: "trip", context_id: TRIP, enabled: true, paused: true, paused_until: null }); }],
      ["the switch is off", (w, id) => { setting(w, id).global_enabled = false; }],
    ];
    for (const [how, pause] of WAYS) {
      const one = trip(); pause(one, CAM);
      assert.deepEqual((await counted(one)).slice(0, 2), [2, 2], how);
      const all = trip(); for (const id of [ANA, CAM, DAN]) pause(all, id);
      assert.deepEqual((await counted(all)).slice(0, 2), [null, null], how);
    }
  });
  it("nor is whoever has been silent for too long, whatever renewed the row", async () => {
    for (const quiet of [{ last_seen_at: at(-1) }, { is_stale: true }, { expires_at: at(-1) }]) { const w = trip(); Object.assign(row(w, CAM), quiet); assert.deepEqual((await counted(w)).slice(0, 2), [2, 2], JSON.stringify(quiet)); }
  });
  it("across a block with the reader or with the owner of the trip nobody is counted, in both directions", async () => {
    for (const [a, b] of [[BEN, CAM], [CAM, BEN], [ANA, CAM], [CAM, ANA]] as const) { const w = trip(); w.block(a, b); assert.deepEqual(await counted(w), [2, 2, 2], `${a[0]} blocked ${b[0]}`); }
    for (const [a, b] of [[ANA, BEN], [BEN, ANA]] as const) { const w = trip(); w.block(a, b); assert.deepEqual((await counted(w)).slice(0, 2), [null, null], "the circle is closed to Ben"); }
  });
  it("somebody who switched this trip off, or is banned, is not there; when that cannot be read, nobody is", async () => {
    const HIDDEN: Array<[string, (w: World) => void]> = [
      ["circle_context_settings", (w) => { w.tables.circle_context_settings = [{ user_id: CAM, context_type: "trip", context_id: TRIP, enabled: false, paused: false, paused_until: null }]; }],
      ["user_account_states", (w) => { w.tables.user_account_states = [{ user_id: CAM, state: "banned", expires_at: null }]; }],
      ["circle_visibility_settings", (w) => { setting(w, CAM).global_enabled = false; }], ["circle_presence", (w) => { row(w, CAM).expires_at = at(-1); }],
    ];
    const seen = async (w: World) => { _resetRateLimit(); const r = await call(w, BEN, "GET", `/circle/contexts/trip/${TRIP}/members`); assert.equal(r.status, 200, r.text); return r; };
    for (const [table, hide] of HIDDEN) {
      const make = (over: Parameters<typeof world>[0] = {}) => { const w = trip(over); hide(w); Object.assign(row(w, CAM), { status: "arrived", venue_label: "Hotel Lisboa" }); return w; };
      assert.deepEqual((await counted(make())).slice(0, 2), [2, 2], `control, ${table}`);
      const broken = make(), from = broken.sc.from; // the read for several people at once is the one that decides here
      broken.sc.from = (name: string) => { const q = from(name); if (name !== table) return q; const several = q.in; return new Proxy(q, { get: (t, k) => k === "in" ? () => { several.call(t, "user_id", []); return new Proxy({}, { get: (_t, m) => m === "then" ? (done: any) => Promise.resolve(FAILED).then(done) : () => broken.sc.from(name).in() }); } : (...a: unknown[]) => { const r = t[k](...a); return r === q ? broken.sc.from(name) : r; } }); };
      const list = await seen(broken);
      assert.deepEqual([list.body.members, /Hotel Lisboa/.test(list.text)], [[], false], table);
      assert.deepEqual([...await canViewCirclePresenceBatch(broken.sc, BEN, [ANA, CAM], "trip", TRIP)].map(([, r]) => [r.allowed, r.reason]), [[false, "unavailable"], [false, "unavailable"]], table);
      assert.deepEqual((await counted(broken)).slice(0, 2), [null, null], table);
    }
  });
  it("what cannot be read is no card, never a number", async () => {
    for (const table of ["circle_visibility_settings", "trip_members"]) {
      const w = trip({ fail: (op) => op.table === table && op.kind === "select" && op.n > (table === "trip_members" ? 1 : 0) });
      assert.equal((await counted(w))[0], null, table);
    }
  });
  it("a call for help that did not reach the host never says that the circle sees it, in the circle or across a block with the host", async () => {
    const help = async (act: (w: World) => void, over: Parameters<typeof world>[0] = {}) => { const w = trip({ rpc: () => ({ data: null, error: { code: "57P01", message: "no answer" } }), ...over }); act(w); _resetRateLimit(); return (await call(w, BEN, "POST", `/circle/contexts/trip/${TRIP}/need-help`, {})).body as Row; };
    const inIt = await help(() => {});
    assert.match(inIt.message, /^Your request for help is saved, but /);
    for (const [who, by, whom] of BLOCKS) {
      const out = await help((w) => w.block(by, whom));
      assert.deepEqual([out.hostAlerted, out.reason, out.message], [inIt.hostAlerted, inIt.reason, inIt.message], who);
    }
    assert.equal((await help(() => {}, { fail: DOWN })).message, inIt.message, "nor when the blocks cannot be read");
  });
});

describe("events near somebody and in a city begin with what is not over", () => {
  const near = { city: "Lisbon", location_lat: 38.71, location_lng: -9.14 };
  const PATHS = ["/events/nearby?lat=38.71&lng=-9.14&", "/events/city/Lisbon?"];
  const over = Array.from({ length: 330 }, (_, i) => event(uuid(1000 + i), { ...near, starts_at: at(-2000 - i), ends_at: at(-1998 - i) }));
  const NIGHT = uuid(901), RUNNING = uuid(902), OPEN_END = uuid(903), LONG_AGO = uuid(904);
  const lisbon = (events: Row[]): World => {
    const w = inOrder(guest());
    w.tables.events = structuredClone(events);
    return w;
  };
  const ids = async (w: World, path: string) => {
    const r = await call(w, BEN, "GET", path);
    assert.equal(r.status, 200, r.text);
    return r.body.events.map((e: Row) => e.id) as string[];
  };
  const tonight = [
    ...over, event(LONG_AGO, { ...near, starts_at: at(-13) }), event(RUNNING, { ...near, starts_at: at(-30), ends_at: at(2) }),
    event(OPEN_END, { ...near, starts_at: at(-3) }), event(NIGHT, { ...near, starts_at: at(4), ends_at: at(7) }),
  ];
  const choose = (w: World) => { w.tables.compass_user_preferences = [{ user_id: BEN, hidden_categories: ["nightlife"] }]; return w; };

  it("tonight's is on the first page behind 330 that are over, with what is running now; with choices in Compass as well", async () => {
    for (const path of PATHS) {
      assert.deepEqual(await ids(lisbon(tonight), `${path}limit=50`), [RUNNING, OPEN_END, NIGHT], path);
      const w = choose(lisbon([...tonight, event(uuid(905), { ...near, category: "Nightlife", starts_at: at(1) })]));
      assert.deepEqual(await ids(w, `${path}limit=50`), [RUNNING, OPEN_END, NIGHT], `${path} with choices`);
    }
  });

  it("the search and the list without a date leave them out too; who asks for a date or for completed ones gets them", async () => {
    assert.deepEqual(await ids(lisbon(tonight), "/events/search?q=Lisbon"), [RUNNING, OPEN_END, NIGHT]);
    assert.deepEqual((await ids(lisbon(tonight), "/events?city=Lisbon")).sort(), [NIGHT, RUNNING, OPEN_END].sort());
    const asked = await ids(lisbon(tonight), `/events?city=Lisbon&dateFrom=${encodeURIComponent(at(-2100))}&dateTo=${encodeURIComponent(at(-2050))}&limit=50`);
    assert.equal(asked.length, 50);
    const done = await ids(lisbon(over.map((e) => ({ ...e, state: "completed" }))), "/events?state=completed&limit=50");
    assert.equal(done.length, 50);
  });

  it("the trip's list as well, unless the trip itself is over", async () => {
    const TRIP_ID = uuid(77), day = (hours: number) => at(hours).slice(0, 10);
    const w = (start: number, end: number) => {
      const made = lisbon(tonight);
      made.tables.trips = [{ id: TRIP_ID, destination_city: "Lisbon", start_date: day(start), end_date: day(end) }];
      made.tables.trip_members = [{ trip_id: TRIP_ID, user_id: BEN, role: "owner", status: "accepted" }];
      return made;
    };
    assert.deepEqual(await ids(w(-2400, 48), `/events/near-trip/${TRIP_ID}`), [RUNNING, OPEN_END, NIGHT]);
    assert.equal((await ids(w(-2400, -1900), `/events/near-trip/${TRIP_ID}`)).length, 20);
  });

  it("page after page nothing is left out and nothing comes twice", async () => {
    const coming = Array.from({ length: 120 }, (_, i) => event(uuid(5000 + i), { ...near, starts_at: at(1 + i), visibility: i === 7 ? "friends_only" : "public" }));
    for (const path of PATHS) for (const mind of [(w: World) => w, choose]) {
      const w = mind(lisbon([...over, ...coming])), got: string[][] = [];
      for (let page = 1; page <= 3; page++) got.push(await ids(w, `${path}page=${page}&limit=50`));
      // The one Ben may not see does not leave a hole: the app takes a page that is not full as the end.
      assert.deepEqual(got.map((one) => one.length), [50, 50, 19], path);
      assert.deepEqual(got.flat(), coming.filter((_, i) => i !== 7).map((e) => e.id), path);
    }
  });

  it("an event that ends between two pages does not make the app miss another", async () => {
    const rows = Array.from({ length: 160 }, (_, i) => event(uuid(5000 + i), { ...near, starts_at: at(-1 + i / 1000), ends_at: at(9) }));
    for (const path of PATHS) {
      const w = lisbon([...over, ...rows]), got = new Set<string>();
      for (let page = 1; page <= 4; page++) {
        for (const id of await ids(w, `${path}page=${page}&limit=50`)) got.add(id);
        for (const e of w.tables.events!.slice(330 + 3 * page, 333 + 3 * page)) e.ends_at = new Date().toISOString();
      }
      assert.equal(got.size, 160, path);
    }
  });
});
