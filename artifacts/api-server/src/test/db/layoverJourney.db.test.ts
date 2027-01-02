/**
 * census-trips TR425, "Layover nested in journey", against the REAL MIGRATED
 * SCHEMA, through the real supabase-js client and the real routers: where a
 * layover sits in its trip, and linking a layover to the trip's flights.
 *
 *   GET  /trips/:tripId/layover-connections      placement, legs, the caller's running layovers
 *   POST /trips/:tripId/layover-connections      the layover it starts is in the trip's plan
 *   GET  /airport/sessions/:id/journey           the same, from the layover's side
 *   POST /airport/sessions/:id/journey           linking, and re-syncing after a flight moved
 *   DELETE /airport/sessions/:id/journey         the way back: out of the trip and off its flights
 *   GET  /airport/sessions/active                of several started layovers the one the traveller is in
 *
 * EVERY CASE READS THE ROWS BACK. What an answer says is compared with what
 * layover_sessions, trip_transport_segments and trip_plan_items hold afterwards;
 * a refusal is compared with the same rows before it.
 *
 * Flights, stages and legs are written by the trip kernel, as the app writes them.
 * A flight's times are given as instants, so no case depends on a local hour that
 * exists twice on the day the clocks change.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=<throwaway server> \
 *   node --import tsx/esm --test src/test/db/layoverJourney.db.test.ts
 */
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { executeTripCommand, type TripCommandType } from "../../domain/trips/commands/tripKernel.js";
import { currentLayover } from "../../domain/trips/services/TripOperationalPhase.js";
import { addFlightSegmentPayload } from "../../domain/trips/services/TripFlightSegments.js";
import { applyFlightStatusUpdate } from "../../services/airport/LayoverFlightStatus.js";
import { getActiveSession, getLiveLayoverSessionAt, linkSessionToFlights, unlinkSessionFromTrip } from "../../services/airport/LayoverSessionService.js";
import { certifiedLayoverSnapshot } from "../../services/airport/LayoverSnapshot.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (v: unknown) => Date.parse(String(v));
/** The calendar day an instant falls on, on the clocks of `zone`. */
const dayIn = (zone: string, ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

const FLAGS_ON = { airport_mode_enabled: true, layover_flight_connections_enabled: true, trip_flight_segments_enabled: true };

interface Flight { no: number; from: string; to: string; departs: number; lands: number; ref?: string }

describe("TR425: a layover nested in one part of a trip", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb; let app: PressedApp;
  let ana: PressedUser, bob: PressedUser, eve: PressedUser;
  let london: string, sanFrancisco: string, edinburgh: string, singapore: string, sydney: string;
  /** Now, to the minute. */
  const t0 = Math.floor(Date.now() / 60_000) * 60_000;

  before(async () => {
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    process.env["SESSION_SECRET"] ??= "pressed-layover-session-secret";
    const routers = await Promise.all([import("../../routes/layoverConnections.js"), import("../../routes/layoverJourney.js"), import("../../server/trips/flightSegmentRoute.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => m.default) });
    [london, sanFrancisco, edinburgh, singapore, sydney] = [await city("London", "GB"), await city("San Francisco", "US"), await city("Edinburgh", "GB"), await city("Singapore", "SG"), await city("Sydney", "AU")];
  });
  // New travellers for every case: suggestions are made from all of a traveller's trips, so nobody brings another case's along.
  beforeEach(async () => { [ana, bob, eve] = [await db.seedUser("ana"), await db.seedUser("bob"), await db.seedUser("eve")]; });
  after(async () => { await app?.close(); await db?.close(); });

  // ── the trip's side, written as the app writes it ──────────────────────────

  async function city(name: string, country: string): Promise<string> {
    await db.exec(`INSERT INTO public.canonical_locations (kind, name, normalized_name, display_name, country_code) VALUES ('city', '${name}', '${name.toLowerCase()}', '${name}', '${country}') ON CONFLICT DO NOTHING`);
    const [row] = await db.query<{ id: string }>(`SELECT id FROM public.canonical_locations WHERE normalized_name = '${name.toLowerCase()}' AND country_code = '${country}' AND kind = 'city'`);
    assert.ok(row, name);
    return row.id;
  }
  async function command(actor: PressedUser, tripId: string, type: TripCommandType, payload: Record<string, unknown>): Promise<Record<string, any>> {
    const r = await executeTripCommand(db.client, { tripId, actorUserId: actor.id, actorRole: "user", commandId: randomUUID(), idempotencyKey: randomUUID(), type, payload });
    assert.ok(r.ok, `${type}: ${JSON.stringify(r)}`);
    return (r.ok ? r.result : {}) as Record<string, any>;
  }
  async function newTrip(owner: PressedUser, title: string, members: PressedUser[] = []): Promise<string> {
    const id = randomUUID();
    await command(owner, id, "CREATE_TRIP", { title, destination_city: "Edinburgh", destination_country: "GB" });
    for (const m of members) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${m.id}', 'member', 'accepted') ON CONFLICT DO NOTHING`);
    return id;
  }
  const newStage = async (who: PressedUser, tripId: string, sequence: number, cityId: string, timezone = "Europe/London"): Promise<string> =>
    String((await command(who, tripId, "ADD_STAGE", { stage_type: "city", city_id: cityId, timezone, sequence }))["id"]);
  const newLeg = async (who: PressedUser, tripId: string, from: string, to: string): Promise<string> =>
    String((await command(who, tripId, "ADD_LEG", { leg_type: "flight", from_stage_id: from, to_stage_id: to }))["id"]);
  const fly = async (who: PressedUser, tripId: string, f: Flight): Promise<string> =>
    String((await command(who, tripId, "ADD_TRANSPORT_SEGMENT", addFlightSegmentPayload({
      carrierCode: "BA", flightNumber: String(f.no), departureAirport: f.from, arrivalAirport: f.to,
      scheduledDepartureAt: iso(f.departs), scheduledArrivalAt: iso(f.lands), bookingRef: f.ref ?? null,
    })))["id"]);
  const onLeg = (who: PressedUser, tripId: string, flightId: string, legId: string | null) =>
    command(who, tripId, "UPDATE_TRANSPORT_SEGMENT", { segment_id: flightId, patch: { leg_id: legId } });

  /** San Francisco to London, landing an hour ago; London to Edinburgh, leaving in six. */
  async function flights(who: PressedUser, tripId: string, over: { inbound?: Partial<Flight>; onward?: Partial<Flight> } = {}): Promise<{ inbound: string; onward: string }> {
    return {
      inbound: await fly(who, tripId, { no: 286, from: "SFO", to: "LHR", departs: t0 - 11 * H, lands: t0 - H, ref: "SECRET1", ...over.inbound }),
      onward: await fly(who, tripId, { no: 1442, from: "LHR", to: "EDI", departs: t0 + 6 * H, lands: t0 + 7.5 * H, ref: "SECRET1", ...over.onward }),
    };
  }

  // ── the rows ───────────────────────────────────────────────────────────────

  const sessionRow = async (id: string) => (await db.query<any>(`SELECT * FROM public.layover_sessions WHERE id = '${id}'`))[0];
  const legIdOf = async (flightId: string) => (await db.query<any>(`SELECT leg_id FROM public.trip_transport_segments WHERE id = '${flightId}'`))[0]?.leg_id ?? null;
  /** The layover's rows in any trip's plan, the removed ones too, oldest first. */
  const planRows = (sessionId: string) => db.query<any>(`SELECT * FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id = '${sessionId}' ORDER BY created_at, id`);
  const livePlan = async (sessionId: string) => (await planRows(sessionId)).filter((r) => r.removed_at === null);
  const history = (sessionId: string) => db.query<any>(`SELECT event_type, metadata FROM public.layover_events WHERE session_id = '${sessionId}' ORDER BY created_at, id`);
  /** Everything a refused request could have written about these layovers. */
  const everythingAbout = async (...ids: string[]) => {
    const list = ids.map((id) => `'${id}'`).join(", ");
    return {
      sessions: await db.query<any>(`SELECT * FROM public.layover_sessions WHERE id IN (${list}) ORDER BY id`),
      plan: await db.query<any>(`SELECT * FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id IN (${list}) ORDER BY id`),
      history: await db.query<any>(`SELECT * FROM public.layover_events WHERE session_id IN (${list}) ORDER BY created_at, id`),
    };
  };

  // ── the requests ───────────────────────────────────────────────────────────

  const connections = (who: PressedUser, tripId: string) => app.call("GET", `/api/trips/${tripId}/layover-connections`, who);
  const journey = (who: PressedUser, sessionId: string) => app.call("GET", `/api/airport/sessions/${sessionId}/journey`, who);
  const attach = (who: PressedUser, sessionId: string, body: Record<string, unknown>) => app.call("POST", `/api/airport/sessions/${sessionId}/journey`, who, body);
  const detach = (who: PressedUser | null, sessionId: string) => app.call("DELETE", `/api/airport/sessions/${sessionId}/journey`, who);
  /** The flight gets another hour, on this person's word: it moves the layovers of theirs that are linked to it. */
  async function reportDeparture(who: PressedUser, flightId: string, ms: number): Promise<void> {
    const r = await applyFlightStatusUpdate(db.client, { source: "traveller", segmentId: flightId, actorUserId: who.id, observedAt: iso(Date.now()), observation: { estimatedDepartureAt: iso(ms) } }, { nowMs: Date.now() });
    assert.ok(r.ok && r.segments[0]?.recorded, JSON.stringify(r));
  }
  async function start(who: PressedUser, tripId: string, f: { inbound: string; onward: string }): Promise<string> {
    const r = await app.call("POST", `/api/trips/${tripId}/layover-connections`, who, { arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  /** A layover typed into the sheet, as the app starts one. Each has another mood: the very same one again is the one that runs. */ let moods = 0;
  async function typed(who: PressedUser, over: Record<string, unknown> = {}): Promise<string> {
    const r = await app.call("POST", "/api/airport/sessions", who, { iata: "LHR", arrivalTime: iso(t0 - 2 * H), departureTime: iso(t0 + 5 * H), flightType: "international", vibeChips: [`mood ${moods += 1}`], ...over });
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  const refused = (r: Reply, status: number, reason: string) => assert.deepEqual([r.status, r.body?.reason, r.body?.ok], [status, reason, false], r.raw);
  const offered = (r: Reply): Array<[string, string | null, string | null]> =>
    r.body.candidates.map((c: any) => [c.tripId, c.arrivalSegment?.id ?? null, c.departureSegment?.id ?? null]);

  // ── placement ──────────────────────────────────────────────────────────────

  it("J1 each placement, from the legs the flights carry; the connection, the running layover and the layover's own view say the same", async () => {
    const trip = await newTrip(ana, "Edinburgh in June", [bob]);
    const [sf, lon, edi] = [await newStage(ana, trip, 1, sanFrancisco, "America/Los_Angeles"), await newStage(ana, trip, 2, london), await newStage(ana, trip, 3, edinburgh)];
    const [toLondon, toEdinburgh, through, back] = [await newLeg(ana, trip, sf, lon), await newLeg(ana, trip, lon, edi), await newLeg(ana, trip, sf, edi), await newLeg(ana, trip, edi, sf)];
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const linkBefore = await sessionRow(session);

    const cases: Array<[string, string | null, string | null, string, string | null]> = [
      ["no leg on either", null, null, "no_leg", null],
      ["only the inbound", toLondon, null, "one_leg", null],
      ["only the onward", null, toEdinburgh, "one_leg", null],
      ["two legs that meet in London", toLondon, toEdinburgh, "between_legs", lon],
      ["one leg flown with a connection", through, through, "within_leg", null],
      ["two legs that do not meet", toLondon, back, "legs_disagree", null],
    ];
    for (const [what, inLeg, outLeg, status, stageId] of cases) {
      await onLeg(ana, trip, f.inbound, inLeg);
      await onLeg(ana, trip, f.onward, outLeg);
      assert.deepEqual([await legIdOf(f.inbound), await legIdOf(f.onward)], [inLeg, outLeg], `${what}: the flights carry the legs`);
      const t = await connections(ana, trip);
      assert.equal(t.status, 200, t.raw);
      const own = await journey(ana, session);
      assert.equal(own.status, 200, own.raw);
      const [c, r] = [t.body.connections[0].placement, t.body.running[0].placement];
      assert.deepEqual([c.status, c.arrivalLeg?.id ?? null, c.departureLeg?.id ?? null, c.stageId], [status, inLeg, outLeg, stageId], `${what}: ${JSON.stringify(c)}`);
      assert.deepEqual(r, c, `${what}: the running layover`);
      assert.deepEqual(own.body.placement, c, `${what}: the layover's own view`);
    }
    const t = await connections(ana, trip);
    assert.deepEqual(t.body.legs.map((l: any) => [l.id, l.fromLabel, l.toLabel]).sort(), [
      [toLondon, "San Francisco", "London"], [toEdinburgh, "London", "Edinburgh"], [through, "San Francisco", "Edinburgh"], [back, "Edinburgh", "San Francisco"],
    ].sort(), "the picker has every leg of the trip, by its cities");
    assert.equal(t.body.degraded, false, t.raw);
    assert.deepEqual(await sessionRow(session), linkBefore, "a placement is read, never written: the layover's row did not change");
  });

  it("J2 a leg of another trip is no leg of this one, and nothing of that trip is shown", async () => {
    const [mine, hers] = [await newTrip(ana, "Mine"), await newTrip(eve, "Not Ana's")];
    const foreign = await newLeg(eve, hers, await newStage(eve, hers, 1, sydney, "Australia/Sydney"), await newStage(eve, hers, 2, singapore, "Asia/Singapore"));
    const f = await flights(ana, mine);
    const session = await start(ana, mine, f);
    // The foreign key accepts it: it says that the leg exists, not whose it is.
    await db.exec(`UPDATE public.trip_transport_segments SET leg_id = '${foreign}' WHERE id IN ('${f.inbound}', '${f.onward}')`);
    assert.equal(await legIdOf(f.inbound), foreign);
    const [t, own] = [await connections(ana, mine), await journey(ana, session)];
    const none = { status: "no_leg", arrivalLeg: null, departureLeg: null, stageId: null };
    assert.deepEqual([t.body.connections[0].placement, t.body.running[0].placement, own.body.placement], [none, none, none]);
    assert.deepEqual(t.body.legs, []);
    assert.ok(!/Sydney|Singapore/.test(t.raw + own.raw), "no stage of the other trip is named");
  });

  it("J3 a flight is removed from the trip: the layover goes on with its times and says that a flight is gone; it can be linked again", async () => {
    const trip = await newTrip(ana, "One flight less");
    const f = await flights(ana, trip);
    const detected = await start(ana, trip, f);
    const before = await sessionRow(detected);
    await command(ana, trip, "REMOVE_TRANSPORT_SEGMENT", { segment_id: f.onward });
    const row = await sessionRow(detected);
    assert.deepEqual([row.arrival_segment_id, row.departure_segment_id, row.status, at(row.departure_time)], [f.inbound, null, "active", at(before.departure_time)], "unlinked, live, and still counting to its hour");
    const own = await journey(ana, detected);
    assert.equal(own.body.placement.status, "flight_removed", own.raw);
    assert.deepEqual([own.body.arrivalFlight.id, own.body.departureFlight], [f.inbound, null]);
    const t = await connections(ana, trip);
    assert.deepEqual(t.body.connections, [], "one flight is no connection");
    assert.deepEqual([t.body.running[0].sessionId, t.body.running[0].placement.status, t.body.running[0].connectionKey], [detected, "flight_removed", null], "and the layover is not lost from the trip");

    const again = await fly(ana, trip, { no: 1444, from: "LHR", to: "EDI", departs: t0 + 8 * H, lands: t0 + 9.5 * H });
    assert.deepEqual(offered(await journey(ana, detected)), [[trip, f.inbound, again]]);
    const linked = await attach(ana, detected, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: again });
    assert.equal(linked.status, 200, linked.raw);
    const after = await sessionRow(detected);
    assert.deepEqual([after.departure_segment_id, at(after.departure_time), after.detected_source], [again, t0 + 8 * H, "trip_itinerary"]);
    assert.equal(linked.body.placement.status, "no_leg");
  });

  // ── the trip's plan ────────────────────────────────────────────────────────

  it("J4 a layover started from a connection is in the trip's plan, once, however often it is started", async () => {
    const trip = await newTrip(ana, "In the plan");
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const [row] = await planRows(session);
    assert.ok(row, "the plan has it");
    assert.deepEqual([row.trip_id, row.creator_id, at(row.starts_at), at(row.ends_at), row.removed_at], [trip, ana.id, t0 - H, t0 + 6 * H, null]);
    assert.match(row.title, /LHR/);
    const again = await app.call("POST", `/api/trips/${trip}/layover-connections`, ana, { arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
    assert.deepEqual([again.status, again.body.existed, again.body.session.id], [200, true, session], again.raw);
    assert.equal((await planRows(session)).length, 1);
  });

  // ── linking a typed layover ────────────────────────────────────────────────

  it("J5 a typed layover is linked to a connection: its trip, its flights and their times; how it was started stays", async () => {
    const trip = await newTrip(ana, "Typed first");
    const f = await flights(ana, trip);
    // Typed an hour out on both ends, and boarding after the flight in the trip has left.
    const session = await typed(ana, { departureTime: iso(t0 + 9 * H), boardingTime: iso(t0 + 8 * H) });
    const before = await journey(ana, session);
    assert.equal(before.status, 200, before.raw);
    assert.deepEqual([before.body.trip, before.body.placement.status, before.body.arrivalFlight, before.body.departureFlight], [null, "not_linked", null, null]);
    assert.deepEqual(before.body.agreement, { inSync: true, arrival: null, departure: null });
    assert.deepEqual(offered(before), [[trip, f.inbound, f.onward]]);

    const r = await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
    assert.equal(r.status, 200, r.raw);
    const row = await sessionRow(session);
    assert.deepEqual(
      [row.trip_id, row.arrival_segment_id, row.departure_segment_id, row.connection_type, row.detected_source, row.status],
      [trip, f.inbound, f.onward, "single_booking", "manual", "active"],
    );
    assert.deepEqual([at(row.arrival_time), at(row.departure_time), row.boarding_time, at(row.expires_at)], [t0 - H, t0 + 6 * H, null, t0 + 6 * H], "the flights' times; a boarding time after the departure is dropped");
    const event = (await history(session)).at(-1);
    assert.deepEqual([event.event_type, event.metadata.flightLink], ["session_updated", { tripId: trip, previousTripId: null, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }]);
    const [plan, ...more] = await livePlan(session);
    assert.deepEqual([plan?.trip_id, at(plan?.starts_at), at(plan?.ends_at), more.length], [trip, t0 - H, t0 + 6 * H, 0], "and it is in the trip's plan");

    assert.deepEqual(r.body.trip, { id: trip, title: "Typed first" });
    assert.deepEqual([r.body.arrivalFlight.id, r.body.departureFlight.id, r.body.candidates], [f.inbound, f.onward, []]);
    assert.deepEqual(r.body.agreement, { inSync: true, arrival: { flight: iso(t0 - H), layover: iso(t0 - H) }, departure: { flight: iso(t0 + 6 * H), layover: iso(t0 + 6 * H) } });
    const { replan, ...answer } = r.body;
    assert.deepEqual((await journey(ana, session)).body, answer, "the write answers what the read then says");
    assert.deepEqual([replan.ran, replan.reason], [false, "both_ends_moved"], "and why the change of both its ends is not told as one change, as an edit does");
    const [running] = (await connections(ana, trip)).body.running;
    assert.deepEqual([running.sessionId, running.connectionKey, running.handedOver], [session, `${f.inbound}:${f.onward}`, true]);
  });

  it("J6 a typed layover is linked to one flight: that side follows it, the other keeps the typed hour", async () => {
    const trip = await newTrip(ana, "Only the way in");
    const [sf, lon] = [await newStage(ana, trip, 1, sanFrancisco, "America/Los_Angeles"), await newStage(ana, trip, 2, london)];
    const inbound = await fly(ana, trip, { no: 286, from: "SFO", to: "LHR", departs: t0 - 11 * H, lands: t0 - H });
    const session = await typed(ana, { boardingTime: iso(t0 + 4 * H) });
    assert.deepEqual(offered(await journey(ana, session)), [[trip, inbound, null]]);
    const r = await attach(ana, session, { tripId: trip, arrivalSegmentId: inbound });
    assert.equal(r.status, 200, r.raw);
    const row = await sessionRow(session);
    assert.deepEqual([row.arrival_segment_id, row.departure_segment_id, row.connection_type, row.detected_source], [inbound, null, null, "manual"]);
    assert.deepEqual([at(row.arrival_time), at(row.departure_time), at(row.boarding_time)], [t0 - H, t0 + 5 * H, t0 + 4 * H], "the boarding time still fits, so it stays");
    assert.deepEqual([r.body.placement.status, r.body.departureFlight, r.body.agreement.departure], ["no_leg", null, null], "one flight on purpose: nothing was removed");
    const toLondon = await newLeg(ana, trip, sf, lon);
    await onLeg(ana, trip, inbound, toLondon);
    const placed = (await journey(ana, session)).body.placement;
    assert.deepEqual([placed.status, placed.arrivalLeg.id, placed.departureLeg], ["one_leg", toLondon, null]);

    // The way out is added to the trip later. Now the two are a connection, and the layover can take both.
    const onward = await fly(ana, trip, { no: 1442, from: "LHR", to: "EDI", departs: t0 + 6 * H, lands: t0 + 7.5 * H });
    assert.deepEqual(offered(await journey(ana, session)), [[trip, inbound, onward]]);
    assert.equal((await attach(ana, session, { tripId: trip, arrivalSegmentId: inbound, departureSegmentId: onward })).status, 200);
    const both = await sessionRow(session);
    assert.deepEqual([both.arrival_segment_id, both.departure_segment_id, both.connection_type, at(both.departure_time)], [inbound, onward, "unknown", t0 + 6 * H]);
  });

  it("J7 suggestions come from the traveller's own trips only, the layover's trip first", async () => {
    const [own, shared, invited, strangers] = [await newTrip(ana, "Ana's"), await newTrip(bob, "Bob's", [ana]), await newTrip(bob, "Only invited"), await newTrip(eve, "Eve's")];
    await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${invited}', '${ana.id}', 'member', 'invited')`);
    const mine = await flights(ana, own);
    const bobs = await flights(bob, shared, { onward: { departs: t0 + 5 * H, lands: t0 + 6.5 * H } });
    await flights(bob, invited); await flights(eve, strangers);
    // Another airport, and another week.
    await fly(ana, own, { no: 7, from: "CDG", to: "SIN", departs: t0 + 20 * H, lands: t0 + 33 * H });
    await fly(ana, own, { no: 9, from: "LHR", to: "CDG", departs: t0 + 9 * 24 * H, lands: t0 + 9 * 24 * H + H });
    const session = await typed(ana);
    assert.deepEqual(offered(await journey(ana, session)), [[shared, bobs.inbound, bobs.onward], [own, mine.inbound, mine.onward]], "nearest in time first; the other two trips are not Ana's to see");
    await db.exec(`UPDATE public.layover_sessions SET trip_id = '${own}' WHERE id = '${session}'`);
    const r = await journey(ana, session);
    assert.deepEqual(offered(r), [[own, mine.inbound, mine.onward], [shared, bobs.inbound, bobs.onward]], "in a trip, that trip comes first");
    assert.ok(!r.raw.includes(invited) && !r.raw.includes(strangers));
    assert.deepEqual([r.body.candidates[0].arrivalSegment.bookingRef, r.body.candidates[1].arrivalSegment.bookingRef], ["SECRET1", null], "a booking reference goes to who entered it");
  });

  // ── refusals write nothing ─────────────────────────────────────────────────

  it("J8 refused, and nothing is written: another airport, another trip's flight, two that do not connect, a cancelled one, a window that is over", async () => {
    const [trip, elsewhere] = [await newTrip(ana, "Refusals"), await newTrip(ana, "Elsewhere")];
    const f = await flights(ana, trip);
    const paris = await fly(ana, trip, { no: 303, from: "SFO", to: "CDG", departs: t0 - 11 * H, lands: t0 - H });
    const fromParis = await fly(ana, trip, { no: 304, from: "CDG", to: "EDI", departs: t0 + 6 * H, lands: t0 + 8 * H });
    const stopover = await fly(ana, trip, { no: 305, from: "LHR", to: "EDI", departs: t0 + 30 * H, lands: t0 + 31 * H });
    const other = await flights(ana, elsewhere);
    const off = await fly(ana, trip, { no: 306, from: "LHR", to: "EDI", departs: t0 + 5 * H, lands: t0 + 6 * H });
    await command(ana, trip, "SET_TRANSPORT_STATE", { segment_id: off, state: "cancelled" });
    const gone = await fly(ana, trip, { no: 307, from: "LHR", to: "EDI", departs: t0 - 30 * 60_000, lands: t0 + H });
    const session = await typed(ana);
    const before = await everythingAbout(session);

    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: paris }), 400, "wrong_airport");
    refused(await attach(ana, session, { tripId: trip, departureSegmentId: fromParis }), 400, "wrong_airport");
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: paris, departureSegmentId: fromParis }), 400, "wrong_airport"); // a connection, at an airport this layover is not at
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: f.onward, departureSegmentId: f.inbound }), 400, "wrong_airport");
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: other.inbound, departureSegmentId: other.onward }), 404, "flight_not_in_trip");
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: other.onward }), 404, "flight_not_in_trip");
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: randomUUID() }), 404, "flight_not_in_trip");
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: stopover }), 400, "not_a_connection");
    refused(await attach(ana, session, { tripId: trip, departureSegmentId: off }), 400, "flight_cancelled");
    refused(await attach(ana, session, { tripId: trip, departureSegmentId: gone }), 400, "already_departed");
    assert.deepEqual(await everythingAbout(session), before);
    const row = await sessionRow(session);
    assert.deepEqual([row.trip_id, row.arrival_segment_id, row.departure_segment_id, at(row.arrival_time)], [null, null, null, t0 - 2 * H]);
  });

  it("J9 a layover is one person's: a fellow traveller and a stranger are told it does not exist, a trip that is not theirs is refused, and nothing changes", async () => {
    const trip = await newTrip(ana, "Ana and Bob", [bob]);
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const [bobs, eves, evesTrip] = [await typed(bob), await typed(eve), await newTrip(eve, "Eve's own")];
    const evesFlights = await flights(eve, evesTrip);
    const before = await everythingAbout(session, bobs, eves);

    for (const who of [bob, eve]) {
      const read = await journey(who, session);
      assert.deepEqual([read.status, read.body.error, read.body.reason], [404, "not_found", "session_not_found"], read.raw);
      refused(await attach(who, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }), 404, "session_not_found");
    }
    refused(await attach(eve, session, { tripId: evesTrip, arrivalSegmentId: evesFlights.inbound }), 404, "session_not_found"); // her trip, Ana's layover
    const foreign = await attach(eve, eves, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }); // her layover, Ana's trip
    refused(foreign, 403, "trip_forbidden");
    assert.ok(!foreign.raw.includes("BA286"), "and nothing of the trip is said");
    assert.equal((await connections(eve, trip)).status, 403);
    assert.equal((await app.call("GET", `/api/airport/sessions/${session}/journey`, null)).status, 401);
    assert.deepEqual(await everythingAbout(session, bobs, eves), before);
  });

  it("J10 a layover that has ended, or is on its way back to the airport, is not linked any more", async () => {
    const trip = await newTrip(ana, "Too late");
    const f = await flights(ana, trip);
    const [ended, returning] = [await typed(ana), await typed(ana)];
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${ended}?outcome=completed`, ana)).status, 200);
    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${returning}'`);
    const before = await everythingAbout(ended, returning);
    assert.deepEqual(before.sessions.map((s) => s.status).sort(), ["completed", "returning"]);
    for (const [id, says] of [[ended, /has ended/], [returning, /on your way back/]] as const) {
      const r = await attach(ana, id, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
      refused(r, 409, "session_not_active");
      assert.match(r.body.message, says);
      const read = await journey(ana, id);
      assert.deepEqual([read.status, read.body.candidates], [200, []], "it can be read, and offers nothing that would be refused");
    }
    assert.deepEqual(await everythingAbout(ended, returning), before);
  });

  it("J11 the write itself, there and back, reaches the traveller's own active layover and no other, whoever calls it; a flight removed meanwhile is told apart", async () => {
    const trip = await newTrip(ana, "Straight at the row", [bob]);
    const f = await flights(ana, trip);
    const [open, ended] = [await typed(ana), await typed(ana)];
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${ended}?outcome=cancelled`, ana)).status, 200);
    const link = { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward, connectionType: "single_booking" as const, arrivalTime: iso(t0 - H), departureTime: iso(t0 + 6 * H), boardingTime: null };
    const before = await everythingAbout(open, ended);
    for (const [id, who] of [[open, bob], [open, eve], [ended, ana]] as const) {
      assert.deepEqual(await linkSessionToFlights(db.client, id, who.id, link, {}), { ok: true, linked: null });
      assert.deepEqual(await unlinkSessionFromTrip(db.client, id, who.id, trip), { ok: true, unlinked: false });
    }
    assert.deepEqual(await everythingAbout(open, ended), before);
    const own = await linkSessionToFlights(db.client, open, ana.id, link, {});
    assert.ok(own.ok && own.linked, JSON.stringify(own));
    assert.equal((await sessionRow(open)).arrival_segment_id, f.inbound);
    await command(ana, trip, "REMOVE_TRANSPORT_SEGMENT", { segment_id: f.onward });
    const gone = await linkSessionToFlights(db.client, open, ana.id, link, {});
    assert.deepEqual([gone.ok, gone.ok ? null : gone.refusal], [false, "flight_gone"]);
    assert.equal((await sessionRow(open)).departure_segment_id, null);
  });

  // ── more people, more layovers ─────────────────────────────────────────────

  it("J12 two travellers on the same flights have a layover each; each sees the flights and only their own layover", async () => {
    const trip = await newTrip(ana, "Two on one flight", [bob]);
    const f = await flights(ana, trip);
    const anas = await start(ana, trip, f);
    const seen = await connections(bob, trip);
    assert.equal(seen.status, 200, seen.raw);
    assert.deepEqual([seen.body.connections[0].arrivalSegment.id, seen.body.connections[0].session, seen.body.running], [f.inbound, null, []]);
    const bobs = await start(bob, trip, f);
    assert.notEqual(bobs, anas);
    for (const [who, own, others] of [[ana, anas, bobs], [bob, bobs, anas]] as const) {
      const t = await connections(who, trip);
      assert.deepEqual([t.body.connections[0].session.sessionId, t.body.running.map((r: any) => r.sessionId)], [own, [own]]);
      const j = await journey(who, own);
      assert.equal(j.body.arrivalFlight.id, f.inbound);
      assert.ok(!(t.raw + j.raw).includes(others), "nothing of the other's layover");
      const ref = who === ana ? "SECRET1" : null; // Ana entered the flights
      assert.deepEqual([t.body.connections[0].arrivalSegment.bookingRef, t.body.connections[0].departureSegment.bookingRef, j.body.arrivalFlight.bookingRef, j.body.departureFlight.bookingRef], [ref, ref, ref, ref]);
      if (who === bob) assert.ok(!(t.raw + j.raw).includes("SECRET1"));
    }
    assert.deepEqual([(await sessionRow(anas)).user_id, (await sessionRow(bobs)).user_id], [ana.id, bob.id]);
    assert.deepEqual([(await livePlan(anas))[0]?.creator_id, (await livePlan(bobs))[0]?.creator_id], [ana.id, bob.id], "and each has their own line in the plan");
  });

  it("J13 several connections in one trip, across midnight and in different zones: each layover in its own part of the trip", async () => {
    const trip = await newTrip(ana, "Sydney the long way");
    const stages = [await newStage(ana, trip, 1, sanFrancisco, "America/Los_Angeles"), await newStage(ana, trip, 2, london), await newStage(ana, trip, 3, singapore, "Asia/Singapore"), await newStage(ana, trip, 4, sydney, "Australia/Sydney")];
    const legs = [await newLeg(ana, trip, stages[0]!, stages[1]!), await newLeg(ana, trip, stages[1]!, stages[2]!), await newLeg(ana, trip, stages[2]!, stages[3]!)];
    const overMidnight = (zone: string, from: number, hours: number) => { while (dayIn(zone, from) === dayIn(zone, from + hours * H)) from -= H; return [from, from + hours * H] as const; };
    const [lhrFrom, lhrTo] = overMidnight("Europe/London", t0 - 2 * H, 23); // Begun two hours ago; or earlier, just after a midnight, when the next one is more than 23 hours away.
    const [sinFrom, sinTo] = overMidnight("Asia/Singapore", lhrTo + 13 * H, 23.5);
    const hops = [
      await fly(ana, trip, { no: 286, from: "SFO", to: "LHR", departs: lhrFrom - 10 * H, lands: lhrFrom }),
      await fly(ana, trip, { no: 11, from: "LHR", to: "SIN", departs: lhrTo, lands: sinFrom }),
      await fly(ana, trip, { no: 15, from: "SIN", to: "SYD", departs: sinTo, lands: sinTo + 8 * H }),
    ];
    for (const [i, hop] of hops.entries()) await onLeg(ana, trip, hop, legs[i]!);
    const inLondon = await start(ana, trip, { inbound: hops[0]!, onward: hops[1]! });
    const inSingapore = await start(ana, trip, { inbound: hops[1]!, onward: hops[2]! });

    const t = await connections(ana, trip);
    assert.deepEqual(t.body.connections.map((c: any) => [c.airport, c.placement.status, c.placement.stageId, c.session.sessionId]), [["LHR", "between_legs", stages[1], inLondon], ["SIN", "between_legs", stages[2], inSingapore]]);
    assert.deepEqual(t.body.running.map((r: any) => [r.sessionId, r.iata, r.timezone, r.handedOver, r.placement.stageId, r.connectionKey]), [
      [inLondon, "LHR", "Europe/London", true, stages[1], `${hops[0]}:${hops[1]}`],
      [inSingapore, "SIN", "Asia/Singapore", false, stages[2], `${hops[1]}:${hops[2]}`],
    ], "the one that has begun is the layover's now; the next one is not yet");
    for (const [id, zone, from, to] of [[inLondon, "Europe/London", lhrFrom, lhrTo], [inSingapore, "Asia/Singapore", sinFrom, sinTo]] as const) {
      const [row, [plan]] = [await sessionRow(id), await livePlan(id)];
      assert.deepEqual([at(row.arrival_time), at(row.departure_time)], [from, to], "true instants, whatever the clocks there show");
      assert.notEqual(dayIn(zone, from), dayIn(zone, to), "the window does cross midnight there");
      assert.deepEqual([at(plan.starts_at), at(plan.ends_at)], [from, to]);
      const [{ day }] = await db.query<any>(`SELECT to_char(day_date, 'YYYY-MM-DD') AS day FROM public.trip_plan_items WHERE id = '${plan.id}'`);
      assert.equal(day, dayIn(zone, from), "in the plan it stands on the day it begins, on the clocks of its airport");
    }
    assert.equal((await journey(ana, inSingapore)).body.placement.stageId, stages[2]);
  });

  // ── a flight moves ─────────────────────────────────────────────────────────

  it("J14 after a flight moved the layover says so, and takes the new times over; a fellow traveller's layover is not touched", async () => {
    const trip = await newTrip(ana, "Late", [bob]);
    const f = await flights(ana, trip);
    const [anas, bobs] = [await start(ana, trip, f), await start(bob, trip, f)];
    await db.exec(`UPDATE public.layover_sessions SET boarding_time = '${iso(t0 + 5.5 * H)}' WHERE id = '${anas}'`);
    // Bob reports it. A traveller's word moves their own layover and nobody else's.
    const report = await app.call("POST", `/api/trips/${trip}/flight-segments/${f.inbound}/status`, bob, { status: "landed" });
    assert.equal(report.status, 200, report.raw);
    const moved = await applyFlightStatusUpdate(db.client, { source: "traveller", segmentId: f.onward, actorUserId: bob.id, observedAt: iso(Date.now()), observation: { estimatedDepartureAt: iso(t0 + 5 * H) } }, { nowMs: Date.now() });
    assert.ok(moved.ok && moved.segments[0]?.recorded, JSON.stringify(moved));
    assert.equal(at((await sessionRow(anas)).departure_time), t0 + 6 * H, "Ana's still has the old hour");

    const says = await journey(ana, anas);
    assert.deepEqual(says.body.agreement, { inSync: false, arrival: { flight: iso(t0 - H), layover: iso(t0 - H) }, departure: { flight: iso(t0 + 5 * H), layover: iso(t0 + 6 * H) } }, says.raw);
    assert.deepEqual(offered(says), [[trip, f.inbound, f.onward]], "the same two flights, to take their times over");
    const other = await everythingAbout(bobs);
    const r = await attach(ana, anas, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
    assert.equal(r.status, 200, r.raw);
    const row = await sessionRow(anas);
    assert.deepEqual([at(row.departure_time), row.boarding_time, row.detected_source, row.departure_segment_id], [t0 + 5 * H, null, "trip_itinerary", f.onward], "boarding would now be after the departure, so it is dropped");
    assert.deepEqual([r.body.agreement.inSync, r.body.candidates], [true, []]);
    assert.equal(at((await livePlan(anas))[0].ends_at), t0 + 5 * H, "the trip's plan follows");
    assert.deepEqual(await everythingAbout(bobs), other, "Bob's rows are as they were");
  });

  it("J15 a cancelled flight: the one the traveller was rebooked on is offered, and the layover stops saying 'cancelled'", async () => {
    const trip = await newTrip(ana, "Rebooked");
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const cancelled = await app.call("POST", `/api/trips/${trip}/flight-segments/${f.onward}/status`, ana, { status: "cancelled" });
    assert.equal(cancelled.status, 200, cancelled.raw);
    assert.deepEqual([(await sessionRow(session)).state, (await sessionRow(session)).status], ["CANCELLED", "active"], "the flight is off, the traveller is still at the airport");
    const next = await fly(ana, trip, { no: 1448, from: "LHR", to: "EDI", departs: t0 + 9 * H, lands: t0 + 10.5 * H, ref: "SECRET2" });
    const says = await journey(ana, session);
    assert.equal(says.body.departureFlight.status, "cancelled");
    assert.deepEqual(offered(says), [[trip, f.inbound, next]]);
    refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }), 400, "flight_cancelled");
    const r = await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: next });
    assert.equal(r.status, 200, r.raw);
    const row = await sessionRow(session);
    assert.deepEqual([row.departure_segment_id, at(row.departure_time), row.state, row.connection_type], [next, t0 + 9 * H, "DETECTED", "separate_bookings"]);
  });

  // ── one layover for two flights ────────────────────────────────────────────

  it("J16 two flights that another live layover of the traveller holds are not given to a second one, also when both ask at once", async () => {
    const trip = await newTrip(ana, "Twice");
    const f = await flights(ana, trip);
    const pair = { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward };
    const [first, second] = [await start(ana, trip, f), await typed(ana)];
    const before = await everythingAbout(second);
    const taken = await attach(ana, second, pair);
    refused(taken, 409, "pair_in_use");
    assert.equal(taken.body.otherSessionId, first, "her own, so that the app can open it");
    assert.deepEqual(await everythingAbout(second), before);
    assert.deepEqual(offered(await journey(ana, second)), [], "and they are not suggested either, together or one by one");

    assert.equal((await app.call("DELETE", `/api/airport/sessions/${first}?outcome=cancelled`, ana)).status, 200);
    assert.equal((await attach(ana, second, pair)).status, 200, "the first one is over, so they are free");
    assert.equal((await sessionRow(second)).arrival_segment_id, f.inbound);

    const race = await newTrip(ana, "Both at once");
    const g = await flights(ana, race);
    const [a, b] = [await typed(ana), await typed(ana)];
    const answers = await Promise.all([a, b].map((id) => attach(ana, id, { tripId: race, arrivalSegmentId: g.inbound, departureSegmentId: g.onward })));
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409], answers.map((r) => r.raw).join("\n"));
    const holders = await db.query<any>(`SELECT id FROM public.layover_sessions WHERE arrival_segment_id = '${g.inbound}' AND departure_segment_id = '${g.onward}'`);
    assert.deepEqual(holders.map((h) => h.id), [answers[0]!.status === 200 ? a : b], "one layover holds them, and it is the one that was told so");
  });

  // ── from one trip to another ───────────────────────────────────────────────

  for (const kernel of [false, true]) {
    it(`J17 a layover moves to another trip: out of the old plan and into the new one (trip kernel ${kernel ? "on" : "off"})`, async () => {
      await db.setFlags({ trip_kernel_enabled: kernel });
      try {
        const [from, to] = [await newTrip(ana, "Planned here"), await newTrip(ana, "Really this one")];
        const [f, g] = [await flights(ana, from), await flights(ana, to, { onward: { departs: t0 + 7 * H, lands: t0 + 8.5 * H } })];
        const session = await start(ana, from, f);
        assert.deepEqual((await livePlan(session)).map((r) => r.trip_id), [from]);
        const r = await attach(ana, session, { tripId: to, arrivalSegmentId: g.inbound, departureSegmentId: g.onward });
        assert.equal(r.status, 200, r.raw);
        const row = await sessionRow(session);
        assert.deepEqual([row.trip_id, row.arrival_segment_id, row.departure_segment_id, at(row.departure_time)], [to, g.inbound, g.onward, t0 + 7 * H]);
        assert.deepEqual((await livePlan(session)).map((p) => [p.trip_id, at(p.ends_at)]), [[to, t0 + 7 * H]]);
        assert.ok((await planRows(session)).some((p) => p.trip_id === from && p.removed_at !== null), "the old line is taken out, not left standing");
        assert.deepEqual([(await connections(ana, from)).body.running, (await connections(ana, to)).body.running.length], [[], 1]);
      } finally { await db.setFlags({ trip_kernel_enabled: false }); }
    });
  }

  it("J18 a traveller who is no longer in the trip keeps the layover and loses the trip: no title, no flight, no leg", async () => {
    const trip = await newTrip(ana, "Ana's private title", [bob]);
    const f = await flights(ana, trip);
    await onLeg(ana, trip, f.inbound, await newLeg(ana, trip, await newStage(ana, trip, 1, sanFrancisco), await newStage(ana, trip, 2, london)));
    const session = await start(bob, trip, f);
    const member = await journey(bob, session);
    assert.deepEqual([member.body.trip, member.body.placement.status, member.body.arrivalFlight.id], [{ id: trip, title: "Ana's private title" }, "one_leg", f.inbound]);
    await db.exec(`UPDATE public.trip_members SET status = 'removed' WHERE trip_id = '${trip}' AND user_id = '${bob.id}'`);
    const before = await everythingAbout(session);
    const r = await journey(bob, session);
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body, {
      ok: true, trip: null, placement: { status: "not_linked", arrivalLeg: null, departureLeg: null, stageId: null },
      arrivalFlight: null, departureFlight: null, agreement: { inSync: true, arrival: null, departure: null }, candidates: [],
    });
    refused(await attach(bob, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }), 403, "trip_forbidden");
    assert.equal((await connections(bob, trip)).status, 403);
    assert.deepEqual(await everythingAbout(session), before);
  });

  it("J19 a trip that was deleted is gone for the layover too: it goes on alone and cannot be linked to that trip again", async () => {
    const [trip, next] = [await newTrip(ana, "Deleted on the way", [bob]), await newTrip(bob, "Bob's next one")];
    const [f, g] = [await flights(ana, trip), await flights(bob, next)];
    const session = await start(bob, trip, f);
    assert.equal((await journey(bob, session)).body.trip.id, trip);
    await command(ana, trip, "ARCHIVE_TRIP", { updated_at: iso(Date.now()), soft_delete: true });
    const [{ status }] = await db.query<any>(`SELECT status::text AS status FROM public.trips WHERE id = '${trip}'`);
    assert.equal(status, "archived", "the row stays: that is how a trip is deleted");
    const before = await everythingAbout(session);
    const r = await journey(bob, session);
    assert.deepEqual([r.status, r.body.trip, r.body.arrivalFlight, r.body.departureFlight, r.body.placement.status], [200, null, null, null, "not_linked"], r.raw);
    assert.ok(!r.raw.includes("Deleted on the way") && !r.raw.includes(f.inbound), r.raw);
    assert.deepEqual(offered(r), [[next, g.inbound, g.onward]], "another trip of his that has these flights is offered");
    refused(await attach(bob, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }), 410, "trip_gone");
    assert.deepEqual(await everythingAbout(session), before);
    assert.equal((await attach(bob, session, { tripId: next, arrivalSegmentId: g.inbound, departureSegmentId: g.onward })).status, 200);
    assert.equal((await sessionRow(session)).trip_id, next);
  });

  it("J20 a traveller who has only the record of the trip back may read it and not write into its plan", async () => {
    const trip = await newTrip(ana, "For the record", [bob]);
    const f = await flights(ana, trip);
    const session = await typed(bob);
    await db.exec(`UPDATE public.trip_members SET permissions = '{"access": "retained_record_only"}' WHERE trip_id = '${trip}' AND user_id = '${bob.id}'`);
    const before = await everythingAbout(session);
    const r = await attach(bob, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward });
    assert.deepEqual([r.status, r.body.error], [403, "trip_record_read_only"], r.raw);
    assert.deepEqual(offered(await journey(bob, session)), [], "so it is not suggested");
    assert.deepEqual(await everythingAbout(session), before);
  });

  it("J21 a flight the traveller reports as leaving earlier: their layover, its boarding time and its line in the plan follow; a fellow traveller's do not", async () => {
    // Singapore, whose clocks never change: this route takes local hours, and there each of them exists once.
    const singaporeTime = (ms: number) => iso(ms + 8 * H).slice(0, 16);
    const trip = await newTrip(ana, "What the board says", [bob]);
    const f = {
      inbound: await fly(ana, trip, { no: 11, from: "LHR", to: "SIN", departs: t0 - 14 * H, lands: t0 - H }),
      onward: await fly(ana, trip, { no: 15, from: "SIN", to: "SYD", departs: t0 + 8 * H, lands: t0 + 16 * H }),
    };
    const [anas, bobs] = [await start(ana, trip, f), await start(bob, trip, f)];
    await db.exec(`UPDATE public.layover_sessions SET boarding_time = '${iso(t0 + 7.5 * H)}' WHERE id IN ('${anas}', '${bobs}')`);
    const others = await everythingAbout(bobs);
    const r = await app.call("POST", `/api/trips/${trip}/flight-segments/${f.onward}/status`, ana, { estimatedDepartureLocal: singaporeTime(t0 + 7 * H) });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.outcome.sessions.map((s: any) => [s.sessionId, s.synced]), [[anas, true]]);
    const row = await sessionRow(anas);
    assert.deepEqual([at(row.departure_time), row.boarding_time], [t0 + 7 * H, null], "boarding would be after the departure, so the row drops it, as the history says it did");
    assert.deepEqual((await history(anas)).filter((e) => e.metadata.flightStatus).map((e) => [e.metadata.flightStatus.role, e.metadata.flightStatus.boardingTime]), [["departure", null]]);
    assert.equal(at((await livePlan(anas))[0].ends_at), t0 + 7 * H, "the trip's plan shows the new hour");
    assert.equal((await journey(ana, anas)).body.agreement.inSync, true);
    assert.deepEqual(await everythingAbout(bobs), others);
    assert.equal((await journey(bob, bobs)).body.agreement.inSync, false, "Bob's says that it has another hour, and offers to follow");
  });

  // ── what cannot be read ────────────────────────────────────────────────────

  it("J22 where the structure tables are missing the connections still answer, by name; the layover's view refuses rather than guess", async () => {
    const trip = await newTrip(ana, "No structure");
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const withoutLegs = await journey(ana, session);
    await onLeg(ana, trip, f.inbound, await newLeg(ana, trip, await newStage(ana, trip, 1, sanFrancisco), await newStage(ana, trip, 2, london)));
    const fault = ({ target }: { target: string }) => (target === "trip_legs"
      ? { status: 404, body: { code: "PGRST205", message: "Could not find the table 'public.trip_legs' in the schema cache", details: null, hint: null } } : null);
    db.bridge.faults.push(fault);
    try {
      const t = await connections(ana, trip);
      assert.equal(t.status, 200, t.raw);
      assert.deepEqual([t.body.connections[0].placement.status, t.body.running[0].placement.status, t.body.legs, t.body.degradedReasons], ["unknown", "unknown", [], ["trip_legs_unreadable"]]);
      refused(await journey(ana, session), 503, "legs_unreadable");
      const before = await everythingAbout(session);
      refused(await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward }), 503, "legs_unreadable");
      assert.deepEqual(await everythingAbout(session), before);
      await onLeg(ana, trip, f.inbound, null);
      assert.deepEqual((await journey(ana, session)).body, withoutLegs.body, "without a leg on the flights there is nothing to read, so nothing is missing");
    } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(fault), 1); }
  });

  // ── the gates ──────────────────────────────────────────────────────────────

  it("J23 with either gate off all five answer feature_disabled, and no trip, flight or layover is read or written", async () => {
    const trip = await newTrip(ana, "Gates");
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const spare = await typed(ana);
    const before = await everythingAbout(session, spare);
    for (const flag of ["airport_mode_enabled", "layover_flight_connections_enabled"]) {
      for (const off of [false, "absent"] as const) {
        await db.setFlag(flag, off);
        try {
          const from = db.bridge.log.length;
          for (const r of [
            await connections(ana, trip), await journey(ana, session),
            await app.call("POST", `/api/trips/${trip}/layover-connections`, ana, { arrivalSegmentId: f.inbound, departureSegmentId: f.onward }),
            await attach(ana, spare, { tripId: trip, arrivalSegmentId: f.inbound }), await detach(ana, session),
          ]) assert.deepEqual([r.status, r.body.error], [404, "feature_disabled"], `${flag} ${off}: ${r.raw}`);
          const asked = new Set(db.bridge.log.slice(from).map((e) => new URL(e.path, "http://db").pathname).filter((p) => p.startsWith("/rest/v1/")).map((p) => p.slice("/rest/v1/".length)));
          assert.ok(asked.delete("feature_flags"), "the log does see what is asked");
          asked.delete("profiles"); // whose request it is, and whether the account may make one
          assert.deepEqual([...asked], [], `${flag} ${off}`);
        } finally { await db.setFlag(flag, true); }
      }
    }
    assert.deepEqual(await everythingAbout(session, spare), before);
    assert.equal((await journey(ana, session)).status, 200, "and on again it answers");
  });

  // ── a cancelled flight, and the one that replaces it ───────────────────────

  it("J24 the trip offers the connection a traveller was rebooked on, beside the one that is cancelled, and the layover starts on it", async () => {
    const trip = await newTrip(ana, "Rebooked twice", [bob]);
    const f = await flights(ana, trip);
    const next = await fly(ana, trip, { no: 1448, from: "LHR", to: "EDI", departs: t0 + 8 * H, lands: t0 + 9.5 * H });
    const last = await fly(ana, trip, { no: 1450, from: "LHR", to: "EDI", departs: t0 + 10 * H, lands: t0 + 11.5 * H });
    const listed = async () => (await connections(ana, trip)).body.connections.map((c: any) => [c.key, c.missedConnection.reasons.join(), c.session?.sessionId ?? null]);
    const cancel = (flight: string) => command(ana, trip, "SET_TRANSPORT_STATE", { segment_id: flight, state: "cancelled" });
    const stateOf = async (flight: string) => (await db.query<any>(`SELECT state FROM public.trip_transport_segments WHERE id = '${flight}'`))[0].state;
    const [first, second, third] = [f.onward, next, last].map((onward) => `${f.inbound}:${onward}`);

    assert.deepEqual(await listed(), [[first, "", null]]);
    await cancel(f.onward);
    assert.deepEqual([await stateOf(f.onward), await stateOf(next)], ["cancelled", "planned"]);
    assert.deepEqual(await listed(), [[first, "onward_cancelled", null], [second, "", null]]);
    const session = await start(ana, trip, { inbound: f.inbound, onward: next });
    const row = await sessionRow(session);
    assert.deepEqual([row.departure_segment_id, at(row.departure_time)], [next, t0 + 8 * H]);
    assert.deepEqual(await listed(), [[first, "onward_cancelled", null], [second, "", session]]);
    await cancel(next); // and once more
    assert.deepEqual(await listed(), [[first, "onward_cancelled", null], [second, "onward_cancelled", session], [third, "", null]], "the one her layover is on is still there, and says why it cannot stay on it");
    assert.equal((await connections(ana, trip)).body.running[0].connectionKey, second);
    assert.deepEqual((await connections(bob, trip)).body.connections.map((c: any) => [c.key, c.session]), [[first, null], [third, null]], "that a layover is on it is hers alone to see");
    assert.equal((await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: last })).status, 200);
    assert.deepEqual(await listed(), [[first, "onward_cancelled", null], [third, "", session]]);
    await cancel(f.inbound); await cancel(last);
    assert.deepEqual((await listed()).map((c: any) => c[0]), [first, third], "nothing left to fly: the trip still says what is cancelled");
  });

  it("J25 starting refuses what linking refuses, in the same words, and writes nothing; a layover that exists is still given back", async () => {
    const [trip, deleted] = [await newTrip(ana, "Started too late"), await newTrip(ana, "Deleted")];
    const [f, g] = [await flights(ana, trip), await flights(ana, deleted)];
    const off = await fly(ana, trip, { no: 1448, from: "LHR", to: "EDI", departs: t0 + 8 * H, lands: t0 + 9.5 * H });
    const [kept, keptToo] = [await start(ana, trip, f), await start(ana, deleted, g)];
    await command(ana, trip, "SET_TRANSPORT_STATE", { segment_id: off, state: "cancelled" });
    await command(ana, trip, "SET_TRANSPORT_STATE", { segment_id: f.onward, state: "cancelled" });
    await command(ana, deleted, "ARCHIVE_TRIP", { updated_at: iso(Date.now()), soft_delete: true });
    // Bob comes along and has no layover yet; a spare one of his is what is linked instead of started.
    for (const id of [trip, deleted]) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${bob.id}', 'member', 'accepted') ON CONFLICT DO NOTHING`);
    const spare = await typed(bob);
    const before = await everythingAbout(spare);
    for (const [where, flight, status, error, reason] of [
      [trip, { inbound: f.inbound, onward: f.onward }, 400, "invalid_payload", "flight_cancelled"],
      [trip, { inbound: f.inbound, onward: off }, 400, "invalid_payload", "flight_cancelled"],
      [deleted, g, 410, "gone", "trip_gone"],
    ] as const) {
      const pair = { arrivalSegmentId: flight.inbound, departureSegmentId: flight.onward };
      const [started, linked] = [await app.call("POST", `/api/trips/${where}/layover-connections`, bob, pair), await attach(bob, spare, { tripId: where, ...pair })];
      assert.deepEqual([started.status, started.body.error, started.body.reason], [status, error, reason], started.raw);
      assert.deepEqual([linked.status, linked.body.error, linked.body.reason, linked.body.message], [status, error, reason, started.body.message], linked.raw);
    }
    assert.deepEqual((await db.query<any>(`SELECT id FROM public.layover_sessions WHERE user_id = '${bob.id}'`)).map((r) => r.id), [spare], "Bob has the one he had");
    assert.deepEqual(await everythingAbout(spare), before);
    for (const [where, flight, id] of [[trip, f, kept], [deleted, g, keptToo]] as const) {
      const again = await app.call("POST", `/api/trips/${where}/layover-connections`, ana, { arrivalSegmentId: flight.inbound, departureSegmentId: flight.onward });
      assert.deepEqual([again.status, again.body.existed, again.body.session?.id], [200, true, id], again.raw);
    }
  });

  // ── what the new times change ──────────────────────────────────────────────

  it("J26 linking that moves the window is replanned and recorded as an edit of the same hours is; nothing moved, nothing said; and it never undoes the link", async () => {
    const trip = await newTrip(ana, "What changed");
    const f = await flights(ana, trip);
    const planned = async (over: Record<string, unknown>) => {
      const id = await typed(ana, over);
      const stop = await app.call("POST", `/api/airport/sessions/${id}/stops`, ana, { title: "Lunch in town", durationMin: 60, travelMin: 40, insideAirport: false, lat: 51.47, lng: -0.45 });
      assert.equal(stop.status, 200, stop.raw);
      return id;
    };
    /** A replan without what is only true of one layover and one moment: the usable time is counted in whole minutes from now, so between two requests it can differ by one. */
    const told = ({ diff: { usableMinutesDelta: _minutes, ...diff }, ...r }: any) => ({ ran: r.ran, event: r.event.eventType, notify: r.notify, state: r.disruptionState, reasons: r.reasonCodes, counts: r.counts, verdict: r.certification.verdict,
      diff: { ...diff, candidatesLost: diff.candidatesLost.length, candidatesGained: diff.candidatesGained.length, candidatesUnmeasured: diff.candidatesUnmeasured.length } });
    const decisions = async (id: string) => (await history(id)).filter((e) => e.metadata.replan);

    // Two layovers typed alike, an hour too long. One is corrected by hand, the other by the flight.
    const long = { arrivalTime: iso(t0 - H), departureTime: iso(t0 + 7 * H) };
    const [byHand, byFlight] = [await planned(long), await planned(long)];
    const edited = await app.call("PATCH", `/api/airport/sessions/${byHand}`, ana, { departureTime: iso(t0 + 6 * H) });
    const linked = await attach(ana, byFlight, { tripId: trip, departureSegmentId: f.onward });
    assert.deepEqual([edited.status, linked.status], [200, 200], linked.raw);
    assert.deepEqual([linked.body.replan.ran, linked.body.replan.event.eventType], [true, "flight.departure_delayed"], linked.raw);
    // By how much depends on the hour at the airport (the way back takes longer at some); that it is the same through both doors does not.
    assert.ok(linked.body.replan.diff.deadlineDeltaMinutes < 0, "the flight leaves earlier, so the traveller has to be back earlier");
    assert.deepEqual(told(linked.body.replan), told(edited.body.replan));
    assert.ok(Math.abs(linked.body.replan.diff.usableMinutesDelta - edited.body.replan.diff.usableMinutesDelta) <= 1);
    const [[hand], [flight]] = [await decisions(byHand), await decisions(byFlight)];
    assert.ok(flight, "the decision is in the layover's history");
    assert.deepEqual([flight.event_type, flight.metadata.decision.inputFacts.map((x: any) => x.node)], [hand.event_type, hand.metadata.decision.inputFacts.map((x: any) => x.node)]);
    assert.equal(at((await sessionRow(byFlight)).departure_time), t0 + 6 * H);

    // The same flight again: nothing moves, so nothing is said and nothing is recorded.
    const again = await attach(ana, byFlight, { tripId: trip, departureSegmentId: f.onward });
    assert.deepEqual([again.status, "replan" in again.body, (await decisions(byFlight)).length], [200, false, 1], again.raw);

    // The other end alone.
    const early = await planned({ arrivalTime: iso(t0 - 3 * H), departureTime: iso(t0 + 6 * H) });
    const landing = await attach(ana, early, { tripId: trip, arrivalSegmentId: f.inbound });
    assert.deepEqual([landing.body.replan.ran, landing.body.replan.event?.eventType], [true, "flight.arrival_delayed"], landing.raw);
    assert.equal((await decisions(early)).length, 1);

    // What is planned cannot be read, or reading it breaks: the link stands, and the answer says what is missing.
    for (const [answer, reason] of [[{ status: 500, body: { code: "XX000", message: "boom" } }, "plan_unreadable"], [{ status: 200, body: {} }, "replan_failed"]] as const) {
      const id = await planned(long);
      const fault = ({ target }: { target: string }) => (target === "layover_plan_stops" ? answer : null);
      db.bridge.faults.push(fault);
      try {
        const r = await attach(ana, id, { tripId: trip, departureSegmentId: f.onward });
        assert.deepEqual([r.status, r.body.replan.ran, r.body.replan.reason, r.body.departureFlight.id], [200, false, reason, f.onward], r.raw);
      } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(fault), 1); }
      const row = await sessionRow(id);
      assert.deepEqual([row.departure_segment_id, at(row.departure_time), (await decisions(id)).length], [f.onward, t0 + 6 * H, 0]);
    }
  });

  it("J34 an edit by hand that moves only the landing is replanned and recorded too: the database spells the same moment differently than a Date does", async () => {
    const session = await typed(ana);
    const r = await app.call("PATCH", `/api/airport/sessions/${session}`, ana, { arrivalTime: iso(t0 - H) });
    assert.equal(r.status, 200, r.raw);
    assert.equal(at((await sessionRow(session)).arrival_time), t0 - H);
    assert.deepEqual([r.body.replan.ran, r.body.replan.event?.eventType], [true, "flight.arrival_delayed"], r.raw);
    assert.equal((await history(session)).filter((e) => e.metadata.replan).length, 1, "and the decision is in the layover's history");
  });

  it("J35 the trip is told the flights of a running layover as they are now: with one flight, when the two no longer connect, and when one is gone", async () => {
    const trip = await newTrip(ana, "What its flights say", [bob]);
    const f = await flights(ana, trip);
    const session = await typed(bob, { tripId: trip });
    assert.equal((await attach(bob, session, { tripId: trip, departureSegmentId: f.onward })).status, 200);
    const seen = async () => {
      const t = await connections(bob, trip);
      assert.ok(!t.raw.includes("SECRET1"), "the booking reference is hers");
      const [r] = t.body.running;
      assert.deepEqual([t.body.running.length, r.sessionId], [1, session]);
      const own = (await journey(bob, session)).body;
      assert.deepEqual([r.arrivalFlight, r.departureFlight], [own.arrivalFlight, own.departureFlight], "the trip and the layover say the same");
      return { pair: r.connectionKey, counts: at(r.departureTime), lands: r.arrivalFlight && at(r.arrivalFlight.bestKnownArrival.at), leaves: r.departureFlight && at(r.departureFlight.bestKnownDeparture.at) };
    };
    const wall = (ms: number) => new Date(ms).toLocaleString("sv-SE", { timeZone: "Europe/London" }).slice(0, 16).replace(" ", "T");
    const move = async (id: string, what: Record<string, unknown>) => { const r = await app.call("PATCH", `/api/trips/${trip}/flight-segments/${id}`, ana, what); assert.equal(r.status, 200, r.raw); };
    await move(f.onward, { departureLocal: wall(t0 + 4 * H) });
    assert.deepEqual(await seen(), { pair: null, counts: t0 + 6 * H, lands: null, leaves: t0 + 4 * H });

    assert.equal((await attach(bob, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward })).status, 200);
    await move(f.inbound, { arrivalLocal: wall(t0 + 5 * H) });
    assert.deepEqual((await connections(bob, trip)).body.connections.map((c: any) => c.key), [], "one that lands after the other has left is no connection");
    assert.deepEqual(await seen(), { pair: `${f.inbound}:${f.onward}`, counts: t0 + 4 * H, lands: t0 + 5 * H, leaves: t0 + 4 * H });
    const gone = await app.call("DELETE", `/api/trips/${trip}/flight-segments/${f.onward}`, ana);
    assert.equal(gone.status, 200, gone.raw);
    assert.deepEqual(await seen(), { pair: null, counts: t0 + 4 * H, lands: t0 + 5 * H, leaves: null });
  });

  it("J27 a typed layover whose only flight is removed says so, until it is linked again; one that never had a flight does not", async () => {
    const trip = await newTrip(ana, "The only flight");
    const f = await flights(ana, trip);
    const [lost, never] = [await typed(ana, { tripId: trip }), await typed(ana, { tripId: trip })];
    assert.equal((await attach(ana, lost, { tripId: trip, arrivalSegmentId: f.inbound })).status, 200);
    const placements = async () => {
      const running: any[] = (await connections(ana, trip)).body.running;
      return Promise.all([lost, never].map(async (id) => {
        const own = (await journey(ana, id)).body.placement.status;
        assert.equal(running.find((r) => r.sessionId === id).placement.status, own, "the trip and the layover say the same");
        return own;
      }));
    };
    assert.deepEqual(await placements(), ["no_leg", "not_linked"]);
    const removed = await app.call("DELETE", `/api/trips/${trip}/flight-segments/${f.inbound}`, ana);
    assert.equal(removed.status, 200, removed.raw);
    const row = await sessionRow(lost);
    assert.deepEqual([row.arrival_segment_id, row.departure_segment_id, row.connection_type, row.status], [null, null, null, "active"], "the row itself cannot say it");
    assert.deepEqual(await placements(), ["flight_removed", "not_linked"]);
    assert.equal((await attach(ana, lost, { tripId: trip, departureSegmentId: f.onward })).status, 200);
    assert.equal((await history(lost)).filter((e) => e.metadata.flightRemoved).length, 1, "it is still in the history");
    assert.deepEqual(await placements(), ["no_leg", "not_linked"], "and does not come back");
  });

  // ── the way back ───────────────────────────────────────────────────────────

  it("J28 a layover is taken out of its trip: trip, flights and kind of connection go in one statement, the rest stays, its line leaves the plan, no flight moves it any more, and it can be linked again", async () => {
    const trip = await newTrip(ana, "The wrong trip");
    const f = await flights(ana, trip);
    const pair = { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: f.onward };
    const session = await typed(ana, { boardingTime: iso(t0 + 4 * H) });
    assert.equal((await attach(ana, session, pair)).status, 200);
    await db.exec(`UPDATE public.layover_sessions SET state = 'LANDSIDE_AVAILABLE' WHERE id = '${session}'`);
    const before = await sessionRow(session);
    assert.deepEqual([before.trip_id, before.connection_type, at(before.boarding_time), (await livePlan(session)).length], [trip, "single_booking", t0 + 4 * H, 1]);

    const from = db.bridge.log.length;
    const r = await detach(ana, session);
    assert.equal(r.status, 200, r.raw);
    assert.equal(db.bridge.log.slice(from).filter((e) => e.method === "PATCH" && e.path.includes("/layover_sessions")).length, 1, "one statement");
    const row = await sessionRow(session);
    assert.deepEqual(row, { ...before, trip_id: null, arrival_segment_id: null, departure_segment_id: null, connection_type: null, updated_at: row.updated_at });
    assert.deepEqual((await planRows(session)).map((p) => [p.trip_id, p.removed_at === null]), [[trip, false]], "its line is out of the plan");
    assert.deepEqual((await history(session)).at(-1).metadata, { flightLink: { tripId: null, previousTripId: trip, arrivalSegmentId: null, departureSegmentId: null } });

    const { candidates: _again, ...rest } = r.body;
    assert.deepEqual(rest, {
      ok: true, trip: null, placement: { status: "not_linked", arrivalLeg: null, departureLeg: null, stageId: null },
      arrivalFlight: null, departureFlight: null, agreement: { inSync: true, arrival: null, departure: null },
    });
    assert.deepEqual(offered(r), [[trip, f.inbound, f.onward]], "the same flights are offered again");
    assert.deepEqual((await journey(ana, session)).body, r.body, "the write answers what the read then says");
    assert.deepEqual((await connections(ana, trip)).body.running, []);

    await reportDeparture(ana, f.onward, t0 + 7 * H);
    assert.deepEqual(await sessionRow(session), row, "a flight of that trip moves, and the layover does not");
    assert.equal((await attach(ana, session, pair)).status, 200);
    assert.deepEqual([at((await sessionRow(session)).departure_time), (await livePlan(session)).map((p) => p.trip_id)], [t0 + 7 * H, [trip]], "and back again");
  });

  it("J29 only its own traveller, and only while it is under way: to anybody else it does not exist, in the very same words; one that is in no trip is answered and left as it is", async () => {
    const trip = await newTrip(ana, "Hers alone", [bob]);
    const session = await start(ana, trip, await flights(ana, trip));
    const [alone, ended, returning] = [await typed(ana), await typed(ana, { tripId: trip }), await typed(ana, { tripId: trip })];
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${ended}?outcome=completed`, ana)).status, 200);
    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${returning}'`);
    const all = [session, alone, ended, returning];
    const before = await everythingAbout(...all);

    const nobodys = await detach(bob, randomUUID());
    refused(nobodys, 404, "session_not_found");
    for (const who of [bob, eve]) {
      const r = await detach(who, session);
      assert.deepEqual([r.status, r.raw], [404, nobodys.raw]);
      assert.equal(r.raw, (await journey(who, session)).raw, "and as it always was");
    }
    assert.equal((await detach(null, session)).status, 401);
    for (const [id, says] of [[ended, /has ended/], [returning, /on your way back/]] as const) {
      const r = await detach(ana, id);
      refused(r, 409, "session_not_active");
      assert.match(r.body.message, says);
    }
    const r = await detach(ana, alone);
    assert.deepEqual([r.status, r.body.trip, r.body.placement.status], [200, null, "not_linked"], r.raw);
    assert.deepEqual(r.body, (await journey(ana, alone)).body);
    assert.deepEqual(await everythingAbout(...all), before, "no row, no line in a plan and no word of history");
  });

  it("J30 a layover started from the trip's flights and taken off them is not missing one: not now, not on one flight later, not in another trip. One that did lose a flight stops saying so", async () => {
    const [trip, other] = [await newTrip(ana, "Started here"), await newTrip(ana, "Nothing booked yet")];
    const f = await flights(ana, trip);
    const session = await start(ana, trip, f);
    const putInto = async (tripId: string) => {
      const r = await app.call("PATCH", `/api/airport/sessions/${session}`, ana, { tripId });
      assert.equal(r.status, 200, r.raw);
    };
    const says = async (tripId: string | null): Promise<string> => {
      const own = (await journey(ana, session)).body;
      assert.equal(own.trip?.id ?? null, tripId);
      if (tripId) assert.deepEqual((await connections(ana, tripId)).body.running.map((r: any) => [r.sessionId, r.placement]), [[session, own.placement]], "the trip says the same");
      return own.placement.status;
    };
    assert.equal((await detach(ana, session)).body.placement.status, "not_linked");
    assert.deepEqual([await says(null), (await sessionRow(session)).detected_source], ["not_linked", "trip_itinerary"]);
    await putInto(other);
    assert.equal(await says(other), "not_linked");
    assert.equal((await attach(ana, session, { tripId: trip, departureSegmentId: f.onward })).body.placement.status, "no_leg");
    assert.equal(await says(trip), "no_leg");

    // Now one is removed, and it was the only one.
    assert.equal((await app.call("DELETE", `/api/trips/${trip}/flight-segments/${f.onward}`, ana)).status, 200);
    assert.equal(await says(trip), "flight_removed");
    await putInto(other);
    assert.equal(await says(other), "not_linked");
    await putInto(trip);
    assert.equal(await says(trip), "not_linked", "nor where it was removed: she has put the layover there since");

    // And one of a pair.
    const onward = await fly(ana, trip, { no: 1444, from: "LHR", to: "EDI", departs: t0 + 8 * H, lands: t0 + 9.5 * H });
    assert.equal((await attach(ana, session, { tripId: trip, arrivalSegmentId: f.inbound, departureSegmentId: onward })).status, 200);
    assert.equal((await app.call("DELETE", `/api/trips/${trip}/flight-segments/${onward}`, ana)).status, 200);
    assert.equal(await says(trip), "flight_removed");
    assert.equal((await detach(ana, session)).body.placement.status, "not_linked");
    assert.equal(await says(null), "not_linked");
  });

  it("J31 whoever has left the trip, or whose trip was deleted, takes their layover out too; the line in a plan they have left is not theirs to change any more, and stays", async () => {
    const [left, deleted, record] = [await newTrip(ana, "Without Bob", [bob]), await newTrip(ana, "Deleted", [bob]), await newTrip(ana, "For the record", [bob])];
    const ids: Record<string, string> = {};
    for (const trip of [left, deleted, record]) ids[trip] = await start(bob, trip, await flights(ana, trip));
    await db.exec(`UPDATE public.trip_members SET status = 'removed' WHERE trip_id = '${left}' AND user_id = '${bob.id}'`);
    await command(ana, deleted, "ARCHIVE_TRIP", { updated_at: iso(Date.now()), soft_delete: true });
    await db.exec(`UPDATE public.trip_members SET permissions = '{"access": "retained_record_only"}' WHERE trip_id = '${record}' AND user_id = '${bob.id}'; UPDATE public.trips SET status = 'completed' WHERE id = '${record}'`);
    const line = await livePlan(ids[left]!);
    assert.equal(line.length, 1);
    for (const trip of [left, deleted, record]) {
      const r = await detach(bob, ids[trip]!);
      assert.deepEqual([r.status, r.body.trip, r.body.placement?.status, r.body.candidates], [200, null, "not_linked", []], r.raw);
      const row = await sessionRow(ids[trip]!);
      assert.deepEqual([row.trip_id, row.arrival_segment_id, row.departure_segment_id, row.connection_type, row.status], [null, null, null, null, "active"]);
    }
    assert.deepEqual(await livePlan(ids[left]!), line);
    assert.deepEqual(await livePlan(ids[record]!), [], "his own line in a trip that is over and whose record he has: taking it back is no writing in it");
  });

  it("J32 an edit that puts a layover into another trip, or into none, takes it off the old trip's flights in the same statement. The same trip in other letters, and a switch that is off, leave them", async () => {
    const [trip, other] = [await newTrip(ana, "Old"), await newTrip(ana, "New")];
    const f = await flights(ana, trip);
    const statements: string[][] = [];
    const listen = ({ method, target, body }: { method: string; target: string; body: unknown }) => {
      if (method === "PATCH" && target === "layover_sessions") statements.push(Object.keys(body as object).filter((k) => k !== "updated_at").sort());
      return null;
    };
    db.bridge.faults.push(listen);
    const edit = async (id: string, tripId: string | null) => {
      statements.length = 0;
      const r = await app.call("PATCH", `/api/airport/sessions/${id}`, ana, { tripId });
      assert.equal(r.status, 200, r.raw);
      return [...statements];
    };
    try {
      for (const [i, to] of [other, null].entries()) {
        const session = await start(ana, trip, f);
        const before = await sessionRow(session);
        assert.deepEqual([before.arrival_segment_id, before.departure_segment_id], [f.inbound, f.onward]);
        assert.deepEqual(await edit(session, to), [["arrival_segment_id", "connection_type", "departure_segment_id", "trip_id"]]);
        const row = await sessionRow(session);
        assert.deepEqual(row, { ...before, trip_id: to, arrival_segment_id: null, departure_segment_id: null, connection_type: null, updated_at: row.updated_at });
        assert.deepEqual((await livePlan(session)).map((p) => p.trip_id), to ? [to] : []);
        await reportDeparture(ana, f.onward, t0 + (7 + i) * H);
        assert.deepEqual(await sessionRow(session), row, "a flight of the old trip moves, and the layover does not");
      }
      const session = await start(ana, trip, f);
      const linked = await sessionRow(session);
      assert.deepEqual(await edit(session, trip.toUpperCase()), [["trip_id"]]);
      assert.deepEqual(await sessionRow(session), { ...linked, updated_at: (await sessionRow(session)).updated_at }, "it was in that trip already");

      // Which trip it is in cannot be read: then it is not put into another one with its old flights.
      const unread = ({ method, target, params }: { method: string; target: string; params: URLSearchParams }) =>
        (method === "GET" && target === "layover_sessions" && params.get("select") === "trip_id" ? { status: 500, body: { code: "XX000", message: "boom" } } : null);
      db.bridge.faults.push(unread);
      try {
        const now = await everythingAbout(session);
        const r = await app.call("PATCH", `/api/airport/sessions/${session}`, ana, { tripId: other });
        assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], r.raw);
        assert.deepEqual(await everythingAbout(session), now);
      } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(unread), 1); }

      await db.setFlag("layover_flight_connections_enabled", false);
      try {
        assert.deepEqual(await edit(session, null), [["trip_id"]], "with the switch off none of these columns is written");
        const row = await sessionRow(session);
        assert.deepEqual([row.trip_id, row.arrival_segment_id, row.departure_segment_id, (await history(session)).at(-1).metadata], [null, f.inbound, f.onward, {}]);
      } finally { await db.setFlag("layover_flight_connections_enabled", true); }
      // That left it in no trip and still on two flights. The way back takes it off them.
      assert.equal((await detach(ana, session)).status, 200);
      const row = await sessionRow(session);
      assert.deepEqual([row.trip_id, row.arrival_segment_id, row.departure_segment_id, row.connection_type], [null, null, null, null]);
    } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(listen), 1); }
  });

  // ── one traveller, several layovers, and no name ───────────────────────────

  it("J33 of two started layovers of one trip the one that is meant is the one the traveller is in, whichever was started last; before and between them it is the next one. Today never names another", async () => {
    for (const [who, order] of [[ana, ["London", "Singapore"]], [bob, ["Singapore", "London"]]] as const) {
      const trip = await newTrip(who, "Sydney with two stops");
      const hops = [
        await fly(who, trip, { no: 286, from: "SFO", to: "LHR", departs: t0 - 8 * H, lands: t0 + 2 * H }),
        await fly(who, trip, { no: 11, from: "LHR", to: "SIN", departs: t0 + 8 * H, lands: t0 + 21 * H }),
        await fly(who, trip, { no: 15, from: "SIN", to: "SYD", departs: t0 + 27 * H, lands: t0 + 35 * H }),
      ];
      const pairs = { London: { inbound: hops[0]!, onward: hops[1]! }, Singapore: { inbound: hops[1]!, onward: hops[2]! } };
      const ids = new Map<string, string>();
      for (const city of order) ids.set(await start(who, trip, pairs[city]), city);
      const cityOf = (id: unknown) => ids.get(String(id)) ?? null;

      // At every moment that is asked for, its first and its last minute included. Both rows are live all the while.
      const plan = await db.query<any>(`SELECT id, source_type, source_id, creator_id, status, starts_at, ends_at FROM public.trip_plan_items WHERE trip_id = '${trip}' AND removed_at IS NULL`);
      assert.equal(plan.length, 2);
      const lines = plan.map((r) => ({ ...r, starts_at: iso(at(r.starts_at)), ends_at: iso(at(r.ends_at)) }));
      const [last] = order.slice(-1);
      for (const [hour, city, isIn] of [
        [0, "London", false], [2, "London", true], [3, "London", true], [8, "Singapore", false], [15, "Singapore", false],
        [21, "Singapore", true], [22, "Singapore", true], [27, last, false], [30, last, false],
      ] as const) {
        const nowMs = t0 + hour * H;
        const [active, live, snapshot] = await Promise.all([getActiveSession(db.client, who.id, nowMs), getLiveLayoverSessionAt(db.client, who.id, nowMs), certifiedLayoverSnapshot(db.client, who.id, { nowMs })]);
        assert.ok(active.ok && live.ok && snapshot.ok, JSON.stringify(snapshot));
        assert.deepEqual([active.session?.id, live.session?.id, snapshot.snapshot.sessionId].map(cityOf), [city, city, city], `${order.join(" first, then ")}: in ${hour} hours`);
        assert.equal(cityOf(currentLayover(lines, who.id, nowMs)?.source_id), isIn ? city : null, "Today");
      }

      // What the app asks, while the hours go by.
      const pass = (hours: number) => db.exec(`UPDATE public.layover_sessions SET arrival_time = arrival_time - interval '${hours} hours', departure_time = departure_time - interval '${hours} hours' WHERE user_id = '${who.id}'`);
      const shown = async () => {
        const r = await app.call("GET", "/api/airport/sessions/active", who);
        assert.equal(r.status, 200, r.raw);
        return [cityOf(r.body.session?.id), r.body.airport?.iataCode];
      };
      assert.deepEqual(await shown(), ["London", "LHR"], "before the first");
      await pass(3);
      assert.deepEqual(await shown(), ["London", "LHR"], "during the first");
      await pass(12);
      assert.deepEqual(await shown(), ["Singapore", "SIN"], "between them");
      await pass(7);
      assert.deepEqual(await shown(), ["Singapore", "SIN"], "during the second");

      // Ended by hand, this one and one of tomorrow, and neither flight has left: the traveller is still in this one.
      await typed(who, { arrivalTime: iso(t0 + 24 * H), departureTime: iso(t0 + 30 * H) });
      await db.exec(`UPDATE public.layover_sessions SET status = 'completed' WHERE user_id = '${who.id}' AND status = 'active'`);
      const ended = await getLiveLayoverSessionAt(db.client, who.id, Date.now());
      assert.ok(ended.ok);
      assert.deepEqual([cityOf(ended.session?.id), await shown()], ["Singapore", [null, undefined]]);
    }
  });
});
