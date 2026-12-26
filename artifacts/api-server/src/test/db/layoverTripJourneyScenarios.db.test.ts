/**
 * A layover belongs to one part of a trip (census-trips TR425, "Layover nested in journey": the trip hands over to the
 * layover while it runs, the layover keeps the trip, and the person sees both). Whole stories, told through the real
 * application routes on the real migrated schema, with production's switches and the three of this feature on.
 *
 * These stories were written from what was promised and not from the code that keeps the promise. They judge the rows in
 * the database and what each person is shown, never a status code alone.
 *
 * EVERY ANSWER IN THIS FILE is also searched, as text, for the booking references and the layover sessions of other
 * people (`heard`). A layover is one person's: nobody else on the trip may learn of it.
 *
 * THE CLOCK IS REAL. T0 is a minute at or shortly before now, so a layover whose first flight landed at T0 - 1 h and whose
 * second leaves at T0 + 8 h is running. Flights are typed in the local time of their airport, and an hour that a clock
 * shows twice is never typed (`TYPED`, `instant`): the server could only pick one of the two.
 *
 * Run: LOCAL_DB_URL=<loopback test database> node --import tsx/esm --test src/test/db/layoverTripJourneyScenarios.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient } from "../../lib/http.js";
import { globalErrorHandler } from "../../lib/errorEnvelope.js";
import { layoverServiceAuditContext } from "../../lib/layoverServiceAudit.js";
import { resetSchemaCapabilityMemo } from "../../lib/capability/schemaCapability.js";
import { isOwnLayoverUnderWay } from "../../domain/trips/policies/layoverInPlan.js";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;

/** The switches of this feature. Everything else is as production has it. */
const FEATURE = { airport_mode_enabled: true, trip_flight_segments_enabled: true, layover_flight_connections_enabled: true };

// ── Clocks ───────────────────────────────────────────────────────────────────

const CLOCK: Readonly<Record<string, string>> = {
  SFO: "America/Los_Angeles", LAX: "America/Los_Angeles", JFK: "America/New_York", HNL: "Pacific/Honolulu",
  LHR: "Europe/London", EDI: "Europe/London", CDG: "Europe/Paris", DXB: "Asia/Dubai", BKK: "Asia/Bangkok",
  HKG: "Asia/Hong_Kong", SYD: "Australia/Sydney", AKL: "Pacific/Auckland",
};
const LONDON = CLOCK["LHR"]!;

/** "YYYY-MM-DDTHH:mm" on the clocks of that zone. */
function wall(zone: string, at: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const dayAt = (zone: string, at: number): string => wall(zone, at).slice(0, 10);
const dayAfter = (day: string, days: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const ms = (value: unknown): number => Date.parse(String(value));
const iso = (at: number): string => new Date(at).toISOString();

/** Every instant at which the clocks of that zone show this time: one, or none or two on a night on which they change. */
function instants(zone: string, text: string): number[] {
  const digits = Date.parse(`${text}:00Z`);
  const found: number[] = [];
  for (let quarter = -56; quarter <= 56; quarter++) if (wall(zone, digits + quarter * 15 * MIN) === text) found.push(digits + quarter * 15 * MIN);
  return found;
}
/** The one instant of a local time, by this file's own search and not by the server's conversion. */
function instant(airport: string, text: string): number {
  const found = instants(CLOCK[airport]!, text);
  assert.equal(found.length, 1, `${text} at ${airport} happens ${found.length} times; a test may not type it`);
  return found[0]!;
}

/** Every local time that the stories of today type, in hours from T0. `typed` refuses one that is missing here. */
const TYPED: ReadonlyArray<readonly [airport: string, hours: number]> = [
  // San Francisco to Edinburgh by way of London, and what the travellers say of it
  ["SFO", -11], ["LHR", -1], ["LHR", -0.5], ["LHR", -0.25], ["LHR", 8], ["LHR", 8.5], ["LHR", 9], ["EDI", 9.5], ["EDI", 10], ["EDI", 10.5],
  ["LHR", 9.75], ["LHR", -12], ["EDI", -0.5], ["EDI", 8],
  // New York to Bangkok by way of London and Dubai, and home by way of Hong Kong
  ["JFK", -8.5], ["DXB", 15], ["DXB", 16], ["DXB", 18.5], ["BKK", 24.5], ["BKK", 196], ["HKG", 199], ["HKG", 205], ["JFK", 221],
  // and on the way there somebody changes them
  ["DXB", 15.5], ["DXB", 17.5], ["DXB", 19], ["DXB", 19.5], ["BKK", 25],
];

/** The latest minute up to now from which every one of those times happens once. On a night on which clocks go back that is a few hours ago. */
const T0 = ((): number => {
  let t = Math.floor(Date.now() / MIN) * MIN;
  const oldest = t - 5 * H;
  while (!TYPED.every(([airport, hours]) => instants(CLOCK[airport]!, wall(CLOCK[airport]!, t + hours * H)).length === 1)) {
    t -= 15 * MIN;
    assert.ok(t > oldest, "no start for the stories at which every typed hour happens once");
  }
  return t;
})();
/** The instant that lies so many hours from T0. */
const h = (hours: number): number => T0 + hours * H;
/** The same, as the clocks of that airport show it. */
function typed(airport: string, hours: number): string {
  assert.ok(TYPED.some(([a, x]) => a === airport && x === hours), `add ${airport} ${hours} to TYPED`);
  return wall(CLOCK[airport]!, h(hours));
}

// ── The application ──────────────────────────────────────────────────────────

interface Reply { status: number; body: any; raw: string }
interface App { call(method: string, path: string, who: PressedUser | null, body?: unknown, headers?: Record<string, string>): Promise<Reply>; close(): Promise<void> }

let db: PressedDb;
let app: App;
/** The router of the whole application, as routes/index.ts puts it together. */
let router: any;

/** What only one person may be told: their booking references and their layover sessions. */
const secrets: Array<{ owner: string; text: string; what: string }> = [];
function keep(owner: PressedUser, value: string, what: string): void {
  const text = value.toLowerCase();
  assert.ok(!secrets.some((s) => s.owner !== owner.id && (s.text.includes(text) || text.includes(s.text))), `${value} cannot be told from somebody else's`);
  secrets.push({ owner: owner.id, text, what: `${what} of ${owner.handle}` });
}
/** The answers that told somebody else. */
const leaks = new Set<string>();
function heard(who: PressedUser | null, method: string, path: string, asked: string, r: Reply): void {
  const [raw, own] = [r.raw.toLowerCase(), `${path} ${asked}`.toLowerCase()]; // what somebody wrote in the request is not told to them
  for (const s of secrets) if (s.owner !== who?.id && raw.includes(s.text) && !own.includes(s.text)) leaks.add(`${who?.handle ?? "nobody"} was told ${s.what} by ${method} ${path} (${r.status})`);
}

const network = globalThis.fetch;
/** `/api` as the application mounts it, on a loopback port. */
async function startApp(): Promise<App> {
  process.env["SESSION_SECRET"] ??= "pressed-layover-session-secret";
  globalThis.fetch = (() => Promise.reject(new Error("no other computer in this test"))) as typeof fetch; // the day's brief asks for the weather
  router = (await import("../../routes/index.js")).default;
  resetSchemaCapabilityMemo();
  _setTestClient(db.client, true);
  const server = express();
  server.use(layoverServiceAuditContext);
  server.use(express.json({ limit: "256kb" }));
  server.use((r: any, _res: any, next: any) => { r.log = { error() {}, info() {}, warn() {}, debug() {} }; next(); });
  server.use("/api", router);
  server.use(globalErrorHandler);
  const listening = await new Promise<http.Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  const { port } = listening.address() as { port: number };
  return {
    call: async (method, path, who, body, headers = {}) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const reply = await new Promise<Reply>((resolve, reject) => {
        const r = http.request({
          hostname: "127.0.0.1", port, path: `/api${path}`, method,
          headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}), ...headers },
        }, (res) => {
          let raw = ""; res.setEncoding("utf8"); res.on("data", (c) => { raw += c; });
          res.on("end", () => { let b: any; try { b = raw ? JSON.parse(raw) : null; } catch { b = raw; } resolve({ status: res.statusCode ?? 0, body: b, raw }); });
        });
        r.on("error", reject); if (payload) r.write(payload); r.end();
      });
      heard(who, method, path, payload ?? "", reply);
      return reply;
    },
    close: () => new Promise<void>((resolve) => { listening.close(() => resolve()); _setTestClient(null as any, false); globalThis.fetch = network; }),
  };
}

const get = (who: PressedUser, path: string): Promise<Reply> => app.call("GET", path, who);
const post = (who: PressedUser, path: string, body: unknown, key?: string): Promise<Reply> => app.call("POST", path, who, body, key ? { "idempotency-key": key } : {});
const put = (who: PressedUser, path: string, body: unknown, key?: string): Promise<Reply> => app.call("PUT", path, who, body, key ? { "idempotency-key": key } : {});
const patch = (who: PressedUser, path: string, body: unknown, key?: string): Promise<Reply> => app.call("PATCH", path, who, body, key ? { "idempotency-key": key } : {});
const remove = (who: PressedUser, path: string, key?: string): Promise<Reply> => app.call("DELETE", path, who, undefined, key ? { "idempotency-key": key } : {});
/** The body of an answer that has to be this one. */
function okay(r: Reply, status = 200): any {
  assert.equal(r.status, status, r.raw.slice(0, 1200));
  return r.body;
}
/** Refused as something the caller may not or cannot do, and not as an outage or a crash. */
function refused(r: Reply, what: string, ...statuses: number[]): void {
  assert.ok(statuses.length ? statuses.includes(r.status) : r.status >= 400 && r.status < 500, `${what}: ${r.status} ${r.raw.slice(0, 600)}`);
  assert.notEqual(r.body?.ok, true, what);
}

// ── Setting a story up ───────────────────────────────────────────────────────

async function kernel(trip: string, actor: PressedUser, type: string, payload: Record<string, unknown>): Promise<any> {
  const command = JSON.stringify({ trip_id: trip, actor_user_id: actor.id, command_id: randomUUID(), idempotency_key: `set-up-${randomUUID()}`, type, payload });
  const [row] = await db.query<any>(`SELECT public.trip_kernel_execute($command$${command}$command$::jsonb) AS r`);
  assert.equal(row.r.ok, true, JSON.stringify(row.r));
  return row.r.result;
}

/** A trip that began the day before yesterday and goes on for two weeks, unless the story says otherwise. */
async function newTrip(owner: PressedUser, crew: PressedUser[], over: { title: string; zone?: string; from?: string; to?: string }): Promise<string> {
  const trip = randomUUID();
  await kernel(trip, owner, "CREATE_TRIP", {
    title: over.title, destination_city: "Edinburgh", destination_country: "GB",
    start_date: over.from ?? dayAt("UTC", T0 - 2 * DAY), end_date: over.to ?? dayAt("UTC", T0 + 12 * DAY),
  });
  if (over.zone) await kernel(trip, owner, "UPDATE_TRIP", { patch: { timezone: over.zone } });
  for (const person of crew) await join(trip, person);
  return trip;
}
const join = (trip: string, person: PressedUser, role = "member"): Promise<void> =>
  db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${trip}', '${person.id}', '${role}', 'accepted')`);

/** A flight: from where, when it leaves, to where, when it lands. */
type Flight = readonly [from: string, leaves: number, to: string, lands: number];
let flightNumber = 100;
async function flightAt(who: PressedUser, trip: string, [from, leaves, to, lands]: Flight, over: Record<string, unknown> = {}): Promise<any> {
  for (const [airport, at] of [[from, leaves], [to, lands]] as const) instant(airport, wall(CLOCK[airport]!, at));
  if (typeof over["bookingRef"] === "string") keep(who, over["bookingRef"], "the booking reference");
  return okay(await post(who, `/trips/${trip}/flight-segments`, {
    flight: `BA${++flightNumber}`, departureAirport: from, arrivalAirport: to,
    departureLocal: wall(CLOCK[from]!, leaves), arrivalLocal: wall(CLOCK[to]!, lands), ...over,
  }), 201).segment;
}
/** The same in hours from T0. */
function fly(who: PressedUser, trip: string, [from, leaves, to, lands]: Flight, over: Record<string, unknown> = {}): Promise<any> {
  typed(from, leaves); typed(to, lands);
  return flightAt(who, trip, [from, h(leaves), to, h(lands)], over);
}
const INTO_LONDON: Flight = ["SFO", -11, "LHR", -1];
const ON_TO_EDINBURGH: Flight = ["LHR", 8, "EDI", 9.5];
/** San Francisco to London, landed an hour ago, and on to Edinburgh in eight. */
async function byWayOfLondon(who: PressedUser, trip: string, bookingRef: string): Promise<{ inbound: any; onward: any }> {
  return { inbound: await fly(who, trip, INTO_LONDON, { bookingRef }), onward: await fly(who, trip, ON_TO_EDINBURGH, { bookingRef }) };
}

/** Start the layover between two flights of the trip. */
async function start(who: PressedUser, trip: string, inbound: any, onward: any): Promise<string> {
  const { session } = okay(await post(who, `/trips/${trip}/layover-connections`, { arrivalSegmentId: inbound.id, departureSegmentId: onward.id }), 201);
  keep(who, session.id, "the layover session");
  return session.id;
}
/** Type a layover by hand, at London unless told otherwise. */
async function type(who: PressedUser, over: Record<string, unknown> = {}): Promise<string> {
  const { session } = okay(await post(who, "/airport/sessions", { iata: "LHR", arrivalTime: iso(h(-0.75)), departureTime: iso(h(7)), flightType: "international", ...over }), 201);
  keep(who, session.id, "the layover session");
  return session.id;
}
const attach = (who: PressedUser, layover: string, body: Record<string, unknown>): Promise<Reply> => post(who, `/airport/sessions/${layover}/journey`, body);
/** The undo of it: the layover is no longer part of a trip. */
const takeOut = (who: PressedUser, layover: string): Promise<Reply> => remove(who, `/airport/sessions/${layover}/journey`);
const report = (who: PressedUser, trip: string, flight: any, what: Record<string, unknown>): Promise<Reply> => post(who, `/trips/${trip}/flight-segments/${flight.id}/status`, what);
const finish = (who: PressedUser, layover: string, outcome = "completed"): Promise<Reply> => remove(who, `/airport/sessions/${layover}?outcome=${outcome}`);
const command = (who: PressedUser, trip: string, kind: string, payload: Record<string, unknown>): Promise<Reply> =>
  post(who, `/trips/${trip}/commands`, { type: kind, payload, idempotency_key: randomUUID() });

async function withSwitches(flags: Record<string, boolean>, story: () => Promise<void>): Promise<void> {
  const was: Record<string, boolean> = {};
  for (const flag of Object.keys(flags)) was[flag] = (await db.flag(flag)) === true;
  await db.setFlags(flags);
  try { await story(); } finally { await db.setFlags(was); }
}

// ── The rows ─────────────────────────────────────────────────────────────────

const only = async (sql: string): Promise<any> => (await db.query<any>(sql))[0];
const sessionRow = (id: string): Promise<any> => only(`SELECT * FROM public.layover_sessions WHERE id = '${id}'`);
const flightRow = (id: string): Promise<any> => only(`SELECT * FROM public.trip_transport_segments WHERE id = '${id}'`);
const planRow = (id: string): Promise<any> => only(`SELECT *, day_date::text AS day FROM public.trip_plan_items WHERE id = '${id}'`);
/** Every plan row this layover ever had, in whatever trip. */
const rowsOf = (layover: string): Promise<any[]> =>
  db.query<any>(`SELECT *, day_date::text AS day FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id = '${layover}' ORDER BY created_at, id`);
const eventsOf = async (trip: string, kind: string, about: string): Promise<number> =>
  Number((await only(`SELECT count(*)::int AS n FROM public.trip_events WHERE trip_id = '${trip}' AND type = '${kind}' AND payload_json::text LIKE '%${about}%'`)).n);

/** The layover stands in its trip's plan once, and in no other trip's. */
async function rowOf(layover: string, trip: string): Promise<any> {
  const live = (await rowsOf(layover)).filter((r) => r.removed_at === null);
  assert.deepEqual(live.map((r) => r.trip_id), [trip], "one live plan row, in the layover's own trip");
  return live[0];
}
/** And it says what the layover says, on the day of the layover's own airport. */
async function followed(layover: string, trip: string, airport = "LHR"): Promise<any> {
  const [s, row] = [await sessionRow(layover), await rowOf(layover, trip)];
  assert.deepEqual([iso(ms(row.starts_at)), iso(ms(row.ends_at))], [iso(ms(s.arrival_time)), iso(ms(s.departure_time))], "the plan row has the layover's times");
  assert.equal(row.day, dayAt(CLOCK[airport]!, ms(s.arrival_time)), `the plan row stands on ${airport}'s own day`);
  return row;
}
async function timesOf(layover: string): Promise<[number, number]> {
  const s = await sessionRow(layover);
  return [ms(s.arrival_time), ms(s.departure_time)];
}
/** Everything that is stored of this layover, for "nothing changed". */
const stored = async (layover: string): Promise<string> => JSON.stringify([await sessionRow(layover), await rowsOf(layover)]);

// ── What a person is shown ───────────────────────────────────────────────────

const connections = async (who: PressedUser, trip: string): Promise<any> => okay(await get(who, `/trips/${trip}/layover-connections`));
const journey = async (who: PressedUser, layover: string): Promise<any> => okay(await get(who, `/airport/sessions/${layover}/journey`));
const plan = async (who: PressedUser, trip: string): Promise<any[]> => okay(await get(who, `/trips/${trip}/plan`)).items;
const timeline = async (who: PressedUser, trip: string): Promise<any> => okay(await get(who, `/trips/${trip}/timeline`));
/** Some answers refuse to be put together from two states of the trip. What a write leaves behind is waited for. */
async function settled(who: PressedUser, path: string): Promise<Reply> {
  for (let again = 0; ; again++) {
    const r = await get(who, path);
    if (r.status !== 503 || again === 5) return r;
    await new Promise<void>((done) => { setTimeout(done, 300); });
  }
}
const today = async (who: PressedUser, trip: string): Promise<any> => okay(await settled(who, `/trips/${trip}/today`));
/** The day of the timeline on which a plan stands, and how it is shown there. */
function onTimeline(shown: any, id: string): { day: string | null; item: any } | null {
  for (const d of shown.days) for (const item of d.items) if (item.id === id) return { day: d.iso, item };
  const loose = shown.undated.find((item: any) => item.id === id);
  return loose ? { day: null, item: loose } : null;
}
const NO_LEG = { status: "no_leg", arrivalLeg: null, departureLeg: null, stageId: null };

/**
 * The trip hands over to this layover and the layover keeps the trip: its owner finds it running among the trip's
 * connections, in the plan, on its day in the timeline and as what is going on in Today; and the layover names its trip.
 */
async function handedOver(who: PressedUser, trip: string, title: string, layover: string, airport = "LHR"): Promise<any> {
  const [s, row] = [await sessionRow(layover), await followed(layover, trip, airport)];
  assert.ok(isOwnLayoverUnderWay(row, who.id, Date.now()), "the row stands as a layover under way");
  const { running } = await connections(who, trip);
  const mine = running.find((r: any) => r.sessionId === layover);
  assert.ok(mine, `not among what runs: ${JSON.stringify(running)}`);
  assert.deepEqual(
    [mine.status, mine.state, mine.iata, iso(ms(mine.arrivalTime)), iso(ms(mine.departureTime)), mine.timezone],
    [s.status, s.state, airport, iso(ms(s.arrival_time)), iso(ms(s.departure_time)), CLOCK[airport]],
  );
  assert.deepEqual(running.filter((r: any) => r.handedOver).map((r: any) => r.sessionId), [layover], "the trip hands over to the one that runs, and to no other");
  assert.deepEqual((await journey(who, layover)).trip, { id: trip, title }, "the layover keeps the trip");
  const listed = (await plan(who, trip)).find((i) => i.id === row.id);
  assert.deepEqual([listed?.sourceType, listed?.sourceId, listed?.category, listed?.status, listed?.creatorId], ["layover_session", layover, "layover", "confirmed", who.id]);
  const placed = onTimeline(await timeline(who, trip), row.id);
  assert.deepEqual([placed?.day, placed?.item.sourceId], [row.day, layover], "on its day in the timeline");
  const now = await today(who, trip);
  assert.equal(now.currentPlan?.id, row.id, `Today shows it as what is going on now: ${JSON.stringify([now.nowState, now.currentPlan])}`);
  assert.ok(JSON.stringify(now).includes(layover), "and names the layover, or nobody could go on there");
  return row;
}
/** The hand-over of this trip is over: nothing in it shows the layover as running, and no row of it here is under way. */
async function handedBack(who: PressedUser, trip: string, layover: string): Promise<void> {
  const c = await connections(who, trip);
  assert.deepEqual(c.running.filter((r: any) => r.sessionId === layover), [], "it does not run any more");
  assert.ok(!c.connections.some((x: any) => x.session?.sessionId === layover), "no connection shows it as live");
  const live = (await rowsOf(layover)).filter((r) => r.removed_at === null && r.trip_id === trip);
  for (const row of live) assert.equal(isOwnLayoverUnderWay(row, who.id, Date.now()), false, `its row is over: ${row.status}`);
  const now = await today(who, trip);
  assert.ok(!live.some((r) => r.id === now.currentPlan?.id), `Today still shows it: ${JSON.stringify(now.currentPlan)}`);
  const shown = await timeline(who, trip);
  for (const row of live) assert.ok(["done", "cancelled", "skipped"].includes(onTimeline(shown, row.id)?.item.status), "the timeline shows it as over");
}

/** Every way in which the plan itself could change what a layover says in it, and those that would take it away. */
function changesOf(who: PressedUser, trip: string, row: any): { say: Array<[string, () => Promise<Reply>]>; away: Array<[string, () => Promise<Reply>]> } {
  const path = `/trips/${trip}/plan/items/${row.id}`;
  const edit = (what: Record<string, unknown>): [string, () => Promise<Reply>] => [Object.entries(what).join(), () => patch(who, path, what)];
  return {
    say: [
      edit({ title: "In my own words" }), edit({ category: "activity" }), edit({ status: "done" }), edit({ status: "cancelled" }), edit({ dayDate: dayAfter(row.day, 1) }),
      edit({ startsAt: iso(ms(row.starts_at) + H) }), edit({ endsAt: iso(ms(row.ends_at) - H) }), edit({ locationName: "Somewhere else" }),
      edit({ title: "In my own words", notes: "and a note" }),
      ["START_PLAN", () => command(who, trip, "START_PLAN", { item_id: row.id })], ["SKIP_PLAN", () => command(who, trip, "SKIP_PLAN", { item_id: row.id })],
    ],
    away: [["PATCH …/remove", () => patch(who, `${path}/remove`, {})], ["DELETE", () => remove(who, path)]],
  };
}
/** The traveller is told where to change it. Nothing changes here. (The door of the commands is shut altogether while the trip kernel is off.) */
async function followsTheLayover(who: PressedUser, trip: string, layover: string, { commands = true, goingBack = false } = {}): Promise<void> {
  const row = await rowOf(layover, trip), was = await stored(layover);
  const { say, away } = changesOf(who, trip, row);
  for (const [ways, message] of [
    [say.filter(([what]) => commands || !what.endsWith("_PLAN")), goingBack ? "This follows your layover and cannot be changed while you are on your way back to the airport. You can still take it out of the plan." : "This follows your layover. Open the layover to change it."],
    [goingBack ? [] : away, "This follows your layover. To take it out of this trip, open the layover."],
  ] as const) {
    for (const [what, change] of ways) {
      const r = await change();
      assert.deepEqual([r.status, r.body?.error, r.body?.reason, r.body?.message], [409, "conflict", "TRIP_PLAN_FOLLOWS_LAYOVER", message], `${what}: ${r.status} ${r.raw.slice(0, 300)}`);
      assert.equal(await stored(layover), was, `${what}: nothing was written`);
    }
  }
}

/** The flight leaves before this plan ends. It is refused as a conflict, or it is kept and the timeline says that the two collide. */
async function conflictSaid(who: PressedUser, trip: string, layoverRow: string, added: Reply): Promise<void> {
  if (added.status !== 201) { refused(added, "a plan that outlasts the layover", 409); return; }
  const { atRiskPlanIds } = await timeline(who, trip);
  assert.ok(atRiskPlanIds.includes(added.body.id) && atRiskPlanIds.includes(layoverRow), `kept in silence: ${JSON.stringify(atRiskPlanIds)}`);
}

/** Every place in an answer that speaks of a layover: the name of a field, or a text. */
function mentions(value: unknown, at = ""): string[] {
  if (typeof value === "string") return /layover/i.test(value) ? [`${at}: ${value}`] : [];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, held]) => [...(/layover/i.test(key) ? [`${at}.${key}`] : []), ...mentions(held, `${at}.${Array.isArray(value) ? "*" : key}`)]);
}

/** Every GET of the application that needs one id and nothing else, from the routers themselves, so that a new one is searched too. */
function readsWith(parameter: string, start: string): string[] {
  const found = new Set<string>();
  const walk = (stack: any[]): void => {
    for (const layer of stack) {
      const path = layer.route?.path;
      if (layer.route) { if (layer.route.methods.get && typeof path === "string" && path.startsWith(start) && path.match(/:\w+/g)?.join() === `:${parameter}`) found.add(path); }
      else if (Array.isArray(layer.handle?.stack)) walk(layer.handle.stack);
    }
  };
  walk(router.stack);
  assert.ok(found.size > 0, `no route under ${start}`);
  return [...found];
}
const tripReads = (): string[] => [...readsWith("tripId", "/trips/:tripId"), "/trips/:tripId/continuity", "/trips/:tripId/leave", "/trips/:tripId/snapshots/latest"];
const layoverReads = (): string[] => readsWith("id", "/airport/sessions/:id");

// ── The stories ──────────────────────────────────────────────────────────────

describe("the hours of these stories", () => {
  it("0 an hour that happens twice is recognised, and so is one that is skipped", () => {
    assert.equal(instants("Europe/London", "2026-10-25T01:30").length, 2);
    assert.equal(instants("Europe/London", "2027-03-28T01:30").length, 0);
    assert.deepEqual(instants("Pacific/Honolulu", "2027-03-28T01:30"), [Date.parse("2027-03-28T11:30:00Z")]);
    assert.throws(() => instant("LHR", "2026-10-25T01:30"), /happens 2 times/);
    assert.ok(T0 <= Date.now() && h(-0.25) < Date.now() && Date.now() < h(8), "the layover at London runs now");
  });
});

describe("TR425: a layover nested in one part of a trip", { skip: PRESSED_SKIP_REASON }, () => {
  before(async () => {
    process.env["PRESSED_BASE"] = "production-20261023"; // read when pressedLayoverApp is loaded, so before that import
    const { productionBaseFlags } = await import("./pressedLayoverApp.js");
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FEATURE);
    for (const flag of ["trip_kernel_enabled", "trip_operational_projections_enabled"]) assert.equal(await db.flag(flag), true, `${flag} is on in production`);
    app = await startApp();
  });
  after(async () => { await app?.close(); await db?.close(); });

  describe("A. one traveller, San Francisco to Edinburgh by way of London", () => {
    const title = "Edinburgh in the fog";
    let ana: PressedUser, trip = "", inbound: any, onward: any, layover = "";

    it("A1 both flights are entered: the trip finds the layover at London, and nothing is handed over yet", async () => {
      ana = await db.seedUser("ana");
      trip = await newTrip(ana, [], { title, zone: LONDON });
      ({ inbound, onward } = await byWayOfLondon(ana, trip, "QZANAA"));
      const c = await connections(ana, trip);
      assert.deepEqual(c.connections.map((x: any) => [x.airport, x.arrivalSegment.id, x.departureSegment.id, x.session]), [["LHR", inbound.id, onward.id, null]]);
      assert.deepEqual(c.connections[0].placement, NO_LEG, "two flights, and no part of the trip was named for them");
      assert.deepEqual([c.legs, c.running], [[], []]);
      assert.equal((await today(ana, trip)).currentPlan, null);
      assert.deepEqual(await plan(ana, trip), []);
    });

    it("A2 starting it puts one row into the plan: hers, private, for herself alone", async () => {
      layover = await start(ana, trip, inbound, onward);
      const s = await sessionRow(layover);
      assert.deepEqual([s.user_id, s.trip_id, s.arrival_segment_id, s.departure_segment_id, s.detected_source, s.status], [ana.id, trip, inbound.id, onward.id, "trip_itinerary", "active"]);
      assert.deepEqual(await timesOf(layover), [h(-1), h(8)], "the times of the flights");
      const row = await followed(layover, trip);
      assert.deepEqual(
        [row.title, row.category, row.status, row.creator_id, row.location_is_private, row.plan_scope, row.removed_at],
        ["Layover in London (LHR)", "layover", "confirmed", ana.id, true, "solo", null],
      );
    });

    it("A3 while it runs the trip hands over to it, and it keeps the trip", async () => {
      await handedOver(ana, trip, title, layover);
      const c = await connections(ana, trip);
      assert.deepEqual(c.connections[0].session, { sessionId: layover, status: "active", state: (await sessionRow(layover)).state });
      assert.deepEqual([c.running.length, c.running[0].city, c.running[0].connectionKey, c.running[0].placement], [1, "London", `${inbound.id}:${onward.id}`, NO_LEG]);
      const j = await journey(ana, layover);
      assert.deepEqual([j.ok, j.placement, j.arrivalFlight.id, j.departureFlight.id, j.agreement.inSync, j.candidates], [true, NO_LEG, inbound.id, onward.id, true, []]);
      assert.equal(j.arrivalFlight.bookingRef, "QZANAA", "her own booking reference is hers to read");
    });

    it("A4 a delay of either flight reaches the layover, its row in the plan and everything that is read from them", async () => {
      okay(await report(ana, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.5) }));
      assert.equal(ms((await flightRow(inbound.id)).estimated_arrival_at), h(-0.5), "the flight");
      assert.deepEqual(await timesOf(layover), [h(-0.5), h(8)], "the layover");
      await handedOver(ana, trip, title, layover);
      // The other door: what she tells the layover of her next flight.
      const told = okay(await post(ana, `/airport/sessions/${layover}/disruption`, { kind: "delay", newDepartureTime: iso(h(8.5)) }));
      assert.equal(told.flightSegment?.recorded, true, JSON.stringify(told.flightSegment));
      assert.equal(ms((await flightRow(onward.id)).estimated_departure_at), h(8.5), "the flight");
      assert.deepEqual(await timesOf(layover), [h(-0.5), h(8.5)], "the layover");
      await handedOver(ana, trip, title, layover);
      assert.equal((await journey(ana, layover)).agreement.inSync, true);
      // And the first door again, for the flight she leaves on.
      okay(await report(ana, trip, onward, { estimatedDepartureLocal: typed("LHR", 9), estimatedArrivalLocal: typed("EDI", 10.5) }));
      assert.deepEqual(await timesOf(layover), [h(-0.5), h(9)]);
      await handedOver(ana, trip, title, layover);
    });

    it("A5 a new gate changes the flight and no times", async () => {
      const [before, row] = [await timesOf(layover), await rowOf(layover, trip)];
      okay(await report(ana, trip, inbound, { arrivalGate: "B32" }));
      okay(await report(ana, trip, onward, { departureGate: "A10" }));
      assert.deepEqual([(await flightRow(inbound.id)).arrival_gate, (await flightRow(onward.id)).departure_gate], ["B32", "A10"]);
      assert.deepEqual(await timesOf(layover), before);
      const after = await rowOf(layover, trip);
      assert.deepEqual([after.id, after.starts_at, after.ends_at, after.day], [row.id, row.starts_at, row.ends_at, row.day]);
      const j = await journey(ana, layover);
      assert.deepEqual([j.arrivalFlight.arrivalGate, j.departureFlight.departureGate, j.agreement.inSync], ["B32", "A10", true]);
      await handedOver(ana, trip, title, layover);
    });

    it("A6 on the way back to the airport it still runs", async () => {
      okay(await post(ana, `/airport/sessions/${layover}/return-now`, {}));
      assert.equal((await sessionRow(layover)).status, "returning");
      await handedOver(ana, trip, title, layover);
    });

    it("A7 finishing it ends the hand-over everywhere and leaves the way back to the trip", async () => {
      okay(await finish(ana, layover));
      const s = await sessionRow(layover);
      assert.deepEqual([s.status, s.state, s.trip_id], ["completed", "COMPLETED", trip]);
      await handedBack(ana, trip, layover);
      assert.equal((await connections(ana, trip)).running.length, 0);
      assert.equal(okay(await get(ana, "/airport/sessions/active")).session, null);
      assert.deepEqual((await journey(ana, layover)).trip, { id: trip, title }, "the way back");
      // What the flights do afterwards is nothing to a layover that is over.
      const was = await stored(layover);
      okay(await report(ana, trip, onward, { estimatedDepartureLocal: typed("LHR", 9.75) }));
      assert.equal(await stored(layover), was);
      await handedBack(ana, trip, layover);
    });

    it("A8 Today shows a layover that runs on the first day of a trip, on its last, and on the way there or back outside its dates", async () => {
      const day = dayAt(LONDON, Date.now());
      for (const [which, from, to] of [
        ["first", day, dayAfter(day, 6)], ["last", dayAfter(day, -6), day], ["only", day, day],
        ["next", dayAfter(day, 1), dayAfter(day, 6)], ["past", dayAfter(day, -6), dayAfter(day, -1)],
      ] as const) {
        const who = await db.seedUser(`${which}_day`);
        const short = await newTrip(who, [], { title: `The ${which} day`, zone: LONDON, from, to });
        const flights = await byWayOfLondon(who, short, `QZ${which.toUpperCase()}`);
        await handedOver(who, short, `The ${which} day`, await start(who, short, flights.inbound, flights.onward));
      }
    });

    it("A9 giving it up ends the hand-over as finishing it does", async () => {
      const who = await db.seedUser("gives_up");
      const t = await newTrip(who, [], { title: "Given up", zone: LONDON });
      const flights = await byWayOfLondon(who, t, "QZABANDON");
      const given = await start(who, t, flights.inbound, flights.onward);
      await handedOver(who, t, "Given up", given);
      okay(await finish(who, given, "cancelled"));
      assert.equal((await sessionRow(given)).status, "cancelled");
      await handedBack(who, t, given);
      assert.deepEqual((await journey(who, given)).trip, { id: t, title: "Given up" });
    });
  });

  describe("B. a layover typed by hand, and attached to the flights afterwards", () => {
    const title = "By hand to Edinburgh";
    /** Somebody new with a trip and both flights in it. */
    async function traveller(name: string): Promise<{ who: PressedUser; trip: string; inbound: any; onward: any }> {
      const who = await db.seedUser(name);
      const trip = await newTrip(who, [], { title, zone: LONDON });
      return { who, trip, ...(await byWayOfLondon(who, trip, `QZ${name.toUpperCase()}`)) };
    }
    /** Both flights are on the layover, its times are theirs, and the plan of their trip follows. */
    async function linkedToBoth(who: PressedUser, trip: string, layover: string, inbound: any, onward: any): Promise<any> {
      const s = await sessionRow(layover);
      assert.deepEqual([s.trip_id, s.arrival_segment_id, s.departure_segment_id, s.status], [trip, inbound.id, onward.id, "active"]);
      assert.equal(s.detected_source, "manual", "how the layover came to be stays as it was");
      assert.deepEqual(await timesOf(layover), [h(-1), h(8)], "the times of the flights, not the typed ones");
      const row = await handedOver(who, trip, title, layover);
      const j = await journey(who, layover);
      assert.deepEqual([j.placement, j.arrivalFlight.id, j.departureFlight.id, j.agreement.inSync, j.candidates], [NO_LEG, inbound.id, onward.id, true, []]);
      return row;
    }

    it("B1 typed with the trip: the same row in the plan takes the times of the flights", async () => {
      const { who, trip, inbound, onward } = await traveller("bea");
      const layover = await type(who, { tripId: trip, boardingTime: iso(h(6.5)) });
      const typedRow = await followed(layover, trip);
      assert.deepEqual([ms(typedRow.starts_at), ms(typedRow.ends_at)], [h(-0.75), h(7)]);
      const before = await journey(who, layover);
      assert.deepEqual([before.trip, before.placement.status, before.arrivalFlight, before.departureFlight], [{ id: trip, title }, "not_linked", null, null]);
      const answer = okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      const row = await linkedToBoth(who, trip, layover, inbound, onward);
      assert.equal(row.id, typedRow.id, "the row it had, not a second one");
      assert.equal((await rowsOf(layover)).length, 1);
      assert.equal(ms((await sessionRow(layover)).boarding_time), h(6.5), "a boarding time that still fits is kept");
      const asked = await journey(who, layover);
      assert.deepEqual(Object.fromEntries(Object.keys(asked).map((field) => [field, answer[field]])), asked, "attaching answers as asking does");
    });

    it("B2 typed with no trip: it offers the flights it could belong to, and enters their trip's plan with them", async () => {
      const { who, trip, inbound, onward } = await traveller("bob");
      const layover = await type(who);
      assert.deepEqual(await rowsOf(layover), []);
      const before = await journey(who, layover);
      assert.deepEqual([before.trip, before.placement.status], [null, "not_linked"]);
      assert.ok(before.candidates.some((c: any) => c.tripId === trip && c.tripTitle === title && c.arrivalSegment?.id === inbound.id && c.departureSegment?.id === onward.id), JSON.stringify(before.candidates));
      assert.equal((await today(who, trip)).currentPlan, null, "the trip does not know of it yet");
      okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      await linkedToBoth(who, trip, layover, inbound, onward);
    });

    it("B3 typed with another trip: it moves, and the old trip keeps nothing", async () => {
      const { who, trip, inbound, onward } = await traveller("boyd");
      const old = await newTrip(who, [], { title: "Not this one", zone: LONDON });
      const layover = await type(who, { tripId: old });
      await handedOver(who, old, "Not this one", layover);
      okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      await linkedToBoth(who, trip, layover, inbound, onward);
      await handedBack(who, old, layover);
      assert.deepEqual([await plan(who, old), (await connections(who, old)).running], [[], []]);
      for (const path of ["/plan", "/timeline", "/today", "/map-projection", "/route-chain", "/offline-bundle", "/structure", "/layover-connections"]) {
        const r = await get(who, `/trips/${old}${path}`);
        assert.ok(!r.raw.includes(layover) && !/layover in/i.test(r.raw), `${path} of the old trip still names it: ${r.raw.slice(0, 400)}`);
      }
    });

    it("B4 one flight only: that side takes the time of the flight, the other stays as typed, and no flight is said to be gone", async () => {
      const { who, trip, inbound, onward } = await traveller("bill");
      const layover = await type(who, { tripId: trip });
      okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id }));
      let s = await sessionRow(layover);
      assert.deepEqual([s.arrival_segment_id, s.departure_segment_id, s.detected_source], [inbound.id, null, "manual"]);
      assert.deepEqual(await timesOf(layover), [h(-1), h(7)]);
      await handedOver(who, trip, title, layover);
      let j = await journey(who, layover);
      assert.deepEqual([j.arrivalFlight.id, j.departureFlight, j.agreement.inSync], [inbound.id, null, true]);
      assert.ok(["no_leg", "one_leg"].includes(j.placement.status), `no flight was removed, so it may not say so: ${j.placement.status}`);
      assert.ok(j.candidates.some((c: any) => c.departureSegment?.id === onward.id), "the other flight is still offered");
      // The other one alone, on another layover.
      const second = await traveller("bess");
      const other = await type(second.who);
      okay(await attach(second.who, other, { tripId: second.trip, departureSegmentId: second.onward.id }));
      s = await sessionRow(other);
      assert.deepEqual([s.trip_id, s.arrival_segment_id, s.departure_segment_id], [second.trip, null, second.onward.id]);
      assert.deepEqual(await timesOf(other), [h(-0.75), h(8)]);
      await handedOver(second.who, second.trip, title, other);
      j = await journey(second.who, other);
      assert.ok(["no_leg", "one_leg"].includes(j.placement.status), j.placement.status);
      // Then the flight that was missing.
      okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      await linkedToBoth(who, trip, layover, inbound, onward);
    });

    it("B5 a boarding time that no longer fits is dropped, not kept beside the flight", async () => {
      const { who, trip, inbound, onward } = await traveller("bly");
      const layover = await type(who, { tripId: trip, departureTime: iso(h(9)), boardingTime: iso(h(8.75)) });
      okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      assert.equal((await sessionRow(layover)).boarding_time, null);
      await linkedToBoth(who, trip, layover, inbound, onward);
    });

    it("B6 taken out of the trip again: the layover goes on, and the trip keeps nothing", async () => {
      const { who, trip } = await traveller("bay");
      const layover = await type(who, { tripId: trip });
      await handedOver(who, trip, title, layover);
      okay(await patch(who, `/airport/sessions/${layover}`, { tripId: null }));
      const s = await sessionRow(layover);
      assert.deepEqual([s.trip_id, s.status], [null, "active"]);
      assert.deepEqual((await rowsOf(layover)).filter((r) => r.removed_at === null), []);
      await handedBack(who, trip, layover);
      assert.deepEqual([await plan(who, trip), (await journey(who, layover)).trip], [[], null]);
    });

    it("B7 a layover on two flights is put into another trip by an edit: it leaves the flights with their trip, and no flight is said to be gone", async () => {
      const { who, trip, inbound, onward } = await traveller("bibi");
      const layover = await start(who, trip, inbound, onward);
      const other = await newTrip(who, [], { title: "Without flights", zone: LONDON });
      okay(await patch(who, `/airport/sessions/${layover}`, { tripId: other }));
      const s = await sessionRow(layover);
      assert.deepEqual([s.trip_id, s.arrival_segment_id, s.departure_segment_id, s.status], [other, null, null, "active"]);
      await handedOver(who, other, "Without flights", layover);
      await handedBack(who, trip, layover);
      assert.deepEqual([(await connections(who, trip)).connections.map((c: any) => c.session), await plan(who, trip)], [[null], []]);
      const j = await journey(who, layover);
      assert.deepEqual([j.placement.status, j.arrivalFlight, j.departureFlight], ["not_linked", null, null]);
      okay(await report(who, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.5) }));
      assert.deepEqual(await timesOf(layover), [h(-1), h(8)], "the flights of a trip that it is not in do not move it");
    });

    it("B8 the server believes the flights and not the request: each of these is refused and changes nothing", async () => {
      const { who, trip, inbound, onward } = await traveller("brit");
      const [stranger, friend] = [await db.seedUser("stranger"), await db.seedUser("friend")];
      await join(trip, friend);
      const theirs = await newTrip(stranger, [], { title: "Somebody else's trip" });
      const foreign = await byWayOfLondon(stranger, theirs, "QZSTRANGER");
      const mine = await newTrip(who, [], { title: "My other trip" });
      const elsewhere = await byWayOfLondon(who, mine, "QZOTHER");
      const late = await fly(friend, trip, ["SFO", -11, "LHR", 9], { bookingRef: "QZLATE" });
      const gone = await fly(friend, trip, ["LHR", -12, "EDI", 9.5], { bookingRef: "QZGONE" });
      const north = await fly(friend, trip, ["SFO", -11, "EDI", -0.5], { bookingRef: "QZNORTH" });
      const south = await fly(friend, trip, ["EDI", 8, "LHR", 9], { bookingRef: "QZSOUTH" });
      const layover = await type(who, { tripId: trip });
      const was = await stored(layover);
      for (const [what, body, ...statuses] of [
        ["no flight at all", { tripId: trip }, 400],
        ["no trip", { arrivalSegmentId: inbound.id, departureSegmentId: onward.id }, 400],
        ["the two the wrong way round", { tripId: trip, arrivalSegmentId: onward.id, departureSegmentId: inbound.id }],
        ["a flight that lands elsewhere, at an hour that would fit", { tripId: trip, arrivalSegmentId: north.id }],
        ["a flight that leaves from elsewhere, at an hour that would fit", { tripId: trip, departureSegmentId: south.id }],
        ["a flight that lands after the layover ends", { tripId: trip, arrivalSegmentId: late.id }],
        ["a flight that has already left", { tripId: trip, departureSegmentId: gone.id }],
        ["flights of another of her trips", { tripId: trip, arrivalSegmentId: elsewhere.inbound.id, departureSegmentId: elsewhere.onward.id }],
        ["a trip she is not on", { tripId: theirs, arrivalSegmentId: foreign.inbound.id, departureSegmentId: foreign.onward.id }, 403, 404],
        ["the flights of a trip she is not on, in her own", { tripId: trip, arrivalSegmentId: foreign.inbound.id, departureSegmentId: foreign.onward.id }],
        ["a flight that does not exist", { tripId: trip, arrivalSegmentId: randomUUID() }],
      ] as Array<[string, Record<string, unknown>, ...number[]]>) {
        refused(await attach(who, layover, body), what, ...statuses);
        assert.equal(await stored(layover), was, `${what}: nothing was written`);
      }
      refused(await attach(stranger, layover, { tripId: theirs, arrivalSegmentId: foreign.inbound.id, departureSegmentId: foreign.onward.id }), "somebody else's layover", 404);
      assert.equal(await stored(layover), was);
      assert.equal((await get(stranger, `/airport/sessions/${layover}/journey`)).status, 404);
      // The connection already has a layover of hers.
      const first = await start(who, trip, inbound, onward);
      refused(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }), "a connection that has its layover", 409);
      assert.equal(await stored(layover), was);
      // And one that is over cannot be attached to anything.
      okay(await finish(who, layover));
      const over = await stored(layover);
      okay(await finish(who, first));
      refused(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }), "a layover that is over");
      assert.equal(await stored(layover), over);
    });
  });

  describe("C. several layovers in one trip: New York, London, Dubai, Bangkok, and home by way of Hong Kong", () => {
    const title = "Bangkok the long way";
    let cy: PressedUser, trip = "";
    const flight: Record<string, any> = {};
    const layover: Record<string, string> = {};

    it("C1 however they were entered, each layover sits between the right two flights, and the stay in Bangkok is none", async () => {
      cy = await db.seedUser("cy");
      trip = await newTrip(cy, [], { title, zone: "Asia/Bangkok" });
      flight["home"] = await fly(cy, trip, ["HKG", 205, "JFK", 221], { bookingRef: "QZCYBK" });
      flight["toBangkok"] = await fly(cy, trip, ["DXB", 18.5, "BKK", 24.5], { bookingRef: "QZCYAA" });
      flight["toLondon"] = await fly(cy, trip, ["JFK", -8.5, "LHR", -1], { bookingRef: "QZCYAA" });
      flight["toHongKong"] = await fly(cy, trip, ["BKK", 196, "HKG", 199], { bookingRef: "QZCYBK" });
      flight["toDubai"] = await fly(cy, trip, ["LHR", 8, "DXB", 15], { bookingRef: "QZCYAA" });
      const c = await connections(cy, trip);
      assert.deepEqual(c.connections.map((x: any) => [x.airport, x.arrivalSegment.id, x.departureSegment.id, x.scheduledGapMinutes, x.session]), [
        ["LHR", flight["toLondon"].id, flight["toDubai"].id, 9 * 60, null],
        ["DXB", flight["toDubai"].id, flight["toBangkok"].id, 3.5 * 60, null],
        ["HKG", flight["toHongKong"].id, flight["home"].id, 6 * 60, null],
      ]);
    });

    it("C2 each is started on its own, and the trip hands over to the one that runs and to no other", async () => {
      layover["HKG"] = await start(cy, trip, flight["toHongKong"], flight["home"]);
      assert.deepEqual((await connections(cy, trip)).running.map((r: any) => [r.sessionId, r.handedOver]), [[layover["HKG"], false]], "it is not her layover yet");
      assert.equal((await today(cy, trip)).currentPlan, null);
      layover["LHR"] = await start(cy, trip, flight["toLondon"], flight["toDubai"]);
      await handedOver(cy, trip, title, layover["LHR"]);
      layover["DXB"] = await start(cy, trip, flight["toDubai"], flight["toBangkok"]);
      await handedOver(cy, trip, title, layover["LHR"]);
      const c = await connections(cy, trip);
      assert.deepEqual(c.connections.map((x: any) => [x.airport, x.session?.sessionId]), [["LHR", layover["LHR"]], ["DXB", layover["DXB"]], ["HKG", layover["HKG"]]]);
      assert.deepEqual(new Set(c.running.map((r: any) => `${r.iata} ${r.sessionId} ${r.handedOver}`)), new Set([`LHR ${layover["LHR"]} true`, `DXB ${layover["DXB"]} false`, `HKG ${layover["HKG"]} false`]));
    });

    it("C3 the plan has a row for each, on the day of its own airport", async () => {
      const shown = await timeline(cy, trip);
      const rows: any[] = [];
      for (const airport of ["LHR", "DXB", "HKG"]) {
        const row = await followed(layover[airport]!, trip, airport);
        assert.equal(onTimeline(shown, row.id)?.day, row.day, airport);
        rows.push(row);
      }
      assert.deepEqual(rows.map((r) => r.title), ["Layover in London (LHR)", "Layover in Dubai (DXB)", "Layover in Hong Kong (HKG)"]);
      assert.equal((await plan(cy, trip)).length, 3);
    });

    it("C4 the flight between two layovers moves both: the end of the one and the start of the other", async () => {
      okay(await report(cy, trip, flight["toDubai"], { estimatedDepartureLocal: typed("LHR", 9), estimatedArrivalLocal: typed("DXB", 16) }));
      assert.deepEqual(await timesOf(layover["LHR"]!), [h(-1), h(9)], "London ends later");
      assert.deepEqual(await timesOf(layover["DXB"]!), [h(16), h(18.5)], "Dubai begins later");
      assert.deepEqual(await timesOf(layover["HKG"]!), [h(199), h(205)], "Hong Kong is not touched");
      for (const airport of ["LHR", "DXB", "HKG"]) await followed(layover[airport]!, trip, airport);
      await handedOver(cy, trip, title, layover["LHR"]!);
    });

    it("C5 asked for the layover without naming one, the server means the one that runs and not the one that was started last", async () => {
      // The start page of the app, its safe return and Compass all begin with this question.
      assert.equal(okay(await get(cy, "/airport/sessions/active")).session.id, layover["LHR"]);
    });

    it("C6 when London is over the trip has its hands free, and the others wait for their day", async () => {
      okay(await finish(cy, layover["LHR"]!));
      await handedBack(cy, trip, layover["LHR"]!);
      const { running } = await connections(cy, trip);
      assert.deepEqual(new Set(running.map((r: any) => `${r.iata} ${r.handedOver}`)), new Set(["DXB false", "HKG false"]));
      assert.equal((await today(cy, trip)).currentPlan, null);
      for (const airport of ["DXB", "HKG"]) assert.equal((await followed(layover[airport]!, trip, airport)).status, "confirmed");
    });
  });

  describe("D. across midnight, time zones, the date line and a night on which the clocks change", () => {
    /** A trip whose own clock is far from the airport's, with a layover between two flights that are typed as the tickets show them. */
    async function night(name: string, zone: string, from: string, leaves: string, hub: string, lands: string, goes: string, to: string, arrives: string): Promise<{ who: PressedUser; trip: string; layover: string; connection: any; minutes: number }> {
      const who = await db.seedUser(name);
      const [a, b, c, d] = [instant(from, leaves), instant(hub, lands), instant(hub, goes), instant(to, arrives)];
      const trip = await newTrip(who, [], { title: name, zone, from: dayAt("UTC", a - 2 * DAY), to: dayAt("UTC", d + 2 * DAY) });
      const inbound = await flightAt(who, trip, [from, a, hub, b]);
      const onward = await flightAt(who, trip, [hub, c, to, d]);
      assert.deepEqual([ms(inbound.scheduledArrivalAt), ms(onward.scheduledDepartureAt)], [b, c], "the server reads the tickets as this file does");
      const found = (await connections(who, trip)).connections;
      assert.equal(found.length, 1, JSON.stringify(found.map((x: any) => x.airport)));
      const layover = await start(who, trip, inbound, onward);
      return { who, trip, layover, connection: found[0], minutes: (c - b) / MIN };
    }
    /** The length is what passes and not what the clocks say; the row stands on the airport's day; the layover's own page says the same. */
    async function stands(story: Awaited<ReturnType<typeof night>>, hub: string, lands: string, goes: string, minutes: number): Promise<any> {
      const { who, trip, layover, connection } = story;
      assert.equal(story.minutes, minutes, "the story is the one it means to be");
      assert.deepEqual([connection.airport, connection.scheduledGapMinutes], [hub, minutes]);
      assert.equal(Number((await sessionRow(layover)).layover_minutes), minutes);
      const row = await followed(layover, trip, hub);
      assert.equal(row.day, lands.slice(0, 10));
      assert.equal(onTimeline(await timeline(who, trip), row.id)?.day, lands.slice(0, 10), "and so it does in the timeline");
      const { localTimes } = okay(await get(who, `/airport/sessions/${layover}/overview`));
      assert.deepEqual([localTimes.arrivalDay, localTimes.arrivalLocal, localTimes.departureDay, localTimes.departureLocal], [lands.slice(0, 10), lands.slice(11), goes.slice(0, 10), goes.slice(11)]);
      const { running } = await connections(who, trip);
      assert.deepEqual(running.map((r: any) => [r.sessionId, r.timezone, r.handedOver]), [[layover, CLOCK[hub], false]]);
      return row;
    }
    /** The first of the coming days on which no clock changes in the night, here or there. */
    const soon = ((): string => {
      for (let day = dayAt("UTC", T0 + 4 * DAY); ; day = dayAfter(day, 1)) {
        const nights = [["JFK", day], ["SYD", dayAfter(day, 1)]] as const;
        if (nights.every(([airport, evening]) => instant(airport, `${dayAfter(evening, 1)}T06:10`) - instant(airport, `${evening}T23:40`) === 390 * MIN)) return day;
      }
    })();

    it("D1 lands at 23:40 and leaves at 06:10: one night, on the day it began at that airport", async () => {
      const [lands, goes] = [`${soon}T23:40`, `${dayAfter(soon, 1)}T06:10`];
      const story = await night("night_in_new_york", "Asia/Bangkok", "LHR", `${soon}T19:30`, "JFK", lands, goes, "SFO", `${dayAfter(soon, 1)}T09:30`);
      const row = await stands(story, "JFK", lands, goes, 390);
      assert.notEqual(row.day, dayAt("UTC", ms(row.starts_at)), "in Greenwich it was already tomorrow");
      assert.notEqual(row.day, dayAt("Asia/Bangkok", ms(row.starts_at)), "and on the trip's own clock too");
    });

    it("D2 over the date line to Honolulu: it leaves Auckland and lands on a morning that was, by the clocks, before it left", async () => {
      const [leaves, lands, goes] = [`${soon}T21:15`, `${soon}T06:45`, `${soon}T20:30`];
      assert.ok(instant("HNL", lands) > instant("AKL", leaves) && lands < leaves);
      const story = await night("auckland_to_honolulu", "Pacific/Auckland", "AKL", leaves, "HNL", lands, goes, "LAX", `${dayAfter(soon, 1)}T04:00`);
      const row = await stands(story, "HNL", lands, goes, 825);
      assert.notEqual(row.day, dayAt("Pacific/Auckland", ms(row.starts_at)), "in Auckland it was the next day");
    });

    it("D3 and the other way: a night in Sydney after a day that never was, then on to Auckland", async () => {
      const next = dayAfter(soon, 1);
      const [lands, goes] = [`${next}T19:40`, `${dayAfter(next, 1)}T06:10`];
      const story = await night("honolulu_to_sydney", "Pacific/Honolulu", "HNL", `${soon}T12:30`, "SYD", lands, goes, "AKL", `${dayAfter(next, 1)}T11:20`);
      const row = await stands(story, "SYD", lands, goes, 630);
      assert.notEqual(row.day, dayAt("Pacific/Honolulu", ms(row.starts_at)), "in Honolulu it was still the day before");
    });

    it("D4 on a night on which the clocks change the layover is as long as it lasts, an hour less in the one and an hour more in the other", async () => {
      /** The next two nights, after the coming days, on which the clocks of that airport change, and by how much. */
      const changes = (airport: string): Array<{ evening: string; by: number }> => {
        const offset = (at: number): number => ms(`${wall(CLOCK[airport]!, at)}:00Z`) - Math.floor(at / MIN) * MIN;
        const found: Array<{ evening: string; by: number }> = [];
        for (let at = Math.ceil((T0 + 3 * DAY) / H) * H; found.length < 2; at += H) {
          const by = offset(at + H) - offset(at);
          if (by !== 0) found.push({ evening: dayAfter(dayAt(CLOCK[airport]!, at), -1), by: by / MIN });
          assert.ok(at < T0 + 400 * DAY, `the clocks at ${airport} do not change`);
        }
        return found;
      };
      const seen: number[] = [];
      for (const [hub, from, to] of [["LHR", "JFK", "EDI"], ["SYD", "AKL", "AKL"]] as const) for (const { evening, by } of changes(hub)) {
        const [lands, goes] = [`${evening}T23:40`, `${dayAfter(evening, 1)}T06:10`];
        const [leaves, arrives] = [wall(CLOCK[from]!, instant(hub, lands) - 7 * H), wall(CLOCK[to]!, instant(hub, goes) + 3 * H)];
        const story = await night(`the_clocks_change_at_${hub}_by_${by}`, "Asia/Dubai", from, leaves, hub, lands, goes, to, arrives);
        await stands(story, hub, lands, goes, 390 - by);
        seen.push(390 - by);
      }
      assert.deepEqual([...seen].sort(), [330, 330, 450, 450], "one of each at both airports");
    });
  });

  describe("E. three on the trip: two with a layover on the same flights, one without", () => {
    const title = "Three in Edinburgh";
    let ada: PressedUser, ben: PressedUser, cleo: PressedUser, trip = "", inbound: any, onward: any, adas = "", bens = "";

    it("E1 both start the layover on the same two flights, and the plan takes both", async () => {
      ada = await db.seedUser("ada"); ben = await db.seedUser("ben"); cleo = await db.seedUser("cleo");
      trip = await newTrip(ada, [ben, cleo], { title, zone: LONDON });
      ({ inbound, onward } = await byWayOfLondon(ada, trip, "QZADAQ"));
      await fly(ben, trip, ["BKK", 196, "HKG", 199], { bookingRef: "QZBENQ" });
      await fly(cleo, trip, ["HKG", 205, "JFK", 221], { bookingRef: "QZCLEO" });
      adas = await start(ada, trip, inbound, onward);
      bens = await start(ben, trip, inbound, onward);
      assert.notEqual(adas, bens);
      for (const [who, layover] of [[ada, adas], [ben, bens]] as const) {
        const row = await followed(layover, trip);
        assert.deepEqual([row.creator_id, row.location_is_private, row.plan_scope, row.status], [who.id, true, "solo", "confirmed"]);
      }
    });

    it("E2 each of the two is handed over to their own layover and to nobody else's; the third to none", async () => {
      await handedOver(ada, trip, title, adas);
      await handedOver(ben, trip, title, bens);
      for (const [who, own, other] of [[ada, adas, bens], [ben, bens, adas], [cleo, null, adas], [cleo, null, bens]] as const) {
        const c = await connections(who, trip);
        assert.deepEqual(c.running.map((r: any) => r.sessionId), own ? [own] : [], who.handle);
        assert.deepEqual(c.connections.filter((x: any) => x.airport === "LHR").map((x: any) => x.session?.sessionId ?? null), [own], who.handle);
        assert.equal((await get(who, `/airport/sessions/${other}/journey`)).status, 404, `${who.handle} asks for somebody else's`);
        const [mine, theirs] = [own ? await rowOf(own, trip) : null, await rowOf(other, trip)];
        assert.equal((await today(who, trip)).currentPlan?.id ?? null, mine?.id ?? null, `${who.handle}: what is going on now is theirs or nothing`);
        // Of somebody else's: that the time is taken, and nothing that would say by what.
        const slot = (await plan(who, trip)).find((i) => i.id === theirs.id);
        assert.deepEqual(
          [slot?.title, slot?.sourceType, slot?.sourceId, slot?.category, slot?.locationName, slot?.notes, slot?.creatorId, ms(slot?.startsAt)],
          ["Private plan", "manual", null, "other", null, null, theirs.creator_id, ms(theirs.starts_at)],
        );
        const placed = onTimeline(await timeline(who, trip), theirs.id)?.item;
        assert.deepEqual([placed?.title, placed?.sourceType, placed?.sourceId, placed?.category], ["Private plan", "manual", null, "other"]);
      }
    });

    it("E3 the map shows the traveller their own layover and nobody else's", async () => {
      const [ofAda, ofBen] = [[adas, (await rowOf(adas, trip)).id], [bens, (await rowOf(bens, trip)).id]];
      for (const [who, mine, others] of [[ada, ofAda, ofBen], [ben, ofBen, ofAda], [cleo, null, [...ofAda, ...ofBen]]] as const) {
        const map = await get(who, `/trips/${trip}/map-projection`);
        okay(map);
        for (const id of others) assert.ok(!map.raw.includes(id), `${who.handle} finds somebody else's layover on the map`);
        if (mine) assert.ok(mine.some((id) => map.raw.includes(id)), `${who.handle} does not find their own layover on the map`);
      }
    });

    it("E4 no answer about the trip or a layover tells anybody the booking reference or the session of somebody else", async () => {
      const broken: string[] = [], references: string[] = [];
      const read = async (who: PressedUser, path: string): Promise<Reply> => {
        const r = await get(who, path);
        if (r.status >= 500) broken.push(`${who.handle} ${path} ${r.status} ${r.raw.slice(0, 160)}`);
        return r;
      };
      for (const [who, own] of [[ada, adas], [ben, bens], [cleo, null]] as const) {
        for (const path of tripReads()) await read(who, path.replace(":tripId", trip));
        for (const path of ["/trips/me", "/trips/active", "/trips/upcoming", "/airport/sessions", "/airport/sessions/active"]) await read(who, path);
        for (const layover of [adas, bens]) for (const path of layoverReads()) {
          const r = await read(who, path.replace(":id", layover));
          if (layover !== own && /\/(journey|overview|safety|stops)$/.test(path)) assert.equal(r.status, 404, `${who.handle} asks for somebody else's ${path}`);
        }
        for (const f of okay(await get(who, `/trips/${trip}/flight-segments`)).segments) references.push(`${f.createdBy === who.id ? "own" : "other"} ${f.bookingRef !== null}`);
      }
      assert.deepEqual([...leaks], []);
      assert.deepEqual(references.sort(), [...Array(8).fill("other false"), ...Array(4).fill("own true")], "a booking reference goes to the one who entered the flight");
      assert.deepEqual(broken, [], "and none of these answers breaks while a layover runs");
    });

    it("E5 the third is not told that somebody has a layover: they read of layovers what they read on a trip that has none", async () => {
      const quiet = await newTrip(ada, [ben, cleo], { title, zone: LONDON });
      await byWayOfLondon(ada, quiet, "QZADAR");
      await fly(ben, quiet, ["BKK", 196, "HKG", 199], { bookingRef: "QZBENR" });
      await fly(cleo, quiet, ["HKG", 205, "JFK", 221], { bookingRef: "QZCLER" });
      for (const path of tripReads()) {
        const [here, there] = [await settled(cleo, path.replace(":tripId", trip)), await settled(cleo, path.replace(":tripId", quiet))];
        assert.equal(here.status, there.status, path);
        assert.deepEqual(mentions(here.body), mentions(there.body), path);
      }
      // The stored picture of the trip as well: it keeps what the rows were when they were written.
      const { version } = await only(`SELECT version::int AS version FROM public.trips WHERE id = '${trip}'`);
      await db.query(`SELECT public.trip_snapshot_write('${trip}', ${version})`);
      const kept = await get(cleo, `/trips/${trip}/snapshots/latest`);
      okay(kept);
      assert.doesNotMatch(kept.raw, /layover/i);
      const plans = Object.values(kept.body.snapshot.plans ?? {}) as any[];
      assert.ok(plans.length >= 2 && plans.every((p) => p.plan_scope !== "solo"), `a plan "for one person alone" can only be a layover: ${JSON.stringify(plans)}`);
    });

    it("E6 the third can plan during it, and past its end, and hears nothing of what else is there", async () => {
      for (const [name, from, to] of [["Tea in the garden", 3, 4.5], ["A play at the castle", 7, 9.5]] as const) {
        const made = okay(await post(cleo, `/trips/${trip}/plan/items`, { title: name, category: "dining", status: "confirmed", dayDate: dayAt(LONDON, h(from)), startsAt: iso(h(from)), endsAt: iso(h(to)) }), 201);
        const row = await planRow(made.id);
        assert.deepEqual([row.title, row.creator_id, row.status, row.removed_at], [name, cleo.id, "confirmed", null]);
        assert.doesNotMatch(JSON.stringify(made), /conflict|overlap/i);
        const [shown, listed] = [await timeline(cleo, trip), (await plan(cleo, trip)).find((i) => i.id === made.id)];
        assert.ok(!shown.atRiskPlanIds.includes(made.id), `somebody else's layover does not put it at risk: ${name}`);
        assert.ok(!listed.warnings.includes("time_overlap"), `nor does it warn her of it: ${name}`);
        okay(await remove(cleo, `/trips/${trip}/plan/items/${made.id}`), 204);
      }
    });

    it("E7 a traveller's own layover holds a meal in the city; a plan that outlasts it is a conflict, and said to be one", async () => {
      const add = (name: string, from: number, to: number): Promise<Reply> =>
        post(ada, `/trips/${trip}/plan/items`, { title: name, category: "dining", status: "confirmed", dayDate: dayAt(LONDON, h(from)), startsAt: iso(h(from)), endsAt: iso(h(to)) });
      const lunch = okay(await add("Lunch by the river", 3, 4.5), 201);
      const own = await rowOf(adas, trip);
      const shown = await timeline(ada, trip);
      for (const id of [lunch.id, own.id]) assert.ok(!shown.atRiskPlanIds.includes(id), "part of the layover, not a conflict with it");
      for (const i of (await plan(ada, trip)).filter((x) => [lunch.id, own.id].includes(x.id))) assert.ok(!i.warnings.includes("time_overlap"), i.title);
      await conflictSaid(ada, trip, own.id, await add("A play that ends too late", 5.5, 11));
      okay(await remove(ada, `/trips/${trip}/plan/items/${lunch.id}`), 204);
    });

    it("E8 a delay that one of them reports moves that person's layover; the other is told that flight and layover disagree, and can take it over", async () => {
      const said = await report(ben, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.5) });
      okay(said);
      assert.deepEqual(said.body.outcome.sessions.map((s: any) => s.sessionId), [bens]);
      assert.deepEqual([await timesOf(bens), await timesOf(adas)], [[h(-0.5), h(8)], [h(-1), h(8)]]);
      await handedOver(ben, trip, title, bens);
      await handedOver(ada, trip, title, adas);
      const j = await journey(ada, adas);
      assert.equal(j.agreement.inSync, false);
      assert.deepEqual([ms(j.agreement.arrival?.flight), ms(j.agreement.arrival?.layover)], [h(-0.5), h(-1)], "both times are said");
      assert.equal((await journey(ben, bens)).agreement.inSync, true);
      okay(await attach(ada, adas, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      assert.deepEqual(await timesOf(adas), [h(-0.5), h(8)]);
      assert.equal((await journey(ada, adas)).agreement.inSync, true);
      await handedOver(ada, trip, title, adas);
      assert.deepEqual(await timesOf(bens), [h(-0.5), h(8)], "his is as it was");
    });

    it("E9 a change of somebody else's flight through the trip's commands does not hand over its booking reference", async () => {
      for (const [kind, payload] of [
        ["SET_TRANSPORT_STATE", { segment_id: onward.id, state: "booked" }],
        ["UPDATE_TRANSPORT_SEGMENT", { segment_id: onward.id, patch: { party_size: 3 } }],
      ] as const) await command(ben, trip, kind, payload);
      assert.deepEqual([...leaks], []);
    });

    it("E10 whoever touches the slot of somebody else's layover can change nothing about it, and learns nothing by it", async () => {
      // Ada is the trip's host and may otherwise change every plan in it; Cleo may change her own.
      for (const [who, layover, words] of [
        [ada, bens, /^Only the person who added this (private )?plan can /], [cleo, bens, /./], [cleo, adas, /./],
      ] as const) {
        const { say, away } = changesOf(who, trip, await rowOf(layover, trip)), was = await stored(layover);
        for (const [what, change] of [...say, ...away]) {
          const r = await change();
          assert.deepEqual([r.status, r.body?.error, words.test(r.body?.message)], [403, "forbidden", true], `${who.handle}, ${what}: ${r.status} ${r.raw.slice(0, 300)}`);
          assert.deepEqual(mentions(r.body), [], `${who.handle}, ${what}`);
          assert.equal(await stored(layover), was, `${who.handle}, ${what}: nothing was written`);
        }
      }
      assert.deepEqual([...leaks], []);
      await handedOver(ada, trip, title, adas);
      await handedOver(ben, trip, title, bens);
    });

    it("E11 one of them finishes: only that person's hand-over ends", async () => {
      okay(await finish(ben, bens));
      await handedBack(ben, trip, bens);
      await handedOver(ada, trip, title, adas);
      assert.deepEqual([...leaks], []);
    });
  });

  describe("E, on other clocks. the hours of a plan are typed, those of a layover are instants", () => {
    // The plan keeps the hour that a person typed as its digits. Compared as they are stored, a dinner at the layover's own city
    // would lie ten hours off, on either side of Greenwich.
    for (const [hub, from, to] of [["HNL", "SYD", "LAX"], ["SYD", "HNL", "AKL"]] as const) {
      it(`E12 at ${hub} a meal inside the layover is part of it, and a plan that outlasts it is said to be in conflict`, async () => {
        const day = dayAt("UTC", T0 + 5 * DAY);
        const zone = CLOCK[hub]!;
        const who = await db.seedUser(`meal_${hub.toLowerCase()}`);
        const [lands, goes] = [instant(hub, `${day}T08:00`), instant(hub, `${day}T20:00`)];
        const trip = await newTrip(who, [], { title: `A day in ${hub}`, zone });
        const inbound = await flightAt(who, trip, [from, lands - 10 * H, hub, lands]);
        const onward = await flightAt(who, trip, [hub, goes, to, goes + 6 * H]);
        const row = await followed(await start(who, trip, inbound, onward), trip, hub);
        const add = (name: string, starts: string, ends: string): Promise<Reply> =>
          post(who, `/trips/${trip}/plan/items`, { title: name, category: "dining", status: "confirmed", dayDate: day, startsAt: `${day}T${starts}:00`, endsAt: `${day}T${ends}:00` });
        for (const [name, starts, ends] of [["Breakfast on the beach", "08:30", "10:00"], ["Lunch on the beach", "12:00", "13:00"], ["Dinner on the beach", "17:00", "19:30"]] as const) {
          const meal = okay(await add(name, starts, ends), 201);
          const shown = await timeline(who, trip);
          assert.ok(!shown.atRiskPlanIds.includes(meal.id) && !shown.atRiskPlanIds.includes(row.id), `${name} is part of the layover`);
        }
        await conflictSaid(who, trip, row.id, await add("A night show", "19:45", "22:00"));
      });
    }
  });

  describe("F. the part of the trip: legs", () => {
    const title = "Edinburgh by legs";
    let fay: PressedUser, gus: PressedUser, trip = "", inbound: any, onward: any, layover = "";
    let home = "", london = "", edinburgh = "", whole = "", first = "", second = "", back = "";
    /** A stage in a city that the server does not know, unless one is named. */
    const stage = async (who: PressedUser, t: string, sequence: number, kind: string, zone: string, city: string = randomUUID()): Promise<string> =>
      okay(await command(who, t, "ADD_STAGE", { stage_type: kind, timezone: zone, sequence, city_id: city })).result.id;
    const leg = async (who: PressedUser, t: string, from: string, to: string): Promise<string> =>
      okay(await command(who, t, "ADD_LEG", { leg_type: "flight", from_stage_id: from, to_stage_id: to })).result.id;
    const onLeg = async (flight: any, legId: string | null): Promise<void> => {
      const { ok, segment } = okay(await put(fay, `/trips/${trip}/flight-segments/${flight.id}/leg`, { legId }));
      assert.deepEqual([ok, segment.id, segment.legId], [true, flight.id, legId]);
      assert.equal((await flightRow(flight.id)).leg_id, legId);
    };
    /** Where the layover sits: the connection, the trip's list of what runs and the layover itself have to say the same. */
    async function sits(status: string, arrival: string | null, departure: string | null, stageId: string | null): Promise<void> {
      const c = await connections(fay, trip);
      const said = [c.connections[0].placement, c.running[0].placement, (await journey(fay, layover)).placement];
      for (const p of said) {
        assert.deepEqual([p.status, p.arrivalLeg?.id ?? null, p.departureLeg?.id ?? null, p.stageId], [status, arrival, departure, stageId]);
        assert.deepEqual(p, said[0]);
      }
    }

    it("F1 the whole way is one leg flown with a connection: that leg hands over to the layover", async () => {
      fay = await db.seedUser("fay"); gus = await db.seedUser("gus");
      trip = await newTrip(fay, [gus], { title, zone: LONDON });
      ({ inbound, onward } = await byWayOfLondon(fay, trip, "QZFAYQ"));
      home = await stage(fay, trip, 1, "city", CLOCK["SFO"]!);
      london = await stage(fay, trip, 2, "layover", LONDON);
      edinburgh = await stage(fay, trip, 3, "city", LONDON);
      whole = await leg(fay, trip, home, edinburgh);
      layover = await start(fay, trip, inbound, onward);
      await sits("no_leg", null, null, null);
      await onLeg(inbound, whole);
      await sits("one_leg", whole, null, null);
      await onLeg(onward, whole);
      await sits("within_leg", whole, whole, null);
      const { legs } = await connections(fay, trip);
      assert.deepEqual(legs.map((l: any) => Object.keys(l).sort()), [["endsAt", "fromLabel", "fromStageId", "id", "legType", "startsAt", "toLabel", "toStageId"]]);
      assert.deepEqual([legs[0].id, legs[0].legType, legs[0].fromStageId, legs[0].toStageId], [whole, "flight", home, edinburgh]);
      await handedOver(fay, trip, title, layover);
    });

    it("F2 two legs that meet at London: the layover is what lies between them", async () => {
      first = await leg(fay, trip, home, london);
      second = await leg(fay, trip, london, edinburgh);
      await onLeg(inbound, first);
      await onLeg(onward, second);
      await sits("between_legs", first, second, london);
      assert.equal((await connections(fay, trip)).legs.length, 3);
    });

    it("F3 two legs that do not meet are said to disagree", async () => {
      back = await leg(fay, trip, edinburgh, home);
      await onLeg(onward, back);
      await sits("legs_disagree", first, back, null);
      await onLeg(inbound, whole);
      await sits("between_legs", whole, back, edinburgh); // they join, though not where the plane lands: a leg is what the crew says it is
      await onLeg(inbound, first);
    });

    it("F4 a flight is taken off its leg, and a leg can be taken away under it", async () => {
      await onLeg(onward, null);
      await sits("one_leg", first, null, null);
      okay(await command(fay, trip, "REMOVE_LEG", { leg_id: first }));
      assert.equal((await flightRow(inbound.id)).leg_id, null);
      await sits("no_leg", null, null, null);
      await handedOver(fay, trip, title, layover);
    });

    it("F5 a leg of another trip is refused at every door", async () => {
      const other = await newTrip(fay, [], { title: "Another trip of hers" });
      const [a, b] = [await stage(fay, other, 1, "city", LONDON), await stage(fay, other, 2, "city", LONDON)];
      const foreign = await leg(fay, other, a, b);
      await onLeg(inbound, whole);
      const unchanged = async (what: string): Promise<void> => {
        assert.deepEqual([(await flightRow(inbound.id)).leg_id, (await flightRow(onward.id)).leg_id], [whole, null], what);
        assert.equal(Number((await only(`SELECT count(*)::int AS n FROM public.trip_transport_segments WHERE trip_id = '${trip}'`)).n), 2, what);
      };
      for (const legId of [foreign, randomUUID()]) {
        refused(await put(fay, `/trips/${trip}/flight-segments/${inbound.id}/leg`, { legId }), "PUT …/leg", 404);
        await unchanged("PUT …/leg");
        refused(await post(fay, `/trips/${trip}/flight-segments`, { flight: "BA9", departureAirport: "LHR", arrivalAirport: "EDI", departureLocal: typed("LHR", 8), arrivalLocal: typed("EDI", 9.5), legId }), "a new flight", 404);
        await unchanged("a new flight");
        refused(await command(fay, trip, "ADD_TRANSPORT_SEGMENT", { mode: "train", leg_id: legId }), "ADD_TRANSPORT_SEGMENT");
        await unchanged("ADD_TRANSPORT_SEGMENT");
        for (const flight of [inbound, onward]) {
          refused(await command(fay, trip, "UPDATE_TRANSPORT_SEGMENT", { segment_id: flight.id, patch: { leg_id: legId } }), "UPDATE_TRANSPORT_SEGMENT");
          await unchanged("UPDATE_TRANSPORT_SEGMENT");
        }
      }
      await sits("one_leg", whole, null, null);
    });

    it("F6 who may, and what: a member of the crew; a flight of this trip; a leg or none", async () => {
      const stranger = await db.seedUser("not_on_it");
      const path = `/trips/${trip}/flight-segments/${inbound.id}/leg`;
      refused(await put(stranger, path, { legId: null }), "not on the trip", 403, 404);
      refused(await put(fay, `/trips/${trip}/flight-segments/${randomUUID()}/leg`, { legId: whole }), "no such flight", 404);
      refused(await put(fay, path, { legId: "London" }), "not an id", 400);
      refused(await put(fay, path, {}), "says nothing", 400);
      assert.equal((await flightRow(inbound.id)).leg_id, whole);
      // The same request sent again is one change.
      const version = async (): Promise<number> => Number((await only(`SELECT version FROM public.trips WHERE id = '${trip}'`)).version);
      const was = await version();
      for (let i = 0; i < 2; i++) okay(await put(fay, path, { legId: null }, "one-leg-key"));
      assert.equal(await version(), was + 1);
      assert.equal((await flightRow(inbound.id)).leg_id, null);
    });

    it("F7 a leg is called by its cities where they are known and by the kind of stage where they are not; a layover with one flight sits at that flight's leg", async () => {
      const who = await db.seedUser("flo"), city = randomUUID();
      await db.exec(`INSERT INTO public.canonical_locations (id, kind, name, normalized_name, display_name) VALUES ('${city}', 'city', 'Quokkaville', 'quokkaville', 'Quokkaville, Nowhere')`);
      const t = await newTrip(who, [], { title: "Named legs", zone: LONDON });
      const flights = await byWayOfLondon(who, t, "QZFLOQ");
      const named = await leg(who, t, await stage(who, t, 1, "layover", LONDON), await stage(who, t, 2, "city", LONDON, city));
      okay(await put(who, `/trips/${t}/flight-segments/${flights.onward.id}/leg`, { legId: named }));
      const typedOne = await type(who, { tripId: t });
      okay(await attach(who, typedOne, { tripId: t, departureSegmentId: flights.onward.id }));
      const [{ legs, running }, { placement }] = [await connections(who, t), await journey(who, typedOne)];
      assert.deepEqual(legs.map((l: any) => [l.id, l.fromLabel, l.toLabel]), [[named, "layover", "Quokkaville"]]);
      assert.deepEqual(placement, { status: "one_leg", arrivalLeg: null, departureLeg: legs[0], stageId: null });
      assert.deepEqual(running[0].placement, placement);
      await handedOver(who, t, "Named legs", typedOne);
    });
  });

  describe("G. a flight is removed, changed or cancelled while the layover runs", () => {
    /** Hana's trip. Ivo entered the flights and is on them; Jo is on the trip and has nothing to do with them. */
    async function crew(title: string): Promise<{ hana: PressedUser; ivo: PressedUser; jo: PressedUser; trip: string; inbound: any; onward: any; layover: string }> {
      const [hana, ivo, jo] = [await db.seedUser("hana"), await db.seedUser("ivo"), await db.seedUser("jo")];
      const trip = await newTrip(hana, [ivo, jo], { title, zone: LONDON });
      const { inbound, onward } = await byWayOfLondon(ivo, trip, `QZ${flightNumber}IVO`);
      return { hana, ivo, jo, trip, inbound, onward, layover: await start(ivo, trip, inbound, onward) };
    }
    const flightPath = (trip: string, flight: any): string => `/trips/${trip}/flight-segments/${flight.id}`;

    it("G1 somebody who only travels along can neither remove nor change the flight, at any door", async () => {
      const { ivo, jo, trip, inbound, onward, layover } = await crew("Hands off");
      const outsider = await db.seedUser("outsider");
      const was = [await flightRow(inbound.id), await flightRow(onward.id)];
      const left = await stored(layover);
      const untouched = async (what: string): Promise<void> => {
        assert.deepEqual([await flightRow(inbound.id), await flightRow(onward.id)], was, what);
        assert.equal(await stored(layover), left, what);
      };
      for (const who of [jo, outsider]) {
        refused(await remove(who, flightPath(trip, inbound)), "DELETE", 403, ...(who === outsider ? [404] : []));
        await untouched("DELETE");
        refused(await patch(who, flightPath(trip, onward), { departureLocal: typed("LHR", 8.5), arrivalLocal: typed("EDI", 10) }), "PATCH", 403, ...(who === outsider ? [404] : []));
        await untouched("PATCH");
      }
      refused(await command(jo, trip, "REMOVE_TRANSPORT_SEGMENT", { segment_id: inbound.id }), "REMOVE_TRANSPORT_SEGMENT");
      await untouched("REMOVE_TRANSPORT_SEGMENT");
      refused(await command(jo, trip, "UPDATE_TRANSPORT_SEGMENT", { segment_id: onward.id, patch: { planned_departure_at: iso(h(8.5)), planned_arrival_at: iso(h(10)) } }), "UPDATE_TRANSPORT_SEGMENT");
      await untouched("UPDATE_TRANSPORT_SEGMENT");
      await handedOver(ivo, trip, "Hands off", layover);
    });

    it("G2 the trip's host removes a flight: the layover goes on, and says that a flight is gone", async () => {
      const { hana, ivo, trip, inbound, onward, layover } = await crew("The host tidies up");
      const answer = okay(await remove(hana, flightPath(trip, inbound)));
      assert.deepEqual([answer.ok, answer.removed, answer.layoversUnlinked], [true, true, 0], "she has none; that somebody else has one is not hers to hear, not even as a number");
      assert.equal(await flightRow(inbound.id), undefined);
      const s = await sessionRow(layover);
      assert.deepEqual([s.status, s.trip_id, s.arrival_segment_id, s.departure_segment_id], ["active", trip, null, onward.id]);
      assert.deepEqual(await timesOf(layover), [h(-1), h(8)], "he is still in London");
      await handedOver(ivo, trip, "The host tidies up", layover);
      const j = await journey(ivo, layover);
      assert.deepEqual([j.placement.status, j.arrivalFlight, j.departureFlight?.id], ["flight_removed", null, onward.id]);
      const c = await connections(ivo, trip);
      assert.deepEqual([c.connections, c.running[0].placement.status], [[], "flight_removed"]);
      assert.deepEqual((await connections(hana, trip)).running, [], "the host is not told whose");
      refused(await remove(hana, flightPath(trip, inbound)), "a flight that is gone", 404);
    });

    it("G3 so can whoever entered it, and a co-host", async () => {
      const { ivo, trip, inbound, onward, layover } = await crew("His own flights");
      const lee = await db.seedUser("lee");
      await join(trip, lee, "co_host");
      for (const [who, flight, unlinked] of [[ivo, onward, 1], [lee, inbound, 0]] as const) {
        const answer = okay(await remove(who, flightPath(trip, flight)));
        assert.deepEqual([answer.ok, answer.removed, answer.layoversUnlinked], [true, true, unlinked], who.handle);
      }
      const s = await sessionRow(layover);
      assert.deepEqual([s.status, s.arrival_segment_id, s.departure_segment_id], ["active", null, null]);
      const j = await journey(ivo, layover);
      assert.deepEqual([j.trip, j.placement.status, j.arrivalFlight, j.departureFlight], [{ id: trip, title: "His own flights" }, "flight_removed", null, null]);
      await handedOver(ivo, trip, "His own flights", layover);
    });

    it("G4 the booked times are changed: whoever changes them is followed by their own layover and its row; another traveller's agrees, or says that it does not", async () => {
      const { hana, ivo, trip, inbound, onward, layover } = await crew("Rebooked");
      const answer = okay(await patch(ivo, flightPath(trip, inbound), { arrivalLocal: typed("LHR", -0.25) }));
      assert.deepEqual([answer.ok, answer.segment.id, ms(answer.segment.scheduledArrivalAt), answer.layovers], [true, inbound.id, h(-0.25), { updated: 1, notUpdated: 0 }]);
      assert.equal(ms((await flightRow(inbound.id)).planned_arrival_at), h(-0.25));
      assert.deepEqual(await timesOf(layover), [h(-0.25), h(8)]);
      await handedOver(ivo, trip, "Rebooked", layover);
      // The host changes the other one. She has no layover, and is not told that he has.
      const byHost = okay(await patch(hana, flightPath(trip, onward), { departureLocal: typed("LHR", 8.5), arrivalLocal: typed("EDI", 10) }));
      assert.deepEqual([byHost.layovers, byHost.segment.bookingRef, ms(byHost.segment.scheduledDepartureAt)], [{ updated: 0, notUpdated: 0 }, null, h(8.5)]);
      const [[, leaves], { agreement }] = [await timesOf(layover), await journey(ivo, layover)];
      if (leaves === h(8.5)) assert.equal(agreement.inSync, true);
      else assert.deepEqual([agreement.inSync, ms(agreement.departure?.flight), ms(agreement.departure?.layover)], [false, h(8.5), leaves], "he is told both times");
      await handedOver(ivo, trip, "Rebooked", layover);
      okay(await attach(ivo, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      assert.deepEqual(await timesOf(layover), [h(-0.25), h(8.5)], "and can take the new one over");
      assert.equal((await journey(ivo, layover)).agreement.inSync, true);
      await handedOver(ivo, trip, "Rebooked", layover);
      assert.equal((await connections(ivo, trip)).connections[0].scheduledGapMinutes, 8.75 * 60);
    });

    it("G5 a booking that cannot be is refused; one that no longer leaves room for the layover is said", async () => {
      const { ivo, trip, inbound, onward, layover } = await crew("No room");
      const [flight, was] = [await flightRow(onward.id), await stored(layover)];
      for (const [what, body] of [
        ["it lands before it leaves", { departureLocal: typed("LHR", 9), arrivalLocal: typed("LHR", -0.5) }],
        ["nothing is changed", {}],
        ["not a time", { departureLocal: "tomorrow" }],
        ["something else than the times", { departureLocal: typed("LHR", 8.5), bookingRef: "QZNOTHERE" }],
      ] as Array<[string, Record<string, unknown>]>) {
        refused(await patch(ivo, flightPath(trip, onward), body), what, 400);
        assert.deepEqual(await flightRow(onward.id), flight, what);
        assert.equal(await stored(layover), was, what);
      }
      // The first flight is now booked to land after the second leaves.
      const answer = okay(await patch(ivo, flightPath(trip, inbound), { arrivalLocal: typed("LHR", 9) }));
      assert.deepEqual(answer.layovers, { updated: 0, notUpdated: 1 });
      assert.equal(ms((await flightRow(inbound.id)).planned_arrival_at), h(9));
      assert.deepEqual(await timesOf(layover), [h(-1), h(8)], "a layover cannot end before it begins");
      await followed(layover, trip);
      const { agreement } = await journey(ivo, layover);
      assert.deepEqual([agreement.inSync, ms(agreement.arrival?.flight), ms(agreement.arrival?.layover)], [false, h(9), h(-1)]);
    });

    it("G6 what he tells the layover himself and the flight does not follow is said: another hour typed by hand, and a new booking", async () => {
      const { ivo, trip, onward, layover } = await crew("Another flight");
      for (const [what, tell, leaves] of [
        ["another hour typed by hand", () => patch(ivo, `/airport/sessions/${layover}`, { departureTime: iso(h(9)) }), 9],
        ["a new booking", () => post(ivo, `/airport/sessions/${layover}/disruption`, { kind: "rebooking_confirmed", newDepartureTime: iso(h(9.75)) }), 9.75],
      ] as Array<[string, () => Promise<Reply>, number]>) {
        okay(await tell());
        assert.deepEqual(await timesOf(layover), [h(-1), h(leaves)], what);
        assert.equal(ms((await flightRow(onward.id)).planned_departure_at), h(8), `${what}: the booked flight is not changed`);
        const { agreement } = await journey(ivo, layover);
        assert.deepEqual([agreement.inSync, ms(agreement.departure?.flight), ms(agreement.departure?.layover)], [false, h(8), h(leaves)], what);
        await handedOver(ivo, trip, "Another flight", layover);
      }
    });

    it("G7 the same changes sent through the trip's commands reach the layover too", async () => {
      const { ivo, trip, inbound, onward, layover } = await crew("By command");
      okay(await command(ivo, trip, "UPDATE_TRANSPORT_SEGMENT", { segment_id: inbound.id, patch: { planned_arrival_at: iso(h(-0.25)) } }));
      assert.equal(ms((await flightRow(inbound.id)).planned_arrival_at), h(-0.25));
      const [[lands], { agreement }] = [await timesOf(layover), await journey(ivo, layover)];
      if (lands === h(-0.25)) assert.equal(agreement.inSync, true);
      else assert.deepEqual([agreement.inSync, ms(agreement.arrival?.flight), ms(agreement.arrival?.layover)], [false, h(-0.25), lands]);
      await handedOver(ivo, trip, "By command", layover);
      okay(await command(ivo, trip, "SET_TRANSPORT_STATE", { segment_id: onward.id, state: "cancelled" }));
      const [c] = (await connections(ivo, trip)).connections;
      assert.equal(c.missedConnection.risk, "missed", "the trip says that the connection is gone");
      assert.equal((await journey(ivo, layover)).departureFlight.status, "cancelled", "and so does the layover");
      await handedOver(ivo, trip, "By command", layover);
      okay(await command(ivo, trip, "REMOVE_TRANSPORT_SEGMENT", { segment_id: inbound.id }));
      const j = await journey(ivo, layover);
      assert.deepEqual([j.placement.status, j.arrivalFlight, (await sessionRow(layover)).status], ["flight_removed", null, "active"]);
      await handedOver(ivo, trip, "By command", layover);
    });

    it("G8 the next flight is cancelled: the layover knows, the trip says it, and he is still in London", async () => {
      const { ivo, jo, trip, onward, layover } = await crew("Cancelled");
      okay(await report(ivo, trip, onward, { status: "cancelled" }));
      const s = await sessionRow(layover);
      assert.deepEqual([(await flightRow(onward.id)).flight_status, s.status, s.state], ["cancelled", "active", "CANCELLED"]);
      const [c] = (await connections(ivo, trip)).connections;
      assert.deepEqual([c.missedConnection.risk, c.session], ["missed", { sessionId: layover, status: "active", state: "CANCELLED" }]);
      assert.equal((await journey(ivo, layover)).departureFlight.status, "cancelled");
      await handedOver(ivo, trip, "Cancelled", layover);
      assert.equal((await connections(jo, trip)).connections[0].session, null);
    });

    it("G9 the flight is cancelled and he is put on a later one: the layover goes on to that, in the same trip", async () => {
      const { ivo, trip, inbound, onward, layover } = await crew("Put on the next one");
      okay(await report(ivo, trip, onward, { status: "cancelled" }));
      const next = await fly(ivo, trip, ["LHR", 9, "EDI", 10.5], { bookingRef: "QZIVOLATER" });
      const { candidates } = await journey(ivo, layover);
      assert.ok(candidates.some((c: any) => c.arrivalSegment?.id === inbound.id && c.departureSegment?.id === next.id), JSON.stringify(candidates).slice(0, 600));
      const row = await rowOf(layover, trip);
      okay(await attach(ivo, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: next.id }));
      const s = await sessionRow(layover);
      assert.deepEqual([s.arrival_segment_id, s.departure_segment_id, s.detected_source, s.status], [inbound.id, next.id, "trip_itinerary", "active"]);
      assert.notEqual(s.state, "CANCELLED", "the flight it now waits for flies");
      assert.deepEqual(await timesOf(layover), [h(-1), h(9)]);
      assert.equal((await handedOver(ivo, trip, "Put on the next one", layover)).id, row.id, "the row it had");
      const [c, j] = [await connections(ivo, trip), await journey(ivo, layover)];
      const of = c.connections.filter((x: any) => x.session?.sessionId === layover);
      assert.deepEqual(of.map((x: any) => [x.key, x.departureSegment.id]), [[c.running[0].connectionKey, next.id]], "the trip shows it on the flight that flies, and not on the cancelled one");
      assert.deepEqual([j.departureFlight.id, j.agreement.inSync, j.candidates], [next.id, true, []]);
    });

    it("G10 what the host is told when she changes or removes a flight is the same, whether or not somebody else has a layover on it", async () => {
      const told = async (hasLayover: boolean): Promise<any[]> => {
        const [hana, ivo] = [await db.seedUser("hana"), await db.seedUser("ivo")];
        const trip = await newTrip(hana, [ivo], { title: "The same answer", zone: LONDON });
        const bookingRef = `QZ${flightNumber}SAME`;
        const inbound = await fly(ivo, trip, INTO_LONDON, { flight: "BA11", bookingRef });
        const onward = await fly(ivo, trip, ON_TO_EDINBURGH, { flight: "BA12", bookingRef });
        const layover = hasLayover ? await start(ivo, trip, inbound, onward) : null;
        const answers = [
          await put(hana, `${flightPath(trip, inbound)}/leg`, { legId: null }),
          await report(hana, trip, onward, { estimatedDepartureLocal: typed("LHR", 8.5), estimatedArrivalLocal: typed("EDI", 10), departureGate: "A10" }),
          await patch(hana, flightPath(trip, inbound), { arrivalLocal: typed("LHR", -0.25) }),
          await patch(hana, flightPath(trip, inbound), { arrivalLocal: typed("LHR", 9) }), // later than the layover ends: it could not follow
          await command(hana, trip, "SET_TRANSPORT_STATE", { segment_id: onward.id, state: "booked" }),
          await remove(hana, flightPath(trip, inbound)),
          await report(hana, trip, onward, { status: "cancelled" }),
          await command(hana, trip, "REMOVE_TRANSPORT_SEGMENT", { segment_id: onward.id }),
          await remove(hana, flightPath(trip, onward)),
        ];
        assert.deepEqual(answers.map((r) => r.status), [...Array(8).fill(200), 404], answers.map((r) => r.raw.slice(0, 200)).join("\n"));
        if (layover) assert.deepEqual([await timesOf(layover), (await sessionRow(layover)).status], [[h(-1), h(8)], "active"], "and nobody else's word moves it");
        // Which trip and flight, at what moment and at which version of the trip is the only difference there may be.
        return answers.map((r) => JSON.parse(r.raw.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "id")
          .replace(/"(\w*(?:[oO]bserved|[uU]pdated|[cC]reated|[cC]hanged)_?[aA]t)":"[^"]*"/g, '"$1":"then"').replace(/"(version|sequence)":\d+/g, '"$1":0')));
      };
      assert.deepEqual(await told(true), await told(false));
    });
  });

  describe("H. the traveller leaves the trip, or the trip goes, during the layover", () => {
    const title = "Quokka weekend";
    async function pair(): Promise<{ host: PressedUser; guest: PressedUser; trip: string; inbound: any; onward: any; layover: string }> {
      const [host, guest] = [await db.seedUser("wilhelmina"), await db.seedUser("guest")];
      const trip = await newTrip(host, [guest], { title, zone: LONDON });
      const { inbound, onward } = await byWayOfLondon(host, trip, `QZ${flightNumber}HOST`);
      const layover = await start(guest, trip, inbound, onward);
      await handedOver(guest, trip, title, layover);
      return { host, guest, trip, inbound, onward, layover };
    }
    /** The layover goes on by itself, and nothing it shows is the trip's. `off`: he is not on the trip any more, so its flights are not his to change. */
    async function alone(who: PressedUser, host: PressedUser, layover: string, flights: any[], off = true): Promise<void> {
      const s = await sessionRow(layover);
      assert.deepEqual([s.status, ms(s.arrival_time), ms(s.departure_time)], ["active", h(-1), h(8)]);
      const j = await journey(who, layover);
      assert.deepEqual([j.trip, j.arrivalFlight, j.departureFlight, j.candidates], [null, null, null, []]);
      assert.equal(okay(await get(who, "/airport/sessions/active")).session.id, layover);
      for (const path of layoverReads()) {
        const r = await get(who, path.replace(":id", layover));
        for (const [what, text] of [["the trip's title", title], ["the host's name", host.handle], ["a flight", flights[0].designator], ["a flight", flights[1].designator]] as const) {
          assert.ok(!r.raw.includes(text), `${path} still tells ${what}: ${r.raw.slice(Math.max(0, r.raw.indexOf(text) - 80), r.raw.indexOf(text) + 80)}`);
        }
      }
      // It can be used to its end.
      const before = [await flightRow(flights[0].id), await flightRow(flights[1].id)];
      okay(await post(who, `/airport/sessions/${layover}/disruption`, { kind: "delay", newDepartureTime: iso(h(8.5)) }));
      assert.deepEqual(await timesOf(layover), [h(-1), h(8.5)]);
      if (off) assert.deepEqual([await flightRow(flights[0].id), await flightRow(flights[1].id)], before, "the trip's flights are not his to change");
      okay(await finish(who, layover));
      assert.equal((await sessionRow(layover)).status, "completed");
      assert.equal((await journey(who, layover)).trip, null);
    }

    it("H1 the host removes him", async () => {
      const { host, guest, trip, inbound, onward, layover } = await pair();
      okay(await remove(host, `/trips/${trip}/members/${guest.id}`));
      assert.equal(await only(`SELECT 1 FROM public.trip_members WHERE trip_id = '${trip}' AND user_id = '${guest.id}'`), undefined);
      refused(await get(guest, `/trips/${trip}/layover-connections`), "the trip is closed to him", 403, 404);
      refused(await attach(guest, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }), "and so are its flights", 403, 404);
      assert.deepEqual((await connections(host, trip)).running, []);
      // The slot that he leaves in the plan follows nobody any more: the host can clear it away.
      const left = await rowOf(layover, trip);
      okay(await remove(host, `/trips/${trip}/plan/items/${left.id}`), 204);
      assert.deepEqual(await plan(host, trip), []);
      await alone(guest, host, layover, [inbound, onward]);
    });

    it("H2 he leaves", async () => {
      const { host, guest, trip, inbound, onward, layover } = await pair();
      // What a departure leaves behind (migration 4328): the place stays, as `left`.
      await db.exec(`UPDATE public.trip_members SET status = 'left', joined_at = coalesce(joined_at, created_at), updated_at = now() WHERE trip_id = '${trip}' AND user_id = '${guest.id}'`);
      refused(await get(guest, `/trips/${trip}/layover-connections`), "the trip is closed to him", 403, 404);
      await alone(guest, host, layover, [inbound, onward]);
    });

    it("H3 the host deletes the trip", async () => {
      const { host, guest, trip, inbound, onward, layover } = await pair();
      okay(await remove(host, `/trips/${trip}`), 204);
      assert.equal((await only(`SELECT status::text AS status FROM public.trips WHERE id = '${trip}'`)).status, "archived");
      await alone(guest, host, layover, [inbound, onward], false);
    });

    it("H4 the trip is gone from the database", async () => {
      const { host, guest, trip, inbound, onward, layover } = await pair();
      await db.exec(`DELETE FROM public.trips WHERE id = '${trip}'`);
      const s = await sessionRow(layover);
      assert.deepEqual([s.trip_id, s.arrival_segment_id, s.departure_segment_id], [null, null, null]);
      await alone(guest, host, layover, [inbound, onward]);
    });
  });

  describe("I. the switches off, and the trip kernel off", () => {
    /** The doors of this feature, for a layover and a flight that exist. */
    const DOORS = {
      layover: (trip: string, layover: string, inbound: any, onward: any): Array<[string, string, unknown?]> => [
        ["GET", `/trips/${trip}/layover-connections`],
        ["POST", `/trips/${trip}/layover-connections`, { arrivalSegmentId: inbound.id, departureSegmentId: onward.id }],
        ["GET", `/airport/sessions/${layover}/journey`],
        ["POST", `/airport/sessions/${layover}/journey`, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }],
        ["DELETE", `/airport/sessions/${layover}/journey`],
      ],
      flights: (trip: string, inbound: any): Array<[string, string, unknown?]> => [
        ["GET", `/trips/${trip}/flight-segments`],
        ["PUT", `/trips/${trip}/flight-segments/${inbound.id}/leg`, { legId: null }],
        ["PATCH", `/trips/${trip}/flight-segments/${inbound.id}`, { arrivalLocal: typed("LHR", -0.5) }],
        ["DELETE", `/trips/${trip}/flight-segments/${inbound.id}`],
      ],
    };
    const fields = (answer: any): string => Object.keys(answer).sort().join(" ");
    const ofATrip = async (who: PressedUser, trip: string, rowId: string): Promise<Record<string, string>> => ({
      plan: fields((await plan(who, trip)).find((i) => i.id === rowId)), timeline: fields(await timeline(who, trip)),
      today: fields(await today(who, trip)), map: fields(okay(await get(who, `/trips/${trip}/map-projection`))),
    });
    const closed = async (who: PressedUser, doors: Array<[string, string, unknown?]>): Promise<void> => {
      for (const [method, path, body] of doors) {
        const r = await app.call(method, path, who, body);
        assert.deepEqual([r.status, r.body?.error], [404, "feature_disabled"], `${method} ${path}: ${r.raw.slice(0, 200)}`);
      }
    };

    it("I1 each switch closes its own doors, and nothing is written behind them", async () => {
      const who = await db.seedUser("switched_off");
      const trip = await newTrip(who, [], { title: "Switched off", zone: LONDON });
      const { inbound, onward } = await byWayOfLondon(who, trip, "QZOFFQ");
      const layover = await type(who, { tripId: trip });
      const was = async (): Promise<string> => JSON.stringify([await stored(layover), await flightRow(inbound.id), await flightRow(onward.id)]);
      const before = await was();
      await withSwitches({ layover_flight_connections_enabled: false }, () => closed(who, DOORS.layover(trip, layover, inbound, onward)));
      await withSwitches({ trip_flight_segments_enabled: false }, () => closed(who, DOORS.flights(trip, inbound)));
      await withSwitches({ airport_mode_enabled: false }, () => closed(who, DOORS.layover(trip, layover, inbound, onward)));
      assert.equal(await was(), before);
    });

    it("I2 with the two switches of the flights off, a typed layover and its trip answer as they always did", async () => {
      await withSwitches({ trip_flight_segments_enabled: false, layover_flight_connections_enabled: false }, async () => {
        const who = await db.seedUser("as_before");
        const trip = await newTrip(who, [], { title: "As before", zone: LONDON });
        const made = okay(await post(who, "/airport/sessions", { iata: "LHR", tripId: trip, arrivalTime: iso(h(-1)), departureTime: iso(h(8)), flightType: "international" }), 201);
        const layover = made.session.id;
        const row = await followed(layover, trip);
        assert.deepEqual([row.title, row.category, row.status, row.creator_id, row.location_is_private], ["Layover in London (LHR)", "layover", "confirmed", who.id, true]);
        okay(await patch(who, `/airport/sessions/${layover}`, { departureTime: iso(h(9)) }));
        assert.equal((await followed(layover, trip)).id, row.id, "an edit moves the row it has");
        const late = okay(await post(who, `/airport/sessions/${layover}/disruption`, { kind: "delay", newDepartureTime: iso(h(9.5)) }));
        assert.ok(!("flightSegment" in late), "no word of a flight");
        assert.deepEqual(await timesOf(layover), [h(-1), h(9.5)]);
        assert.deepEqual({
          made: fields(made), session: fields(made.session), overview: fields(okay(await get(who, `/airport/sessions/${layover}/overview`))), active: fields(okay(await get(who, "/airport/sessions/active"))),
        }, OF_A_LAYOVER);
        // The trip may say more of a layover than it did. What it said before it still says.
        const shown = await ofATrip(who, trip, row.id);
        for (const [answer, was] of Object.entries(OF_A_TRIP)) for (const field of was.split(" ")) assert.ok(shown[answer]!.split(" ").includes(field), `${answer} lost ${field}`);
        assert.equal((await today(who, trip)).currentPlan?.id, row.id);
        const done = okay(await finish(who, layover));
        assert.deepEqual([done.ok, done.outcome, done.session.status], [true, "completed", "completed"]);
        assert.equal((await sessionRow(layover)).status, "completed");
      });
    });

    it("I3 with all three off nothing is added to the trip's answers, and there is no layover to read", async () => {
      const who = await db.seedUser("no_layovers");
      const trip = await newTrip(who, [], { title: "No layovers", zone: LONDON });
      const row = await followed(await type(who, { tripId: trip }), trip); // from before they were switched off
      await withSwitches({ airport_mode_enabled: false, trip_flight_segments_enabled: false, layover_flight_connections_enabled: false }, async () => {
        assert.deepEqual(await ofATrip(who, trip, row.id), OF_A_TRIP);
        assert.deepEqual(okay(await get(who, "/airport/sessions")), { sessions: [], featureEnabled: false });
        assert.deepEqual(okay(await get(who, "/airport/sessions/active")), { session: null, featureEnabled: false });
        assert.deepEqual(okay(await get(who, "/airport/search?q=London")), { airports: [], featureEnabled: false });
      });
    });

    it("I4 with the trip kernel off the same story holds: started, delayed, moved from another trip, finished", async () => {
      await withSwitches({ trip_kernel_enabled: false }, async () => {
        const who = await db.seedUser("no_kernel"), beside = await db.seedUser("beside_no_kernel");
        const trip = await newTrip(who, [beside], { title: "Without the kernel", zone: LONDON });
        const { inbound, onward } = await byWayOfLondon(who, trip, "QZNOKE");
        const [layover, theirs] = [await start(who, trip, inbound, onward), await start(beside, trip, inbound, onward)];
        const row = await handedOver(who, trip, "Without the kernel", layover);
        assert.deepEqual([row.creator_id, row.location_is_private, row.plan_scope], [who.id, true, "solo"]);
        await handedOver(beside, trip, "Without the kernel", theirs);
        okay(await report(who, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.5) }));
        assert.deepEqual([await timesOf(layover), await timesOf(theirs)], [[h(-0.5), h(8)], [h(-1), h(8)]]);
        assert.equal((await handedOver(who, trip, "Without the kernel", layover)).id, row.id);
        await followsTheLayover(who, trip, layover, { commands: false });
        okay(await finish(who, layover));
        await handedBack(who, trip, layover);
        await handedOver(beside, trip, "Without the kernel", theirs);
        const other = await newTrip(who, [], { title: "Without the kernel, elsewhere", zone: LONDON });
        const typedOne = await type(who, { tripId: other });
        await handedOver(who, other, "Without the kernel, elsewhere", typedOne);
        okay(await attach(who, typedOne, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
        await handedOver(who, trip, "Without the kernel", typedOne);
        await handedBack(who, other, typedOne);
        assert.deepEqual(await plan(who, other), []);
        okay(await takeOut(who, typedOne));
        await handedBack(who, trip, typedOne);
        assert.deepEqual((await rowsOf(typedOne)).filter((r) => r.removed_at === null), []);
      });
    });
  });

  describe("J. the same tap twice at once", () => {
    const title = "Twice at once";
    async function ready(name: string): Promise<{ who: PressedUser; trip: string; inbound: any; onward: any }> {
      const who = await db.seedUser(name);
      const trip = await newTrip(who, [], { title }); // a trip of which nobody ever said on whose clock it is
      return { who, trip, ...(await byWayOfLondon(who, trip, `QZ${name.toUpperCase()}`)) };
    }
    const twice = <T>(tap: () => Promise<T>): Promise<T[]> => Promise.all([tap(), tap()]);

    it("J1 start: one layover, one row", async () => {
      const { who, trip, inbound, onward } = await ready("kit");
      const both = await twice(() => post(who, `/trips/${trip}/layover-connections`, { arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      for (const r of both) assert.ok([200, 201].includes(r.status), r.raw.slice(0, 400));
      const [layover, same] = both.map((r) => r.body.session.id);
      assert.equal(layover, same);
      keep(who, layover, "the layover session");
      assert.equal(Number((await only(`SELECT count(*)::int AS n FROM public.layover_sessions WHERE user_id = '${who.id}'`)).n), 1);
      await handedOver(who, trip, title, layover);
      const rows = await rowsOf(layover);
      assert.equal(rows.length, 1);
      assert.equal(await eventsOf(trip, "trip.plan_added", rows[0].id), 1);
    });

    it("J2 two travellers start at the same moment on the same flights: a layover and a row each", async () => {
      const { who, trip, inbound, onward } = await ready("lou");
      const max = await db.seedUser("max");
      await join(trip, max);
      const [a, b] = await Promise.all([who, max].map((p) => post(p, `/trips/${trip}/layover-connections`, { arrivalSegmentId: inbound.id, departureSegmentId: onward.id })));
      for (const [p, r] of [[who, a!], [max, b!]] as const) {
        const { session } = okay(r, 201);
        keep(p, session.id, "the layover session");
        await handedOver(p, trip, title, session.id);
      }
    });

    it("J3 attach: one row in the new trip, none in the old", async () => {
      const { who, trip, inbound, onward } = await ready("noor");
      const old = await newTrip(who, [], { title: "Before", zone: LONDON });
      const layover = await type(who, { tripId: old });
      for (const r of await twice(() => attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }))) okay(r);
      assert.deepEqual(await timesOf(layover), [h(-1), h(8)]);
      await handedOver(who, trip, title, layover);
      assert.equal((await rowsOf(layover)).filter((r) => r.trip_id === trip).length, 1);
      assert.deepEqual(await plan(who, old), []);
    });

    it("J4 two layovers of one person attached to the same connection at once: one gets it", async () => {
      const { who, trip, inbound, onward } = await ready("otto");
      const typedOnes = [await type(who), await type(who, { arrivalTime: iso(h(-0.5)) })];
      const answers = await Promise.all(typedOnes.map((id) => attach(who, id, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id })));
      assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409], answers.map((r) => r.raw.slice(0, 200)).join(" | "));
      const won = typedOnes[answers.findIndex((r) => r.status === 200)]!, lost = typedOnes[answers.findIndex((r) => r.status === 409)]!;
      await handedOver(who, trip, title, won);
      const s = await sessionRow(lost);
      assert.deepEqual([s.trip_id, s.arrival_segment_id, s.departure_segment_id], [null, null, null]);
      assert.deepEqual(await rowsOf(lost), []);
    });

    it("J5 remove a flight: it is removed once", async () => {
      const { who, trip, inbound, onward } = await ready("pia");
      const layover = await start(who, trip, inbound, onward);
      for (const [flight, key] of [[inbound, "one-tap"], [onward, undefined]] as const) {
        const both = await twice(() => remove(who, `/trips/${trip}/flight-segments/${flight.id}`, key));
        assert.ok(both.some((r) => r.status === 200 && r.body.removed === true), both.map((r) => `${r.status} ${r.raw.slice(0, 160)}`).join(" | "));
        for (const r of both) assert.ok([200, 404].includes(r.status), `${r.status} ${r.raw.slice(0, 200)}`);
        if (key) assert.deepEqual(both.map((r) => r.status), [200, 200], "a request sent again with its own key is the same request");
        assert.equal(await flightRow(flight.id), undefined);
        assert.equal(await eventsOf(trip, "trip.transport_segment_removed", flight.id), 1);
      }
      const j = await journey(who, layover);
      assert.deepEqual([j.placement.status, (await sessionRow(layover)).status], ["flight_removed", "active"]);
    });

    it("J6 change the booked times, and finish: once each", async () => {
      const { who, trip, inbound, onward } = await ready("quin");
      const layover = await start(who, trip, inbound, onward);
      for (const r of await twice(() => patch(who, `/trips/${trip}/flight-segments/${inbound.id}`, { arrivalLocal: typed("LHR", -0.5) }, "one-change"))) okay(r);
      assert.equal(await eventsOf(trip, "trip.transport_segment_updated", inbound.id), 1);
      assert.deepEqual(await timesOf(layover), [h(-0.5), h(8)]);
      await handedOver(who, trip, title, layover);
      const both = await twice(() => finish(who, layover));
      assert.ok(both.some((r) => r.status === 200) && both.every((r) => [200, 404].includes(r.status)), both.map((r) => r.status).join());
      assert.equal((await sessionRow(layover)).status, "completed");
      assert.equal((await rowsOf(layover)).length, 1);
      await handedBack(who, trip, layover);
    });
  });

  describe("K. the layover is taken out of the trip again", () => {
    const title = "Not part of it after all";
    async function linked(name: string, how: "started" | "attached"): Promise<{ who: PressedUser; trip: string; inbound: any; onward: any; layover: string }> {
      const who = await db.seedUser(name);
      const trip = await newTrip(who, [], { title, zone: LONDON });
      const { inbound, onward } = await byWayOfLondon(who, trip, `QZ${name.toUpperCase().replace("_", "")}`);
      if (how === "started") return { who, trip, inbound, onward, layover: await start(who, trip, inbound, onward) };
      const layover = await type(who, { tripId: trip, boardingTime: iso(h(6.5)) });
      okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      return { who, trip, inbound, onward, layover };
    }

    for (const how of ["started", "attached"] as const) {
      it(`K1 ${how}: it goes on as it was, the trip keeps nothing of it, and it can be attached again`, async () => {
        const { who, trip, inbound, onward, layover } = await linked(`una_${how}`, how);
        okay(await report(who, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.5) }));
        await handedOver(who, trip, title, layover);
        const [was, flights] = [await sessionRow(layover), [await flightRow(inbound.id), await flightRow(onward.id)]];
        const answer = okay(await takeOut(who, layover));
        const now = await sessionRow(layover);
        assert.deepEqual([now.trip_id, now.arrival_segment_id, now.departure_segment_id, now.connection_type], [null, null, null, null]);
        for (const kept of ["arrival_time", "departure_time", "boarding_time", "state", "detected_source", "status"]) assert.deepEqual(now[kept], was[kept], kept);
        assert.deepEqual([await flightRow(inbound.id), await flightRow(onward.id)], flights, "the flights are the trip's, and stay as they are");
        // The trip: nothing in the plan, nothing that runs, a connection that has no layover.
        assert.deepEqual((await rowsOf(layover)).filter((r) => r.removed_at === null), []);
        await handedBack(who, trip, layover);
        const c = await connections(who, trip);
        assert.deepEqual([await plan(who, trip), c.running, c.connections.map((x: any) => x.session)], [[], [], [null]]);
        // The layover: in no trip, and with the same flights to choose from.
        const j = await journey(who, layover);
        assert.deepEqual(
          [j.trip, j.placement, j.arrivalFlight, j.departureFlight, j.agreement],
          [null, { status: "not_linked", arrivalLeg: null, departureLeg: null, stageId: null }, null, null, { inSync: true, arrival: null, departure: null }],
        );
        assert.ok(j.candidates.some((x: any) => x.tripId === trip && x.arrivalSegment?.id === inbound.id && x.departureSegment?.id === onward.id), JSON.stringify(j.candidates).slice(0, 600));
        assert.deepEqual(Object.fromEntries(Object.keys(j).map((field) => [field, answer[field]])), j, "it answers as asking does");
        // What the flights do is nothing to it now.
        okay(await report(who, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.25) }));
        assert.deepEqual(await timesOf(layover), [h(-0.5), h(8)]);
        okay(await attach(who, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
        assert.deepEqual(await timesOf(layover), [h(-0.25), h(8)]);
        await handedOver(who, trip, title, layover);
      });
    }

    it("K2 who may, and when: its traveller, also when he is off the trip; and only while it has not begun its way back or ended", async () => {
      const host = await db.seedUser("host"), vic = await db.seedUser("vic"), other = await db.seedUser("other");
      const trip = await newTrip(host, [vic, other], { title, zone: LONDON });
      const { inbound, onward } = await byWayOfLondon(host, trip, "QZVICHOST");
      const layover = await start(vic, trip, inbound, onward);
      const was = await stored(layover);
      for (const who of [host, other]) {
        refused(await takeOut(who, layover), `${who.handle} takes out somebody else's`, 404);
        assert.equal(await stored(layover), was);
      }
      okay(await remove(host, `/trips/${trip}/members/${vic.id}`));
      okay(await takeOut(vic, layover));
      const s = await sessionRow(layover);
      assert.deepEqual([s.trip_id, s.arrival_segment_id, s.departure_segment_id, s.status], [null, null, null, "active"], "it is his layover");
      // In no trip: nothing to take it out of.
      const alone = await stored(layover);
      for (let i = 0; i < 2; i++) assert.equal(okay(await takeOut(vic, layover)).trip, null);
      assert.equal(await stored(layover), alone);
      // On the way back, and ended.
      const later = await linked("wyn", "started");
      for (const [what, end] of [
        ["on the way back", () => post(later.who, `/airport/sessions/${later.layover}/return-now`, {})],
        ["ended", () => finish(later.who, later.layover)],
      ] as Array<[string, () => Promise<Reply>]>) {
        okay(await end());
        const before = await stored(later.layover);
        const r = await takeOut(later.who, later.layover);
        assert.deepEqual([r.status, r.body?.reason], [409, "session_not_active"], `${what}: ${r.raw.slice(0, 300)}`);
        assert.equal(await stored(later.layover), before, what);
      }
      assert.deepEqual((await journey(later.who, later.layover)).trip, { id: later.trip, title }, "the way back to the trip stays");
    });

    it("K3 twice at once: it is taken out once", async () => {
      const { who, trip, layover } = await linked("xan", "started");
      const { id } = await rowOf(layover, trip);
      for (const r of await Promise.all([takeOut(who, layover), takeOut(who, layover)])) assert.equal(okay(r).trip, null);
      assert.ok((await planRow(id)).removed_at !== null);
      assert.equal(await eventsOf(trip, "trip.plan_removed", id), 1);
      await handedBack(who, trip, layover);
    });
  });

  describe("L. its row in the plan follows the layover, and is changed there and nowhere else", () => {
    const title = "One truth";
    async function running(name: string): Promise<{ who: PressedUser; trip: string; inbound: any; onward: any; layover: string; path: string; row: any }> {
      const who = await db.seedUser(name);
      const trip = await newTrip(who, [], { title, zone: LONDON });
      const { inbound, onward } = await byWayOfLondon(who, trip, `QZ${name.toUpperCase().replace("_", "")}`);
      const layover = await start(who, trip, inbound, onward);
      const row = await rowOf(layover, trip);
      return { who, trip, inbound, onward, layover, path: `/trips/${trip}/plan/items/${row.id}`, row };
    }

    it("L1 while it is live its traveller is sent to the layover, from every door of the plan", async () => {
      const { who, trip, layover } = await running("yan");
      await followsTheLayover(who, trip, layover);
      await handedOver(who, trip, title, layover);
      okay(await post(who, `/airport/sessions/${layover}/return-now`, {}));
      await followsTheLayover(who, trip, layover, { goingBack: true });
      await handedOver(who, trip, title, layover);
      // On the way back the layover can no longer be taken out of the trip, so its row can.
      const row = await rowOf(layover, trip);
      const [, takeAway] = changesOf(who, trip, row).away[1]!;
      assert.equal((await takeAway()).status, 204);
      assert.ok((await planRow(row.id)).removed_at !== null);
      assert.equal((await sessionRow(layover)).status, "returning", "and the layover goes on");
    });

    it("L2 what the layover does not say is the traveller's to change, and stays when the layover moves", async () => {
      const { who, trip, inbound, layover, path, row } = await running("zoe");
      okay(await patch(who, path, { notes: "Meet Tom at the gate" }));
      okay(await patch(who, path, { lockType: "fixed", sortOrder: 4 }));
      okay(await patch(who, path, { privacyScope: "private" }));
      // The form of the app sends every field: what comes back as it was is no change.
      const shown = (await plan(who, trip)).find((i) => i.id === row.id);
      const { title: name, category, status, dayDate, startsAt, endsAt, locationName } = shown;
      okay(await patch(who, path, { title: name, category, status, dayDate, startsAt, endsAt, locationName, notes: "Meet Tom at gate A10" }));
      const own = async (): Promise<unknown[]> => { const r = await planRow(row.id); return [r.notes, r.lock_type, r.sort_order, r.privacy_scope]; };
      assert.deepEqual(await own(), ["Meet Tom at gate A10", "fixed", 4, "private"]);
      const after = await planRow(row.id);
      const changed = Object.keys(row).filter((column) => JSON.stringify(after[column]) !== JSON.stringify(row[column]));
      assert.deepEqual(changed.filter((column) => !["updated_at", "version", "visibility"].includes(column)).sort(), ["lock_type", "notes", "privacy_scope", "sort_order"], "and nothing else"); // the three that are left out follow by themselves
      okay(await report(who, trip, inbound, { estimatedArrivalLocal: typed("LHR", -0.5) }));
      assert.deepEqual(await own(), ["Meet Tom at gate A10", "fixed", 4, "private"]);
      await handedOver(who, trip, title, layover);
    });

    it("L3 once the layover is over or gone, or while layovers are switched off, the row is like any other", async () => {
      for (const [how, end] of [
        ["finished", async (who, layover) => { okay(await finish(who, layover)); }],
        ["given_up", async (who, layover) => { okay(await finish(who, layover, "cancelled")); }],
        ["flown", (_who, layover) => db.exec(`UPDATE public.layover_sessions SET departure_time = '${iso(Date.now() - MIN)}' WHERE id = '${layover}'`)], // and nobody told the server
        ["vanished", (_who, layover) => db.exec(`DELETE FROM public.layover_sessions WHERE id = '${layover}'`)],
      ] as Array<[string, (who: PressedUser, layover: string) => Promise<void>]>) {
        const { who, layover, path, row } = await running(how);
        await end(who, layover);
        okay(await patch(who, path, { title: "How it was" }));
        assert.equal((await planRow(row.id)).title, "How it was", how);
        okay(await remove(who, path), 204);
        assert.ok((await planRow(row.id)).removed_at !== null, how);
      }
      const { who, trip, layover, path, row } = await running("switched");
      await withSwitches({ airport_mode_enabled: false }, async () => {
        okay(await patch(who, path, { title: "While it is off" }));
        assert.equal((await planRow(row.id)).title, "While it is off");
      });
      await followsTheLayover(who, trip, layover);
    });

    it("L4 when nobody can read whether the layover still runs, nothing is changed and nothing is guessed", async () => {
      const { who, trip, layover, row } = await running("ulla");
      const { say, away } = changesOf(who, trip, row), was = await stored(layover);
      await db.exec("ALTER TABLE public.layover_sessions RENAME TO layover_sessions_out_of_reach");
      try {
        for (const [what, change] of [...say, ...away]) { const r = await change(); assert.equal(r.status, 503, `${what}: ${r.status} ${r.raw.slice(0, 300)}`); }
      } finally { await db.exec("ALTER TABLE public.layover_sessions_out_of_reach RENAME TO layover_sessions"); }
      assert.equal(await stored(layover), was);
      await handedOver(who, trip, title, layover);
    });
  });

  describe("M. somebody else changes, cancels or removes a flight of the layover: its traveller is told, and nobody else hears of it", () => {
    const title = "Bangkok by way of Dubai";
    /** Hana, the host, has entered the flights; Ivo is the first with a layover on them, at an airport that is not on Greenwich time; Jo has none. */
    async function crew(...more: string[]): Promise<{ hana: PressedUser; ivo: PressedUser; jo: PressedUser; others: PressedUser[]; trip: string; inbound: any; onward: any; layover: string }> {
      const [hana, ivo, jo] = [await db.seedUser("hana"), await db.seedUser("ivo"), await db.seedUser("jo")], others: PressedUser[] = [];
      for (const name of more) others.push(await db.seedUser(name));
      const trip = await newTrip(hana, [ivo, jo, ...others], { title, zone: LONDON });
      const inbound = await fly(hana, trip, ["LHR", 8, "DXB", 15], { bookingRef: `QZ${flightNumber}HANA` });
      const onward = await fly(hana, trip, ["DXB", 18.5, "BKK", 24.5], { bookingRef: `QZ${flightNumber}HANA` });
      return { hana, ivo, jo, others, trip, inbound, onward, layover: await start(ivo, trip, inbound, onward) };
    }
    const flightPath = (trip: string, flight: any): string => `/trips/${trip}/flight-segments/${flight.id}`;
    /** What this person finds among their notices, the newest first. */
    const notices = async (who: PressedUser): Promise<any[]> => okay(await get(who, "/me/notifications?limit=100")).notifications;
    /** The notices that this change brings: `count` of them, once they have had time to arrive, and not one more. */
    async function told(who: PressedUser, change: () => Promise<Reply>, count: number, status = 200): Promise<any[]> {
      const before = new Set((await notices(who)).map((n) => n.id));
      okay(await change(), status);
      let fresh: any[] = [];
      for (let look = 0; look < 20 && fresh.length < count; look++) { fresh = (await notices(who)).filter((n) => !before.has(n.id)); if (fresh.length < count) await new Promise<void>((done) => { setTimeout(done, 100); }); }
      await new Promise<void>((done) => { setTimeout(done, 200); });
      fresh = (await notices(who)).filter((n) => !before.has(n.id));
      assert.equal(fresh.length, count, `${who.handle}: ${JSON.stringify(fresh.map((n) => [n.title, n.body]))}`);
      return fresh;
    }
    /** That time on the clocks of the airport, as a text may write it: 16:05, or 4:05. */
    const written = (airport: string, at: number): RegExp => {
      const [hour, minute] = wall(CLOCK[airport]!, at).slice(11).split(":") as [string, string];
      return new RegExp(`(?<!\\d)(?:0?${Number(hour)}|${(Number(hour) + 11) % 12 + 1}):${minute}(?!\\d)`);
    };
    /** It is about this flight, says these times of Dubai, opens the layover, and names nobody. */
    function about(notice: any, flight: any, layover: string, everybody: PressedUser[], ...times: number[]): void {
      const text = `${notice.title} ${notice.body}`;
      assert.ok(text.includes(flight.designator), text);
      for (const at of times) assert.match(text, written("DXB", at), `${wall(CLOCK["DXB"]!, at)} at Dubai is not in it`);
      assert.ok(String(notice.actionUrl).includes(layover), `it opens the layover: ${notice.actionUrl}`);
      for (const who of everybody) assert.ok(![who.id, who.handle].some((name) => JSON.stringify({ ...notice, userId: null }).includes(name)), `${who.handle} is named: ${JSON.stringify(notice)}`);
    }

    it("M1 a new time on either side of the layover is told once, with the time the layover still counts with; the layover does not move", async () => {
      const { hana, ivo, jo, trip, inbound, onward, layover } = await crew();
      const quiet = [(await notices(hana)).length, (await notices(jo)).length];
      const arrives = (): Promise<Reply> => patch(hana, flightPath(trip, inbound), { arrivalLocal: typed("DXB", 16) });
      about((await told(ivo, arrives, 1))[0], inbound, layover, [hana, jo], h(16), h(15));
      // Back to the time that the layover has: without a word he would go on believing the other one. And once more to the new one.
      about((await told(ivo, () => patch(hana, flightPath(trip, inbound), { arrivalLocal: typed("DXB", 15) }), 1))[0], inbound, layover, [hana, jo], h(15));
      about((await told(ivo, arrives, 1))[0], inbound, layover, [hana, jo], h(16), h(15));
      // The same through another door.
      await told(ivo, () => report(hana, trip, inbound, { estimatedArrivalLocal: typed("DXB", 16) }), 0);
      // The other side of the layover, and then a new time for it.
      about((await told(ivo, () => report(hana, trip, onward, { estimatedDepartureLocal: typed("DXB", 19) }), 1))[0], onward, layover, [hana, jo], h(19), h(18.5));
      about((await told(ivo, () => report(hana, trip, onward, { estimatedDepartureLocal: typed("DXB", 19.5) }), 1))[0], onward, layover, [hana, jo], h(19.5), h(18.5));
      assert.deepEqual(await timesOf(layover), [h(15), h(18.5)], "one person's word does not move another's layover");
      assert.deepEqual([(await notices(hana)).length, (await notices(jo)).length], quiet, "and nobody else is told, not even that he was");
    });

    it("M7 the page of the layover counts with the old time until he takes the new one over, and then with nothing else", async () => {
      const { hana, ivo, trip, inbound, onward, layover } = await crew();
      const page = async (): Promise<any> => okay(await get(ivo, `/airport/sessions/${layover}/overview`));
      /** What the countdown, the times on it and the alerts on the phone are made of. */
      const counts = (o: any) => ({ leaves: ms(o.session.departureTime), deadline: ms(o.offlineBundle.returnDeadline.hardReturnTime), back: o.localTimes.hardReturnLocal });
      const before = counts(await page());
      assert.equal(before.leaves, h(18.5));
      okay(await patch(hana, flightPath(trip, onward), { departureLocal: typed("DXB", 17.5) }));
      assert.deepEqual(counts(await page()), before, "her word does not move his countdown");

      okay(await attach(ivo, layover, { tripId: trip, arrivalSegmentId: inbound.id, departureSegmentId: onward.id }));
      const after = await page();
      assert.equal(counts(after).leaves, h(17.5));
      // How long the way back takes depends on the hour, so the deadline moves by about as much and not to the minute.
      const earlier = before.deadline - counts(after).deadline;
      assert.ok(earlier > 0.6 * H && earlier < 1.4 * H, `the deadline moved by ${earlier / MIN} minutes`);
      assert.match(counts(after).back, written("DXB", counts(after).deadline));
      for (const old of [h(18.5), before.deadline]) assert.ok(!JSON.stringify(after).includes(iso(old).slice(0, 16)), `${iso(old)} is still on the page`);
    });

    it("M2 what is not on his side of the layover is not told: a gate, or when the next flight lands", async () => {
      const { hana, ivo, trip, inbound, onward } = await crew();
      await told(ivo, () => report(hana, trip, inbound, { arrivalGate: "B32" }), 0);
      await told(ivo, () => patch(hana, flightPath(trip, onward), { arrivalLocal: typed("BKK", 25) }), 0);
    });

    it("M3 a flight that is cancelled, and one that is taken out of the trip, are told too", async () => {
      const { hana, ivo, jo, trip, inbound, onward, layover } = await crew();
      const [cancelled] = await told(ivo, () => report(hana, trip, onward, { status: "cancelled" }), 1);
      about(cancelled, onward, layover, [hana, jo]);
      assert.match(`${cancelled.title} ${cancelled.body}`, /cancel/i);
      const [removed] = await told(ivo, () => remove(hana, flightPath(trip, inbound)), 1);
      about(removed, inbound, layover, [hana, jo]);
      assert.match(`${removed.title} ${removed.body}`, /remov|taken out|no longer/i);
      assert.deepEqual([await timesOf(layover), (await sessionRow(layover)).status], [[h(15), h(18.5)], "active"]);
    });

    it("M4 through the trip's commands it is the same", async () => {
      const { hana, ivo, jo, trip, inbound, onward, layover } = await crew();
      about((await told(ivo, () => command(hana, trip, "UPDATE_TRANSPORT_SEGMENT", { segment_id: inbound.id, patch: { planned_arrival_at: iso(h(15.5)) } }), 1))[0], inbound, layover, [hana, jo], h(15.5), h(15));
      about((await told(ivo, () => command(hana, trip, "SET_TRANSPORT_STATE", { segment_id: onward.id, state: "cancelled" }), 1))[0], onward, layover, [hana, jo]);
      about((await told(ivo, () => command(hana, trip, "REMOVE_TRANSPORT_SEGMENT", { segment_id: inbound.id }), 1))[0], inbound, layover, [hana, jo]);
    });

    it("M5 his own word is not told to him, and the other traveller on the flight hears of it", async () => {
      const { hana, ivo, trip, inbound, onward, others: [ben] } = await crew("ben");
      const bens = await start(ben!, trip, inbound, onward);
      const late = (): Promise<Reply> => report(ivo, trip, onward, { estimatedDepartureLocal: typed("DXB", 19) });
      const before = (await notices(ivo)).length;
      about((await told(ben!, late, 1))[0], onward, bens, [hana, ivo], h(19), h(18.5));
      assert.equal((await notices(ivo)).length, before);
    });

    it("M6 whoever is off the trip, or has finished the layover or taken it out, is not told", async () => {
      const { hana, ivo, trip, inbound, onward, layover, others: [ben, max] } = await crew("ben", "max");
      const [bens, maxs] = [await start(ben!, trip, inbound, onward), await start(max!, trip, inbound, onward)];
      okay(await remove(hana, `/trips/${trip}/members/${ivo.id}`));
      okay(await finish(ben!, bens));
      okay(await takeOut(max!, maxs));
      const before = [(await notices(ivo)).length, (await notices(ben!)).length];
      await told(max!, () => report(hana, trip, onward, { estimatedDepartureLocal: typed("DXB", 19) }), 0);
      await told(max!, () => remove(hana, flightPath(trip, inbound)), 0);
      assert.deepEqual([(await notices(ivo)).length, (await notices(ben!)).length], before);
      assert.equal((await sessionRow(layover)).status, "active");
    });
  });

  it("Z in none of these stories was anybody told the booking reference or the session of somebody else", () => {
    assert.ok(secrets.length > 0, "something was watched");
    assert.deepEqual([...leaks], []);
  });
});

/** The fields of the old answers, as the release before this feature gave them with the switches of the flights off. */
const OF_A_LAYOVER = {
  made: "ok safeReturnReasons safeReturnSuggested session",
  session: "airportId arrivalTime boardingTime canonicalCityId checkedBags comfortLevel createdAt departureTime flightType id immigrationRequired layoverMinutes loungeAccess manualAirportName manualCity manualCountry manualIata returnReminderAt shareCityStatus status tripId updatedAt userId vibeChips wantsToLeave",
  overview: "advice airport airportIntelligence buddyAbortNotice certification crewAbortNotice disruption estimates featureEnabled landsideGate layoverState lifecycle localTimes mapBudgetChips offlineBundle ok persisted planFit reminder returnAlertPolicy returnReminderAt safeEnvelope safeEnvelopeGate safeReturn safeReturnProduct session share snapshotComparable snapshotId stops window",
  active: "airport degraded degradedReasons featureEnabled possiblyExpiredSessions session",
};
const OF_A_TRIP: Record<string, string> = {
  plan: "category createdAt creatorId dayDate effectiveDay endInstant endsAt id lat lng locationIsPrivate locationName lockType notes privacyScope sortOrder sourceId sourceType startsAt status timeKind timeZone title tripId updatedAt visibility warnings",
  timeline: "atRiskPlanIds atRiskReading canEdit conflicts days freshness generatedAt itemCount projectionSchemaVersion sourceTripVersion stageZoneReading stages tripDayCount tripEndDate tripId tripStartDate tripTimezone undated",
  today: "answers attention crewSummary currentPlan decisionId derivedFrom freeWindows freshness generatedAt health healthReasons nextCommitment nowState opportunities projectionSchemaVersion pulseSignals riskTriggers risks routine routineSource sensing sourceTripVersion stageId stageReading timezone tripId unreadSources unresolvedActions",
  map: "activePlanReading activePlans census confirmedCommitments crewPresenceReading crewPresenceSummaries freshness generatedAt liveOpportunities meetupPoints privateAnchors projectionSchemaVersion routeChains safetyLogisticsReading safetyPoints savedIdeas sourceTripVersion stage stageReading stagesNotDrawn tripId",
};
