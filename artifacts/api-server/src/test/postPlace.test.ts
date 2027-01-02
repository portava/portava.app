/**
 * Which posts may put their place on the shared list (lib/places/postPlace) — the
 * rule itself, without a database. src/test/db/postPlacePrivacy.db.test.ts runs
 * it through the routes and reads the tables afterwards.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mayListPlace, resolvePostPlace, showsPlaceToEverybody, syncPostPlace, tagsAVenue, withdrawPostPlace, type PostPlaceRow } from "../lib/places/postPlace.js";
import { runBackfillTick } from "../lib/places/postPlaceBackfillWorker.js";
import { makeFailClosedClient } from "./helpers/failClosedSupabase.js";

const NOW = Date.parse("2026-01-02T12:00:00Z");
const AUTHOR = "a0000000-0000-4000-a000-000000000001";
const POST = "b0000000-0000-4000-a000-000000000001";

const post = (over: Partial<PostPlaceRow> = {}): PostPlaceRow => ({
  id: POST, author_id: AUTHOR, visibility: "public", status: "active", post_status: "published",
  publish_at: null, published_at: null, deleted_at: null, created_at: "2026-01-01T00:00:00Z",
  geo_restriction: null, age_restriction_enabled: false, location_privacy_mode: "none", location_source: "manual",
  location_name: "Lantern Kiosk", location_city: "Testhaven", location_country: "Nowhere",
  location_lat: -31.246813, location_lng: -98.135792, user_gps_lat: null, user_gps_lng: null, canonical_place_id: null, ...over,
});

describe("showsPlaceToEverybody", () => {
  it("yes: a public post that shows its place, at once or since its chosen time", () => {
    assert.equal(showsPlaceToEverybody(post(), NOW), true);
    assert.equal(showsPlaceToEverybody(post({ location_privacy_mode: "delayed_until_time", published_at: "2026-01-02T11:00:00Z" }), NOW), true);
  });

  const no: Array<[string, Partial<PostPlaceRow>]> = [
    ["private", { visibility: "private" }],
    ["for a trip", { visibility: "trip_only" }],
    ["for followers", { visibility: "followers_only" }],
    ["an audience this server does not know", { visibility: "neighbours" }],
    ["held until the author has left", { post_status: "pending_location_exit", location_privacy_mode: "delayed_until_exit" }],
    ["held until a time", { post_status: "pending_delay", location_privacy_mode: "delayed_until_time" }],
    ["a draft", { post_status: "draft" }],
    ["under review", { post_status: "pending_safety_review" }],
    ["scheduled for later", { publish_at: "2026-01-02T13:00:00Z" }],
    ["hidden", { status: "hidden" }],
    ["reported", { status: "reported" }],
    ["deleted", { deleted_at: "2026-01-02T11:00:00Z" }],
    ["location hidden", { location_privacy_mode: "hidden" }],
    ["city only", { location_privacy_mode: "city_only" }],
    ["neighbourhood only", { location_privacy_mode: "neighborhood_only" }],
    ["trusted circle only", { location_privacy_mode: "trusted_circle_only" }],
    ["a location mode this server does not know", { location_privacy_mode: "blurred" }],
    ["for one country", { geo_restriction: "XN" }],
    ["for adults", { age_restriction_enabled: true }],
  ];
  for (const [what, over] of no) it(`no: ${what}`, () => assert.equal(showsPlaceToEverybody(post(over), NOW), false));

  it("yes: 'after I leave', from its release on, also when the post itself only names the city again", () => {
    for (const hoursAgo of [0.1, 23, 25, 1000]) {
      const released = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
      assert.equal(showsPlaceToEverybody(post({ location_privacy_mode: "delayed_until_exit", published_at: released })), true, `${hoursAgo} hours`);
    }
  });
});

describe("tagsAVenue", () => {
  it("a venue, also one that carries the town in its name or is written in another script", () => {
    for (const over of [{}, { location_source: "gps", user_gps_lat: -31.2471, user_gps_lng: -98.135792 }, { location_name: "Testhaven Market Hall, Testhaven" }, { location_name: "灯籠売店", location_city: "試験港" }, { location_city: null, location_country: null }]) assert.equal(tagsAVenue(post(over)), true, JSON.stringify(over));
  });
  it("not the phone's own position, whatever it is called", () => {
    for (const over of [{ location_source: "gps" }, { location_source: "gps", user_gps_lat: -31.246813, user_gps_lng: -98.135792 }, { location_name: "Current Location" }, { location_name: "-31.2468, -98.1358" }, { location_name: null }]) assert.equal(tagsAVenue(post(over)), false, JSON.stringify(over));
  });
  it("not the town itself: 'Use my current location' puts the phone's point behind the town's name", () => {
    for (const over of [{ location_name: "Testhaven, Nowhere" }, { location_name: "City of Testhaven" }, { location_name: "Nowhere" }, { location_name: "試験港", location_city: "試験港" }]) assert.equal(tagsAVenue(post(over)), false, JSON.stringify(over));
  });
});

describe("mayListPlace asks about the author too", () => {
  const db = (profile: Record<string, unknown> | null, error: unknown = null) => {
    const query: any = { select: () => query, eq: () => query, in: () => query, then: (ok: any) => Promise.resolve({ data: error ? null : profile ? [profile] : [], error }).then(ok) };
    return { from: () => query };
  };
  const open = { id: AUTHOR, is_private: false, account_status: "active", user_account_states: [] };

  it("an open account's post may", async () => assert.equal(await mayListPlace(db(open), post(), NOW), true));
  it("a private account's public post may not: only followers see it", async () => assert.equal(await mayListPlace(db({ ...open, is_private: true }), post(), NOW), false));
  it("a deactivated or suspended author's may not", async () => {
    assert.equal(await mayListPlace(db({ ...open, account_status: "deactivated" }), post(), NOW), false);
    assert.equal(await mayListPlace(db({ ...open, user_account_states: [{ state: "suspended", expires_at: null }] }), post(), NOW), false);
  });
  it("an author who cannot be read is no answer: neither yes nor no", async () => {
    await assert.rejects(mayListPlace(db(null, { message: "profiles unavailable" }), post(), NOW));
    assert.equal(await mayListPlace(db(open), post({ author_id: null }), NOW), false);
  });
});

describe("a read that fails is not an answer", () => {
  const place = "c0000000-0000-4000-a000-000000000001";
  const rows = () => ({
    feature_flags: [{ flag: "external_places_enabled", enabled: true }],
    posts: [post({ created_at: "2026-01-01T00:00:00Z" })],
    profiles: [{ id: AUTHOR, is_private: false, account_status: "active", user_account_states: [] }],
    places: [], external_place_references: [{ id: "ref-1", provider: "user", provider_place_id: `post:${POST}`, place_id: place }],
  });
  const failing = (table: string) => makeFailClosedClient({ rows: rows(), failOn: (c) => (c.table === table ? { message: `${table} unavailable`, code: "57P01" } : null) });

  it("an unreadable post adds nothing, and is not reported as done", async () => {
    assert.equal(await resolvePostPlace(failing("posts"), POST), null);
    assert.equal((await syncPostPlace(failing("posts"), POST)).ok, false);
  });
  it("'taken away' is not claimed when the reference could not be read, or when nobody could say who else uses the place", async () => {
    assert.equal(await withdrawPostPlace(failing("external_place_references"), POST), false);
    assert.equal(await withdrawPostPlace(failing("reviews"), POST), false);
  });
});

describe("the backfill", () => {
  it("does not even select a post whose location was taken off", async () => {
    const asked: string[] = [];
    const query: any = new Proxy({}, { get: (_t, key) => {
      if (key === "then") return (ok: any) => Promise.resolve({ data: [], error: null }).then(ok);
      return (...args: unknown[]) => { asked.push(`${String(key)}(${args.join(",")})`); return query; };
    } });
    await runBackfillTick({ from: (table: string) => { asked.push(`from(${table})`); return query; } });
    assert.ok(asked.includes("not(location_privacy_mode,eq,hidden)"), asked.join(" "));
  });
});
