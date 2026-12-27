/**
 * The trips of a list are opened by the rule of one trip.
 *
 * `openTrips` answers for a whole list what `canViewTrip` answers for one trip.
 * The first test asks both about every combination of audience, relationship,
 * place and block, so neither can be changed alone.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripView.test.ts
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { canViewTrip } from "../domain/trips/policies/tripPolicy.js";
import { openTrips, type ListedTrip } from "../domain/trips/policies/tripView.js";
import { isLiveTripMember, readPlacesOnTrips, requireTripMember, tripIdsThatStand } from "../lib/http.js";
import { loadViewerTripScope } from "../lib/mapProjectionTripRead.js";
import { resolveContext } from "../lib/privacyResolver.js";
import { readViewerNextTrip } from "../domain/trips/contracts/tripViewerProjections.js";
import { buildTripCompassMembershipProjection, buildTripCompassMemberTripsProjection } from "../domain/trips/projections/TripCompassMembershipProjection.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
const uuid = (group: string, n: number) => `ab000000-0000-4000-${group}-${String(n).padStart(12, "0")}`;
const READER = uuid("a000", 1);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const RECORD = { access: "retained_record_only" };

let w: OwnedFilesWorld;
let reads: string[] = [];
let count = 0;

/** A trip with an organizer of its own, so that no combination lends anything to the next. */
function trip(over: Row = {}, place: Row | null = null, relation: { blocked?: "by reader" | "by organizer"; follows?: "both" | "reader" | "organizer" } = {}): ListedTrip & Row {
  count += 1;
  const organizer = uuid("a001", count);
  const row = { id: uuid("b000", count), owner_id: organizer, visibility: "public", status: "active", start_date: day(-1), end_date: day(5), timezone: null, ...over };
  w.tables.profiles!.push({ id: organizer, account_status: "active", user_account_states: [] });
  w.tables.trips!.push(row);
  if (place) w.tables.trip_members!.push({ trip_id: row.id, user_id: READER, role: "member", status: "accepted", permissions: {}, ...place });
  if (relation.blocked) w.tables.blocks!.push(relation.blocked === "by reader" ? { id: count, blocker_id: READER, blocked_id: organizer } : { id: count, blocker_id: organizer, blocked_id: READER });
  if (relation.follows && relation.follows !== "organizer") w.tables.user_follows!.push({ follower_id: READER, following_id: organizer });
  if (relation.follows && relation.follows !== "reader") w.tables.user_follows!.push({ follower_id: organizer, following_id: READER });
  return row;
}

beforeEach(() => {
  w = ownedFilesWorld();
  count = 0;
  _markPostgrestBackedForTest(w.client);
  for (const table of ["profiles", "trips", "trip_members", "blocks", "user_follows"]) w.tables[table] = [];
  w.tables.profiles!.push({ id: READER, account_status: "active", user_account_states: [] });
  reads = [];
  const from = w.client.from.bind(w.client);
  (w.client as any).from = (table: string) => { reads.push(table); return from(table as never); };
});

describe("the trips of a list", () => {
  it("are opened as canViewTrip opens each of them", async () => {
    const trips: Array<ListedTrip & Row> = [];
    const label = new Map<string, string>();
    for (const visibility of ["public", "buddies", "invite", "private", null]) {
      for (const [seat, place] of Object.entries({ nobody: null, member: {}, viewer: { role: "viewer" }, host: { role: "co_host" }, invited: { role: "invited" }, left: { status: "left" }, record: { permissions: RECORD } })) {
        for (const follows of [undefined, "both", "reader", "organizer"] as const) {
          for (const blocked of [undefined, "by reader", "by organizer"] as const) {
            for (const state of ["active", "completed", "draft", "cancelled", "archived"]) {
              const t = trip({ visibility, status: state }, place, { follows, blocked });
              label.set(t.id, JSON.stringify({ visibility, seat, follows, blocked, state }));
              trips.push(t);
            }
          }
        }
      }
    }
    trips.push(trip({ owner_id: READER, visibility: "private" }));
    label.set(trips.at(-1)!.id, "the reader's own");

    for (const viewer of [READER, null]) {
      const open = await openTrips(w.client, viewer, trips);
      let opened = 0;
      for (const t of trips) {
        const one = await canViewTrip(w.client, { userId: viewer }, t.id);
        const expected = !one.allowed ? undefined : one.view === "preview" ? "visitor" : one.via === "owner" ? "organizer" : ["completed", "cancelled", "archived"].includes(t.status!) && label.get(t.id)!.includes('"record"') ? "record" : "crew";
        assert.equal(open.get(t.id), expected, `${viewer ? "signed in" : "signed out"} ${label.get(t.id)}`);
        if (["draft", "cancelled", "archived"].includes(t.status!)) assert.notEqual(expected, "visitor", `closed to visitors: ${label.get(t.id)}`);
        if (one.allowed) opened += 1;
      }
      assert.ok(opened > 0 && opened < trips.length, "some are open and some are not");
    }
  });

  it("are read once per table, however many there are", async () => {
    const trips = Array.from({ length: 40 }, (_, i) => trip({ visibility: i % 2 ? "buddies" : "public" }, i % 5 ? null : {}, { follows: "both" }));
    reads = [];
    const open = await openTrips(w.client, READER, trips);
    assert.equal(open.size, 40);
    assert.deepEqual([...reads].sort(), ["blocks", "profiles", "trip_members", "user_follows", "user_follows"]);
  });

  it("of an organizer whose account is closed are open to whoever is on them", async () => {
    const list = (["banned", "deactivated", "gone"] as const).flatMap((account) => [null, {}].map((place) => ({ account, place, row: trip({}, place) })));
    for (const { account, row } of list) {
      const profile = w.tables.profiles!.find((p) => p.id === row.owner_id)!;
      if (account === "banned") profile.user_account_states = [{ state: "banned", expires_at: null, is_active: true }];
      if (account === "deactivated") profile.account_status = "deactivated";
      if (account === "gone") row.owner_id = null as never;
    }
    const open = await openTrips(w.client, READER, list.map((l) => l.row));
    for (const { account, place, row } of list) assert.equal(open.get(row.id), place ? "crew" : undefined, `${account}, ${place ? "on the trip" : "a visitor"}`);
  });

  it("stay closed where something cannot be read", async () => {
    const all = {
      own: trip({ owner_id: READER, visibility: "private" }),
      crew: trip({ visibility: "private" }, {}),
      public: trip({}),
      buddies: trip({ visibility: "buddies" }, null, { follows: "both" }),
    };
    const left = async (table: string | null) => {
      w.readErrors = Object.assign(w.readErrors, table ? { [table]: { code: "XX000", message: "down" } } : {});
      const open = await openTrips(w.client, READER, Object.values(all));
      if (table) delete w.readErrors[table];
      return Object.entries(all).filter(([, t]) => open.has(t.id)).map(([name]) => name);
    };
    assert.deepEqual(await left(null), ["own", "crew", "public", "buddies"], "control");
    assert.deepEqual(await left("blocks"), ["own"]);
    assert.deepEqual(await left("trip_members"), ["own", "public", "buddies"], "what any visitor sees");
    assert.deepEqual(await left("user_follows"), ["own", "crew", "public"]);
    assert.deepEqual(await left("profiles"), ["own", "crew"]);
  });
});

describe("the record of a trip that is over", () => {
  const states: Array<[string, Row, boolean]> = [
    ["completed", { status: "completed", end_date: day(-9) }, true],
    ["past its last day", { status: "active", end_date: day(-2) }, true],
    ["cancelled before it began", { status: "cancelled", start_date: day(9), end_date: day(12) }, true],
    ["under way", { status: "active", end_date: day(5) }, false],
    ["ahead", { status: "upcoming", start_date: day(9), end_date: day(12) }, false],
    ["without dates", { status: "planning", start_date: null, end_date: null }, false],
  ];

  it("is a place on it while it is over, by every helper alike", async () => {
    for (const [name, over, stands] of states) {
      const t = trip({ visibility: "private", ...over }, { permissions: RECORD });
      const full = trip({ visibility: "private", ...over }, {});
      const rows = w.tables.trip_members!.filter((m) => [t.id, full.id].includes(m.trip_id)) as Array<{ trip_id: string }>;
      assert.equal(Boolean(await requireTripMember(w.client, t.id, READER)), stands, `${name}: one trip`);
      assert.equal((await openTrips(w.client, READER, [t])).get(t.id), stands ? "record" : undefined, `${name}: a list`);
      assert.deepEqual((await readPlacesOnTrips(w.client, READER, [t]))?.get(t.id), stands ? { role: "member", live: false } : undefined, `${name}: places`);
      assert.deepEqual(await tripIdsThatStand(w.client, rows), stands ? [t.id, full.id] : [full.id], `${name}: the person's own list`);
      assert.equal(await isLiveTripMember(w.client, t.id, READER), false, `${name}: never a current place`);
      assert.equal(Boolean(await requireTripMember(w.client, full.id, READER)), true, `${name}: a full place stands`);
      assert.equal(Boolean(await requireTripMember(w.client, t.id, READER, { status: "any" })), stands, `${name}: any place at all`);
    }
  });

  it("is on the person's own lists while it is over", async () => {
    const now = new Date();
    for (const [name, over, stands] of states) {
      for (const table of ["trips", "trip_members"]) w.tables[table] = [];
      const t = trip({ visibility: "private", title: "Lisbon", destination_city: "Lisbon", ...over }, { permissions: RECORD });
      const seat = w.tables.trip_members![0]!;
      const lists = async () => {
        const memberships = await buildTripCompassMembershipProjection(w.client, READER, { roles: ["owner", "member"], now });
        // The rows with their trip inside, as the database joins them.
        const joined = { from: () => ({ select: () => ({ eq: () => ({ in: () => ({ limit: async () => ({ data: [{ ...seat, trips: { ...t, version: 0, created_at: null, destination_country: null } }], error: null }) }) }) }) }) };
        const memberTrips = await buildTripCompassMemberTripsProjection(joined as never, READER, { limit: 20, now });
        assert.ok(memberships.ok && memberTrips.ok, name);
        return {
          map: await loadViewerTripScope(w.client, READER),
          compass: memberships.projection.tripIds,
          feed: memberTrips.projection.memberTrips.map((m) => m.tripId),
          resolver: (await resolveContext(w.client, READER, t.id)).access === "full" ? [t.id] : [],
        };
      };
      const all = (ids: string[]) => ({ map: ids, compass: ids, feed: ids, resolver: ids });
      assert.deepEqual(await lists(), all(stands ? [t.id] : []), name);
      const next = await readViewerNextTrip(w.client, READER);
      assert.equal(next.ok && next.trip, null, `${name}: it is never the next trip`);
      seat.permissions = {};
      assert.deepEqual(await lists(), all([t.id]), `${name}: control, a full place`);
      const theirs = await readViewerNextTrip(w.client, READER);
      assert.equal(theirs.ok && Boolean(theirs.trip), !stands, `${name}: control, a full place`);
    }
  });

  it("is not known to stand when the trip cannot be read", async () => {
    const t = trip({ visibility: "private", status: "completed" }, { permissions: RECORD });
    w.readErrors.trips = { code: "XX000", message: "down" };
    await assert.rejects(requireTripMember(w.client, t.id, READER), { name: "TripAccessUnavailableError" });
    assert.equal(await loadViewerTripScope(w.client, READER), null, "the map says it has no answer");
    assert.equal((await buildTripCompassMembershipProjection(w.client, READER, { roles: ["member"] })).ok, false, "and so does Compass");
    assert.equal((await resolveContext(w.client, READER, t.id)).access, "access_denied");
    await assert.rejects(tripIdsThatStand(w.client, w.tables.trip_members as any), { name: "TripAccessUnavailableError" });
  });
});
