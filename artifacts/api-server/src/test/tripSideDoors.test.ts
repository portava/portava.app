/**
 * What stands beside a private trip (its chat, its places, suggestions, lists,
 * notices) is for the people on it. An invitation that nobody answered is stored
 * with the status `accepted` and the role `invited`; the record of an ended trip
 * is a seat that counts only while the trip is over. Neither is a place on a trip
 * that goes on, so both read there what a stranger reads.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripSideDoors.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";
import { buildCurrentTripSuggestion } from "../lib/inputAssistance/zeroStatePlaces.js";
import { fetchViewerTripWindows } from "../lib/inputAssistance/creation.js";
import { readCrewScope } from "../lib/inputAssistance/searchScope.js";
import { readMeetingPoints } from "../lib/mapProducers/meetingPointProducer.js";
import { readCurrentTrips } from "../services/memory/memoryActionService.js";
import { detectTripCandidates } from "../services/memory/episodeCandidates.js";
import { assessTripEntry } from "../lib/entryRequirements.js";
import { zeroCharGeoDefaults } from "../lib/inputAssistance/geoResolver.js";
import { serveTelegraphMeetAt } from "../lib/inputAssistance/telegraphActions.js";
import { readAcceptedTripMembers } from "../server/trips/privateAnchorShares.js";
import { buildTripCompassRosterProjection } from "../domain/trips/projections/TripCompassRosterProjection.js";

const PEOPLE = { host: person(1), crew: person(2), invited: person(3), record: person(4), stranger: person(5), invited2: person(6) };
type Who = keyof typeof PEOPLE;
const THREAD = thing(50), ROUTE = thing(51), BOOKING = thing(52), TAG = thing(53), ITEM = thing(54), GEOFENCE = thing(55), CREW_THREAD = thing(56);
let doors: Doors;
before(async () => {
  doors = await openDoors(["routes/tags", "routes/hashtags", "routes/telegraphShare", "routes/telegraphSharedContext", "routes/circle", "routes/safeReturn", "routes/rentBuddyProducts",
    "routes/contentStamps", "routes/trips", "routes/geofence", "routes/hiddenGems", "routes/events", "server/trips/readRoutes/tripProjections"]);
});
after(() => doors.close());

function world(over: Row = {}) {
  const w = freshWorld(PEOPLE);
  const trip: Row = tripRow({ owner_id: PEOPLE.host, title: "Harvest in Kyoto", status: "active", start_date: day(-1), end_date: day(10), ...over });
  Object.assign(trip, { name: trip.title, destination: trip.destination_city }); // the names one of the doors gives its columns
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.crew), seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.invited2, "invited"),
    seatRow(trip, PEOPLE.record, "member", { permissions: RECORD })];
  for (const flag of ["trip_operational_projections_enabled", "circle_enabled", "find_your_circle_enabled", "FIND_YOUR_CIRCLE_ENABLED", "safe_return_enabled", "hidden_gems_enabled",
    "plan_geofence_enabled", "events_enabled", "content_stamps_enabled", "rent_a_buddy_enabled"]) w.tables.feature_flags!.push({ flag, enabled: true });
  for (const t of ["trip_plan_items", "trip_stages", "trip_destinations", "trip_reservations", "trip_proposals", "meetups", "meetup_invites", "hidden_gems", "trip_private_anchor_shares", "trip_plan_item_audience",
    "trip_plan_item_selected_members", "circles", "circle_memberships", "discovery_places", "tags", "circle_settings", "circle_context_settings", "circle_meeting_points", "user_circle_settings",
    "circle_disabled_contexts", "plan_checkins", "geo_zones", "user_location_state", "content_stamps"]) w.tables[t] ??= [];
  const start = day(1);
  w.tables.trip_plan_items = [{ id: ITEM, trip_id: trip.id, category: "meeting_point", title: "Meet at the chapel", location_name: "Chapel door", lat: 35.01, lng: 135.76, creator_id: PEOPLE.host,
    location_is_private: false, privacy_scope: "crew", status: "confirmed", source_type: null, source_id: null, day_date: start, starts_at: `${start}T10:00:00Z`, ends_at: `${start}T11:00:00Z`, removed_at: null, lock_type: null, sort_order: 1 }];
  w.tables.plan_geofences = [{ id: GEOFENCE, trip_id: trip.id, plan_item_id: null, host_enabled: true, host_revealed: false, public_preview_level: "neighborhood", exact_visibility: "exact_after_acceptance",
    city: "Kyoto", neighborhood: "Gion", venue_name: "Cafe Azul", location_name: "Shijo 12", lat: 35.01, lng: 135.76, radius_m: 100, created_by: PEOPLE.host, created_at: "2026-01-01T00:00:00Z" }];
  w.tables.route_plans = [{ id: ROUTE, owner_user_id: PEOPLE.host, trip_id: trip.id, title: "Morning walk", route_style: "walk", status: "active", is_approximated: false, updated_at: "2026-01-01T00:00:00Z" }];
  w.tables.route_plan_members = Object.values(PEOPLE).map((user_id) => ({ route_plan_id: ROUTE, user_id }));
  w.tables.trip_reservations = [{ id: BOOKING, trip_id: trip.id, user_id: PEOPLE.host, type: "hotel", title: "Hotel Aurora", starts_at: null, ends_at: null, location_name: "Kyoto", status: "confirmed", updated_at: "2026-01-01T00:00:00Z" }];
  w.tables.message_threads = [{ id: THREAD, thread_type: "direct", trip_id: null, circle_owner_id: null }, { id: CREW_THREAD, thread_type: "trip", trip_id: trip.id, circle_owner_id: null }];
  w.tables.message_thread_members = [THREAD, CREW_THREAD].flatMap((thread_id) => Object.values(PEOPLE).map((user_id) =>
    ({ thread_id, user_id, joined_at: "2026-01-01T00:00:00Z", left_at: null, trip_return_from_at: null, visible_from_at: null })));
  w.tables.hashtags = [{ id: TAG, slug: "harvest", is_blocked: false }];
  w.tables.hashtag_usage = [{ hashtag_id: TAG, source_type: "trip", source_id: trip.id, city: null, created_at: "2026-01-02T00:00:00Z" }];
  w.tables.circle_presence = [{ user_id: PEOPLE.host, context_type: "trip", context_id: trip.id, status: "active", is_stale: false,
    updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
  for (const t of ["memory_episodes", "memory_evidence", "media_assets", "memories", "memory_items", "traveler_passports", "trip_traveler_passports", "entry_requirements", "stamps"]) w.tables[t] ??= [];
  const client = w.client as any, rpc = client.rpc.bind(client);
  // As the database function answers whoever has a seat with the status `accepted`.
  client.rpc = (name: string, args: Row) => name !== "trip_continuity_view" ? rpc(name, args)
    : Promise.resolve({ data: w.tables.trip_members!.some((m) => m.user_id === args.actor && m.status === "accepted") ? { places: [], successors: [] } : null, error: null });
  return { w, trip, client };
}
type World = ReturnType<typeof world>;

const card = async (who: Who, objectType: string, objectId: string, title: string) =>
  (await doors.ask(who, `/threads/${THREAD}/share-projections`, { refs: [{ objectType, objectId }] })).text.includes(title);
const common = (who: Who) => ({ userId: PEOPLE[who], max: 5, context: "global_search", policyVersion: "1", policy: { allowPersonalization: true, entityTypes: ["trip"], allowedSuggestionTypes: ["entity"] } }) as any;

/** Whether this door treats the reader as somebody on the trip. */
const DOORS: Record<string, (who: Who, w: World) => Promise<boolean>> = {
  "a card of the trip in a chat": (who, { trip }) => card(who, "TRIP", trip.id, "Harvest in Kyoto"),
  "a card of its route": (who) => card(who, "ROUTE", ROUTE, "Morning walk"),
  "a card of its booking": (who) => card(who, "RESERVATION", BOOKING, "Hotel Aurora"),
  "the trip's context for a chat": async (who, { trip }) => (await doors.ask(who, `/trips/${trip.id}/telegraph-context`)).status === 200,
  "the plan beside the trip's chat": async (who) => (await doors.ask(who, `/threads/${CREW_THREAD}/trip-context`)).status === 200,
  "the trips to mention in a post": async (who) => (await doors.ask(who, "/tags/suggestions?q=harvest&surface=post")).text.includes("Harvest in Kyoto"),
  "the trips of a hashtag": async (who) => (await doors.ask(who, "/hashtags/harvest/feed?tab=trips")).text.includes("Harvest in Kyoto"),
  "the cards of the live circle": async (who) => (await doors.ask(who, "/circle/compass-suggestions")).text.includes("Harvest in Kyoto"),
  "the trips for a booked companion": async (who) => (await doors.ask(who, "/trip-options")).text.includes("Harvest in Kyoto"),
  "the safe return from a plan": async (who) => (await doors.ask(who, `/me/safe-return/suggest/${ITEM}`)).status === 200,
  "the meeting area": async (who, { trip }) => (await doors.ask(who, `/trips/${trip.id}/geofence`)).text.includes("Cafe Azul"),
  "the gems of its city": async (who, { trip }) => (await doors.ask(who, `/hidden-gems/trip-city/${trip.id}`)).status === 200,
  "the events near it": async (who, { trip }) => (await doors.ask(who, `/events/near-trip/${trip.id}`)).status === 200,
  "the current trip in an empty field": async (who, { client }) => JSON.stringify(await buildCurrentTripSuggestion(client, common(who))).includes("Harvest in Kyoto"),
  "the trips whose dates overlap": async (who, { client }) => JSON.stringify(await fetchViewerTripWindows(client, PEOPLE[who])).includes("Harvest in Kyoto"),
  "the crew to search among": async (who, { client, trip }) => ((await readCrewScope(client, PEOPLE[who], trip.id, new Set())) as any).ids.length > 0,
  "the meeting points on the map": async (who, { client }) => ((await readMeetingPoints(client, PEOPLE[who], { bbox: { west: 135, south: 34, east: 136, north: 36 }, now: Date.now() })) as any).points.length > 0,
  "the trips for doing a memory again": async (who, { client }) => ((await readCurrentTrips(client, PEOPLE[who], day(0))) as any).trips.length > 0,
  "the people who may read its private places": async (who, { client, trip }) => (await readAcceptedTripMembers(client, trip.id))!.has(PEOPLE[who]),
  "a stamp on it": async (who, { trip }) => (await doors.ask(who, "/stamps", { entityType: "trip", entityId: trip.id })).status < 300,
  "its places to use again": async (who, { trip }) => (await doors.ask(who, `/trips/${trip.id}/continuity`)).status === 200,
  "its people first among those to mention": async (who) =>
    ((await doors.ask(who, "/tags/suggestions?q=host&surface=message")).body.suggestions as any[]).some((s) => s.id === PEOPLE.host && s.relationshipRank === 0),
  "its town in an empty field": async (who, { client }) => JSON.stringify(await zeroCharGeoDefaults(client, { userId: PEOPLE[who], city: null })).includes("Kyoto"),
  "its town as a place to meet": async (who, { client }) => JSON.stringify(await serveTelegraphMeetAt(client, { context: "telegraph_message", policy: { allowedSuggestionTypes: ["action"] },
    userId: PEOPLE[who], text: "meet at the station", limit: 6 } as any, async () => ({ suggestions: [], refusal: null }))).includes("Kyoto"),
  "the travellers its entry rules are read for": async (who, { client, trip }) => (await assessTripEntry(client, trip.id)).travelers.some((t) => t.userId === PEOPLE[who]),
  "the days to look for a memory in": async (who, { client, trip }) => {
    const r = await detectTripCandidates(client, { ownerId: PEOPLE[who], tripId: trip.id, now: new Date() });
    assert.ok(r.ok || r.reason === "not_trip_member", JSON.stringify(r));
    return r.ok;
  },
  "the people the assistant plans for": async (who, { client, trip }) => ((await buildTripCompassRosterProjection(client, trip.id, PEOPLE.host)) as any).projection.memberIds.includes(PEOPLE[who]),
};

describe("beside a private trip that goes on", () => {
  for (const [door, treatsAsOnTrip] of Object.entries(DOORS)) {
    it(`${door}: somebody on the trip`, async () => { assert.equal(await treatsAsOnTrip("crew", world()), true); });
    for (const who of ["invited", "record", "stranger"] as const) {
      it(`${door}: not ${{ invited: "who was invited and has not answered", record: "who holds only the record of its earlier dates", stranger: "a stranger" }[who]}`, async () => {
        assert.equal(await treatsAsOnTrip(who, world()), false);
      });
    }
  }
});

describe("beside a trip that is over", () => {
  const over = { status: "completed", start_date: day(-9), end_date: day(-3) };
  for (const door of ["a card of the trip in a chat", "the trip's context for a chat", "the plan beside the trip's chat", "the trips to mention in a post", "the trips of a hashtag", "the gems of its city", "the meeting area", "the events near it",
    "the days to look for a memory in", "the people who may read its private places"]) {
    it(`${door}: who holds its record still reads it`, async () => { assert.equal(await DOORS[door]!("record", world(over)), true); });
  }
});

describe("the trips two people of a chat share", () => {
  const between = async (reader: Who, other: Who) => {
    const { w } = world();
    w.tables.message_thread_members = [reader, other].map((name) => ({ thread_id: THREAD, user_id: PEOPLE[name], joined_at: "2026-01-01T00:00:00Z", left_at: null, trip_return_from_at: null, visible_from_at: null }));
    const r = await doors.ask(reader, `/threads/${THREAD}/shared-context`);
    assert.equal(r.status, 200, r.text);
    return r.text.includes("Harvest in Kyoto");
  };
  it("two people on it share it", async () => { assert.equal(await between("crew", "host"), true); });
  for (const [reader, other] of [["invited", "crew"], ["crew", "invited"], ["invited", "invited2"], ["record", "crew"], ["crew", "record"], ["stranger", "crew"]] as const) {
    it(`${reader} does not share it with ${other}`, async () => { assert.equal(await between(reader, other), false); });
  }
});
