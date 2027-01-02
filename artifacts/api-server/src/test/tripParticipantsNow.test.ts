/**
 * Who a trip's day, its pulse, its opportunities, its free time and the preview
 * of a change count as taking part: the people on the trip now. An invitation
 * that nobody answered is stored with the status `accepted` and the role
 * `invited`, and the record of a trip that ended is an accepted row too. Neither
 * of them travels, so neither is counted, planned for or alerted.
 *
 * The database behind it answers with the columns a query asks for and no
 * others, so a reader that forgets the role or the permissions fails here.
 * Readers of other pages that count the same people are asked at the end.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripParticipantsNow.test.ts
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Row } from "./helpers/tripDoorsWorld.js";
import { canonicalPlaceFixture } from "./helpers/canonicalPlaceFixture.js";
import { _clearTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildTripOpportunityProjection } from "../domain/trips/projections/TripOpportunityProjection.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { buildTripTodayProjection } from "../domain/trips/projections/TripTodayProjection.js";
import { buildTripFreedomProjection } from "../domain/trips/projections/TripFreedomProjection.js";
import { buildTripRouteChainProjection } from "../domain/trips/projections/TripRouteChainProjection.js";
import { readPostTripInputs } from "../domain/trips/projections/TripPostTripProjections.js";
import { loadImpactState } from "../domain/trips/services/TripImpactState.js";
import { computeReadiness } from "../domain/trips/services/tripReadiness.js";
import { acceptedCrewSize, isSharedCrewMember } from "../domain/trips/invariants/tripMembership.js";
import { resolveActiveCrewId } from "../lib/activeCrew.js";

const PEOPLE = { host: person(1), crew: person(2), invited: person(3), record: person(4), left: person(5) };
type Who = keyof typeof PEOPLE;
const ON_IT: Who[] = ["host", "crew"];
const A = thing(20), B = thing(21), HIKE = thing(22);
const at = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const names = (ids: readonly string[]) => (Object.keys(PEOPLE) as Who[]).filter((who) => ids.includes(PEOPLE[who]));
after(() => { _clearTestClient(); _setTestServiceClient(null as any); });

function world() {
  const w = freshWorld(PEOPLE);
  const trip = tripRow({ owner_id: PEOPLE.host, status: "active", start_date: "2026-09-12", end_date: "2026-09-15", version: 9 });
  const commitment = (id: string, over: Row): Row => ({ id, trip_id: trip.id, type: "event", starts_at: null, required_arrival_at: null, place_id: null, lateness_tolerance: null, prep_duration: null, flexibility: "fixed",
    source_ref: null, confidence: null, created_at: at("00:00", "01"), ...over });
  Object.assign(w.tables, {
    trips: [trip],
    trip_members: [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.crew), seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.record, "member", { permissions: RECORD }), seatRow(trip, PEOPLE.left, "member", { status: "left" })],
    // B has to be reached five minutes after A and needs an hour and a half before it: a tight arrival, whose people are alerted.
    trip_commitments: [commitment(A, { starts_at: at("10:00"), place_id: thing(30) }), commitment(B, { required_arrival_at: at("10:05"), prep_duration: "01:30:00", place_id: thing(31) })],
    places: [{ id: thing(30), latitude: 48.8566, longitude: 2.3522 }, { id: thing(31), latitude: 48.94, longitude: 2.36 }],
    trip_stages: [{ id: thing(23), trip_id: trip.id, sequence: 1, starts_at: at("00:00", "12"), ends_at: at("23:59", "15") }],
    trip_plan_items: [{ id: HIKE, trip_id: trip.id, title: "Hike", category: "activity", status: "planned", source_type: null, source_id: null, day_date: "2026-09-13", starts_at: at("15:00"), ends_at: at("18:00"), plan_scope: "ALL_CREW", subgroup_id: null,
      lat: null, lng: null, place_id: null, location_name: null, creator_id: PEOPLE.host, location_is_private: false, privacy_scope: "crew", removed_at: null }],
  });
  w.tables.feature_flags!.push({ flag: "trip_operational_projections_enabled", enabled: true });
  const client = new Proxy(w.client as any, { get: (c, key) => key === "from" ? (table: string) => table === "places" ? canonicalPlaceFixture(w.tables.places!) : c.from(table) : typeof c[key] === "function" ? c[key].bind(c) : c[key] });
  return { client, tables: w.tables, trip };
}
const NOW = { now: new Date(at("09:00")) };
async function ok<T>(read: Promise<T>): Promise<any> {
  const r = await read as any;
  assert.ok(r.ok, JSON.stringify(r));
  return r.projection ?? r.state;
}

describe("who takes part in a trip that goes on", () => {
  it("the opportunities", async () => {
    const { client, trip } = world();
    assert.equal((await ok(buildTripOpportunityProjection(client, trip.id, PEOPLE.host, NOW))).sources.participants, ON_IT.length);
  });
  it("the free time, for whose windows the opportunities are made", async () => {
    const { client, trip } = world();
    const p = await ok(buildTripFreedomProjection(client, trip.id, NOW));
    assert.ok(p.windows.length > 0, JSON.stringify(p));
    for (const w of p.windows) assert.deepEqual(names(w.participants), ON_IT);
  });
  it("the pulse", async () => {
    const { client, trip } = world();
    assert.equal((await ok(buildTripPulseProjection(client, trip.id, PEOPLE.host, NOW))).context.crew, ON_IT.length);
  });
  it("today: the numbers, and the people who are alerted", async () => {
    const { client, trip } = world();
    const p = await ok(buildTripTodayProjection(client, trip.id, PEOPLE.host, NOW));
    const { total, accepted, invited } = p.crewSummary;
    assert.deepEqual({ total, accepted, invited }, { total: 3, accepted: 2, invited: 1 });
    const tight = p.riskTriggers.find((t: Row) => t.kind === "tight_arrival");
    assert.equal(tight.fired, true, JSON.stringify(tight));
    assert.deepEqual(names(tight.participantIds), ON_IT);
  });
  it("the preview of a change: everybody's plans and commitments", async () => {
    const { client, trip } = world();
    const s = await ok(loadImpactState(client, trip.id, { ...NOW, viewerId: PEOPLE.host }));
    assert.deepEqual(names(s.crewIds), ON_IT);
    assert.deepEqual(names(s.plans.find((p: Row) => p.id === HIKE).participantIds), ON_IT);
    assert.deepEqual(names(s.commitments[0].participantIds), ON_IT);
  });
  it("the way from place to place: for how many", async () => {
    const { client, trip } = world();
    assert.equal((await ok(buildTripRouteChainProjection(client, trip.id, { ...NOW, viewerId: PEOPLE.host }))).partySize, ON_IT.length);
  });
  it("after the trip: the people one traveled with are those who came, the ones with its record too, and not who never answered", async () => {
    const { client, trip } = world();
    const r: any = await readPostTripInputs(client, trip.id, PEOPLE.host, NOW);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(names(r.inputs.crew.map((c: Row) => c.userId)), ["host", "crew", "record"]);
  });
  it("control: with a full place all of them are counted", async () => {
    const { client, tables, trip } = world();
    for (const m of tables.trip_members!) Object.assign(m, { role: m.role === "owner" ? "owner" : "member", status: "accepted", permissions: null });
    assert.equal((await ok(buildTripOpportunityProjection(client, trip.id, PEOPLE.host, NOW))).sources.participants, 5);
    assert.equal((await ok(buildTripPulseProjection(client, trip.id, PEOPLE.host, NOW))).context.crew, 5);
    const { total, accepted, invited } = (await ok(buildTripTodayProjection(client, trip.id, PEOPLE.host, NOW))).crewSummary;
    assert.deepEqual({ total, accepted, invited }, { total: 5, accepted: 5, invited: 0 });
    assert.equal((await ok(loadImpactState(client, trip.id, { ...NOW, viewerId: PEOPLE.host }))).crewIds.length, 5);
  });
});

describe("who a wet afternoon is told to", () => {
  const rain = { destination: "Kyoto", date_key: "2026-09-13:2026-09-15", fetched_at: at("08:30"), forecasts_json: [{ date: "2026-09-13", precipMm: 9, weatherCode: 63, summary: "Rain" }] };
  const alerted = async (going: Who[]) => {
    const { client, tables, trip } = world();
    tables.weather_cache = [rain];
    tables.trip_plan_participants = going.map((who) => ({ plan_id: HIKE, user_id: PEOPLE[who], attendance_state: "going" }));
    const p = await ok(buildTripTodayProjection(client, trip.id, PEOPLE.host, NOW));
    const wet = p.riskTriggers.find((t: Row) => t.kind === "weather_sensitive");
    assert.equal(wet.fired, true, JSON.stringify(wet));
    return names(wet.participantIds);
  };
  it("to those on the trip who said they go to it, and not to who said so before they left or without a place", async () => {
    assert.deepEqual(await alerted(["crew", "invited", "record", "left"]), ["crew"]);
  });
  it("to everybody on the trip when nobody of them answered", async () => {
    assert.deepEqual(await alerted([]), ON_IT);
    assert.deepEqual(await alerted(["left"]), ON_IT);
  });
});

/** The trip of `world`, with only these people beside its host. */
function hostWith(...others: Who[]) {
  const w = world();
  w.tables.trip_members = w.tables.trip_members!.filter((m) => m.user_id === PEOPLE.host || others.some((who) => PEOPLE[who] === m.user_id));
  return w;
}

describe("whether the trip is ready", () => {
  it("only who is on the trip is asked for a passport, and awaited on the arrival board", async () => {
    const { client, tables, trip } = world();
    for (const t of ["trip_budgets", "trip_documents", "trip_reservations", "trip_traveler_passports", "trip_destinations", "entry_requirements", "trip_readiness_items"]) tables[t] = [];
    const { items } = await computeReadiness(client, trip.id);
    assert.deepEqual(names(items.filter((i) => i.category === "entry" && i.userId).map((i) => i.userId!)), ON_IT);
    const doors = await openDoors(["routes/tripReadiness"]);
    try {
      const r = await doors.ask("host", `/trips/${trip.id}/arrival-board`);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(names(r.body.board.map((b: Row) => b.userId)), ON_IT);
    } finally { doors.close(); }
  });
});

describe("whether somebody's report about a place is one of a crew's", () => {
  /** Whose reports count as the crew's: when the app names the trip, and when the server looks for it. */
  const reportAsCrew = async (role: string, ...others: Who[]) => {
    const { client, tables, trip } = hostWith(...others);
    for (const m of tables.trip_members!) if (m.user_id === PEOPLE.crew) m.role = role;
    const named: Who[] = [], found: Who[] = [];
    for (const who of Object.keys(PEOPLE) as Who[]) {
      if (await isSharedCrewMember(client, trip.id, PEOPLE[who])) named.push(who);
      if (await resolveActiveCrewId(client, PEOPLE[who], NOW.now) === trip.id) found.push(who);
    }
    assert.deepEqual(found, named, "both ways say the same");
    return { named, size: await acceptedCrewSize(client, trip.id) };
  };
  it("a host whose only company is an invitation, a record or somebody who left is no crew", async () => {
    for (const who of ["invited", "record", "left"] as const) assert.deepEqual(await reportAsCrew("member", who), { named: [], size: 1 }, who);
  });
  it("whoever is on the trip is of its crew, in every role, and nobody else is", async () => {
    for (const role of ["member", "co_host", "viewer"]) assert.deepEqual(await reportAsCrew(role, "crew", "invited", "record", "left"), { named: ON_IT, size: 2 }, role);
  });
});

describe("the people who joined through an invite link", () => {
  it("whoever is not on the trip any more is marked as removed, with its record too", async () => {
    const { tables, trip } = world(), link = thing(40);
    tables.trip_invite_links = [{ id: link, trip_id: trip.id, token: "t", use_count: 4, max_uses: null, expires_at: null, created_at: at("00:00", "01"), revoked_at: null }];
    const joined: Who[] = ["crew", "invited", "record", "left"];
    tables.trip_activity_log = joined.map((who) => ({ trip_id: trip.id, actor_id: PEOPLE[who], event_type: "joined_via_invite_link", metadata: { linkId: link } }));
    const doors = await openDoors(["routes/trips-expansion"]);
    try {
      const r = await doors.ask("host", `/trips/${trip.id}/invite-links`);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(names(r.body[0].joiners.filter((j: Row) => !j.removed).map((j: Row) => j.id)), ["crew"]);
      assert.deepEqual(names(r.body[0].joiners.filter((j: Row) => j.removed).map((j: Row) => j.id)), ["invited", "record", "left"]);
    } finally { doors.close(); }
  });
});

describe("whether to suggest a Safe Return for a plan that one does alone", () => {
  const alone = async (...others: Who[]) => {
    const { tables } = hostWith(...others);
    tables.feature_flags!.push({ flag: "safe_return_enabled", enabled: true });
    const doors = await openDoors(["routes/safeReturn"]);
    try {
      const r = await doors.ask("host", `/me/safe-return/suggest/${HIKE}`);
      assert.equal(r.status, 200, r.text);
      return r.body.reasons.includes("solo_activity");
    } finally { doors.close(); }
  };
  it("whoever was only invited, has left or holds only the record is no company", async () => {
    assert.deepEqual({ nobody: await alone(), invited: await alone("invited"), left: await alone("left"), record: await alone("record"), crew: await alone("crew") },
      { nobody: true, invited: true, left: true, record: true, crew: false });
  });
});
