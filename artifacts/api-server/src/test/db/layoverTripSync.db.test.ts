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
 *   P  while the layover is live its row is changed in the layover, and by no door of the plan
 *   T  whoever has a layover on a flight that somebody else changed is told, and whoever changed it hears nothing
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
import { _setTestFetch } from "../../lib/push.js";
import { rowToFlightSegment } from "../../domain/trips/services/TripFlightSegments.js";
import { _othersTold, tellOthersOfChange } from "../../services/airport/LayoverFlightNotice.js";
import { answer } from "../../lib/providers/providerRefusal.js";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";
import { applyFlightStatusUpdate, refreshFlightStatusFromFeed, type FlightStatusFeed } from "../../services/airport/LayoverFlightStatus.js";
import { mirrorSessionToTrip, remirrorSyncedSessions, retireLayoverMirror } from "../../routes/airport.js";
import { planItemRefusalOfCommand } from "../../server/trips/planItemCommands.js";
import { applyProposal, buildRepairProposals, defaultAutopilotSettings, fetchPlanItems, type TripIssue } from "../../compass/CompassAutopilotEngine.js";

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
    const routers = await Promise.all([import("../../routes/layoverConnections.js"), import("../../server/trips/flightSegmentRoute.js"), import("../../server/trips/commandRoute.js"), import("../../routes/trips.js"), import("../../routes/tripOffline.js"), import("../../routes/layoverJourney.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
    // Nothing leaves this suite: what would go to a phone is kept here.
    _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const messages = JSON.parse(init.body) as any[];
      pushed.push(...messages);
      return new Response(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: randomUUID() })) }), { status: 200 });
    }) as any);
  });
  after(async () => { await _othersTold(); _setTestFetch(null); await app?.close(); await db?.close(); });
  /** What was sent to phones, as the provider would have received it. */
  const pushed: any[] = [];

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
  const eventsOf = async (sessionId: string) => { await _othersTold(); return db.query<any>(`SELECT * FROM public.layover_events WHERE session_id = '${sessionId}' ORDER BY created_at, id`); };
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
  /** The flight of this layover has left, and nothing has closed the layover yet. */
  const hasLeft = (sessionId: string) => db.exec(`UPDATE public.layover_sessions SET arrival_time = now() - interval '6 hours', departure_time = now() - interval '1 minute' WHERE id = '${sessionId}'`);

  /** The service client, with every `.from(table)` and every direct insert seen, and optionally one table that cannot be read, or only not with this filter, or only not with this value in it. */
  function watched(broken?: string, filter?: string, value?: string): { client: any; tables: string[]; inserts: Array<{ table: string; row: any }> } {
    const tables: string[] = [];
    const inserts: Array<{ table: string; row: any }> = [];
    const down = { data: null, error: { message: `${broken} is down`, code: "XX000" } };
    const dead: any = new Proxy(function dead() {}, { get: (_t, k) => (k === "then" ? (ok: any) => Promise.resolve(down).then(ok) : () => dead) });
    /** The query, until `method` is asked of it. */
    const without = (query: any, method: string): any => new Proxy(query, {
      get(target, key) {
        const v = Reflect.get(target, key, target);
        if (typeof v !== "function") return v;
        return key === "then" ? v.bind(target) : (...args: any[]) => { if (key === method && (value === undefined || args.includes(value))) return dead; const next = v.apply(target, args); return next && typeof next === "object" ? without(next, method) : next; };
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

  /** Who of these people is shown anything of this plan in the trip's list. */
  const shownTo = async (tripId: string, itemId: string, ...who: PressedUser[]) => {
    const shown: string[] = [];
    for (const p of who) if ((await app.call("GET", `/api/trips/${tripId}/plan`, p)).body.items.some((i: any) => i.id === itemId)) shown.push(p.handle);
    return shown;
  };
  const SELECTED = "trip_plan_selected_participants_enabled";

  for (const kernelOn of [true, false]) {
    it(`M15 out of a trip and back in it, the row is what its traveller had last made of it there: who may see it, its notes, its lock and its order${kernelOn ? "" : " (with the trip kernel off)"}`, async () => {
      const [ana, bob, cy] = await people("ana", "bob", "cy");
      const [tripId, elsewhere] = [await trip(bob!, { member: [ana!, cy!] }), await trip(ana!)];
      const f = await flights(ana!, tripId);
      const sessionId = await startLayover(ana!, tripId, f);
      const first = await shown(ana!, tripId, sessionId);
      // Not hers, and newer than any of hers: what somebody else once wrote under the same source says nothing about her row.
      await db.exec(`INSERT INTO public.trip_plan_items (trip_id, creator_id, title, category, status, source_type, source_id, privacy_scope, visibility, notes, sort_order, removed_at)
        VALUES ('${tripId}', '${cy!.id}', 'Not hers', 'activity', 'confirmed', 'layover_session', '${sessionId}', 'public', 'public', 'not hers', 77, now() + interval '1 day')`);
      const was = (await db.flag(SELECTED)) === true;
      await db.setFlags({ trip_kernel_enabled: kernelOn, [SELECTED]: true });
      try {
        const journey = `/api/airport/sessions/${sessionId}/journey`, session = `/api/airport/sessions/${sessionId}`;
        const ways: Array<[string, () => Promise<Reply>, () => Promise<Reply>]> = [
          ["taken out and put on its flights again", () => app.call("DELETE", journey, ana), () => app.call("POST", journey, ana, { tripId, arrivalSegmentId: f.inbound, departureSegmentId: f.onward })],
          ["in another trip and back", () => app.call("PATCH", session, ana, { tripId: elsewhere }), () => app.call("PATCH", session, ana, { tripId })],
        ];
        let order = 0, before = first;
        for (const [way, away, back] of ways) for (const scope of ["private", "crew", "selected_participants", "public"]) {
          const what = `${way}, ${scope}`, hers = { notes: what, lock_type: order % 2 ? "optional" : "fixed", sort_order: ++order };
          const said = await app.call("PATCH", `/api/trips/${tripId}/plan/items/${before.id}`, ana, { notes: hers.notes, lockType: hers.lock_type, sortOrder: hers.sort_order, ...(scope === "public" ? {} : { privacyScope: scope }), ...(scope === "selected_participants" ? { selectedMemberIds: [cy!.id] } : {}) });
          assert.equal(said.status, 200, `${what}: ${said.raw}`);
          if (scope === "public") await db.exec(`UPDATE public.trip_plan_items SET privacy_scope = 'public', visibility = 'public' WHERE id = '${before.id}'`);
          assert.deepEqual(await shownTo(tripId, before.id, bob!, cy!), scope === "private" ? [] : scope === "selected_participants" ? [cy!.handle] : [bob!.handle, cy!.handle], `${what}: as she had it`);
          const out = await away();
          assert.equal(out.status, 200, `${what}: ${out.raw}`);
          assert.ok((await planRows(tripId, sessionId)).every((r) => r.removed_at !== null), `${what}: it is out of the plan`);
          for (const there of (await planRows(elsewhere, sessionId)).filter((r) => r.removed_at === null)) assert.deepEqual([there.privacy_scope, there.notes, there.lock_type, there.sort_order], ["crew", null, "flexible", 0], `${what}: what she wrote for one trip is not told to another`);
          const again = await back();
          assert.equal(again.status, 200, `${what}: ${again.raw}`);
          const now = await planRow(tripId, sessionId);
          assert.notEqual(now.id, before.id, `${what}: it is a new row`);
          assert.deepEqual([now.privacy_scope, now.visibility, now.notes, now.lock_type, now.sort_order], [scope, scope === "public" ? "public" : "members", hers.notes, hers.lock_type, hers.sort_order], what);
          assert.deepEqual([now.creator_id, now.title, now.category, now.status, now.plan_scope, now.location_is_private, now.location_name, at(now.starts_at), at(now.ends_at)],
            [ana!.id, first.title, "layover", "confirmed", "solo", true, first.location_name, at(first.starts_at), at(first.ends_at)], `${what}: and what the layover says`);
          // Whom she had chosen went with the row (3727 lets no choice of people live again): until she chooses again it is hers alone.
          assert.deepEqual(await shownTo(tripId, now.id, bob!, cy!), scope === "private" || scope === "selected_participants" ? [] : [bob!.handle, cy!.handle], `${what}: who is shown it now`);
          assert.equal(await count(`public.trip_plan_item_audience WHERE plan_item_id = '${now.id}'`), 0, what);
          before = now;
        }
      } finally {
        await db.setFlags({ trip_kernel_enabled: true, [SELECTED]: was });
      }
    });

    it(`M16 when it cannot be read how the row was, it comes back for its traveller alone; a row that never was in the trip is the crew's to see as ever${kernelOn ? "" : " (with the trip kernel off)"}`, async () => {
      const [ana, bob] = await people("ana", "bob");
      const [tripId, elsewhere] = [await trip(bob!, { member: [ana!] }), await trip(ana!)];
      const sessionId = await typeLayover(ana!, elsewhere);
      const move = async (to: string) => { const r = await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { tripId: to }); assert.equal(r.status, 200, r.raw); };
      await db.setFlags({ trip_kernel_enabled: kernelOn });
      try {
        await move(tripId);
        const open = await planRow(tripId, sessionId);
        assert.deepEqual([open.privacy_scope, open.visibility, open.notes, open.lock_type, open.sort_order, await shownTo(tripId, open.id, bob!)], ["crew", "members", null, "flexible", 0, [bob!.handle]]);
        await move(elsewhere);
        await withClient(watched("trip_plan_items", "not").client, () => move(tripId));
        const now = await planRow(tripId, sessionId);
        assert.deepEqual([now.privacy_scope, now.visibility, now.title, now.status, await shownTo(tripId, now.id, bob!)], ["private", "members", open.title, "confirmed", []]);
        assert.deepEqual(await shownTo(tripId, now.id, ana!), [ana!.handle], "and she has it");
      } finally {
        await db.setFlags({ trip_kernel_enabled: true });
      }
    });
  }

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
      ["no such day", f.onward, { departureLocal: "2027-13-40T10:00" }, 400, /does not exist on the clocks of its airport/],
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
    const refused = async (error: string) => { for (const r of [await edit(bob, tripId, f.onward, { departureLocal: wall(SIN, t0 + 8 * H) }), await place(bob, tripId, f.onward, null), await remove(bob, tripId, f.onward)]) assert.deepEqual([r.status, r.body.error], [403, error], r.raw); };
    await refused("forbidden"); // the trip goes on: the answer to anybody who is not on it
    await db.exec(`UPDATE public.trips SET status = 'completed' WHERE id = '${tripId}'`); await refused("trip_record_read_only"); // it is over
    assert.deepEqual(await segment(f.onward), before);
  });

  it("E14 a layover that was moved to another trip has left its flights behind: a change of one of them does not reach it", async () => {
    const [ana] = await people("ana");
    const [tripId, elsewhere] = [await trip(ana), await trip(ana)];
    const f = await flights(ana, tripId);
    const sessionId = await startLayover(ana, tripId, f);
    await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { tripId: elsewhere });
    const [moved, row] = [await layover(sessionId), await planRow(elsewhere, sessionId)];
    assert.deepEqual([moved.trip_id, moved.arrival_segment_id, moved.departure_segment_id, moved.connection_type], [elsewhere, null, null, null], "the links are gone");
    const r = await edit(ana, tripId, f.onward, { departureLocal: wall(SIN, t0 + 9 * H) });
    assert.deepEqual(r.body.layovers, { updated: 0, notUpdated: 0 }, r.raw);
    assert.deepEqual([await layover(sessionId), await planRow(elsewhere, sessionId)], [moved, row], "the layover and its row are as they were");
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

  it("N3 the trip's owner who starts or skips what somebody left behind is not told what it was", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(bob, { member: [ana] });
    const rows = [await typeLayover(ana, tripId), await typeLayover(ana, tripId, { iata: "HKG" })];
    const own = await typeLayover(ana, tripId, { iata: "NRT" });
    await hasLeft(own);
    const hers = await command(ana, tripId, "START_PLAN", { item_id: (await planRow(tripId, own)).id });
    assert.deepEqual([hers.body.result.plan_scope, hers.body.result.source_id], ["solo", own], hers.raw);
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${tripId}' AND user_id = '${ana.id}'`);
    for (const [sessionId, type, status] of [[rows[0]!, "START_PLAN", "in_progress"], [rows[1]!, "SKIP_PLAN", "skipped"]] as const) {
      const row = await planRow(tripId, sessionId);
      const his = await command(bob, tripId, type, { item_id: row.id });
      assert.deepEqual([his.status, his.body.result.id, his.body.result.status, his.body.result.title], [200, row.id, status, "Private plan"], his.raw);
      for (const word of ["solo", "Singapore", "Hong Kong", "SIN", "HKG", "ayover", sessionId]) assert.ok(!his.raw.includes(word), `${type} says "${word}": ${his.raw.slice(0, 700)}`);
    }
  });

  // ── P: its row is changed in the layover, and by no door of the plan ───────

  const HERS = "This follows your layover. Open the layover to change it.";
  const HERS_TO_TAKE_OUT = "This follows your layover. To take it out of this trip, open the layover.";
  const NOT_THEIRS = "Only the person who added this private plan can change it.";
  const GIVES_IT_AWAY = ["ayover", "LAYOVER", "Singapore", "SIN", "Changi", "solo"];

  const byId = (itemId: string) => one(`SELECT * FROM public.trip_plan_items WHERE id = '${itemId}'`);
  const change = (who: PressedUser, tripId: string, itemId: string, body: Record<string, unknown>) => app.call("PATCH", `/api/trips/${tripId}/plan/items/${itemId}`, who, body);
  const takeOut = (who: PressedUser, tripId: string, itemId: string): Array<[string, () => Promise<Reply>]> => [
    ["PATCH …/remove", () => app.call("PATCH", `/api/trips/${tripId}/plan/items/${itemId}/remove`, who, {})],
    ["DELETE", () => app.call("DELETE", `/api/trips/${tripId}/plan/items/${itemId}`, who)],
  ];
  const listed = async (who: PressedUser, tripId: string, itemId: string) => (await app.call("GET", `/api/trips/${tripId}/plan`, who)).body.items.find((i: any) => i.id === itemId);
  /** Every field that the layover says, changed; one of them beside a field that is the traveller's. */
  const edits: Array<Record<string, unknown>> = [
    { title: "Lunch in the city" }, { category: "dining" }, { status: "done" }, { status: "cancelled" }, { status: "tentative" },
    { dayDate: wall(SIN, t0 + 25 * H).slice(0, 10) }, { dayDate: null }, { startsAt: iso(t0 + 2 * H) }, { startsAt: iso(t0 + H + 60_000) }, { startsAt: null }, { endsAt: iso(t0 + 6 * H) },
    { startsAt: iso(t0 + 9 * H), endsAt: iso(t0 + 8 * H) }, { locationName: "Marina Bay" }, { title: "Lunch in the city", notes: "window seat" },
  ];
  interface OnePlan { ana: PressedUser; bob: PressedUser; cy: PressedUser; tripId: string; sessionId: string; row: any }
  /** A layover of Ana's, in a trip that is Bob's and that Cy is on too. */
  async function onePlan(): Promise<OnePlan> {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(bob!, { member: [ana!, cy!] });
    const sessionId = await typeLayover(ana!, tripId);
    return { ana: ana!, bob: bob!, cy: cy!, tripId, sessionId, row: await planRow(tripId, sessionId) };
  }
  /** Each of these cases as production writes a plan, and again with the trip kernel off. */
  function bothWays(name: string, work: (w: OnePlan, kernelOn: boolean) => Promise<void>): void {
    for (const kernelOn of [true, false]) {
      it(`${name}${kernelOn ? "" : " (with the trip kernel off)"}`, async () => {
        const w = await onePlan();
        await db.setFlags({ trip_kernel_enabled: kernelOn });
        try { await work(w, kernelOn); } finally { await db.setFlags({ trip_kernel_enabled: true }); }
      });
    }
  }
  /** The row without what is the traveller's in it, and without the marks of a write. */
  const rest = ({ notes: _n, lock_type: _l, sort_order: _s, privacy_scope: _p, visibility: _d, location_is_private: _i, updated_at: _u, version: _v, ...others }: any) => others;

  bothWays("P1 its traveller is sent to the layover by every door that would change it or take it out, and nothing is written", async ({ ana, tripId, sessionId, row }) => {
    const [l, cmds] = [await layover(sessionId), await commandsOf(tripId)];
    assert.deepEqual([row.title, row.status, at(row.starts_at), at(row.ends_at)], ["Layover in Singapore (SIN)", "confirmed", at(l.arrival_time), at(l.departure_time)]);
    const sentThere = async (what: string, r: Reply, message: string) => {
      assert.deepEqual([r.status, r.body.error, r.body.reason, r.body.message], [409, "conflict", "TRIP_PLAN_FOLLOWS_LAYOVER", message], `${what}: ${r.raw}`);
      assert.deepEqual(await byId(row.id), row, `${what}: the row is as it was`);
    };
    for (const body of [...edits, { locationName: null }]) await sentThere(JSON.stringify(body), await change(ana, tripId, row.id, body), HERS);
    for (const [door, go] of takeOut(ana, tripId, row.id)) await sentThere(door, await go(), HERS_TO_TAKE_OUT);
    for (const type of ["START_PLAN", "SKIP_PLAN"]) await sentThere(type, await command(ana, tripId, type, { item_id: row.id }), HERS);
    assert.deepEqual(await commandsOf(tripId), cmds, "and no command was issued");
  });

  bothWays("P2 what the layover does not say stays the traveller's, and is still there after the layover has moved", async ({ ana, bob, tripId, sessionId, row }) => {
    for (const body of [{ notes: "Meet Tom at gate A10" }, { lockType: "fixed" }, { sortOrder: 4 }, { privacyScope: "private" }, { locationIsPrivate: false }]) {
      const r = await change(ana, tripId, row.id, body);
      assert.equal(r.status, 200, `${JSON.stringify(body)}: ${r.raw}`);
    }
    const hers = async () => { const r = await byId(row.id); return [r.notes, r.lock_type, r.sort_order, r.privacy_scope, r.location_is_private]; };
    assert.deepEqual(await hers(), ["Meet Tom at gate A10", "fixed", 4, "private", false]);
    const moved = await app.call("POST", `/api/trips/${tripId}/plan/items/${row.id}/reorder`, bob, { sortOrder: 9 });
    assert.equal(moved.status, 200, moved.raw);
    assert.deepEqual([(await hers())[2], rest(await byId(row.id))], [9, rest(row)], "its order is the owner's to change, and nothing else has");
    assert.equal((await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { departureTime: iso(t0 + 8 * H) })).status, 200);
    assert.equal(at((await planRow(tripId, sessionId)).ends_at), t0 + 8 * H);
    assert.deepEqual(await hers(), ["Meet Tom at gate A10", "fixed", 9, "private", false]);
  });

  bothWays("P3 a form that sends every field back with a changed note changes the note alone: as the plan gives them, and as older apps sent them", async ({ ana, bob, tripId, sessionId, row }, kernelOn) => {
    // Somebody's dinner at the same hours. An hour that counted as sent would be refused as a conflict with it.
    await kernel(tripId, bob, "ADD_PLAN", { title: "Dinner in Ginza", status: "confirmed", starts_at: iso(t0 + 2 * H), ends_at: iso(t0 + 4 * H), override_conflicts: true });
    const saved = async (what: string, form: Record<string, unknown>) => {
      const before = await byId(row.id);
      const r = await change(ana, tripId, row.id, { ...form, notes: what });
      assert.equal(r.status, 200, `${what}: ${r.raw}`);
      const now = await byId(row.id);
      assert.equal(now.notes, what);
      assert.deepEqual(rest(now), rest(before), `${what}: nothing but the note`);
      if (kernelOn) assert.equal((await commandsOf(tripId)).at(-1), "UPDATE_PLAN", `${what}: neither moved nor confirmed again`);
      const { lockType: _hers, ...layovers } = form;
      const again = await change(ana, tripId, row.id, layovers);
      assert.deepEqual([again.status, again.body.id, again.body.notes, again.body.title], [200, row.id, what, row.title], again.raw);
      assert.deepEqual(await byId(row.id), now, `${what}: sent back with nothing changed, nothing is written`);
    };
    const { title, category, status, lockType, locationName, dayDate, startsAt, endsAt, timeZone } = await listed(ana, tripId, row.id);
    assert.deepEqual([category, timeZone], ["layover", NRT], "the plan shows its hours on the trip's clock");
    await saved("as the plan gives them", { title, category, status, lockType, locationName, dayDate, startsAt, endsAt });
    const older = { title, category, status, lockType, locationName, dayDate, startsAt: `${wall(NRT, t0 + H)}:00` };
    await saved("as older apps sent them", older);
    // A form knows the minute, and drops a space at the end. A layover that began some seconds into it begins there still.
    assert.equal((await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { arrivalTime: iso(t0 + H + 33_000) })).status, 200);
    await db.exec(`UPDATE public.trip_plan_items SET location_name = location_name || ' ' WHERE id = '${row.id}'`);
    await saved("to the minute", older);
    assert.equal(at((await byId(row.id)).starts_at), t0 + H + 33_000);
  });

  it("P4 the people whom its traveller chooses are saved, also when the form sends everything else back", async () => {
    const { ana, bob, cy, tripId, row } = await onePlan();
    const flag = "trip_plan_selected_participants_enabled", was = (await db.flag(flag)) === true;
    await db.setFlags({ [flag]: true });
    try {
      const chosen = async () => (await db.query<any>(`SELECT member_id FROM public.trip_plan_item_audience WHERE plan_item_id = '${row.id}'`)).map((r) => r.member_id);
      const first = await change(ana, tripId, row.id, { privacyScope: "selected_participants", selectedMemberIds: [bob.id] });
      assert.deepEqual([first.status, await chosen()], [200, [bob.id]], first.raw);
      const { title, category, status, dayDate, startsAt, endsAt, locationName } = await listed(ana, tripId, row.id);
      const second = await change(ana, tripId, row.id, { title, category, status, dayDate, startsAt, endsAt, locationName, selectedMemberIds: [cy.id] });
      assert.deepEqual([second.status, await chosen()], [200, [cy.id]], second.raw);
      assert.deepEqual(rest(await byId(row.id)), rest(row));
    } finally {
      await db.setFlags({ [flag]: was });
    }
  });

  bothWays("P5 the trip's owner hears that it is not theirs to change, in words that fit any plan, and a guess at what it is is not confirmed", async ({ ana, bob, cy, tripId, sessionId, ...world }) => {
    let row = world.row;
    const told = async (what: string, r: Reply, command = false) => {
      const said = { error: "forbidden", message: NOT_THEIRS };
      assert.deepEqual([r.status, r.body], [403, command ? { ok: false, ...said, reason: "TRIP_AUTH_NOT_CREATOR", detail: NOT_THEIRS } : said], `${what}: ${r.raw}`);
      for (const word of [...GIVES_IT_AWAY, sessionId]) assert.ok(!r.raw.includes(word), `${what} says "${word}"`);
      assert.deepEqual(await byId(row.id), row, `${what}: the row is as it was`);
    };
    const { title, category, status, dayDate, startsAt, endsAt, locationName, notes } = await listed(bob, tripId, row.id);
    // What it says, guessed or not; and the form as he is shown it, with one thing changed.
    const guesses = [{ title: row.title }, { category: "layover" }, { locationName: row.location_name }, { status }, { dayDate }, { startsAt }, { endsAt }];
    const form = { title, category, status, dayDate, startsAt, endsAt, locationName, notes, lockType: "fixed" };
    const everyWay = async () => {
      for (const body of [...edits, ...guesses, form]) await told(JSON.stringify(body), await change(bob, tripId, row.id, body));
      for (const [door, go] of takeOut(bob, tripId, row.id)) await told(door, await go());
      for (const who of [bob, cy]) for (const type of ["START_PLAN", "SKIP_PLAN"]) await told(`${who.handle}, ${type}`, await command(who, tripId, type, { item_id: row.id }), true);
    };
    await everyWay();
    // Once she keeps it to herself he is shown none of it, and hears the same.
    assert.equal((await change(ana, tripId, row.id, { privacyScope: "private" })).status, 200);
    row = await byId(row.id);
    await everyWay();
    // And once she shows it to everybody it is still hers: what others hear never tells that it is a layover.
    assert.equal((await change(ana, tripId, row.id, { privacyScope: "crew", locationIsPrivate: false })).status, 200);
    row = await byId(row.id);
    await everyWay();
  });

  it("P6 a row that follows no live layover is like any other: it is changed and taken out", async () => {
    const cases: Array<[string, (w: OnePlan) => Promise<unknown>]> = [
      ["completed", ({ ana, sessionId }) => app.call("DELETE", `/api/airport/sessions/${sessionId}?outcome=completed`, ana)],
      ["cancelled", ({ ana, sessionId }) => app.call("DELETE", `/api/airport/sessions/${sessionId}`, ana)],
      ["expired", ({ sessionId }) => db.exec(`UPDATE public.layover_sessions SET status = 'expired' WHERE id = '${sessionId}'`)],
      ["left, and not closed yet", ({ sessionId }) => hasLeft(sessionId)],
      ["gone", ({ sessionId }) => db.exec(`DELETE FROM public.layover_sessions WHERE id = '${sessionId}'`)],
      ["in no trip any more", ({ sessionId }) => db.exec(`UPDATE public.layover_sessions SET trip_id = NULL WHERE id = '${sessionId}'`)],
    ];
    for (const [name, comes] of cases) for (const door of [0, 1]) {
      const w = await onePlan();
      await comes(w);
      const edited = await change(w.ana, w.tripId, w.row.id, { title: "How it was" });
      assert.deepEqual([edited.status, (await byId(w.row.id)).title], [200, "How it was"], `${name}: ${edited.raw}`);
      const [how, go] = takeOut(w.ana, w.tripId, w.row.id)[door]!;
      const r = await go();
      assert.ok(r.status === 200 || r.status === 204, `${name}, ${how}: ${r.raw}`);
      assert.notEqual((await byId(w.row.id)).removed_at, null, `${name}, ${how}`);
    }
    // One that was finished in the plan before this rule keeps what it says, so that can be changed. Taken out, the next change of the layover would bring it back.
    const finished = await onePlan();
    await kernel(finished.tripId, finished.ana, "SKIP_PLAN", { item_id: finished.row.id });
    assert.equal((await change(finished.ana, finished.tripId, finished.row.id, { title: "How it was" })).status, 200);
    assert.equal((await byId(finished.row.id)).title, "How it was");
    for (const [how, go] of takeOut(finished.ana, finished.tripId, finished.row.id)) {
      const r = await go();
      assert.deepEqual([r.status, r.body.message, (await byId(finished.row.id)).removed_at], [409, HERS_TO_TAKE_OUT, null], `${how}: ${r.raw}`);
    }
    // While layovers are switched off nothing writes the row, and so it follows nothing.
    const { ana, tripId, row } = await onePlan();
    await db.setFlags({ airport_mode_enabled: false });
    try {
      assert.equal((await change(ana, tripId, row.id, { title: "While it is off" })).status, 200);
    } finally {
      await db.setFlags(FLAGS_ON);
    }
    assert.equal((await byId(row.id)).title, "While it is off");
    assert.equal((await change(ana, tripId, row.id, { title: "And on again" })).status, 409);
  });

  it("P7 what somebody left behind who is no longer on the trip can be cleared away by its owner", async () => {
    const { ana, bob, tripId, sessionId, row } = await onePlan();
    assert.equal((await change(bob, tripId, row.id, { status: "tentative" })).status, 403);
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${tripId}' AND user_id = '${ana.id}'`);
    assert.equal((await layover(sessionId)).status, "active", "the layover itself goes on");
    const edited = await change(bob, tripId, row.id, { status: "tentative" });
    assert.deepEqual([edited.status, (await byId(row.id)).status], [200, "tentative"], edited.raw);
    for (const word of [...GIVES_IT_AWAY, sessionId]) assert.ok(!edited.raw.includes(word), `it says "${word}": ${edited.raw}`);
    assert.equal((await takeOut(bob, tripId, row.id)[1]![1]()).status, 204);
    assert.notEqual((await byId(row.id)).removed_at, null);
  });

  it("P8 while it cannot be read whether the row follows a layover it is not changed, and every other plan is as before", async () => {
    const { ana, bob, tripId, row } = await onePlan();
    const dinner = await kernel(tripId, ana, "ADD_PLAN", { title: "Dinner in Ginza", status: "confirmed", location_is_private: false });
    const unread = "We could not check this plan right now, so nothing was changed. Please try again shortly.";
    const doors = (who: PressedUser): Array<[string, () => Promise<Reply>]> => [["PATCH", () => change(who, tripId, row.id, { status: "done" })], ["SKIP_PLAN", () => command(who, tripId, "SKIP_PLAN", { item_id: row.id })], ...takeOut(who, tripId, row.id)];
    for (const broken of ["layover_sessions", "feature_flags"]) {
      await withClient(watched(broken).client, async () => {
        for (const [door, go] of doors(ana)) {
          const r = await go();
          assert.deepEqual([r.status, r.body.error, r.body.message], [503, "degraded_unavailable", unread], `${broken}, ${door}: ${r.raw}`);
        }
        for (const [door, go] of doors(bob)) {
          const r = await go();
          assert.deepEqual([r.status, r.body.error, r.body.message], [403, "forbidden", NOT_THEIRS], `${broken}, ${door}: whether it is a layover's is not asked for him: ${r.raw}`);
        }
        assert.equal((await change(ana, tripId, row.id, { notes: broken })).status, 200, "a note asks nothing of the layover");
      });
      assert.deepEqual(rest(await byId(row.id)), rest(row), broken);
    }
    const blind = await withClient(watched("trip_plan_items").client, () => command(ana, tripId, "SKIP_PLAN", { item_id: row.id }));
    assert.deepEqual([blind.status, blind.body.error, (await byId(row.id)).status], [503, "degraded_unavailable", "confirmed"], blind.raw);
    await withClient(watched("layover_sessions").client, async () => {
      assert.equal((await change(ana, tripId, dinner.id, { title: "Supper in Ginza", status: "tentative" })).status, 200);
      assert.equal((await command(bob, tripId, "SKIP_PLAN", { item_id: dinner.id })).status, 200);
      assert.equal((await takeOut(ana, tripId, dinner.id)[1]![1]()).status, 204);
    });
  });

  bothWays("P13 for everybody else it is a private plan like any other: word for word the same at every door, whether the layover is under way, on its way back, over or gone", async ({ ana, bob, cy, tripId, sessionId, row }) => {
    const dinner = await kernel(tripId, ana, "ADD_PLAN", {
      title: "Dinner in Ginza", status: "confirmed", location_name: "Ginza", location_is_private: true, plan_scope: "solo", override_conflicts: true,
      day_date: wall(SIN, t0 + H).slice(0, 10), starts_at: iso(t0 + H), ends_at: iso(t0 + 7 * H),
    });
    const bodies: Array<Record<string, unknown>> = [
      ...edits, { category: "layover" }, { category: "layover", status: "done" }, { title: row.title }, { locationName: row.location_name }, { notes: "window seat" }, { locationIsPrivate: false }, { lat: 1.3, lng: 103.9 },
      { startsAt: "noon" }, { dayDate: "some day" }, { status: "done", startsAt: "noon" }, { status: "confirmed" }, { startsAt: iso(t0 + H), endsAt: iso(t0 + 7 * H) }, { privacyScope: "private" }, { selectedMemberIds: [cy.id] }, {},
    ];
    const about = [dinner.id, row.id] as const;
    const proposals = await Promise.all(about.map(async (plan_id) => (await one(`INSERT INTO public.trip_proposals (trip_id, proposal_type, decision_rule, proposed_by, payload_json) VALUES ('${tripId}', 'cancel_plan', 'anyone', '${cy.id}', '{"plan_id":"${plan_id}"}'::jsonb) RETURNING id`)).id));
    /** Each door, as asked about either plan. */
    const doors = (who: PressedUser): Array<[string, (i: 0 | 1) => Promise<Reply>]> => [
      ...bodies.map((body): [string, (i: 0 | 1) => Promise<Reply>] => [JSON.stringify(body), (i) => change(who, tripId, about[i], body)]),
      ["PATCH …/remove", (i) => takeOut(who, tripId, about[i])[0]![1]()], ["DELETE", (i) => takeOut(who, tripId, about[i])[1]![1]()],
      ...["START_PLAN", "SKIP_PLAN"].map((type): [string, (i: 0 | 1) => Promise<Reply>] => [type, (i) => command(who, tripId, type, { item_id: about[i] })]),
      ["ACCEPT_PROPOSAL", (i) => command(who, tripId, "ACCEPT_PROPOSAL", { proposal_id: proposals[i]! })],
    ];
    /** The two as this person's plan and offline copy show them: the same fields, and the same word on whether they may be changed. */
    const shownAlike = async (when: string, who: PressedUser, mayChange: boolean | undefined) => {
      const [list, copy] = [await app.call("GET", `/api/trips/${tripId}/plan`, who), await app.call("GET", `/api/trips/${tripId}/offline-bundle`, who)];
      assert.deepEqual([list.status, copy.status], [200, 200], `${list.raw} ${copy.raw}`);
      for (const [where, plans] of [["the plan", list.body.items], ["the offline copy", copy.body.bundle.contents.plans]] as const) {
        const [any, hers] = about.map((id) => plans.find((p: any) => p.id === id));
        assert.deepEqual([any?.mayChange, hers?.mayChange], [mayChange, mayChange], `${when}, ${who.handle}, ${where}`);
        assert.deepEqual(Object.keys(hers ?? {}), Object.keys(any ?? {}), `${when}, ${who.handle}, ${where}`);
      }
    };
    const alike = async (when: string) => {
      const before = [await byId(dinner.id), await byId(row.id)];
      for (const who of [bob, cy]) await shownAlike(when, who, when === "kept to herself" ? undefined : false);
      for (const who of [bob, cy]) for (const [door, go] of doors(who)) {
        const [any, hers] = [await go(0), await go(1)];
        assert.deepEqual([any.status, any.body.message], [403, NOT_THEIRS], `${when}, ${door}: ${any.raw}`);
        assert.deepEqual([hers.status, hers.raw], [any.status, any.raw], `${when}, ${door}`);
      }
      assert.deepEqual([await byId(dinner.id), await byId(row.id)], before, `${when}: nothing was written`);
    };
    const session = (set: string) => db.exec(`UPDATE public.layover_sessions SET ${set} WHERE id = '${sessionId}'`);
    await alike("under way");
    await withClient(watched("layover_sessions").client, () => alike("while no layover can be read"));
    await withClient(watched("feature_flags", "eq", "airport_mode_enabled").client, () => alike("while the switch of the layovers cannot be read"));
    await session("status = 'returning'");
    await alike("on the way back");
    await hasLeft(sessionId);
    await alike("its flight has left");
    await session("status = 'expired'");
    await alike("over");
    await db.exec(`DELETE FROM public.layover_sessions WHERE id = '${sessionId}'`);
    await alike("gone");
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${tripId}' AND user_id = '${ana.id}'`);
    await shownAlike("left behind", bob, true);
    await shownAlike("left behind", cy, false);
    await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${tripId}', '${ana.id}', 'member', 'accepted')`);
    for (const id of about) assert.equal((await change(ana, tripId, id, { privacyScope: "private" })).status, 200);
    await alike("kept to herself");
  });

  bothWays("P14 with layover connections off there is no undo, and the row is like any other private plan; a switch that cannot be read is not off", async ({ ana, bob, tripId, sessionId, row }, kernelOn) => {
    const FLIGHTS = "layover_flight_connections_enabled";
    await withClient(watched("feature_flags", "eq", FLIGHTS).client, async () => {
      for (const [door, go] of [["PATCH", () => change(ana, tripId, row.id, { status: "tentative" })], ["SKIP_PLAN", () => command(ana, tripId, "SKIP_PLAN", { item_id: row.id })], ...takeOut(ana, tripId, row.id)] as Array<[string, () => Promise<Reply>]>) {
        const r = await go();
        assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], `${door}: ${r.raw}`);
      }
    });
    assert.deepEqual(await byId(row.id), row);
    await db.setFlags({ [FLIGHTS]: false });
    try {
      assert.equal((await app.call("DELETE", `/api/airport/sessions/${sessionId}/journey`, ana)).status, 404, "there is no undo to send anybody to");
      const hers = await change(ana, tripId, row.id, { title: "Lunch in the city", locationName: "Marina Bay" });
      assert.deepEqual([hers.status, (await byId(row.id)).title, (await byId(row.id)).location_name], [200, "Lunch in the city", "Marina Bay"], hers.raw);
      const [before, his] = [await byId(row.id), await change(bob, tripId, row.id, { status: "tentative" })];
      assert.deepEqual([his.status, his.body.message, await byId(row.id)], [403, NOT_THEIRS, before], "to him it is what it was");
      if (kernelOn) {
        const r = await command(ana, tripId, "SKIP_PLAN", { item_id: row.id });
        assert.deepEqual([r.status, (await byId(row.id)).status], [200, "skipped"], r.raw);
      }
      for (const door of [0, 1]) {
        const now = await planRow(tripId, sessionId), [how, go] = takeOut(ana, tripId, now.id)[door]!;
        const r = await go();
        assert.ok(r.status === 200 || r.status === 204, `${how}: ${r.raw}`);
        assert.notEqual((await byId(now.id)).removed_at, null, how);
        await remirrorSyncedSessions(db.client, { sessions: [{ sessionId, synced: true }] }); // as before, the next change of the layover brings it back
      }
    } finally {
      await db.setFlags(FLAGS_ON);
    }
    const now = await planRow(tripId, sessionId);
    for (const [door, go] of takeOut(ana, tripId, now.id)) assert.equal((await go()).status, 409, `${door}: and on again`);
    assert.deepEqual(await byId(now.id), now);
  });

  it("P9 a proposal to move it or to cancel it is not accepted by anybody while the layover is live, and by its traveller alone once it is over", async () => {
    const { ana, bob, cy, tripId, sessionId, row } = await onePlan();
    const propose = async (proposal_type: string, payload_json: Record<string, unknown>): Promise<string> => {
      const r = await command(cy, tripId, "CREATE_PROPOSAL", { proposal_type, decision_rule: "anyone", payload_json });
      assert.equal(r.status, 200, r.raw);
      return r.body.result.id;
    };
    const status = async (id: string) => (await one(`SELECT status FROM public.trip_proposals WHERE id = '${id}'`)).status;
    const [move, cancel] = [await propose("move_plan", { plan_id: row.id, starts_at: iso(t0 + 2 * H), ends_at: iso(t0 + 5 * H) }), await propose("cancel_plan", { plan_id: row.id })];
    for (const id of [move, cancel]) {
      const hers = await command(ana, tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
      assert.deepEqual([hers.status, hers.body.reason, hers.body.message], [409, "TRIP_PLAN_FOLLOWS_LAYOVER", HERS], hers.raw);
      for (const who of [bob, cy]) {
        const r = await command(who, tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
        assert.deepEqual([r.status, r.body.reason, r.body.message], [403, "TRIP_AUTH_NOT_CREATOR", NOT_THEIRS], r.raw);
        for (const word of [...GIVES_IT_AWAY, sessionId]) assert.ok(!r.raw.includes(word), `it says "${word}": ${r.raw}`);
      }
      assert.deepEqual([await status(id), await byId(row.id)], ["pending", row]);
    }
    // One about another plan is decided as ever.
    const dinner = await kernel(tripId, bob, "ADD_PLAN", { title: "Dinner in Ginza", status: "confirmed", location_is_private: false });
    assert.equal((await command(cy, tripId, "ACCEPT_PROPOSAL", { proposal_id: await propose("cancel_plan", { plan_id: dinner.id }) })).status, 200);
    assert.equal((await byId(dinner.id)).status, "cancelled");
    const blind = await planItemRefusalOfCommand(watched("trip_proposals").client, { tripId, userId: ana.id, type: "ACCEPT_PROPOSAL", payload: { proposal_id: move } });
    assert.equal(blind?.status, 503, "nor one that cannot be read");
    await hasLeft(sessionId);
    const key = randomUUID();
    for (const who of [bob, cy]) {
      const r = await command(who, tripId, "ACCEPT_PROPOSAL", { proposal_id: move });
      assert.deepEqual([r.status, r.body.message, await status(move)], [403, NOT_THEIRS, "pending"], r.raw);
    }
    assert.equal((await command(ana, tripId, "ACCEPT_PROPOSAL", { proposal_id: move }, key)).status, 200);
    assert.deepEqual([await status(move), at((await byId(row.id)).starts_at)], ["accepted", t0 + 2 * H]);
    // What was decided stays decided: asked again, also while the layover is live once more, it is answered as it was.
    await db.exec(`UPDATE public.layover_sessions SET departure_time = now() + interval '5 hours' WHERE id = '${sessionId}'`);
    const again = await command(ana, tripId, "ACCEPT_PROPOSAL", { proposal_id: move }, key);
    assert.deepEqual([again.status, again.body.duplicate], [200, true], again.raw);
  });

  it("P10 what a phone queued while it was offline is refused the same way, and the rest of its queue goes through", async () => {
    const { ana, bob, tripId, sessionId, row } = await onePlan();
    const dinner = await kernel(tripId, ana, "ADD_PLAN", { title: "Dinner in Ginza", status: "confirmed" });
    const op = (type: string, item_id: string) => ({
      operationId: randomUUID(), tripId, type, payload: type === "COMPLETE_ACTIVITY" ? { item_id, patch: { status: "done" } } : { item_id }, clientOccurredAt: new Date().toISOString(), idempotencyKey: randomUUID(),
    });
    const replay = async (who: PressedUser, ...operations: unknown[]) => { const r = await app.call("POST", `/api/trips/${tripId}/operations`, who, { operations }); assert.equal(r.status, 200, r.raw); return r; };
    const onIt = () => ["START_PLAN", "SKIP_PLAN", "COMPLETE_ACTIVITY"].map((type) => op(type, row.id));
    /** What came of each, by the plan it is about. */
    const outcome = (r: Reply, ops: Array<{ operationId: string }>) => ops.map((o) => r.body.results.find((x: any) => x.operationId === o.operationId)).map((x) => [x.ok, x.reasonCode ?? null, x.ok ? null : x.detail]);
    const [first, second, third, another] = [onIt(), onIt(), onIt(), op("COMPLETE_ACTIVITY", dinner.id)];
    const his = await replay(bob, ...first);
    assert.deepEqual(outcome(his, first), first.map(() => [false, "TRIP_AUTH_NOT_CREATOR", NOT_THEIRS]));
    for (const word of [...GIVES_IT_AWAY, sessionId]) assert.ok(!his.raw.includes(word), `it says "${word}": ${his.raw}`);
    const unread = await withClient(watched("layover_sessions").client, () => replay(ana, ...second));
    assert.deepEqual(outcome(unread, second).map(([ok, reason]) => [ok, reason]), second.map(() => [false, "TRIP_KERNEL_UNAVAILABLE"]), "the phone keeps these and sends them again");
    const hers = await replay(ana, ...third, another);
    assert.deepEqual(outcome(hers, [...third, another]), [...third.map(() => [false, "TRIP_PLAN_FOLLOWS_LAYOVER", HERS]), [true, null, null]]);
    assert.deepEqual([await byId(row.id), (await byId(dinner.id)).status], [row, "done"]);
  });

  it("P11 nobody can choose the category that only a layover has, and trying it tells nobody which plan was one", async () => {
    const { ana, bob, tripId, sessionId, row } = await onePlan();
    const dinner = await kernel(tripId, ana, "ADD_PLAN", { title: "Dinner in Ginza", status: "confirmed", location_is_private: true });
    const open = await kernel(tripId, ana, "ADD_PLAN", { title: "Lunch in Ginza", status: "confirmed", location_is_private: false });
    await hasLeft(sessionId);
    const refused = async (who: PressedUser, id: string) => {
      const before = await byId(id);
      const r = await change(who, tripId, id, { category: "layover" });
      assert.deepEqual([r.status, r.body], [400, { error: "invalid_payload", message: "This category cannot be chosen." }], r.raw);
      assert.deepEqual(await byId(id), before);
    };
    for (const [who, plan] of [[ana, dinner], [ana, open], [bob, open]] as const) await refused(who, plan.id);
    for (const id of [dinner.id, row.id]) assert.deepEqual((await change(bob, tripId, id, { category: "layover" })).body, { error: "forbidden", message: NOT_THEIRS });
    // Her own form may send it back, also when the layover is over.
    const r = await change(ana, tripId, row.id, { category: "layover", title: "How it was" });
    assert.deepEqual([r.status, (await byId(row.id)).title, (await byId(row.id)).category], [200, "How it was", "layover"], r.raw);
  });

  it("P12 autopilot does not suggest to move a layover, and does not when an earlier suggestion says so", async () => {
    const { ana, tripId, row } = await onePlan();
    const breakfast = await kernel(tripId, ana, "ADD_PLAN", { title: "A long breakfast", status: "confirmed", starts_at: iso(t0), ends_at: iso(t0 + 2 * H), override_conflicts: true });
    const later = await kernel(tripId, ana, "ADD_PLAN", { title: "A walk", status: "confirmed", starts_at: iso(t0 + 30 * H), ends_at: iso(t0 + 31 * H) });
    const read = await fetchPlanItems(db.client, tripId, ana.id);
    assert.ok(read.status === "ok" && read.items.some((i) => i.id === row.id), "she has it among her plans");
    // The breakfast runs into the layover; the layover itself is late, closed and rained upon.
    const issue = (type: TripIssue["type"], meta: Record<string, unknown>): TripIssue => ({ type, severity: "attention", itemIds: [], reason: "", dedupeKey: type, meta });
    const issues = [
      issue("timing_conflict", { earlierItemId: breakfast.id, laterItemId: row.id, shortfallMin: 60 }),
      issue("transport_delay", { itemId: row.id, delayMinutes: 30 }), issue("closure", { itemId: row.id }), issue("weather_clash", { itemId: row.id }),
    ];
    const suggested = buildRepairProposals(read.items, issues, defaultAutopilotSettings()).flatMap((p) => p.changes.map((c) => c.itemId));
    assert.deepEqual(suggested, [breakfast.id], "only the breakfast can give way");
    const shift = (item: any) => ({
      itemId: item.id, title: item.title, lockType: "flexible" as const,
      before: { startsAt: iso(at(item.starts_at)), endsAt: iso(at(item.ends_at)) }, after: { startsAt: iso(at(item.starts_at) + H), endsAt: iso(at(item.ends_at) + H) },
    });
    const done = await applyProposal(db.client, { id: randomUUID(), trip_id: tripId, user_id: ana.id, changes: [shift(row), shift(later)] });
    assert.deepEqual([done.applied, done.blocked], [1, ["Layover in Singapore (SIN): it follows your layover. Open the layover to change it."]]);
    assert.deepEqual([await byId(row.id), at((await byId(later.id)).starts_at)], [row, t0 + 31 * H]);
  });

  // ── T: the other traveller is told ─────────────────────────────────────────

  /** A day soon after tomorrow, so that no clock time below is ever past or on another day than it says. */
  const day = wall(SIN, Date.now() + 48 * H).slice(0, 10), next = wall(SIN, Date.now() + 72 * H).slice(0, 10);
  const on = (hhmm: string, of = day) => ({ departureLocal: `${of}T${hhmm}` });
  /** SQ 893 lands in Singapore at 10:00 and SQ 638 leaves at 17:20. Whoever is named first owns the trip and entered both. */
  async function together(...names: string[]): Promise<{ who: PressedUser[]; tripId: string; f: { inbound: string; onward: string } }> {
    const who = await people(...names);
    const tripId = await trip(who[0]!, { member: who.slice(1) });
    const f = await flights(who[0]!, tripId, {
      inbound: { departureLocal: `${day}T06:00`, arrivalLocal: `${day}T10:00` }, onward: { departureLocal: `${day}T17:20`, arrivalLocal: `${next}T01:20` },
    });
    return { who, tripId, f };
  }
  /** What this person was told about flights, oldest first, once nobody is being told any more. */
  const toldTo = async (who: PressedUser) => { await _othersTold(); return db.query<any>(`SELECT * FROM public.notifications WHERE user_id = '${who.id}' ORDER BY created_at, id`); };
  const said = async (who: PressedUser) => (await toldTo(who)).map((n) => [n.title, n.body, n.priority]);
  const LEAVES_1550 = ["SQ638 now leaves at 15:50", "Your layover still counts with 17:20. Open it to use the new time.", "important"];
  const okay = (r: Reply): Reply => { assert.equal(r.status, 200, r.raw); return r; };
  const report = (who: PressedUser, tripId: string, segmentId: string, body: Record<string, unknown>) => app.call("POST", `/api/trips/${tripId}/flight-segments/${segmentId}/status`, who, body);

  it("T1 the host moves a flight to an earlier hour: the other traveller is told at once, by their flight and nobody's name, and their layover stays as it is", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const sessionId = await startLayover(ana!, tripId, f);
    const before = await layover(sessionId);
    okay(await edit(host!, tripId, f.onward, on("15:50")));
    const [n, ...more] = await toldTo(ana!);
    assert.deepEqual(more, [], "one notice");
    assert.deepEqual([n.title, n.body, n.priority], LEAVES_1550);
    assert.deepEqual([n.category, n.event_type, n.action_url, n.source_type, n.actor_id], ["airport", "layover.flight_changed", `/airport/sessions/${sessionId}`, "layover_flight", null]);
    assert.equal(n.source_id, `${sessionId}:${f.onward}:departure:${new Date((await segment(f.onward)).planned_departure_at).toISOString()}`);
    assert.deepEqual(n.metadata.attention, { relevance: "trip_stop", urgency: 0.9, subjectId: `layover:${sessionId}` });
    for (const word of [host!.id, host!.handle, "host"]) assert.ok(!JSON.stringify(n).includes(word), `the notice names who did it: ${JSON.stringify(n)}`);
    const after = await layover(sessionId);
    assert.deepEqual([after.arrival_time, after.departure_time, after.boarding_time], [before.arrival_time, before.departure_time, before.boarding_time]);
    assert.deepEqual(await toldTo(host!), []);
  });

  it("T2 a later departure is told from five minutes on, counted from what the layover has and not from the last step", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    await startLayover(ana!, tripId, f);
    for (const hhmm of ["17:22", "17:24"]) { okay(await edit(host!, tripId, f.onward, on(hhmm))); assert.deepEqual(await said(ana!), [], hhmm); }
    okay(await edit(host!, tripId, f.onward, on("17:25")));
    assert.deepEqual(await said(ana!), [["SQ638 now leaves at 17:25", "Your layover still counts with 17:20. Open it to use the new time.", "normal"]]);
    okay(await edit(host!, tripId, f.onward, on("17:19")));
    assert.deepEqual((await said(ana!)).at(-1), ["SQ638 now leaves at 17:19", "Your layover still counts with 17:20. Open it to use the new time.", "important"], "one minute earlier is told");
  });

  it("T3 a landing at another hour is told from ten minutes on, sooner or later", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    await startLayover(ana!, tripId, f);
    const lands = (hhmm: string) => edit(host!, tripId, f.inbound, { arrivalLocal: `${day}T${hhmm}` });
    for (const hhmm of ["10:09", "09:51"]) { okay(await lands(hhmm)); assert.deepEqual(await said(ana!), [], hhmm); }
    for (const hhmm of ["10:10", "09:50"]) {
      okay(await lands(hhmm));
      assert.deepEqual((await said(ana!)).at(-1), [`SQ893 now lands at ${hhmm}`, "Your layover still counts with 10:00. Open it to use the new time.", "normal"]);
    }
    assert.equal((await said(ana!)).length, 2);
  });

  it("T4 a cancelled flight is told on either side of the layover, once, and a new time for it is no news after that", async () => {
    const { who: [host, ana, cy], tripId, f } = await together("host", "ana", "cy");
    await startLayover(ana!, tripId, f);
    okay(await command(host!, tripId, "SET_TRANSPORT_STATE", { segment_id: f.onward, state: "cancelled" }));
    assert.deepEqual(await said(ana!), [["SQ638 is cancelled", "Your layover still counts with its departure at 17:20. Open it to check your plans.", "important"]]);
    okay(await command(host!, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: f.onward, patch: { planned_departure_at: iso(at((await segment(f.onward)).planned_departure_at) - 2 * H) } }));
    assert.equal((await said(ana!)).length, 1);
    okay(await report(cy!, tripId, f.inbound, { status: "cancelled" }));
    assert.deepEqual((await said(ana!)).slice(1), [["SQ893 is cancelled", "Your layover still counts with its landing at 10:00. Open it to check your plans.", "important"]]);
    // It goes after all, at another hour.
    okay(await report(cy!, tripId, f.inbound, { status: "scheduled", estimatedArrivalLocal: `${day}T11:30` }));
    assert.deepEqual((await said(ana!)).slice(2), [["SQ893 now lands at 11:30", "Your layover still counts with 10:00. Open it to use the new time.", "normal"]]);
  });

  it("T16 a flight that goes after all, or is changed back, is told once more to whoever was told otherwise", async () => {
    const { who: [host, ana, cy], tripId, f } = await together("host", "ana", "cy");
    await startLayover(ana!, tripId, f);
    okay(await report(host!, tripId, f.onward, { status: "cancelled" }));
    okay(await report(host!, tripId, f.onward, { status: "scheduled" }));
    const fits = ["SQ638 leaves at 17:20 after all", "Your layover counts with 17:20, so there is nothing to change.", "normal"];
    assert.deepEqual((await said(ana!)).slice(1), [fits]);
    for (let i = 0; i < 2; i++) okay(await edit(host!, tripId, f.onward, on(i === 0 ? "17:21" : "17:20")));
    assert.equal((await said(ana!)).length, 2, "what fits and still fits is no news");

    okay(await edit(host!, tripId, f.onward, on("15:50")));
    await startLayover(cy!, tripId, f); // with the new time
    okay(await edit(host!, tripId, f.onward, on("17:22")));
    assert.deepEqual((await said(ana!)).slice(2), [LEAVES_1550, ["SQ638 leaves at 17:22 after all", fits[1], fits[2]]]);
    assert.deepEqual(await said(cy!), [["SQ638 now leaves at 17:22", "Your layover still counts with 15:50. Open it to use the new time.", "normal"]], "each by what their own layover counts with");
  });

  it("T18 what a traveller was told once is told again when they had reported something else since", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const sessionId = await startLayover(ana!, tripId, f);
    const leaves = (who: PressedUser, hhmm: string) => report(who, tripId, f.onward, { status: "scheduled", estimatedDepartureLocal: `${day}T${hhmm}` });
    const titles = async () => (await said(ana!)).map(([title]) => title);
    okay(await leaves(host!, "15:50"));
    okay(await leaves(ana!, "18:00"));
    assert.equal(at((await layover(sessionId)).departure_time), at((await segment(f.onward)).estimated_departure_at), "her own word moves her layover");
    okay(await leaves(host!, "15:50"));
    assert.deepEqual(await said(ana!), [LEAVES_1550, ["SQ638 now leaves at 15:50", "Your layover still counts with 18:00. Open it to use the new time.", "important"]]);

    const cancel = async (who: PressedUser) => okay(await report(who, tripId, f.onward, { status: "cancelled" }));
    await cancel(host!);
    okay(await leaves(ana!, "18:00"));
    await cancel(host!);
    assert.deepEqual((await titles()).slice(2), ["SQ638 is cancelled", "SQ638 is cancelled"]);
    okay(await leaves(ana!, "18:00"));
    await cancel(ana!);
    okay(await leaves(host!, "18:00"));
    assert.deepEqual((await said(ana!)).slice(4), [["SQ638 leaves at 18:00 after all", "Your layover counts with 18:00, so there is nothing to change.", "normal"]], "she had it as cancelled by her own report");
  });

  it("T19 a departure that was a few minutes earlier for a while is put right too, and somebody on the way back is not sent to take a time over", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const sessionId = await startLayover(ana!, tripId, f);
    for (const hhmm of ["17:16", "17:20"]) okay(await edit(host!, tripId, f.onward, on(hhmm)));
    assert.deepEqual((await said(ana!)).map(([title]) => title), ["SQ638 now leaves at 17:16", "SQ638 leaves at 17:20 after all"]);
    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${sessionId}'`);
    okay(await edit(host!, tripId, f.onward, on("15:50")));
    assert.deepEqual((await said(ana!)).at(-1), ["SQ638 now leaves at 15:50", "Your layover still counts with 17:20. Open it to check your way back.", "important"]);
  });

  it("T17 a time that its traveller took over is not told again when the flight moves by a minute or two", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const sessionId = await startLayover(ana!, tripId, f);
    okay(await edit(host!, tripId, f.onward, on("15:50")));
    assert.deepEqual(await said(ana!), [LEAVES_1550]);
    okay(await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana!, { departureTime: iso(at((await segment(f.onward)).planned_departure_at)) }));
    okay(await edit(host!, tripId, f.onward, on("15:52")));
    assert.deepEqual(await said(ana!), [LEAVES_1550]);
  });

  it("T5 a flight that was taken out of the trip is told, through either door, and stands in the layover's own history", async () => {
    for (const door of ["DELETE", "command"]) {
      const { who: [host, ana], tripId, f } = await together("host", "ana");
      const sessionId = await startLayover(ana!, tripId, f);
      okay(door === "DELETE" ? await remove(host!, tripId, f.onward) : await command(host!, tripId, "REMOVE_TRANSPORT_SEGMENT", { segment_id: f.onward }));
      assert.deepEqual(await said(ana!), [["SQ638 was taken out of your trip", "Your layover still counts with its departure at 17:20. Open it to check your plans.", "normal"]], door);
      assert.equal((await toldTo(ana!))[0].action_url, `/airport/sessions/${sessionId}`);
      assert.equal((await eventsOf(sessionId)).at(-1).metadata.flightRemoved?.segmentId, f.onward, door);
      assert.deepEqual(await toldTo(host!), []);
    }
  });

  it("T6 what a fellow traveller reports about a flight, or tells their own layover of it, is told to the others on it", async () => {
    const { who: [host, ana, cy], tripId, f } = await together("host", "ana", "cy");
    const [hosts, anas, cys] = [await startLayover(host!, tripId, f), await startLayover(ana!, tripId, f), await startLayover(cy!, tripId, f)];
    okay(await report(cy!, tripId, f.onward, { estimatedDepartureLocal: `${day}T15:50` }));
    for (const who of [host!, ana!]) assert.deepEqual(await said(who), [LEAVES_1550], who.handle);
    // The other way round: the host tells their own layover that the flight is late.
    okay(await app.call("POST", `/api/airport/sessions/${hosts}/disruption`, host!, { kind: "delay", newDepartureTime: iso(at((await layover(hosts)).departure_time) + H) }));
    const later = (counts: string) => ["SQ638 now leaves at 18:20", `Your layover still counts with ${counts}. Open it to use the new time.`, "normal"];
    assert.deepEqual([(await said(ana!)).slice(1), await said(cy!), (await said(host!)).slice(1)], [[later("17:20")], [later("15:50")], []]);
    assert.deepEqual([wall(SIN, at((await layover(anas)).departure_time)), wall(SIN, at((await layover(cys)).departure_time))], [`${day}T17:20`, `${day}T15:50`]);
  });

  it("T7 the same request again and the same edit again say nothing new; going back to an earlier word after another one does", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    await startLayover(ana!, tripId, f);
    const key = randomUUID();
    for (let i = 0; i < 2; i++) okay(await edit(host!, tripId, f.onward, on("15:50"), key));
    okay(await edit(host!, tripId, f.onward, on("15:50")));
    assert.deepEqual(await said(ana!), [LEAVES_1550]);
    // However long ago it was said.
    await db.exec(`UPDATE public.notifications SET created_at = now() - interval '2 days' WHERE user_id = '${ana!.id}'`);
    okay(await edit(host!, tripId, f.onward, { ...on("15:50"), arrivalLocal: `${next}T01:25` }));
    okay(await report(host!, tripId, f.onward, { estimatedDepartureLocal: `${day}T15:50` }));
    assert.deepEqual(await said(ana!), [LEAVES_1550]);
    okay(await report(host!, tripId, f.onward, { estimatedDepartureLocal: null }));
    // Another time was said in between: without a new word the last one would be wrong.
    for (const hhmm of ["16:10", "15:50"]) okay(await edit(host!, tripId, f.onward, on(hhmm)));
    assert.deepEqual((await said(ana!)).map(([title]) => title), ["SQ638 now leaves at 15:50", "SQ638 now leaves at 16:10", "SQ638 now leaves at 15:50"]);
    for (const hhmm of ["16:10", "15:50"]) okay(await edit(host!, tripId, f.onward, on(hhmm)));
    assert.equal((await said(ana!)).length, 5, "also within minutes");
  });

  it("T8 somebody who has left the trip, or only keeps its record, is told nothing of it any more", async () => {
    const { who: [host, ana, cy, dee], tripId, f } = await together("host", "ana", "cy", "dee");
    for (const who of [ana!, cy!, dee!]) await startLayover(who, tripId, f);
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${tripId}' AND user_id = '${ana!.id}'`);
    await db.exec(`UPDATE public.trip_members SET permissions = '{"access":"retained_record_only"}'::jsonb WHERE trip_id = '${tripId}' AND user_id = '${cy!.id}'`);
    okay(await edit(host!, tripId, f.onward, on("15:50")));
    assert.deepEqual([await said(ana!), await said(cy!), await said(dee!)], [[], [], [LEAVES_1550]]);
    okay(await remove(host!, tripId, f.inbound));
    assert.deepEqual([(await said(ana!)).length, (await said(cy!)).length, (await said(dee!)).length], [0, 0, 2]);
  });

  it("T9 a flight between two layovers of one person says to each what concerns it, on that airport's own clock", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const third = await app.call("POST", `/api/trips/${tripId}/flight-segments`, host!, { flight: "KE 704", departureAirport: "NRT", arrivalAirport: "ICN", departureLocal: `${next}T09:00`, arrivalLocal: `${next}T11:30` });
    assert.equal(third.status, 201, third.raw);
    const [singapore, tokyo] = [await startLayover(ana!, tripId, f), await startLayover(ana!, tripId, { inbound: f.onward, onward: third.body.segment.id })];
    okay(await edit(host!, tripId, f.onward, { departureLocal: `${day}T18:00`, arrivalLocal: `${next}T02:00` }));
    const told = new Map((await toldTo(ana!)).map((n) => [n.action_url, [n.title, n.body]]));
    assert.deepEqual([told.size, told.get(`/airport/sessions/${singapore}`), told.get(`/airport/sessions/${tokyo}`)], [
      2,
      ["SQ638 now leaves at 18:00", "Your layover still counts with 17:20. Open it to use the new time."],
      ["SQ638 now lands at 02:00", "Your layover still counts with 01:20. Open it to use the new time."],
    ]);
    // Past midnight the hour alone would not say which day is meant.
    okay(await edit(host!, tripId, f.onward, { departureLocal: `${next}T00:20`, arrivalLocal: `${next}T08:20` }));
    const date = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
    const last = (await toldTo(ana!)).filter((n) => n.action_url === `/airport/sessions/${singapore}`).at(-1);
    assert.deepEqual([last.title, last.body], [`SQ638 now leaves at 00:20 on ${date(next)}`, `Your layover still counts with 17:20 on ${date(day)}. Open it to use the new time.`]);
  });

  it("T10 nobody is told of their own change, and a layover that is over is told nothing", async () => {
    const { who: [host, ana, cy, dee], tripId, f } = await together("host", "ana", "cy", "dee");
    const [own, over, back, finished] = [await startLayover(host!, tripId, f), await startLayover(ana!, tripId, f), await startLayover(cy!, tripId, f), await startLayover(dee!, tripId, f)];
    await hasLeft(over);
    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${back}'`);
    okay(await app.call("DELETE", `/api/airport/sessions/${finished}?outcome=completed`, dee!));
    const r = okay(await edit(host!, tripId, f.onward, on("15:50")));
    assert.deepEqual(r.body.layovers, { updated: 1, notUpdated: 0 });
    assert.equal(wall(SIN, at((await layover(own)).departure_time)), `${day}T15:50`);
    assert.deepEqual([await said(host!), await said(ana!), await said(dee!), await said(cy!)], [[], [], [], [[LEAVES_1550[0], "Your layover still counts with 17:20. Open it to check your way back.", "important"]]], "somebody on their way back to the airport needs it most");
    okay(await remove(host!, tripId, f.onward));
    assert.deepEqual([(await said(host!)).length, (await said(ana!)).length, (await said(dee!)).length, (await said(cy!)).length], [0, 0, 0, 2]);
  });

  it("T11 with either switch off nothing about anybody is read and nothing is sent", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    await startLayover(ana!, tripId, f);
    for (const off of ["layover_flight_connections_enabled", "airport_mode_enabled"]) {
      await db.setFlags({ [off]: false });
      try {
        const w = watched();
        await withClient(w.client, async () => {
          okay(await edit(host!, tripId, f.onward, on("15:50")));
          await _othersTold();
          okay(await edit(host!, tripId, f.onward, on("17:20")));
          await _othersTold();
        });
        assert.ok(w.tables.includes("trip_transport_segments"), "the watch sees what is read");
        assert.deepEqual(w.tables.filter((t) => t.startsWith("layover_") || t === "notifications"), [], off);
      } finally {
        await db.setFlags(FLAGS_ON);
      }
    }
    await db.setFlags({ airport_mode_enabled: false });
    try { okay(await remove(host!, tripId, f.onward)); await _othersTold(); } finally { await db.setFlags(FLAGS_ON); }
    assert.deepEqual(await toldTo(ana!), []);
  });

  it("T12 the person who changed it hears nothing of this: their answer does not wait for it, does not change with it, and does not fail with it", async () => {
    const [mine, nobodys] = [await together("host", "ana"), await together("host", "ana")];
    await startLayover(mine.who[1]!, mine.tripId, mine.f);
    // Everything that is asked about others is held back until `go`.
    let go = (): void => {};
    const gate = new Promise<void>((open) => { go = open; });
    const held = new Proxy(db.client, {
      get(target, key) {
        const v = Reflect.get(target, key, target);
        if (key !== "from") return typeof v === "function" ? v.bind(target) : v;
        return (table: string) => {
          const query = target.from(table) as any;
          if (table !== "notifications" && table !== "layover_sessions") return query;
          const wrap = (q: any, others: boolean): any => new Proxy(q, {
            get(at, k) {
              const m = Reflect.get(at, k, at);
              if (typeof m !== "function") return m;
              if (k === "then") return (ok: any, no: any) => (others ? gate : Promise.resolve()).then(() => at).then(ok, no);
              return (...args: any[]) => { const n = m.apply(at, args); return n && typeof n === "object" ? wrap(n, others || k === "neq") : n; };
            },
          });
          return wrap(query, table === "notifications");
        };
      },
    });
    const asked = withClient(held, () => edit(mine.who[0]!, mine.tripId, mine.f.onward, on("15:50")));
    const with_ = await Promise.race([asked, new Promise<null>((late) => { setTimeout(late, 5_000, null); })]);
    if (!with_) { go(); await asked; assert.fail("the answer waited for what is asked about others"); }
    const without = await edit(nobodys.who[0]!, nobodys.tripId, nobodys.f.onward, on("15:50"));
    assert.equal(plain(with_), plain(without), "word for word what somebody hears on whose trip nobody has a layover");
    assert.equal(await count(`public.notifications WHERE user_id = '${mine.who[1]!.id}'`), 0, "the answer was there first");
    go();
    assert.deepEqual(await said(mine.who[1]!), [LEAVES_1550]);
    // And when it cannot be done at all.
    const broken = await withClient(watched("notifications").client, async () => { const r = await edit(mine.who[0]!, mine.tripId, mine.f.onward, on("16:30")); await _othersTold(); return r; });
    assert.equal(plain(broken), plain(await edit(nobodys.who[0]!, nobodys.tripId, nobodys.f.onward, on("16:30"))));
    assert.equal((await said(mine.who[1]!)).length, 1);
    namesNobody(with_, [mine.who[1]!]);
  });

  it("T13 it reaches the phone with the layover to open, and what is sent names nobody either", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const sessionId = await startLayover(ana!, tripId, f);
    const was = (await db.flag("push_notifications_enabled")) === true;
    await db.setFlags({ push_notifications_enabled: true });
    try {
      await db.exec(`UPDATE public.profiles SET expo_push_token = 'ExponentPushToken[${ana!.handle}]' WHERE id = '${ana!.id}'`);
      pushed.length = 0;
      okay(await edit(host!, tripId, f.onward, on("15:50")));
      okay(await edit(host!, tripId, f.onward, on("18:00")));
      await _othersTold();
      assert.deepEqual(pushed.map((m) => [m.to, m.title, m.body, m.data.actionUrl, m.data.priority]), [
        [`ExponentPushToken[${ana!.handle}]`, ...LEAVES_1550.slice(0, 2), `/airport/sessions/${sessionId}`, "important"],
        [`ExponentPushToken[${ana!.handle}]`, "SQ638 now leaves at 18:00", LEAVES_1550[1], `/airport/sessions/${sessionId}`, "normal"],
      ]);
      for (const word of [host!.id, host!.handle]) assert.ok(!JSON.stringify(pushed).includes(word), JSON.stringify(pushed));
    } finally {
      await db.setFlags({ push_notifications_enabled: was });
    }
  });

  it("T14 when the flight was changed again before anybody could be told, only how it stands now is said", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    await startLayover(ana!, tripId, f);
    const before = rowToFlightSegment(await segment(f.onward));
    okay(await edit(host!, tripId, f.onward, on("16:10")));
    await _othersTold();
    const overtaken = { ...before, scheduledDepartureAt: iso(at(before.scheduledDepartureAt) - 90 * 60_000) };
    await tellOthersOfChange(db.client, { before, after: overtaken, actorUserId: host!.id });
    assert.deepEqual((await said(ana!)).map(([title]) => title), ["SQ638 now leaves at 16:10"]);
    okay(await remove(host!, tripId, f.onward));
    await _othersTold();
    await tellOthersOfChange(db.client, { before, after: overtaken, actorUserId: host!.id });
    assert.deepEqual((await said(ana!)).map(([title]) => title), ["SQ638 now leaves at 16:10", "SQ638 was taken out of your trip"]);
  });

  it("T15 a change at the flight's other end says nothing to a layover, also when its traveller had chosen other times than the flight's", async () => {
    const { who: [host, ana], tripId, f } = await together("host", "ana");
    const sessionId = await startLayover(ana!, tripId, f);
    okay(await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana!, { departureTime: iso(at((await layover(sessionId)).departure_time) - H) }));
    okay(await edit(host!, tripId, f.onward, { arrivalLocal: `${next}T02:30` }));
    assert.deepEqual(await said(ana!), [], "when it lands in Tokyo is not her layover's business");
    okay(await edit(host!, tripId, f.onward, on("17:30")));
    assert.deepEqual(await said(ana!), [["SQ638 now leaves at 17:30", "Your layover still counts with 16:20. Open it to use the new time.", "normal"]]);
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

  bothWays("P15 on the way back its traveller can still take it out, for the layover page can not, and then it stays out; nothing else of it is changed, and nobody else learns of it", async ({ ana, bob, tripId, sessionId, row }) => {
    const ON_THE_WAY = "This follows your layover and cannot be changed while you are on your way back to the airport. You can still take it out of the plan.";
    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${sessionId}'`);
    for (const r of [await app.call("DELETE", `/api/airport/sessions/${sessionId}/journey`, ana), await app.call("PATCH", `/api/airport/sessions/${sessionId}`, ana, { tripId: null })]) assert.ok(r.status === 409 || r.status === 404, `the layover page has no door out now: ${r.raw}`);
    assert.equal((await layover(sessionId)).trip_id, tripId);
    const refused = async (what: string, r: Reply) => {
      assert.deepEqual([r.status, r.body.error, r.body.reason, r.body.message], [409, "conflict", "TRIP_PLAN_FOLLOWS_LAYOVER", ON_THE_WAY], `${what}: ${r.raw}`);
      assert.deepEqual(await byId(row.id), row, `${what}: the row is as it was`);
    };
    for (const body of edits) await refused(JSON.stringify(body), await change(ana, tripId, row.id, body));
    for (const type of ["START_PLAN", "SKIP_PLAN"]) await refused(type, await command(ana, tripId, type, { item_id: row.id }));
    await refused("the trip named in capitals", await change(ana, tripId.toUpperCase(), row.id, { title: "Lunch in the city" }));
    // To everybody else it is what it was before she set off: that she has is hers to tell.
    for (const [door, go] of [["PATCH", () => change(bob, tripId, row.id, { status: "done" })], ["START_PLAN", () => command(bob, tripId, "START_PLAN", { item_id: row.id })], ...takeOut(bob, tripId, row.id)] as Array<[string, () => Promise<Reply>]>) {
      const r = await go();
      assert.deepEqual([r.status, r.body.message, await byId(row.id)], [403, NOT_THEIRS, row], `${door}: ${r.raw}`);
    }
    const written = async (client = db.client) => { await remirrorSyncedSessions(client, { sessions: [{ sessionId, synced: true }] }); return (await planRows(tripId, sessionId)).filter((r) => r.removed_at === null).length; };
    for (const [door, finished] of [[0, false], [1, false], [0, true]] as const) {
      const now = await planRow(tripId, sessionId), [how, go] = takeOut(ana, tripId, now.id)[door]!;
      if (finished) await kernel(tripId, ana, "SKIP_PLAN", { item_id: now.id });
      const r = await go();
      assert.ok(r.status === 200 || r.status === 204, `${how}: ${r.raw}`);
      assert.notEqual((await byId(now.id)).removed_at, null, how);
      assert.equal(await written(), 0, `${how}: whatever is written of the layover next, the row stays out`);
      assert.equal(await withClient(watched("trip_plan_items", "not").client, () => written(watched("trip_plan_items", "not").client)), 0, "nor does it come back when it cannot be read whether she took it out");
      if (finished) break;
      await db.exec(`DELETE FROM public.trip_plan_items WHERE id = '${now.id}'`);
      assert.equal(await written(), 1, "a row that nobody took out is written on the way back too");
    }
    const over = await app.call("DELETE", `/api/airport/sessions/${sessionId}?outcome=completed`, ana);
    assert.deepEqual([over.status, (await planRows(tripId, sessionId)).filter((r) => r.removed_at === null).length], [200, 0], over.raw);
  });
});
