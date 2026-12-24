/**
 * A trip and the layovers inside it keep saying the same thing (census-trips TR425), against the REAL
 * MIGRATED SCHEMA, through the real supabase-js client and the real routers. Every case reads the rows
 * back: a reply says that a handler ran, a row says what is true now (CONTRIBUTING.md, "Testing rule").
 *
 *   M  the layover's row in the trip's plan (trip_plan_items, source_type 'layover_session'): whose it is,
 *      that nothing confirmed keeps it out, how it ends, how it leaves a trip, how it follows a flight
 *   K  the same with the trip kernel switched off, where it is written directly
 *   E  PATCH  /trips/:id/flight-segments/:segmentId        the booked times
 *   L  PUT    /trips/:id/flight-segments/:segmentId/leg    its place in the trip
 *   R  DELETE /trips/:id/flight-segments/:segmentId        its removal
 *   G  the same three commands through POST /trips/:id/commands
 *   B  a booking reference is for the person who entered it
 *   N  nobody learns that somebody else has a layover
 *   F  the flags off
 *
 * The airports are Hong Kong, Singapore and Tokyo: none of them ever changes its clocks, so no local
 * time typed here has two answers on any day this runs.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/layoverTripSync.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { _setTestClient } from "../../lib/http.js";
import { answer } from "../../lib/providers/providerRefusal.js";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";
import { applyFlightStatusUpdate, refreshFlightStatusFromFeed, type FlightStatusFeed } from "../../services/airport/LayoverFlightStatus.js";
import { mirrorSessionToTrip, remirrorSyncedSessions, retireLayoverMirror } from "../../routes/airport.js";

const H = 3_600_000;
const HKG = "Asia/Hong_Kong", SIN = "Asia/Singapore", NRT = "Asia/Tokyo";
const FLAGS_ON = {
  trip_flight_segments_enabled: true, layover_flight_connections_enabled: true, airport_mode_enabled: true,
  layover_lifecycle_machine_enabled: true, trip_kernel_enabled: true,
};

const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (v: unknown) => Date.parse(String(v));
/** "YYYY-MM-DDTHH:mm" on the clock of `tz`. */
function wall(tz: string, ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

describe("a trip and the layovers inside it agree", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let app: PressedApp;
  /** The layovers here run from an hour after this to seven hours after it. */
  const t0 = minute(Date.now()) + 5 * 60_000;

  before(async () => {
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    const routers = await Promise.all([import("../../routes/layoverConnections.js"), import("../../server/trips/flightSegmentRoute.js"), import("../../server/trips/commandRoute.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
  });
  after(async () => { await app?.close(); await db?.close(); });

  // ── the world ──────────────────────────────────────────────────────────────

  const one = async (sql: string) => (await db.query<any>(sql))[0];
  const count = async (sql: string) => Number((await one(`SELECT count(*)::int AS n FROM ${sql}`)).n);
  const segment = (id: string) => one(`SELECT * FROM public.trip_transport_segments WHERE id = '${id}'`);
  const layover = (id: string) => one(`SELECT * FROM public.layover_sessions WHERE id = '${id}'`);
  /** Every plan row this layover ever had in this trip, removed ones included, oldest first. */
  const planRows = (tripId: string, sessionId: string) =>
    db.query<any>(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${tripId}' AND source_type = 'layover_session' AND source_id = '${sessionId}' ORDER BY created_at, id`);
  /** The one live plan row of this layover in this trip. */
  const planRow = async (tripId: string, sessionId: string) => {
    const live = (await planRows(tripId, sessionId)).filter((r) => r.removed_at === null);
    assert.equal(live.length, 1, `one live row for the layover, found ${live.length}`);
    return live[0];
  };
  const eventsOf = (sessionId: string) => db.query<any>(`SELECT * FROM public.layover_events WHERE session_id = '${sessionId}' ORDER BY created_at, id`);
  const commandsOf = async (tripId: string) => (await db.query<any>(`SELECT payload_json->>'command_type' AS cmd FROM public.trip_events WHERE trip_id = '${tripId}' ORDER BY sequence`)).map((r) => r.cmd);

  async function kernel(tripId: string, actor: PressedUser, type: string, payload: Record<string, unknown>): Promise<any> {
    const command = { trip_id: tripId, actor_user_id: actor.id, command_id: randomUUID(), idempotency_key: randomUUID(), type, payload };
    const r = (await one(`SELECT public.trip_kernel_execute($cmd$${JSON.stringify(command)}$cmd$::jsonb) AS r`)).r;
    assert.equal(r.ok, true, `${type}: ${JSON.stringify(r)}`);
    return r.result;
  }
  async function trip(owner: PressedUser, crew: Record<string, PressedUser[]> = {}): Promise<string> {
    const id = randomUUID();
    await kernel(id, owner, "CREATE_TRIP", { title: "Tokyo", destination_city: "Tokyo", destination_country: "JP" });
    for (const [role, people] of Object.entries(crew)) {
      for (const p of people) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${p.id}', '${role}', 'accepted')`);
    }
    return id;
  }
  /** Hong Kong → Singapore landing at t0+1h, Singapore → Tokyo leaving at t0+7h, typed in through the trip. */
  async function flights(user: PressedUser, tripId: string, over: { inbound?: object; onward?: object } = {}) {
    const inbound = await app.call("POST", `/api/trips/${tripId}/flight-segments`, user, {
      flight: "SQ 893", departureAirport: "HKG", arrivalAirport: "SIN", departureLocal: wall(HKG, t0 - 3 * H), arrivalLocal: wall(SIN, t0 + H), bookingRef: "ref-in", ...over.inbound,
    });
    assert.equal(inbound.status, 201, inbound.raw);
    const onward = await app.call("POST", `/api/trips/${tripId}/flight-segments`, user, {
      flight: "SQ 638", departureAirport: "SIN", arrivalAirport: "NRT", departureLocal: wall(SIN, t0 + 7 * H), arrivalLocal: wall(NRT, t0 + 14 * H), bookingRef: "ref-out", ...over.onward,
    });
    assert.equal(onward.status, 201, onward.raw);
    return { inbound: inbound.body.segment.id as string, onward: onward.body.segment.id as string };
  }
  /** Start the layover between two flights of the trip, as the trip's card does. */
  async function startLayover(user: PressedUser, tripId: string, f: { inbound: string; onward: string }): Promise<string> {
    const r = await app.call("POST", `/api/trips/${tripId}/layover-connections`, user, { arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  /** A layover typed into the sheet, for a trip or for none. */
  async function typeLayover(user: PressedUser, tripId: string | null, over: Record<string, unknown> = {}): Promise<string> {
    const r = await app.call("POST", "/api/airport/sessions", user, { iata: "SIN", tripId, arrivalTime: iso(t0 + H), departureTime: iso(t0 + 7 * H), flightType: "international", ...over });
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  /** The plan row of this layover, written now whatever wrote it before: some cases begin from a trip that shows it. */
  async function shown(user: PressedUser, tripId: string, sessionId: string): Promise<any> {
    if ((await planRows(tripId, sessionId)).some((r) => r.removed_at === null)) return planRow(tripId, sessionId);
    await remirrorSyncedSessions(db.client, { sessions: [{ sessionId, synced: true }] });
    return planRow(tripId, sessionId);
  }
  const people = async (...names: string[]) => Promise.all(names.map((n) => db.seedUser(n)));

  /** The service client, with every `.from(table)` and every direct insert seen, and optionally one table that cannot be read, or only not with this filter. */
  function watched(broken?: string, filter?: string): { client: any; tables: string[]; inserts: Array<{ table: string; row: any }> } {
    const tables: string[] = [];
    const inserts: Array<{ table: string; row: any }> = [];
    const down = { data: null, error: { message: `${broken} is down`, code: "XX000" } };
    const dead: any = new Proxy(function dead() {}, { get: (_t, k) => (k === "then" ? (ok: any) => Promise.resolve(down).then(ok) : () => dead) });
    /** The query, until `method` is asked of it. */
    const without = (query: any, method: string): any => new Proxy(query, {
      get(target, key) {
        if (key === method) return () => dead;
        const v = Reflect.get(target, key, target);
        if (typeof v !== "function") return v;
        return key === "then" ? v.bind(target) : (...args: any[]) => { const next = v.apply(target, args); return next && typeof next === "object" ? without(next, method) : next; };
      },
    });
    const client = new Proxy(db.client, {
      get(target, key) {
        if (key === "from") return (table: string) => {
          tables.push(table);
          if (table === broken && !filter) return dead;
          const query = target.from(table), insert = query.insert.bind(query);
          query.insert = (row: any, ...rest: any[]) => { inserts.push({ table, row }); return insert(row, ...rest); };
          return table === broken ? without(query, filter!) : query;
        };
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    return { client, tables, inserts };
  }
  async function withClient<T>(client: any, work: () => Promise<T>): Promise<T> {
    _setTestClient(client, true);
    try { return await work(); } finally { _setTestClient(db.client, true); }
  }
  /** Neither the id nor the handle nor the name of anybody in `others` is anywhere in this reply. */
  function namesNobody(r: Reply, others: PressedUser[], sessions: string[] = []): void {
    for (const p of others) for (const word of [p.id, p.handle]) assert.ok(!r.raw.includes(word), `the reply names ${p.handle}: ${r.raw.slice(0, 400)}`);
    for (const id of sessions) assert.ok(!r.raw.includes(id), `the reply names a layover that is not the caller's: ${r.raw.slice(0, 400)}`);
  }

  // ── M: the layover's row in the trip's plan ────────────────────────────────

  it("M1 the row is one person's, private, confirmed, with the layover's own times, and says nothing of where it is on the map", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    const row = await planRow(tripId, sessionId);
    assert.equal(row.plan_scope, "solo", "one person's row in a shared plan");
    assert.equal(row.status, "confirmed");
    assert.equal(row.category, "layover");
    assert.equal(row.location_is_private, true);
    assert.equal(row.creator_id, ana.id);
    assert.deepEqual([row.lat, row.lng], [null, null], "a hop to it would be measured against the trip's own places");
    assert.deepEqual([at(row.starts_at), at(row.ends_at)], [t0 + H, t0 + 7 * H]);
    assert.equal(row.title, "Layover in Singapore (SIN)");
  });

  it("M2 two travellers on the same connection each get their own row", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const mine = await startLayover(ana, tripId, f);
    const his = await startLayover(bob, tripId, f);
    await shown(ana, tripId, mine);
    const second = await shown(bob, tripId, his);
    assert.equal(second.creator_id, bob.id);
    assert.equal(second.plan_scope, "solo");
    assert.equal(await count(`public.trip_plan_items WHERE trip_id = '${tripId}' AND source_type = 'layover_session' AND removed_at IS NULL`), 2);
  });

  it("M3 a confirmed stay across those hours does not keep the layover out of the plan", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    await kernel(tripId, ana, "ADD_PLAN", { title: "Hotel in Tokyo", category: "accommodation", status: "confirmed", starts_at: iso(t0 - 24 * H), ends_at: iso(t0 + 72 * H) });
    const sessionId = await typeLayover(ana, tripId);
    const row = await planRow(tripId, sessionId);
    assert.deepEqual([at(row.starts_at), at(row.ends_at)], [t0 + H, t0 + 7 * H]);
  });

  it("M4 a delay that moves the layover onto another confirmed plan still moves its row", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    await kernel(tripId, ana, "ADD_PLAN", { title: "Dinner in Ginza", status: "confirmed", starts_at: iso(t0 + 8 * H), ends_at: iso(t0 + 10 * H) });
    const r = await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { departureTime: iso(t0 + 9 * H) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(at((await planRow(tripId, sessionId)).ends_at), t0 + 9 * H);
  });

  it("M5 a commitment whose approach window lies across the new hours does not stop it either", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    await kernel(tripId, ana, "ADD_COMMITMENT", { type: "event", required_arrival_at: iso(t0 + 9 * H), starts_at: iso(t0 + 10 * H) });
    const r = await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { departureTime: iso(t0 + 9.5 * H) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(at((await planRow(tripId, sessionId)).ends_at), t0 + 9.5 * H);
  });

  it("M6 a row written before this rule becomes one person's when it is next written", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    await db.exec(`UPDATE public.trip_plan_items SET plan_scope = 'all_crew' WHERE source_id = '${sessionId}'`);
    await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { departureTime: iso(t0 + 6 * H) });
    const row = await planRow(tripId, sessionId);
    assert.deepEqual([row.plan_scope, at(row.ends_at)], ["solo", t0 + 6 * H]);
  });

  it("M7 a layover that is over is over in the plan: completed is done, cancelled is cancelled, and nobody else's row changes", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana, { member: [bob, cy] });
    const [a, b, c] = [await typeLayover(ana, tripId), await typeLayover(bob, tripId), await typeLayover(cy, tripId)];
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${a}?outcome=completed`, ana)).status, 200);
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${b}`, bob)).status, 200);
    assert.equal((await planRow(tripId, a)).status, "done");
    assert.equal((await planRow(tripId, b)).status, "cancelled");
    assert.equal((await planRow(tripId, c)).status, "confirmed", "cy's layover goes on");
    const cmds = await commandsOf(tripId);
    assert.deepEqual(cmds.slice(-2), ["COMPLETE_ACTIVITY", "CANCEL_PLAN"], "both ended through the kernel");
  });

  it("M8 a layover moved to another trip is in that trip only; back again it is in the first again; taken out, it is in neither", async () => {
    const [ana] = await people("ana");
    const [first, second] = [await trip(ana), await trip(ana)];
    const sessionId = await typeLayover(ana, first);
    const live = async () => [(await planRows(first, sessionId)).filter((r) => r.removed_at === null).length, (await planRows(second, sessionId)).filter((r) => r.removed_at === null).length];
    assert.deepEqual(await live(), [1, 0]);
    for (const [to, expected] of [[second, [0, 1]], [first, [1, 0]], [null, [0, 0]]] as const) {
      const r = await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { tripId: to });
      assert.equal(r.status, 200, r.raw);
      assert.deepEqual(await live(), expected, `after moving it to ${to === first ? "the first trip" : to === second ? "the second trip" : "no trip"}`);
    }
    const left = await planRows(second, sessionId);
    assert.equal(left[0].status, "confirmed", "it was not cancelled: it is simply no longer in this trip");
    assert.equal((await layover(sessionId)).status, "active");
  });

  it("M9 a row the traveller finished in the plan themselves stays as they left it, whatever the layover does next", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    const row = await planRow(tripId, sessionId);
    await kernel(tripId, ana, "COMPLETE_ACTIVITY", { item_id: row.id, patch: { status: "done" } });
    await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { departureTime: iso(t0 + 6 * H) });
    assert.equal((await planRow(tripId, sessionId)).status, "done", "a new time does not make it unfinished");
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${sessionId}`, ana)).status, 200);
    assert.equal((await planRow(tripId, sessionId)).status, "done", "and ending the layover does not turn done into cancelled");
  });

  it("M10 a disruption that moves the departure moves the row", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    const r = await app.call("POST", `/api/airport/sessions/${sessionId}/disruption`, ana, { kind: "delay", newDepartureTime: iso(t0 + 9 * H) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 9 * H);
    assert.equal(at((await planRow(tripId, sessionId)).ends_at), t0 + 9 * H);
  });

  it("M11 an approved feed that moves every layover on a flight moves every one of their rows, each as its own traveller's", async () => {
    const [ana, ...crew] = await people("ana", ...Array.from({ length: 13 }, (_, i) => `crew${i}`));
    const tripId = await trip(ana!, { member: crew });
    const f = await flights(ana!, tripId, { onward: { flight: "SQ 6381" } });
    const on: Array<[PressedUser, string]> = [];
    for (const who of [ana!, ...crew]) { on.push([who, await startLayover(who, tripId, f)]); await shown(who, tripId, on.at(-1)![1]); }
    const nowMs = Date.now();
    const outcome = await applyFlightStatusUpdate(db.client, {
      source: "feed", feedId: "fixture", observedAt: iso(nowMs), flight: { carrierCode: "SQ", flightNumber: "6381", scheduledDepartureAt: iso(t0 + 7 * H) },
      observation: { estimatedDepartureAt: iso(t0 + 8 * H), status: "delayed" },
    }, { nowMs, afterSync: (o) => remirrorSyncedSessions(db.client, o) });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    for (const [who, id] of on) {
      assert.equal(at((await layover(id)).departure_time), t0 + 8 * H);
      const row = await planRow(tripId, id);
      assert.equal(at(row.ends_at), t0 + 8 * H);
      const last = await one(`SELECT actor_user_id FROM public.trip_events WHERE trip_id = '${tripId}' AND payload_json->'result'->>'id' = '${row.id}' ORDER BY sequence DESC LIMIT 1`);
      assert.deepEqual([row.creator_id, last.actor_user_id], [who.id, who.id], "written by its owner, whoever moved the flight");
    }
  });

  it("M12 a worker that asks a feed about every linked flight brings the rows along by the same hand", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId, { inbound: { flight: "SQ 8931" }, onward: { flight: "SQ 6382" } });
    const sessionId = await startLayover(ana, tripId, f);
    await shown(ana, tripId, sessionId);
    const feed: FlightStatusFeed = {
      id: "fixture", live: true,
      status: async (q) => q.flightNumber === "6382"
        ? answer({ carrierCode: "SQ", flightNumber: "6382", departureAirport: "SIN", arrivalAirport: "NRT", scheduledDepartureAt: iso(t0 + 7 * H), scheduledArrivalAt: null, estimatedDepartureAt: iso(t0 + 7.5 * H), estimatedArrivalAt: null, departureTerminal: null, arrivalTerminal: null, departureGate: null, arrivalGate: null, status: "delayed", observedAt: iso(Date.now()), sourceRef: "fixture" })
        : ({ ok: false, reason: "PROVIDER_UNAVAILABLE" } as any),
    };
    await refreshFlightStatusFromFeed(db.client, feed, { nowMs: Date.now(), afterSync: (o) => remirrorSyncedSessions(db.client, o) });
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 7.5 * H);
    assert.equal(at((await planRow(tripId, sessionId)).ends_at), t0 + 7.5 * H);
  });

  it("M13 what follows a moved layover cannot undo the move: an afterSync that throws leaves the flight and the layover saved", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId, { onward: { flight: "SQ 6383" } });
    const sessionId = await startLayover(ana, tripId, f);
    const nowMs = Date.now();
    const outcome = await applyFlightStatusUpdate(db.client, {
      source: "traveller", segmentId: f.onward, actorUserId: ana.id, observedAt: iso(nowMs), observation: { estimatedDepartureAt: iso(t0 + 8 * H) },
    }, { nowMs, afterSync: async () => { throw new Error("the plan is unreachable"); } });
    assert.ok(outcome.ok && outcome.segments[0]!.sessions[0]!.synced, JSON.stringify(outcome));
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 8 * H);
  });

  it("M14 what the traveller reports about their flight at the airport moves their layover's row, and nobody else's", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const [mine, his] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f)];
    await shown(ana, tripId, mine); const hisRow = await shown(bob, tripId, his);
    const r = await app.call("POST", `/api/trips/${tripId}/flight-segments/${f.onward}/status`, ana, { status: "delayed", estimatedDepartureLocal: wall(SIN, t0 + 8 * H) });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual([at((await layover(mine)).departure_time), at((await planRow(tripId, mine)).ends_at)], [t0 + 8 * H, t0 + 8 * H]);
    assert.deepEqual(await planRow(tripId, his), hisRow);
  });

  // ── K: the kernel switched off ─────────────────────────────────────────────

  it("K1 with the kernel off the row is written directly and is the same row; ending, moving and finishing it go the same way", async () => {
    const [ana] = await people("ana");
    const same = async (tripId: string, sessionId: string) => {
      const { title, category, status, plan_scope, location_is_private, privacy_scope, visibility, location_name, day_date, creator_id, starts_at, ends_at, lat, lng, removed_at } = await planRow(tripId, sessionId);
      return { title, category, status, plan_scope, location_is_private, privacy_scope, visibility, location_name, day_date: String(day_date), creator_id, starts_at: at(starts_at), ends_at: at(ends_at), lat, lng, removed_at };
    };
    const on = await trip(ana);
    const byKernel = await same(on, await typeLayover(ana, on));
    await db.setFlags({ trip_kernel_enabled: false });
    try {
      const [off, other] = [await trip(ana), await trip(ana)];
      const versionOf = async () => Number((await one(`SELECT version FROM public.trips WHERE id = '${off}'`)).version);
      const before = await versionOf();
      const w = watched();
      const sessionId = await withClient(w.client, () => typeLayover(ana, off));
      assert.deepEqual(await same(off, sessionId), byKernel, "one row, whichever way it was written");
      assert.deepEqual(w.inserts.filter((i) => i.table === "trip_plan_items").map((i) => [i.row.location_is_private, i.row.plan_scope]), [[true, "solo"]], "it says so itself, as the command does, and does not lean on a default");
      await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { departureTime: iso(t0 + 6 * H) });
      assert.equal((await same(off, sessionId)).ends_at, t0 + 6 * H);
      await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { tripId: other });
      assert.equal((await planRows(off, sessionId)).filter((r) => r.removed_at === null).length, 0, "it left the first trip");
      assert.equal((await same(other, sessionId)).status, "confirmed");
      await app.call("DELETE", `/api/airport/sessions/${sessionId}?outcome=completed`, ana);
      assert.equal((await same(other, sessionId)).status, "done");

      const cancelled = await typeLayover(ana, off);
      await app.call("DELETE", `/api/airport/sessions/${cancelled}`, ana);
      assert.equal((await same(off, cancelled)).status, "cancelled");

      const finished = await typeLayover(ana, off);
      await db.exec(`UPDATE public.trip_plan_items SET status = 'done' WHERE source_id = '${finished}'`);
      await app.call("PATCH", `/api/airport/sessions/${finished}`, ana, { departureTime: iso(t0 + 6 * H) });
      assert.equal((await same(off, finished)).status, "done", "written directly too, a finished item is not made unfinished (§3.3)");
      await app.call("DELETE", `/api/airport/sessions/${finished}`, ana);
      assert.equal((await same(off, finished)).status, "done", "nor is done turned into cancelled");
      assert.equal(await versionOf(), before, "none of this went through the kernel");
    } finally {
      await db.setFlags({ trip_kernel_enabled: true });
    }
  });

  it("K2 somebody who is not in the trip neither adds nor ends a row in it, whichever way rows are written", async () => {
    const [ana, eve] = await people("ana", "eve");
    const tripId = await trip(ana);
    const sessionId = await typeLayover(ana, tripId);
    const theirs = await typeLayover(eve, null);
    const before = await planRow(tripId, sessionId);
    for (const kernelOn of [true, false]) {
      await db.setFlags({ trip_kernel_enabled: kernelOn });
      try {
        await retireLayoverMirror(db.client, sessionId, tripId, eve.id, "cancelled");
        await mirrorSessionToTrip(db.client, db.client, { id: theirs, tripId, arrivalTime: iso(t0), departureTime: iso(t0 + H), manualCity: null, manualIata: null, manualAirportName: null } as any, null, eve.id);
        assert.deepEqual(await planRow(tripId, sessionId), before, `kernel ${kernelOn ? "on" : "off"}`);
        assert.equal((await planRows(tripId, theirs)).length, 0, `kernel ${kernelOn ? "on" : "off"}`);
      } finally {
        await db.setFlags({ trip_kernel_enabled: true });
      }
    }
  });

  // ── E: the booked times ────────────────────────────────────────────────────

  const edit = (user: PressedUser, tripId: string, segmentId: string, body: unknown, key?: string) =>
    app.call("PATCH", `/api/trips/${tripId}/flight-segments/${segmentId}`, user, body, key ? { "idempotency-key": key } : {});

  it("E1 the flight is rescheduled: it moves, the traveller's own layover and its plan row move with it, a crew-mate's does not and is not mentioned", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const [mine, his] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f)];
    await shown(ana, tripId, mine); const hisRow = await shown(bob, tripId, his);

    const later = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 9 * H), arrivalLocal: wall(NRT, t0 + 16 * H) });
    assert.equal(later.status, 200, later.raw);
    assert.deepEqual(later.body.layovers, { updated: 1, notUpdated: 0 }, "her own; his, which has other times now, is his");
    assert.equal(later.body.degraded, undefined, later.raw);
    namesNobody(later, [bob], [mine, his]);
    const row = await segment(f.onward);
    assert.deepEqual([at(row.planned_departure_at), at(row.planned_arrival_at)], [t0 + 9 * H, t0 + 16 * H]);
    assert.equal(later.body.segment.bestKnownDeparture.at, iso(t0 + 9 * H));
    assert.equal(at((await layover(mine)).departure_time), t0 + 9 * H);
    assert.equal(at((await planRow(tripId, mine)).ends_at), t0 + 9 * H);
    assert.equal(at((await layover(his)).departure_time), t0 + 7 * H, "a crew-mate's deadline is not set by somebody else's edit");
    assert.deepEqual(await planRow(tripId, his), hisRow);

    const earlier = await edit(ana, tripId, f.inbound, { arrivalLocal: wall(SIN, t0 + 2 * H) });
    assert.equal(earlier.status, 200, earlier.raw);
    assert.deepEqual(earlier.body.layovers, { updated: 1, notUpdated: 0 });
    assert.deepEqual([at((await layover(mine)).arrival_time), at((await planRow(tripId, mine)).starts_at)], [t0 + 2 * H, t0 + 2 * H]);
    assert.equal(at((await segment(f.inbound)).planned_departure_at), t0 - 3 * H, "the time that was not sent stays");
    const why = (await eventsOf(mine)).filter((e) => e.metadata?.flightEdit);
    assert.deepEqual(why.map((e) => [e.event_type, e.metadata.flightEdit.segmentId, e.metadata.flightEdit.role]), [["session_updated", f.onward, "departure"], ["session_updated", f.inbound, "arrival"]], "the layover's own history says what moved it");
  });

  it("E2 the layover's state goes on by the graph, as it does for a reported delay", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    assert.equal((await layover(sessionId)).state, "DETECTED");
    await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 10 * H), arrivalLocal: wall(NRT, t0 + 17 * H) });
    assert.equal((await layover(sessionId)).state, "DISRUPTED", "three hours more is a material change (§5)");
  });

  it("E3 an estimate older than the new booked time no longer counts; the other time's estimate does, until it cannot be true", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const report = (body: unknown) => app.call("POST", `/api/trips/${tripId}/flight-segments/${f.onward}/status`, ana, body);
    assert.equal((await report({ status: "delayed", estimatedDepartureLocal: wall(SIN, t0 + 8 * H), estimatedArrivalLocal: wall(NRT, t0 + 15 * H), departureGate: "B4" })).status, 200);
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 8 * H);

    // Only the landing is corrected: the delay reported for the departure still holds.
    const landing = await edit(ana, tripId, f.onward, { arrivalLocal: wall(NRT, t0 + 14.5 * H) });
    assert.equal(landing.status, 200, landing.raw);
    let row = await segment(f.onward);
    assert.equal(row.estimated_arrival_at, null, "what was typed is the best-known landing");
    assert.equal(at(row.estimated_departure_at), t0 + 8 * H, "nobody said anything about the departure");
    assert.equal(row.flight_status, "delayed");
    assert.deepEqual([landing.body.segment.bestKnownArrival, landing.body.segment.bestKnownDeparture], [{ at: iso(t0 + 14.5 * H), basis: "scheduled" }, { at: iso(t0 + 8 * H), basis: "estimated" }]);
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 8 * H, "so the layover still ends with the delay");

    // Now the departure is booked anew: the older estimate would have hidden it.
    const departure = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 9 * H) });
    assert.equal(departure.status, 200, departure.raw);
    row = await segment(f.onward);
    assert.equal(row.estimated_departure_at, null);
    assert.equal(row.flight_status, "unknown", "with no estimate left nothing says it is delayed");
    assert.equal(row.departure_gate, "B4", "the gate is not a time and stays");
    assert.deepEqual(departure.body.segment.bestKnownDeparture, { at: iso(t0 + 9 * H), basis: "scheduled" });
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 9 * H);

    // An estimate that the new booked time contradicts goes too: it would land before it leaves.
    assert.equal((await report({ status: "boarding", estimatedArrivalLocal: wall(NRT, t0 + 12 * H) })).status, 200);
    const over = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 12 * H) });
    assert.equal(over.status, 200, over.raw);
    row = await segment(f.onward);
    assert.equal(row.estimated_arrival_at, null);
    assert.equal(row.flight_status, "boarding", "a fact about the flight itself is not a delay and stays");
  });

  it("E4 new times that leave no layover: the flight is saved, the layover keeps its hours and says the connection is broken", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const planned = await shown(ana, tripId, sessionId);
    const r = await edit(ana, tripId, f.inbound, { arrivalLocal: wall(SIN, t0 + 8 * H) });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.layovers, { updated: 0, notUpdated: 1 });
    assert.equal(at((await segment(f.inbound)).planned_arrival_at), t0 + 8 * H);
    const row = await layover(sessionId);
    assert.deepEqual([at(row.arrival_time), at(row.departure_time), row.state], [t0 + H, t0 + 7 * H, "DISRUPTED"]);
    assert.deepEqual(await planRow(tripId, sessionId), planned);
    const card = await app.call("GET", `/api/trips/${tripId}/layover-connections`, ana);
    assert.equal(card.body.connections.length, 0, "the two flights no longer connect");
  });

  it("E5 a boarding time outside the new window is dropped, one inside it stays", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { boardingTime: iso(t0 + 6.5 * H) });
    await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 6.75 * H) });
    assert.equal(at((await layover(sessionId)).boarding_time), t0 + 6.5 * H, "still before the departure");
    await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 6 * H) });
    const row = await layover(sessionId);
    assert.equal(at(row.departure_time), t0 + 6 * H);
    assert.equal(row.boarding_time, null, "boarding after the departure is no boarding time");
  });

  it("E6 only the person who entered the flight, the trip's owner or a co-host may change it; the rest of the crew and everybody else are refused and nothing moves", async () => {
    const [ana, bob, cy, dee, eve] = await people("ana", "bob", "cy", "dee", "eve");
    const tripId = await trip(ana, { member: [bob, dee], co_host: [cy] });
    const f = await flights(bob, tripId);
    const before = await segment(f.onward);
    for (const [who, status] of [[dee, 403], [eve, 403]] as const) {
      const r = await edit(who, tripId, f.onward, { departureLocal: wall(SIN, t0 + 8 * H) });
      assert.equal(r.status, status, `${who.handle}: ${r.raw}`);
    }
    assert.deepEqual(await segment(f.onward), before);
    for (const [who, h] of [[bob, 8], [cy, 9], [ana, 10]] as const) {
      const r = await edit(who, tripId, f.onward, { departureLocal: wall(SIN, t0 + h * H) });
      assert.equal(r.status, 200, `${who.handle}: ${r.raw}`);
      assert.equal(at((await segment(f.onward)).planned_departure_at), t0 + h * H);
    }
  });

  it("E7 refused by the rules a new flight is held to, and nothing is written", async () => {
    const [ana, bob] = await people("ana", "bob");
    const [tripId, elsewhere] = [await trip(ana), await trip(ana, { member: [bob] })];
    const f = await flights(ana, tripId);
    const nowhere = (await kernel(tripId, ana, "ADD_TRANSPORT_SEGMENT", { mode: "flight", planned_departure_at: iso(t0), planned_arrival_at: iso(t0 + H) })).id;
    const before = await commandsOf(tripId);
    for (const [name, segmentId, body, status, says] of [
      ["it would land before it leaves", f.onward, { departureLocal: wall(SIN, t0 + 15 * H) }, 400, /land after it leaves/],
      ["longer than a day", f.onward, { arrivalLocal: wall(NRT, t0 + 32 * H) }, 400, /24 hours/],
      ["nothing to change", f.onward, {}, 400, /departureLocal, arrivalLocal/],
      ["not a local time", f.onward, { departureLocal: iso(t0) }, 400, /departureLocal/],
      ["no such day", f.onward, { departureLocal: "2027-13-40T10:00" }, 400, /valid local time/],
      ["a key it does not know", f.onward, { departureLocal: wall(SIN, t0 + 8 * H), bookingRef: "x" }, 400, /./],
      ["a flight without airports", nowhere, { departureLocal: wall(SIN, t0) }, 400, /which airport/],
      ["no such flight", randomUUID(), { departureLocal: wall(SIN, t0) }, 404, /No such flight/],
    ] as const) {
      const r = await edit(ana, tripId, segmentId, body);
      assert.equal(r.status, status, `${name}: ${r.raw}`);
      assert.match(r.body.message, says, name);
    }
    for (const who of [ana, bob]) assert.equal((await edit(who, elsewhere, f.onward, { departureLocal: wall(SIN, t0 + 8 * H) })).status, 404, "a flight of another trip is not this trip's, and nobody is told that it exists");
    assert.deepEqual(await commandsOf(tripId), before);
  });

  it("E8 the same request again changes nothing twice and is answered the same; the same key for another time is another request", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const [mine] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f)];
    await app.call("POST", `/api/trips/${tripId}/flight-segments/${f.onward}/status`, ana, { estimatedDepartureLocal: wall(SIN, t0 + 7.5 * H), status: "delayed" });
    const key = randomUUID();
    const body = { departureLocal: wall(SIN, t0 + 9 * H), arrivalLocal: wall(NRT, t0 + 16 * H) };
    const first = await edit(ana, tripId, f.onward, body, key);
    assert.equal(first.status, 200, first.raw);
    const world = async () => JSON.stringify([await commandsOf(tripId), await segment(f.onward), await layover(mine), await eventsOf(mine), await planRows(tripId, mine), (await one(`SELECT version FROM public.trips WHERE id = '${tripId}'`)).version]);
    const settled = await world();
    const again = await edit(ana, tripId, f.onward, body, key);
    assert.equal(again.status, 200, again.raw);
    assert.equal(again.body.duplicate, true);
    assert.deepEqual(again.body.segment, first.body.segment);
    assert.deepEqual(again.body.layovers, first.body.layovers);
    assert.deepEqual(first.body.layovers, { updated: 1, notUpdated: 0 });
    assert.equal(await world(), settled, "not one row written the second time");
    const other = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 10 * H) }, key);
    assert.equal(other.body.duplicate, false, other.raw);
    assert.equal(at((await segment(f.onward)).planned_departure_at), t0 + 10 * H, "an edit is never swallowed because its key was used before");
  });

  it("E9 layovers that cannot be read do not fail the edit, and the answer says that it does not know", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const r = await withClient(watched("layover_sessions").client, () => edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 9 * H) }));
    assert.equal(r.status, 200, r.raw);
    assert.equal(at((await segment(f.onward)).planned_departure_at), t0 + 9 * H);
    assert.deepEqual([r.body.degraded, r.body.degradedReasons], [true, ["layovers_unreadable"]]);
    assert.equal(at((await layover(sessionId)).departure_time), t0 + 7 * H);
  });

  it("E10 a layover that is over, and the traveller's own that is already on the way back, are left alone; the second is counted", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const [returning, over] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f)];
    await app.call("DELETE", `/api/airport/sessions/${over}?outcome=completed`, bob);
    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${returning}'`);
    const before = [await layover(returning), await layover(over)];
    const r = await edit(ana, tripId, f.inbound, { arrivalLocal: wall(SIN, t0 + 8 * H) }); // later than the onward leaves: for an active layover a disruption (E4)
    assert.deepEqual(r.body.layovers, { updated: 0, notUpdated: 1 }, r.raw);
    assert.deepEqual([await layover(returning), await layover(over)], before, "somebody walking back to the gate is not told that everything is open again");
  });

  it("E11 when the inbound leaves is not when the layover ends: a report about it re-plans no layover", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const nowMs = Date.now();
    const outcome = await applyFlightStatusUpdate(db.client, {
      source: "traveller", segmentId: f.inbound, actorUserId: ana.id, observedAt: iso(nowMs), observation: { estimatedDepartureAt: iso(t0 - 2 * H) },
    }, { nowMs });
    assert.ok(outcome.ok);
    assert.equal(outcome.segments[0]!.changes!.departureMovedMinutes, 60);
    assert.deepEqual(outcome.segments[0]!.replan, [], "no event is about this layover");
    const both = await applyFlightStatusUpdate(db.client, {
      source: "traveller", segmentId: f.inbound, actorUserId: ana.id, observedAt: iso(nowMs + 1), observation: { estimatedDepartureAt: iso(t0 - H), estimatedArrivalAt: iso(t0 + 2 * H) },
    }, { nowMs: nowMs + 1 });
    assert.ok(both.ok);
    assert.deepEqual(both.segments[0]!.replan.map((x) => [x.eventType, (x.report as any).impacted]), [["flight.arrival_delayed", 1]], "only the landing is");
    assert.deepEqual([at((await layover(sessionId)).arrival_time), at((await layover(sessionId)).departure_time)], [t0 + 2 * H, t0 + 7 * H]);
  });

  it("E12 a change made against a trip that has moved on is refused, and one made against the trip as it is goes through", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const { legId } = await leg(ana, tripId);
    const version = async () => Number((await one(`SELECT version FROM public.trips WHERE id = '${tripId}'`)).version);
    const send = (method: string, path: string, body: unknown, seen: number) => app.call(method, `/api/trips/${tripId}/flight-segments/${f.onward}${path}`, ana, body, { "if-match": String(seen) });
    const requests = [["PATCH", "", { departureLocal: wall(SIN, t0 + 8 * H) }], ["PUT", "/leg", { legId }], ["DELETE", "", undefined]] as const;
    const [before, stale] = [await segment(f.onward), (await version()) - 1];
    for (const [method, path, body] of requests) {
      const r = await send(method, path, body, stale);
      assert.deepEqual([r.status, r.body.error], [409, "conflict"], `${method}${path}: ${r.raw}`);
    }
    assert.deepEqual(await segment(f.onward), before);
    for (const [method, path, body] of requests) assert.equal((await send(method, path, body, await version())).status, 200, `${method}${path}`);
  });

  it("E13 a member who only keeps the record of the trip changes none of its flights, not even one they entered", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(bob, tripId);
    await db.exec(`UPDATE public.trip_members SET permissions = '{"access":"retained_record_only"}'::jsonb WHERE trip_id = '${tripId}' AND user_id = '${bob.id}'`);
    const before = await segment(f.onward);
    for (const r of [await edit(bob, tripId, f.onward, { departureLocal: wall(SIN, t0 + 8 * H) }), await place(bob, tripId, f.onward, null), await remove(bob, tripId, f.onward)]) {
      assert.deepEqual([r.status, r.body.error], [403, "trip_record_read_only"], r.raw);
    }
    assert.deepEqual(await segment(f.onward), before);
  });

  it("E14 a layover that was moved to another trip still follows the flight it is on, and its row there follows it", async () => {
    const [ana] = await people("ana");
    const [tripId, elsewhere] = [await trip(ana), await trip(ana)];
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { tripId: elsewhere });
    const r = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 9 * H) });
    assert.deepEqual(r.body.layovers, { updated: 1, notUpdated: 0 }, r.raw);
    assert.equal(at((await planRow(elsewhere, sessionId)).ends_at), t0 + 9 * H);
    assert.equal((await planRows(tripId, sessionId)).filter((x) => x.removed_at === null).length, 0, "and no row comes back to the trip it left");
  });

  it("E15 a flight between two layovers: its landing moves the one it lands into and says nothing about the one it leaves", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const third = await app.call("POST", `/api/trips/${tripId}/flight-segments`, ana, { flight: "NH 7", departureAirport: "NRT", arrivalAirport: "HKG", departureLocal: wall(NRT, t0 + 20 * H), arrivalLocal: wall(HKG, t0 + 25 * H) });
    assert.equal(third.status, 201, third.raw);
    const inSingapore = await startLayover(ana, tripId, f);
    const inTokyo = await startLayover(ana, tripId, { inbound: f.onward, onward: third.body.segment.id });
    // The traveller counts with an earlier end in Singapore than the flight has. That is not this edit's business.
    await app.call("PATCH", `/api/airport/sessions/${inSingapore}`, ana, { departureTime: iso(t0 + 6 * H) });
    const r = await edit(ana, tripId, f.onward, { arrivalLocal: wall(NRT, t0 + 15 * H) });
    assert.deepEqual(r.body.layovers, { updated: 1, notUpdated: 0 }, r.raw);
    assert.equal(at((await layover(inTokyo)).arrival_time), t0 + 15 * H);
    assert.equal(at((await layover(inSingapore)).departure_time), t0 + 6 * H);
    const both = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 8 * H) });
    assert.deepEqual(both.body.layovers, { updated: 1, notUpdated: 0 }, both.raw);
    assert.deepEqual([at((await layover(inSingapore)).departure_time), at((await layover(inTokyo)).arrival_time)], [t0 + 8 * H, t0 + 15 * H]);
  });

  // ── L: its place in the trip ───────────────────────────────────────────────

  /** Two stages and the leg between them. */
  async function leg(owner: PressedUser, tripId: string): Promise<{ legId: string; stageId: string }> {
    const stage = async (sequence: number) => (await one(`INSERT INTO public.trip_stages (trip_id, stage_type, place_id, timezone, sequence) VALUES ('${tripId}', 'city', gen_random_uuid(), 'Asia/Tokyo', ${sequence}) RETURNING id`)).id as string;
    const [from, to] = [await stage(1), await stage(2)];
    return { legId: (await kernel(tripId, owner, "ADD_LEG", { from_stage_id: from, to_stage_id: to, leg_type: "flight" })).id, stageId: from };
  }
  const place = (user: PressedUser, tripId: string, segmentId: string, legId: unknown, key?: string) =>
    app.call("PUT", `/api/trips/${tripId}/flight-segments/${segmentId}/leg`, user, { legId }, key ? { "idempotency-key": key } : {});

  it("L1 any member may say which leg a flight is flown on, and take it off again; the same request again changes nothing", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const { legId } = await leg(ana, tripId);
    const key = randomUUID();
    const r = await place(bob, tripId, f.inbound, legId, key);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.segment.legId, legId);
    assert.equal((await segment(f.inbound)).leg_id, legId);
    const before = await commandsOf(tripId);
    const again = await place(bob, tripId, f.inbound, legId, key);
    assert.deepEqual([again.status, again.body.duplicate, again.body.segment.legId], [200, true, legId], again.raw);
    assert.deepEqual(await commandsOf(tripId), before);
    assert.equal((await place(ana, tripId, f.inbound, null)).status, 200);
    assert.equal((await segment(f.inbound)).leg_id, null);
  });

  it("L2 a leg of another trip, a leg that is not there, a flight that is not there, somebody outside the trip: refused, and nothing is issued", async () => {
    const [ana, eve] = await people("ana", "eve");
    const [tripId, elsewhere] = [await trip(ana), await trip(ana)];
    const f = await flights(ana, tripId);
    const { legId } = await leg(ana, elsewhere);
    const before = await commandsOf(tripId);
    for (const [who, segmentId, id, status] of [
      [ana, f.inbound, legId, 404], [ana, f.inbound, randomUUID(), 404], [ana, randomUUID(), null, 404], [ana, f.inbound, "not-a-leg", 400], [ana, f.inbound, undefined, 400], [eve, f.inbound, null, 403],
    ] as const) {
      const r = await place(who, tripId, segmentId, id);
      assert.equal(r.status, status, `${String(id)}: ${r.raw}`);
    }
    assert.equal((await segment(f.inbound)).leg_id, null);
    assert.deepEqual(await commandsOf(tripId), before);
  });

  // ── R: its removal ─────────────────────────────────────────────────────────

  const remove = (user: PressedUser, tripId: string, segmentId: string, key?: string) =>
    app.call("DELETE", `/api/trips/${tripId}/flight-segments/${segmentId}`, user, undefined, key ? { "idempotency-key": key } : {});

  it("R1 a removed flight is gone; the layovers on it stay as they are, without it, and each one's history says which flight it lost", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana, { member: [bob, cy] });
    const f = await flights(ana, tripId);
    const [mine, his, over] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f), await startLayover(cy, tripId, f)];
    await app.call("DELETE", `/api/airport/sessions/${over}`, cy);
    const planned = await shown(ana, tripId, mine);
    const r = await remove(ana, tripId, f.onward);
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual([r.body.removed, r.body.layoversUnlinked], [true, 1], "her own");
    namesNobody(r, [bob, cy], [mine, his, over]);
    assert.equal(await segment(f.onward), undefined);
    for (const [who, id] of [[ana, mine], [bob, his]] as const) {
      const row = await layover(id);
      assert.deepEqual([row.status, row.arrival_segment_id, row.departure_segment_id, at(row.arrival_time), at(row.departure_time)], ["active", f.inbound, null, t0 + H, t0 + 7 * H]);
      const lost = (await eventsOf(id)).filter((e) => e.metadata?.flightRemoved);
      assert.equal(lost.length, 1);
      assert.deepEqual([lost[0].event_type, lost[0].user_id, lost[0].metadata.flightRemoved], ["session_updated", who.id, { segmentId: f.onward, side: "departure", designator: "SQ638", departureAirport: "SIN", arrivalAirport: "NRT" }]);
    }
    assert.equal((await eventsOf(over)).filter((e) => e.metadata?.flightRemoved).length, 0);
    assert.deepEqual(await planRow(tripId, mine), planned, "and the layover is still in the trip's plan");
  });

  it("R2 a crew member who did not enter the flight cannot take it out; a co-host and the owner can", async () => {
    const [ana, bob, cy, dee] = await people("ana", "bob", "cy", "dee");
    const tripId = await trip(ana, { member: [bob, dee], co_host: [cy] });
    const f = await flights(bob, tripId);
    const no = await remove(dee, tripId, f.inbound);
    assert.equal(no.status, 403, no.raw);
    assert.ok(await segment(f.inbound));
    assert.equal((await remove(cy, tripId, f.inbound)).status, 200);
    assert.equal((await remove(ana, tripId, f.onward)).status, 200);
    assert.equal(await count(`public.trip_transport_segments WHERE trip_id = '${tripId}'`), 0);
  });

  it("R3 the same removal again is the same answer; another request for a flight that is gone is 'not found'; and no other segment can be removed by this door", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const train = (await kernel(tripId, bob, "ADD_TRANSPORT_SEGMENT", { mode: "train", from_label: "Narita", to_label: "Tokyo" })).id;
    const key = randomUUID();
    assert.equal((await remove(ana, tripId, f.onward, key)).status, 200);
    const [cmds, events] = [await commandsOf(tripId), (await eventsOf(sessionId)).length];
    const again = await remove(ana, tripId, f.onward, key);
    assert.deepEqual([again.status, again.body.removed, again.body.duplicate], [200, true, true], again.raw);
    assert.equal((await remove(bob, tripId, f.onward, key)).status, 404, "the key was somebody else's");
    assert.equal((await remove(ana, tripId, f.onward)).status, 404);
    assert.equal((await remove(ana, tripId, train)).status, 404, "a train is not a flight");
    assert.ok(await segment(train));
    assert.deepEqual([await commandsOf(tripId), (await eventsOf(sessionId)).length], [cmds, events]);
  });

  // ── G: the generic command door ────────────────────────────────────────────

  const command = (user: PressedUser, tripId: string, type: string, payload: unknown, key: string = randomUUID()) =>
    app.call("POST", `/api/trips/${tripId}/commands`, user, { type, payload, idempotency_key: key });

  it("G1 UPDATE_TRANSPORT_SEGMENT: the older estimate goes, the traveller's own layover and its row follow, and once is enough", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const [mine, his] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f)];
    await shown(ana, tripId, mine);
    await app.call("POST", `/api/trips/${tripId}/flight-segments/${f.onward}/status`, ana, { estimatedDepartureLocal: wall(SIN, t0 + 7.5 * H) });
    const key = randomUUID();
    const payload = { segment_id: f.onward, patch: { planned_departure_at: iso(t0 + 9 * H), planned_arrival_at: iso(t0 + 16 * H) } };
    const r = await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", payload, key);
    assert.equal(r.status, 200, r.raw);
    assert.equal((await segment(f.onward)).estimated_departure_at, null);
    assert.equal(at((await layover(mine)).departure_time), t0 + 9 * H);
    assert.equal(at((await planRow(tripId, mine)).ends_at), t0 + 9 * H);
    assert.equal(at((await layover(his)).departure_time), t0 + 7 * H);
    namesNobody(r, [bob], [mine, his]);
    const [cmds, events] = [await commandsOf(tripId), (await eventsOf(mine)).length];
    const again = await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", payload, key);
    assert.deepEqual([again.status, again.body.duplicate], [200, true], again.raw);
    assert.deepEqual([await commandsOf(tripId), (await eventsOf(mine)).length], [cmds, events]);
  });

  it("G2 SET_TRANSPORT_STATE cancelled: the flight reads as cancelled everywhere, the traveller's own layover knows, a crew-mate's is not touched", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    const [mine, his] = [await startLayover(ana, tripId, f), await startLayover(bob, tripId, f)];
    const hisBefore = await layover(his);
    const r = await command(ana, tripId, "SET_TRANSPORT_STATE", { segment_id: f.onward, state: "cancelled" });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual([(await segment(f.onward)).state, (await segment(f.onward)).flight_status], ["cancelled", "unknown"], "2782's state, not an observation");
    const list = await app.call("GET", `/api/trips/${tripId}/flight-segments`, ana);
    const shownFlight = list.body.segments.find((s: any) => s.id === f.onward);
    assert.deepEqual([shownFlight.state, shownFlight.status, shownFlight.statusSource], ["cancelled", "cancelled", "traveller"]);
    const card = await app.call("GET", `/api/trips/${tripId}/layover-connections`, ana);
    assert.equal(card.body.connections[0].missedConnection.risk, "missed", card.raw.slice(0, 600));
    const row = await layover(mine);
    assert.deepEqual([row.state, row.status, at(row.departure_time)], ["CANCELLED", "active", t0 + 7 * H], "still mid-layover, with nothing to catch");
    assert.deepEqual(await layover(his), hisBefore);
  });

  it("G3 the inbound cancelled: its layover is disrupted, not cancelled", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    await command(ana, tripId, "SET_TRANSPORT_STATE", { segment_id: f.inbound, state: "cancelled" });
    assert.equal((await layover(sessionId)).state, "DISRUPTED");
  });

  it("G4 REMOVE_TRANSPORT_SEGMENT: the layover stays, unlinked, and its history says so", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const r = await command(ana, tripId, "REMOVE_TRANSPORT_SEGMENT", { segment_id: f.inbound });
    assert.equal(r.status, 200, r.raw);
    const row = await layover(sessionId);
    assert.deepEqual([row.status, row.arrival_segment_id, row.departure_segment_id, at(row.arrival_time)], ["active", null, f.onward, t0 + H]);
    assert.deepEqual((await eventsOf(sessionId)).filter((e) => e.metadata?.flightRemoved).map((e) => e.metadata.flightRemoved.side), ["arrival"]);
  });

  it("G5 the typed routes' rule holds here too: a crew-mate may place a flight, not change, cancel or remove it; a train is anybody's as before", async () => {
    const [ana, bob, cy, dee] = await people("ana", "bob", "cy", "dee");
    const tripId = await trip(ana, { member: [bob, dee], co_host: [cy] });
    const f = await flights(bob, tripId);
    const { legId, stageId } = await leg(ana, tripId);
    const before = await segment(f.onward);
    for (const [type, payload] of [
      ["UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { planned_departure_at: iso(t0 + 8 * H) } }],
      ["UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { leg_id: legId, booking_ref: "mine now" } }],
      ["SET_TRANSPORT_STATE", { segment_id: f.onward, state: "cancelled" }],
      ["REMOVE_TRANSPORT_SEGMENT", { segment_id: f.onward }],
    ] as const) {
      const r = await command(dee, tripId, type, payload);
      assert.deepEqual([r.status, r.body.reason], [403, "TRIP_AUTH_NOT_CREATOR"], `${type}: ${r.raw}`);
    }
    for (const spelled of [f.onward.replace(/-/g, ""), `{${f.onward}}`]) {
      const r = await command(dee, tripId, "REMOVE_TRANSPORT_SEGMENT", { segment_id: spelled });
      assert.equal(r.status, 400, `the same flight, spelled another way: ${r.raw}`);
    }
    assert.deepEqual(await segment(f.onward), before);
    assert.equal((await command(dee, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { leg_id: legId, stage_id: stageId } })).status, 200);
    assert.equal((await segment(f.onward)).leg_id, legId);
    assert.equal((await command(cy, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { planned_departure_at: iso(t0 + 8 * H) } })).status, 200, "a co-host may");
    const train = (await kernel(tripId, bob, "ADD_TRANSPORT_SEGMENT", { mode: "train", from_label: "Narita", to_label: "Tokyo" })).id;
    assert.equal((await command(dee, tripId, "REMOVE_TRANSPORT_SEGMENT", { segment_id: train })).status, 200);
  });

  it("G6 a leg or stage of another trip is refused before anything is issued, for a train as for a flight, whatever its spelling and with trip flights switched off", async () => {
    const [ana] = await people("ana");
    const [tripId, elsewhere] = [await trip(ana), await trip(ana)];
    const f = await flights(ana, tripId);
    const train = (await kernel(tripId, ana, "ADD_TRANSPORT_SEGMENT", { mode: "train", from_label: "Narita", to_label: "Tokyo" })).id;
    const foreign = await leg(ana, elsewhere);
    const before = await commandsOf(tripId);
    const refused = async () => {
      for (const segmentId of [f.inbound, train]) {
        for (const [patch, status, reason] of [
          [{ leg_id: foreign.legId }, 404, "TRIP_LEG_NOT_FOUND"], [{ stage_id: foreign.stageId }, 404, "TRIP_STAGE_NOT_FOUND"],
          [{ leg_id: foreign.legId.replace(/-/g, "") }, 400, "TRIP_COMMAND_MALFORMED"], [{ stage_id: `{${foreign.stageId}}` }, 400, "TRIP_COMMAND_MALFORMED"],
        ] as const) {
          const r = await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: segmentId, patch });
          assert.deepEqual([r.status, r.body.reason], [status, reason], `${JSON.stringify(patch)}: ${r.raw}`);
        }
        const row = await segment(segmentId);
        assert.deepEqual([row.leg_id, row.stage_id], [null, null]);
      }
    };
    await refused();
    await db.setFlags({ trip_flight_segments_enabled: false });
    try { await refused(); } finally { await db.setFlags({ trip_flight_segments_enabled: true }); }
    assert.deepEqual(await commandsOf(tripId), before);
  });

  // ── B: a booking reference is for the person who entered it ────────────────

  it("B1 no reply gives a booking reference to anybody but the person who entered it, not even to the trip's owner", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana, { member: [bob], co_host: [cy] });
    const added = await app.call("POST", `/api/trips/${tripId}/flight-segments`, bob, { flight: "SQ 638", departureAirport: "SIN", arrivalAirport: "NRT", departureLocal: wall(SIN, t0 + 7 * H), arrivalLocal: wall(NRT, t0 + 14 * H), bookingRef: "PNR-9ZQX" });
    assert.equal(added.body.segment.bookingRef, "PNR-9ZQX", "they may read what they typed");
    const id = added.body.segment.id;
    const seen = async (who: PressedUser) => (await app.call("GET", `/api/trips/${tripId}/flight-segments`, who)).body.segments.find((s: any) => s.id === id).bookingRef;
    assert.equal(await seen(bob), "PNR-9ZQX");
    for (const who of [ana, cy]) assert.equal(await seen(who), null);
    const { legId } = await leg(ana, tripId);
    for (const [name, r] of [
      ["GET", await app.call("GET", `/api/trips/${tripId}/flight-segments`, ana)],
      ["PUT leg", await place(cy, tripId, id, legId)],
      ["PATCH", await edit(ana, tripId, id, { departureLocal: wall(SIN, t0 + 8 * H) })],
      ["command", await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: id, patch: { to_label: "Narita" } })],
      ["state", await command(cy, tripId, "SET_TRANSPORT_STATE", { segment_id: id, state: "booked" })],
    ] as const) {
      assert.equal(r.status, 200, `${name}: ${r.raw}`);
      assert.ok(!r.raw.includes("PNR-9ZQX"), `${name} gives it away: ${r.raw.slice(0, 300)}`);
    }
    assert.equal((await command(bob, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: id, patch: { to_label: "NRT" } })).body.result.booking_ref, "PNR-9ZQX", "their own command answers with it");
    assert.equal((await segment(id)).booking_ref, "PNR-9ZQX", "and it is still stored");
  });

  // ── N: nobody learns that somebody else has a layover ──────────────────────

  /** A reply without what differs between any two trips: the ids, in the order they appear, and the running numbers and clocks of the writes themselves. */
  function plain(r: Reply): string {
    const seen = new Map<string, string>();
    const text = r.raw.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => { if (!seen.has(id)) seen.set(id, `<${seen.size + 1}>`); return seen.get(id)!; });
    return `${r.status} ${text.replace(/"(version|sequence|created_at|updated_at|statusObservedAt|flight_status_observed_at)":("[^"]*"|\d+)/g, '"$1":"-"')}`;
  }

  it("N1 a host who changes, cancels and removes a flight gets word for word the answers of a trip on which nobody has a layover", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const world = async () => {
      const tripId = await trip(ana, { member: [bob, cy] });
      const [first, second] = [await flights(ana, tripId), await flights(ana, tripId, { inbound: { flight: "SQ 899" }, onward: { flight: "SQ 644" } })];
      return { tripId, first, second };
    };
    const [theirs, unread, nobodys] = [await world(), await world(), await world()];
    const layovers: string[] = [];
    for (const w of [theirs, unread]) for (const who of [bob, cy]) for (const f of [w.first, w.second]) layovers.push(await startLayover(who, w.tripId, f));

    const answers = async ({ tripId, first, second }: typeof theirs, others: "read" | "unreadable") => {
      const key = randomUUID();
      const client = others === "read" ? db.client : watched("layover_sessions", "neq").client;
      return withClient(client, async () => {
        const out: Reply[] = [];
        out.push(await edit(ana, tripId, first.onward, { departureLocal: wall(SIN, t0 + 9 * H) }, key));
        out.push(await edit(ana, tripId, first.onward, { departureLocal: wall(SIN, t0 + 9 * H) }, key));
        out.push(await edit(ana, tripId, first.inbound, { arrivalLocal: wall(SIN, t0 + 10 * H) })); // for bob and cy: no layover left between the two
        out.push(await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: second.onward, patch: { planned_departure_at: iso(t0 + 8 * H) } }));
        out.push(await command(ana, tripId, "SET_TRANSPORT_STATE", { segment_id: second.onward, state: "cancelled" }));
        out.push(await command(ana, tripId, "REMOVE_TRANSPORT_SEGMENT", { segment_id: second.inbound }));
        out.push(await remove(ana, tripId, first.onward, key));
        out.push(await remove(ana, tripId, first.onward, key));
        return out;
      });
    };
    const without = await answers(nobodys, "read");
    assert.deepEqual(without.map((r) => r.status), without.map(() => 200), without.map((r) => r.raw).join("\n"));
    for (const [name, replies] of [["with two layovers on every flight", await answers(theirs, "read")], ["and with those two unreadable", await answers(unread, "unreadable")]] as const) {
      assert.deepEqual(replies.map(plain), without.map(plain), name);
      for (const r of replies) namesNobody(r, [bob, cy], layovers);
    }
    for (const id of layovers) assert.equal(at((await layover(id)).departure_time), t0 + 7 * H, "and none of their layovers was moved");
  });

  it("N2 the trip's stored snapshot shows somebody else's layover as a private plan like any other, and its owner the row as it is", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(bob, { member: [ana] });
    const sessionId = await typeLayover(ana, tripId);
    const row = await planRow(tripId, sessionId);
    assert.equal((await one(`SELECT public.trip_snapshot_write('${tripId}') AS r`)).r.ok, true);
    const stored = async () => (await one(`SELECT snapshot_json AS s FROM public.trip_snapshots WHERE trip_id = '${tripId}'`)).s.plans[row.id];
    const read = (who: PressedUser) => app.call("GET", `/api/trips/${tripId}/snapshots/latest`, who);
    // As this schema stores it (3976 keeps a private title out of storage), and as it was stored before that.
    for (const title of [(await stored()).title, "Layover in Singapore (SIN)"]) {
      await db.exec(`UPDATE public.trip_snapshots SET snapshot_json = jsonb_set(snapshot_json, '{plans,${row.id},title}', '${JSON.stringify(title)}'::jsonb) WHERE trip_id = '${tripId}'`);
      const entry = await stored();
      assert.deepEqual([entry.title, entry.plan_scope], [title, "solo"], "what is stored");
      const [hers, his] = [await read(ana), await read(bob)];
      assert.deepEqual(hers.body.snapshot.plans[row.id], entry);
      assert.deepEqual(his.body.snapshot.plans[row.id], { ...entry, title: "Private plan", plan_scope: "all_crew" });
      for (const word of ["solo", "Singapore", "SIN", "ayover", sessionId]) assert.ok(!his.raw.includes(word), `it says "${word}": ${his.raw.slice(0, 500)}`);
    }
  });

  it("N3 a member who starts or skips what they are shown as a private plan is not told what it was", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const [first, second] = [await typeLayover(ana, tripId), await typeLayover(ana, tripId)];
    for (const [sessionId, type, status] of [[first, "START_PLAN", "in_progress"], [second, "SKIP_PLAN", "skipped"]] as const) {
      const row = await planRow(tripId, sessionId);
      const his = await command(bob, tripId, type, { item_id: row.id });
      assert.deepEqual([his.status, his.body.result.id, his.body.result.status, his.body.result.title], [200, row.id, status, "Private plan"], his.raw);
      for (const word of ["solo", "Singapore", "SIN", "ayover", sessionId]) assert.ok(!his.raw.includes(word), `${type} says "${word}": ${his.raw.slice(0, 700)}`);
    }
    const third = await typeLayover(ana, tripId);
    const own = await command(ana, tripId, "START_PLAN", { item_id: (await planRow(tripId, third)).id });
    assert.deepEqual([own.body.result.title, own.body.result.plan_scope, own.body.result.source_id], ["Layover in Singapore (SIN)", "solo", third], own.raw);
  });

  // ── F: the flags off ───────────────────────────────────────────────────────

  it("F1 layover connections off: the flight routes work, no layover row is read or written, and the counts are zero", async () => {
    const [ana] = await people("ana");
    const tripId = await trip(ana);
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    const [row, events] = [await layover(sessionId), (await eventsOf(sessionId)).length];
    for (const off of ["layover_flight_connections_enabled", "airport_mode_enabled"]) {
      await db.setFlags({ [off]: false });
      try {
        const w = watched();
        await withClient(w.client, async () => {
          const r = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 9 * H) });
          assert.deepEqual([r.status, r.body.layovers, r.body.degraded], [200, { updated: 0, notUpdated: 0 }, undefined], r.raw);
          await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 7 * H) });
          const c = await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { planned_departure_at: iso(t0 + 8 * H) } });
          assert.deepEqual(Object.keys(c.body).sort(), ["contractVersion", "duplicate", "eventId", "ok", "result", "sequence", "version"], "the generic door answers as it did");
          await command(ana, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { planned_departure_at: iso(t0 + 7 * H) } });
        });
        assert.ok(w.tables.includes("trip_transport_segments"), "the watch sees what is read");
        assert.deepEqual(w.tables.filter((t) => t.startsWith("layover_")), [], off);
      } finally {
        await db.setFlags(FLAGS_ON);
      }
    }
    assert.deepEqual(await layover(sessionId), row);
    assert.equal((await eventsOf(sessionId)).length, events);
    await db.setFlags({ layover_flight_connections_enabled: false });
    try {
      const w = watched();
      const r = await withClient(w.client, () => remove(ana, tripId, f.onward));
      assert.deepEqual([r.status, r.body.layoversUnlinked], [200, 0], r.raw);
      assert.deepEqual(w.tables.filter((t) => t.startsWith("layover_")), []);
    } finally {
      await db.setFlags(FLAGS_ON);
    }
  });

  it("F2 trip flights off: the three routes are not there, and the generic door is what it was before them", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana, { member: [bob] });
    const f = await flights(ana, tripId);
    await db.setFlags({ trip_flight_segments_enabled: false });
    try {
      for (const r of [await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 8 * H) }), await place(ana, tripId, f.onward, null), await remove(ana, tripId, f.onward)]) {
        assert.deepEqual([r.status, r.body.error], [404, "feature_disabled"], r.raw);
      }
      assert.equal(at((await segment(f.onward)).planned_departure_at), t0 + 7 * H);
      const w = watched();
      const r = await withClient(w.client, () => command(bob, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { planned_departure_at: iso(t0 + 8 * H) } }));
      assert.equal(r.status, 200, r.raw);
      assert.ok(!w.tables.includes("trip_transport_segments"), "no flight column is read while the flag is off");
    } finally {
      await db.setFlags({ trip_flight_segments_enabled: true });
    }
  });
});
