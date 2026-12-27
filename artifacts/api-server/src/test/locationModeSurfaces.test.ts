/**
 * What each location mode of the settings page shows to a SECOND person, on every surface that reads the mode:
 * "Trusted circle" shows strangers nothing, "Live during activity" shows the approximate place only while a trip, an
 * event or a meetup of the person is running, and City only outside of it.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { _clearTestClient } from "../lib/http.js";
import { _clearMapTravelersCache, effectiveDiscoveryVisibility, listMapTravelers } from "../lib/mapTravelers.js";
import { readCircleLocations } from "../lib/circleLocationsRead.js";
import { availabilityWithheldOwners } from "../services/telegraph/availabilityInvisibility.js";
import { readDiscoveryInvisiblePeople } from "../lib/discoveryPeoplePrivacy.js";
import { evaluateSharingGate, publishableInGoodStanding, publishableUserIds } from "../services/airport/LayoverPrivacyGuard.js";
import { whoLetsOthersSee } from "../services/location/locationSharingAllowed.js";
import { effectivePulseVisibility } from "../services/location/LocationPermissionService.js";
import { NotificationPrivacyGuard } from "../services/notifications/NotificationPrivacyGuard.js";
import { loadReachablePeople } from "../services/telegraph/reachablePeopleQuery.js";
import followsRouter from "../routes/follows.js";
import locationPreferencesRouter from "../routes/locationPreferences.js";
import { getCompassProfile } from "../compass/CompassProfileService.js";
import { DISCOVERY_DEFAULT, PULSE_DEFAULT } from "../../../../travel-buddy-standalone/src/lib/locationModeWords.ts";
import { HOST, look, makeWorld, THIRD, VIEWER } from "./helpers/secondPerson.js";

type Row = Record<string, any>;
const at = { lat: 38.7223, lng: -9.1393 };
const HOUR = 3_600_000, DAY = 24 * HOUR;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const onDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

const world = (settings: Row, more: Record<string, Row[]> = {}) => makeWorld({
  user_location_state: [VIEWER, HOST].map((user_id) => ({ user_id, ...at, city: "Lisbon", country: "Portugal", last_known_at: inHours(0), updated_at: inHours(0) })),
  location_preferences: [{ user_id: HOST, sharing_paused: false, trusted_circle_share: false, discovery_visibility: "everyone", pulse_visibility: "everyone", ...settings }],
  circle_invites: [{ owner_id: VIEWER, recipient_id: HOST, status: "accepted" }],
  circle_memberships: [{ user_id: VIEWER, other_id: HOST, status: "accepted" }, { user_id: HOST, other_id: VIEWER, status: "accepted" }],
  ...more,
});
/** The precision on the traveler map, "hidden" without a pin, null when the map refused. */
async function onMap(db: any): Promise<string | null> {
  _clearMapTravelersCache();
  const people = await listMapTravelers(db, { viewerId: VIEWER, ...at, radiusKm: 5, blockedSet: new Set() });
  return people && (people.find((one) => one.id === HOST)?.precision ?? "hidden");
}
async function inCircle(db: any): Promise<number | null> {
  const read = await readCircleLocations(db, VIEWER, { blockedSet: new Set() });
  assert.ok(read.ok);
  return read.locations.find((one) => one.userId === HOST)?.lat ?? null;
}
const nearby = async (db: any) => {
  const read = await loadReachablePeople(db, { viewerId: VIEWER, nowMs: Date.now(),
    resolveRelationship: async () => ({ allowed: true, reason: "circle", relationship_context: "circle", degraded: false }) as any });
  assert.ok(read.ok);
  return read.people.find((one) => one.personId === HOST)?.privacy.proximityPublished ?? false;
};
const cellOf = (lat: number, grid: number) => Math.floor(lat / grid + 1e-9);
afterEach(() => { _clearTestClient(); _clearMapTravelersCache(); });

describe("Trusted circle", () => {
  const trusted = (more: Row = {}, tables: Record<string, Row[]> = {}) => world({ location_mode: "trusted_circle_live", ...more }, tables);

  it("puts nobody on the public map, whatever the row Discovery says", async () => {
    for (const discovery_visibility of ["everyone", null, "city_only", "neighborhood", "venue_tagged", "exact_hidden"]) {
      assert.equal(await onMap(trusted({ discovery_visibility, trusted_circle_share: true })), "hidden", String(discovery_visibility));
    }
  });

  it("gives no distance to the people nearby, and keeps the availability, which is no place", async () => {
    const db = trusted({ trusted_circle_share: true });
    assert.equal(await nearby(world({ location_mode: "nearby" })), true, "the same world in the mode Nearby");
    assert.equal(await nearby(db), false);
    assert.equal((await availabilityWithheldOwners([HOST], db as any))?.has(HOST), false);
  });

  it("names nobody to strangers on a layover or beside a message request; the crew they chose keeps what they share there", async () => {
    const db = trusted();
    for (const read of [await publishableUserIds(db as any, [HOST]), await publishableInGoodStanding(db as any, [HOST])]) {
      assert.deepEqual(read.kind === "read" && read.value, { allowed: [], denied: [HOST] });
    }
    const gate = await evaluateSharingGate(db as any, { userId: HOST });
    assert.deepEqual(gate.kind === "read" && [gate.value.allowed, gate.value.reasons], [false, ["trusted_circle_only"]]);
    assert.equal((await whoLetsOthersSee(db as any, [HOST], "strangers"))?.has(HOST), false);
    assert.equal((await whoLetsOthersSee(db as any, [HOST]))?.has(HOST), true);
    const own = await evaluateSharingGate(db as any, { userId: HOST, seenBy: "chosen" });
    assert.equal(own.kind === "read" && own.value.allowed, true);
  });

  it("sends no notice that they are near", async () => {
    const notice = (db: any) => new NotificationPrivacyGuard(db).sanitise("t", "b", { recipientId: VIEWER, senderId: HOST, category: "location", eventType: "location.nearby_traveler" } as any);
    assert.equal((await notice(world({ location_mode: "nearby" }))).blocked, false);
    assert.equal((await notice(trusted())).blocked, true);
  });

  it("is not found by a search for travelers of a place, but by name", async () => {
    const found = async (db: any, query: string) => ((await look(db, followsRouter, `/users/search?q=u${query}`)).users as Row[]).map((one) => one.id);
    assert.ok((await found(world({ location_mode: "nearby" }), "&city=Lisbon")).includes(HOST));
    for (const place of ["&city=Lisbon", "&country=Portugal"]) {
      const ids = await found(trusted(), place);
      assert.deepEqual([ids.includes(HOST), ids.includes(THIRD)], [false, true], place);
    }
    assert.ok((await found(trusted(), "")).includes(HOST));
    assert.ok(!(await found(world({ location_mode: "nearby", sharing_paused: true }), "&city=Lisbon")).includes(HOST), "nor somebody who paused");
    const db = trusted(); db.unreadable.add("location_preferences");
    assert.ok((await look(db, followsRouter, "/users/search?q=u&city=Lisbon")).error, "unread is refused, not shown");
  });

  it("the circle sees the approximate place only while the switch is on", async () => {
    assert.equal(await inCircle(trusted()), null);
    const lat = await inCircle(trusted({ trusted_circle_share: true }));
    assert.ok(lat !== null && lat !== at.lat);
    assert.equal(cellOf(lat, 0.02), cellOf(at.lat, 0.02), "the approximate cell, not the exact point");
    assert.equal(await inCircle(trusted({ trusted_circle_share: true, sharing_paused: true })), null);
    assert.equal(await inCircle(trusted({ trusted_circle_share: true, discovery_visibility: "nobody" })), null);
  });
});

describe("Live during activity", () => {
  const live = (tables: Record<string, Row[]> = {}, more: Row = {}) => world({ location_mode: "live_during_activity", ...more }, tables);
  const trip = { id: "trip-1", owner_id: THIRD, start_date: onDay(-2), end_date: onDay(2), timezone: null, status: "active" };
  const seat = { trip_id: trip.id, user_id: HOST, role: "member", status: "accepted", permissions: null, trips: trip };
  const event = { id: "event-1", host_id: THIRD, starts_at: inHours(-1), ends_at: inHours(1), state: "open", visibility: "public", circle_id: null, trip_id: null };
  const going = { event_id: event.id, user_id: HOST, status: "going", events: event };
  const attends = { event_id: event.id, user_id: HOST };
  const meetup = { id: "meetup-1", creator_id: THIRD, trip_id: null, circle_owner_id: null, starts_at: inHours(-1), ends_at: inHours(1), status: "confirmed" };
  const invited = { meetup_id: meetup.id, user_id: HOST, status: "going", meetups: meetup };

  it("outside of any activity the person is shown as in City only, also when Discovery says more", async () => {
    assert.equal(await onMap(live()), "city");
    assert.equal(await onMap(live({}, { discovery_visibility: "neighborhood" })), "city");
    assert.equal(await onMap(live({}, { discovery_visibility: "nobody" })), "hidden");
  });

  const running: Array<[string, Record<string, Row[]>]> = [
    ["a trip they are on", { trip_members: [seat] }],
    ["their own trip", { trips: [{ ...trip, owner_id: HOST }] }],
    ["an event they go to", { event_rsvps: [going], event_attendees: [attends] }],
    ["an event without an end that began an hour ago", { event_rsvps: [{ ...going, events: { ...event, ends_at: null } }], event_attendees: [attends] }],
    ["their own event", { events: [{ ...event, host_id: HOST }] }],
    ["a meetup they go to", { meetup_invites: [invited] }],
    ["their own meetup", { meetups: [{ ...meetup, creator_id: HOST }] }],
  ];
  for (const [what, tables] of running) {
    it(`shows the approximate place during ${what}`, async () => {
      assert.equal(await onMap(live(tables)), "area");
      assert.equal(await onMap(live(tables, { discovery_visibility: "city_only" })), "city", "a narrower choice stays");
      assert.equal(await onMap(live(tables, { sharing_paused: true })), "hidden");
    });
  }

  const not: Array<[string, Record<string, Row[]>]> = [
    ["a trip that begins next week", { trip_members: [{ ...seat, trips: { ...trip, start_date: onDay(7), end_date: onDay(9) } }] }],
    ["a trip that is over", { trip_members: [{ ...seat, trips: { ...trip, start_date: onDay(-9), end_date: onDay(-2) } }] }],
    ["a trip without a last day", { trip_members: [{ ...seat, trips: { ...trip, end_date: null } }] }],
    ["a trip that was cancelled", { trip_members: [{ ...seat, trips: { ...trip, status: "cancelled" } }] }],
    ["a trip they are only invited to", { trip_members: [{ ...seat, role: "invited" }] }],
    ["a trip they left", { trip_members: [{ ...seat, status: "left" }] }],
    ["a trip of which they keep only the record", { trip_members: [{ ...seat, permissions: { access: "retained_record_only" } }] }],
    ["a trip across a block with its organizer", { trip_members: [seat], blocks: [{ blocker_id: THIRD, blocked_id: HOST }] }],
    ["somebody else's trip", { trip_members: [{ ...seat, user_id: THIRD }], trips: [trip] }],
    ["an event that begins later", { event_rsvps: [{ ...going, events: { ...event, starts_at: inHours(1), ends_at: inHours(2) } }], event_attendees: [attends] }],
    ["an event that is over", { event_rsvps: [{ ...going, events: { ...event, ends_at: inHours(-0.5) } }], event_attendees: [attends] }],
    ["an event that began yesterday and names no end", { event_rsvps: [{ ...going, events: { ...event, starts_at: inHours(-24), ends_at: null } }], event_attendees: [attends] }],
    ["an event that is cancelled", { event_rsvps: [{ ...going, events: { ...event, state: "cancelled" } }], event_attendees: [attends] }],
    ["an event they might go to", { event_rsvps: [{ ...going, status: "maybe" }], event_attendees: [attends] }],
    ["an event they only wait for", { event_rsvps: [going] }],
    ["an event across a block with its host", { event_rsvps: [going], event_attendees: [attends], blocks: [{ blocker_id: HOST, blocked_id: THIRD }] }],
    ["an event of a circle they are no longer in", { event_rsvps: [{ ...going, events: { ...event, visibility: "circle", circle_id: THIRD } }], event_attendees: [attends] }],
    ["an event of a trip they are no longer on", { event_rsvps: [{ ...going, events: { ...event, visibility: "trip", trip_id: "trip-9" } }], event_attendees: [attends], trips: [{ ...trip, id: "trip-9" }] }],
    ["a meetup that is not confirmed", { meetup_invites: [{ ...invited, meetups: { ...meetup, status: "proposed" } }] }],
    ["a meetup they have not answered", { meetup_invites: [{ ...invited, status: "pending" }] }],
    ["a meetup without a time", { meetup_invites: [{ ...invited, meetups: { ...meetup, starts_at: null, ends_at: null } }] }],
    ["a meetup of a trip they are no longer on", { meetup_invites: [{ ...invited, meetups: { ...meetup, trip_id: "trip-9" } }], trips: [{ ...trip, id: "trip-9" }] }],
  ];
  for (const [what, tables] of not) {
    it(`does not count ${what}`, async () => { assert.equal(await onMap(live(tables)), "city"); });
  }

  it("a source that cannot be read is no activity; the others still count", async () => {
    const tables = { trip_members: [seat], event_rsvps: [going], event_attendees: [attends] };
    const db = live(tables); db.unreadable.add("trip_members"); db.unreadable.add("event_rsvps");
    assert.equal(await onMap(db), "city");
    const one = live(tables); one.unreadable.add("trip_members");
    assert.equal(await onMap(one), "area");
    const blocks = live(tables); blocks.unreadable.add("blocks");
    assert.equal(await onMap(blocks), "city");
  });

  it("holds for the circle too: approximate during an activity, the city outside of it", async () => {
    const quiet = await inCircle(live({}, { trusted_circle_share: true })), busy = await inCircle(live({ trip_members: [seat] }, { trusted_circle_share: true }));
    assert.ok(quiet !== null && busy !== null);
    assert.equal(cellOf(busy, 0.02), cellOf(at.lat, 0.02));
    assert.notEqual(quiet, busy);
  });

  it("a map in the cache lets go of the approximate place when the activity ends", async () => {
    const db = live({ trip_members: [{ ...seat, trips: { ...trip } }] });
    assert.equal(await onMap(db), "area");
    db.tables.trip_members![0]!.trips.end_date = onDay(-2);
    const people = await listMapTravelers(db as any, { viewerId: VIEWER, ...at, radiusKm: 5, blockedSet: new Set() });
    assert.equal(people![0]!.precision, "city");
  });

  it("asks once for a page of people, and not at all when nobody has this mode", async () => {
    const reads = async (people: number, location_mode: string) => {
      const ids = Array.from({ length: people }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
      const db = makeWorld({
        user_location_state: ids.map((user_id) => ({ user_id, ...at, city: "Lisbon", country: "Portugal", last_known_at: inHours(0) })),
        location_preferences: ids.map((user_id) => ({ user_id, location_mode, sharing_paused: false, discovery_visibility: "everyone" })),
      });
      const from = db.from, asked: string[] = [];
      db.from = ((name: string) => { asked.push(name); return from(name); }) as typeof db.from;
      await onMap(db);
      return asked.filter((name) => ["trip_members", "trips", "event_rsvps", "events", "meetup_invites", "meetups"].includes(name)).length;
    };
    assert.equal(await reads(40, "nearby"), 0);
    assert.deepEqual([await reads(1, "live_during_activity"), await reads(40, "live_during_activity")], [6, 6]);
  });
});

it("hides whoever chose Circle or Trip members for Discovery as the page says: from people search and with their availability", async () => {
  for (const discovery_visibility of ["circle", "trip_members", "nobody"]) {
    const db = world({ location_mode: "nearby", discovery_visibility });
    const search = await readDiscoveryInvisiblePeople(db, [HOST], VIEWER);
    assert.equal(search.ok && search.hidden.has(HOST), true, `${discovery_visibility}: people search`);
    assert.equal((await availabilityWithheldOwners([HOST], db as any))?.has(HOST), true, `${discovery_visibility}: availability`);
  }
});

it("Safe Return, which is on for everybody at first, makes nobody cautious: that is a choice of the Compass page", async () => {
  const taste = async (safety_preference: string | undefined, safe_return_enabled: boolean) => {
    const db = world({ location_mode: "city_only", safe_return_enabled }, safety_preference ? { compass_user_preferences: [{ user_id: HOST, safety_preference }] } : {});
    return (await getCompassProfile(db as any, HOST, true)).safetyPreference;
  };
  assert.deepEqual([await taste(undefined, true), await taste("standard", true)], ["standard", "standard"]);
  assert.deepEqual([await taste("cautious", false), await taste("very_safe", false)], ["cautious", "cautious"]);
});

it("a choice that the table does not take yet is refused for good, not to be tried again", async () => {
  const db = world({ location_mode: "nearby" });
  const from = db.from;
  db.from = ((name: string) => {
    const table = from(name);
    return name !== "location_preferences" ? table : new Proxy(table, { get: (at: any, key) => (key === "upsert"
      ? (patch: Row, how?: Row) => ("pulse_visibility" in patch || "discovery_visibility" in patch) && !how?.ignoreDuplicates
        ? Promise.resolve({ data: null, error: { code: "23514", message: "violates check constraint" } }) : at.upsert(patch, how)
      : at[key]) });
  }) as typeof db.from;
  for (const key of ["pulseVisibility", "discoveryVisibility"]) {
    const answer = await look(db, locationPreferencesRouter, "/me/location-preferences", { method: "PATCH", body: { [key]: "neighborhood" } });
    assert.deepEqual([answer.error, answer.retryable ?? false, answer.message], ["choice_not_available_yet", false, "This choice can't be saved yet. Nothing was changed."], key);
  }
});

describe("the page says what the default of a mode does", () => {
  const modes = ["off", "city_only", "nearby", "live_during_activity", "trusted_circle_live"] as const;
  it("in Discovery, as the map decides", () => {
    for (const mode of modes) for (const stored of [null, "everyone"]) {
      const prefs = { location_mode: mode, discovery_visibility: stored }, words = DISCOVERY_DEFAULT[mode];
      const shown = (activityNow: boolean) => { const vis = effectiveDiscoveryVisibility(prefs, { activityNow }); return vis === null ? "no_location" : vis === "city_only" ? "city_only" : "neighborhood"; };
      assert.deepEqual([shown(false), shown(true)], [words.usually, words.duringActivity ?? words.usually], `${mode} ${stored}`);
    }
  });
  it("in Pulse, as a post is stored", () => {
    for (const mode of modes) {
      assert.equal(effectivePulseVisibility({ locationMode: mode, sharingPaused: false, pulseVisibility: null } as any), PULSE_DEFAULT[mode], mode);
    }
  });
});
