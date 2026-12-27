/**
 * A journey on somebody's passport shows the stamps and memories of that trip. It showed them to every reader of the
 * trip: also a stamp marked "Only me", also when the person had closed the shelf or switched "Show stamps" off, and with
 * the time to the minute when the trip does not show its days. The same stamp was left out of the list of stamps
 * right above it.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Row, type Routes } from "./helpers/readersWorld.js";

const ANNA = person(1), BEN = person(2), FRIEND = person(3);
const TRIP = idOf("b", 1), DEFINITION = idOf("b", 2);

let routes: Routes, w: ReadersWorld;
before(async () => { routes = await serveRoutes(["passport"]); });
after(() => routes.close());

function world(stamp: Row = {}, trip: Row = {}): void {
  w = readersWorld({ anna: ANNA, ben: BEN, friend: FRIEND }, ["stamp_system_v2_enabled", "passport_stamps_enabled"]);
  w.friends(ANNA, FRIEND);
  for (const table of ["plan_checkins", "passport_memories", "shared_moments", "shared_moment_memberships", "hidden_gems", "passport_visibility_preferences", "profile_privacy_settings", "passport_postcards"]) w.tables[table] ??= [];
  w.add("trips", {
    id: TRIP, owner_id: ANNA, title: "Three weeks in Vietnam", status: "completed", visibility: "public", destination_city: "Da Nang", destination_country: "Vietnam", start_date: "2026-03-01", end_date: "2026-03-20", timezone: "UTC",
    show_on_profile: true, show_exact_dates: true, show_destination_city: true, created_at: "2026-01-01T00:00:00Z", ...trip,
  });
  w.add("trip_members", { trip_id: TRIP, user_id: ANNA, role: "owner", status: "accepted", permissions: {} });
  w.add("plan_checkins", { trip_id: TRIP, user_id: ANNA, status: "arrived", checked_in_at: "2026-03-05T10:00:00Z" });
  w.add("user_stamps", {
    id: idOf("b", 3), user_id: ANNA, stamp_definition_id: DEFINITION, visibility: "public", is_revoked: false, display_on_passport: true, source_type: "trips", source_id: TRIP, city: "Da Nang", country: "Vietnam",
    earned_at: "2026-03-20T09:15:00Z", created_at: "2026-03-20T09:15:00Z", title_override: null, catalog_id: null, stamp_definitions: { id: DEFINITION, slug: "first_trip_completed", name: "First trip", stamp_type: "trip", rarity: "common", evidences_presence: true }, ...stamp,
  });
  w.add("passport_memories", {
    id: idOf("b", 4), user_id: ANNA, status: "active", title: "The long night", description: null, country: "Vietnam", city: "Da Nang", neighborhood: null, category: "trip", visibility: "public", verification_level: "none", source_type: null, source_id: null,
    photo_url: null, media_type: null, plan_id: null, trip_id: TRIP, place_id: null, suggestion_reason: null, earned_at: "2026-03-07T21:00:00Z", created_at: "2026-03-07T21:00:00Z",
  });
}

/** What hangs on the journey, in the list of journeys and on the card; both must tell the same. */
async function hangsOn(who: string): Promise<{ stamps: string[]; memories: string[]; count: number; times: unknown[] }> {
  const list = (await routes.call(who, `/api/passport/${ANNA}/journeys`)).body.journeys.years.flatMap((y: any) => y.countries).flatMap((c: any) => c.cities).flatMap((c: any) => c.journeys);
  assert.equal(list.length, 1, "the trip itself is open");
  const card = (await routes.call(who, `/api/passport/${ANNA}/projection`)).body.projection.featuredJourney;
  const [here, there] = [list[0], card].map((j) => j && {
    stamps: j.stamps.map((s: any) => s.name), memories: j.memories.map((m: any) => m.title), count: j.stampCount + j.memoryCount, times: [...j.stamps, ...j.memories].map((x: any) => x.earnedAt),
  });
  if (there) assert.deepEqual(there, here);
  return here!;
}

describe("the stamps and memories of a journey", () => {
  it("public ones are shown (control)", async () => {
    world();
    const { stamps, memories, count } = await hangsOn("ben");
    assert.deepEqual([stamps, memories, count], [["First trip"], ["The long night"], 2]);
  });

  it("a stamp is shown to the people chosen for it", async () => {
    world({ visibility: "private" });
    assert.deepEqual((await hangsOn("ben")).stamps, []);
    assert.deepEqual((await hangsOn("friend")).stamps, []);
    assert.deepEqual((await hangsOn("anna")).stamps, ["First trip"]);
    world({ visibility: "friends_only" });
    assert.deepEqual((await hangsOn("ben")).stamps, []);
    assert.deepEqual((await hangsOn("friend")).stamps, ["First trip"]);
  });

  it("a closed shelf is closed here too", async () => {
    world();
    w.add("passport_visibility_preferences", { user_id: ANNA, stamps_visible: "private", memories_visible: "private" });
    const seen = await hangsOn("ben");
    assert.deepEqual([seen.stamps, seen.memories, seen.count], [[], [], 0]);
    assert.equal((await hangsOn("anna")).count, 2);
  });

  it("\"Show stamps\" off", async () => {
    world();
    w.add("profile_privacy_settings", { user_id: ANNA, profile_visibility: "public", show_stamps: false });
    const seen = await hangsOn("ben");
    assert.deepEqual([seen.stamps, seen.memories], [[], ["The long night"]]);
  });

  it("a trip that does not show its days does not tell them through its stamps and memories", async () => {
    world({}, { show_exact_dates: false });
    assert.deepEqual((await hangsOn("ben")).times, [null, null]);
    assert.ok((await hangsOn("anna")).times.every(Boolean));
  });
});
