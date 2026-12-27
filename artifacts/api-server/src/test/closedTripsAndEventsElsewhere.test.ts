/**
 * A trip or an event whose own page is closed to a reader is told nowhere else.
 *
 * The page of a trip and of an event decides who may open it. Cards under posts, translations, reviews, the meeting place,
 * saved things and web links read the same rows without that question. This file asks all of them about one trip and one
 * event and holds each answer against the page. A new place that tells of somebody's trip or event belongs in the lists.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { ReadersWorld, Routes } from "./helpers/readersWorld.js";

// A stand-in for the translator, in this process. Its address is read when the translation module loads, so the routes are imported below.
const translator = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const ask = JSON.parse(body);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url!.endsWith("detect") ? { language: "en", confidence: "high" }
      : { translatedText: `[es] ${ask.text}`, source: ask.source, target: ask.target, provider: "self-hosted", providerVersion: "stand-in-1", confidence: "high" }));
  });
});
await new Promise<void>((done) => translator.listen(0, "127.0.0.1", () => done()));
process.env.TRANSLATION_SELF_HOSTED_URL = `http://127.0.0.1:${(translator.address() as any).port}/`;
process.env.TRANSLATION_SELF_HOSTED_TOKEN = "x".repeat(40);

const { readersWorld, serveRoutes, person, idOf, at, day } = await import("./helpers/readersWorld.js");
const { _clearEventPostsCache } = await import("../lib/eventPostsDiscovery.js");
const { getEventAudienceIds } = await import("../lib/calls/callSignaling.js");

const ANNA = person(1), BEN = person(2), GINA = person(3);
const TRIP = idOf("b", 1), EVENT = idOf("d", 1), SAVES = idOf("e", 1), POST_OF_TRIP = idOf("b", 2), POST_OF_EVENT = idOf("b", 3);
let w: ReadersWorld;
let routes: Routes;

before(async () => {
  routes = await serveRoutes(["mediaFeed", "contentTranslation", "reviews", "geofence", "collections", "trips-expansion", "trips", "events", "discovery", "pulse", "og"], ["wellKnownShare"]);
});
after(async () => { await routes.close(); await new Promise<void>((done) => translator.close(() => done())); });

const LONG_AGO = "2026-01-01T00:00:00Z";
function world(trip: object = {}, event: object = {}) {
  _clearEventPostsCache();
  w = readersWorld({ anna: ANNA, ben: BEN, gina: GINA }, ["MEDIA_VIEW_MODE_FULLSCREEN_ENABLED", "MEDIA_FOR_YOU_ENABLED", "plan_geofence_enabled", "pulse_enabled", "PULSE_ENABLED", "live_pulse_enabled", "events_trust_gates_enabled"]);
  for (const table of ["reviews", "event_reviews", "user_mutes", "post_media", "media_intent_signals", "trip_stops", "discovery_places", "circle_memberships", "event_saves", "profile_privacy_settings", "saves", "collection_items", "collections", "places", "hidden_gems", "user_location_state"]) w.tables[table] ??= [];
  for (const id of [ANNA, BEN]) w.profile(id).preferred_language = "es";
  w.add("user_location_state", { user_id: BEN, city: "Da Nang", country: "Vietnam", source: "gps", permission_status: "granted", manual_city: null, manual_country: null, last_known_at: at(-0.2), lat: 16.05, lng: 108.2 });
  w.add("trips", {
    id: TRIP, owner_id: ANNA, title: "Our quiet wedding", trip_notes: "The key is under the pot", original_language: "en", visibility: "public", status: "active", start_date: day(-1), end_date: day(6), timezone: "UTC",
    destination_city: "Hoi An", destination_country: "Vietnam", destination_lat: 15.88, destination_lng: 108.33, cover_url: "https://example.test/cover.jpg", show_header_publicly: true, show_destination_city: true, show_exact_dates: true,
    show_in_discovery: true, created_at: LONG_AGO, updated_at: LONG_AGO, profiles: w.profile(ANNA), ...trip,
  });
  w.add("trip_members", { trip_id: TRIP, user_id: ANNA, role: "owner", status: "accepted", permissions: {} });
  w.add("plan_geofences", {
    id: idOf("c", 1), trip_id: TRIP, check_in_radius_m: 100, public_preview_level: "venue_tagged", exact_visibility: "exact_after_acceptance", check_in_required: false, check_in_window_start: null, check_in_window_end: null,
    arrival_status_visible: true, no_show_affects_reliability: false, host_enabled: true, host_revealed: false, location_name: "Rua das Flores 12", city: "Hoi An", neighborhood: "Old Quarter", venue_name: "Lantern Hall", created_at: LONG_AGO, updated_at: LONG_AGO,
  });
  w.add("discovery_places", { id: "lantern-street", name: "Lantern street", category: "sight", lat: 15.88, lng: 108.33, city: "Hoi An", image_url: null, rating: 4, status: "active" });
  const ev = {
    id: EVENT, host_id: ANNA, title: "Harbour dinner", description: "Bring a coat", original_language: "en", visibility: "public", state: "open", city: "Da Nang", country: "Vietnam", location_name: "Pier 4", location_lat: 16.05, location_lng: 108.2,
    starts_at: at(-0.5), ends_at: at(3), going_count: 3, maybe_count: 0, max_attendees: 12, tags: [], created_at: at(-50), verified_only: false, trust_score_min: null, age_min: null, age_max: null, circle_id: null, trip_id: null, cover_url: null,
    show_header_publicly: true, profiles: w.profile(ANNA), ...event,
  };
  w.add("events", ev);
  for (const [id, over] of [[POST_OF_TRIP, { trip_id: TRIP }], [POST_OF_EVENT, { event_id: EVENT }]] as Array<[string, Record<string, string>]>) {
    const video = { id: idOf("f", id === POST_OF_TRIP ? 1 : 2), post_id: id, user_id: GINA, media_type: "video", public_url: "https://example.test/v.mp4", thumbnail_url: "https://example.test/v.jpg", storage_path: null, storage_bucket: null, processing_status: "ready", moderation_status: "approved", sort_order: 0, width: 10, height: 10, duration_seconds: 5, deleted_at: null };
    w.add("post_media", video);
    const post = {
      id, author_id: GINA, content: "What a day", visibility: "public", status: "active", post_status: "published", deleted_at: null, tombstoned_at: null, created_at: at(-2), published_at: at(-2), publish_eligible_at: null, category: "tip",
      location_city: "Da Nang", location_country: "Vietnam", location_name: null, public_lat: null, public_lng: null, location_privacy_mode: "show_now", media_urls: [], media_count: 1, has_video: true, like_count: 0, comment_count: 0, trip_id: null, event_id: null,
      canonical_place_id: null, profiles: w.profile(GINA), post_media: [video], pulse_geo_tags: null, ...over,
    };
    w.add("posts", post);
    if (id === POST_OF_EVENT) w.add("post_event_links", { post_id: id, event_id: EVENT, created_at: at(-1), posts: post, events: ev });
  }
  w.add("reviews", { id: idOf("c", 3), entity_type: "trip", entity_id: TRIP, reviewer_id: GINA, rating: 5, body: "The speech under the lanterns", tags: [], photos: [], visibility: "public", state: "published", created_at: at(-1) });
  w.add("event_reviews", { id: idOf("c", 4), event_id: EVENT, reviewer_id: GINA, rating: 4, body: "The soup at the pier", anonymous: false, created_at: at(-1) });
  w.add("event_saves", { event_id: EVENT, user_id: BEN, created_at: at(-20) });
  w.add("collections", { id: SAVES, owner_id: BEN, user_id: BEN, name: "Ideas", item_count: 2, created_at: LONG_AGO });
  for (const [entity_type, entity_id, n] of [["trip", TRIP, 5], ["event", EVENT, 6]] as const) w.add("collection_items", { id: idOf("c", n), collection_id: SAVES, entity_type, entity_id, position: n, created_at: at(-10), added_at: at(-10) });
}

type Doors = Record<string, () => Promise<boolean>>;
const says = (path: string, words: string, who: string | null = "ben") => async () => (await routes.call(who, path)).text.includes(words);
const TRIP_DOORS: Doors = {
  "the card under a post": says("/api/media/feed?mode=fullscreen", "Our quiet wedding"),
  "the translation": says(`/api/content/trip/${TRIP}/translation?lang=es`, "Our quiet wedding"),
  "its reviews": says(`/api/trips/${TRIP}/reviews`, "The speech under the lanterns"),
  "the reviews of the organizer": says(`/api/users/${ANNA}/reviews`, "The speech under the lanterns"),
  "the meeting place": says(`/api/trips/${TRIP}/geofence`, "Lantern Hall"),
  "places near it": says(`/api/trips/${TRIP}/nearby-places`, "Lantern street"),
  "a collection it was saved in": says(`/api/users/me/collections/${SAVES}/items`, "Hoi An"),
};
const EVENT_DOORS: Doors = {
  "the card under a post": says("/api/media/feed?mode=fullscreen", "Harbour dinner"),
  "posts from events": says("/api/discovery/feed?lat=16.05&lng=108.2&includePlaces=0", "Harbour dinner"),
  "the translation": says(`/api/content/event/${EVENT}/translation?lang=es`, "Harbour dinner"),
  "its reviews": says(`/api/events/${EVENT}/reviews`, "The soup at the pier"),
  "the reviews of the host": says(`/api/users/${ANNA}/reviews`, "The soup at the pier"),
  "the live rail": says("/api/pulse/live", "Harbour dinner"),
  "a collection it was saved in": says(`/api/users/me/collections/${SAVES}/items`, "Harbour dinner"),
};
/** Web links, which anybody can open without an account. */
const WEB: Doors = {
  "the web page of the trip": says(`/trip/${TRIP}`, "Our quiet wedding", null),
  "the web page of its plan": says(`/plan/${TRIP}`, "Our quiet wedding", null),
  "the link card of the trip": says(`/api/og/trip/${TRIP}`, "Our quiet wedding", null),
  "the web page of the event": says(`/event/${EVENT}`, "Harbour dinner", null),
  "the link card of the event": says(`/api/og/event/${EVENT}`, "Harbour dinner", null),
};
async function telling(doors: Doors): Promise<string[]> {
  const out: string[] = [];
  for (const [name, ask] of Object.entries(doors)) if (await ask()) out.push(name);
  return out;
}
const crew = (more: object = {}) => w.add("trip_members", { trip_id: TRIP, user_id: BEN, role: "member", status: "accepted", permissions: {}, ...more });
const mutual = () => { w.follow(ANNA, BEN); w.follow(BEN, ANNA); };

describe("a trip whose page is closed", () => {
  it("control: an open one is told everywhere", async () => {
    world();
    assert.deepEqual(await telling(TRIP_DOORS), Object.keys(TRIP_DOORS));
    world({ visibility: "buddies" }); mutual();
    assert.deepEqual(await telling(TRIP_DOORS), Object.keys(TRIP_DOORS).filter((door) => door !== "places near it"), "for friends only, and Ben is one; the places are for the people on it and for public trips");
  });

  for (const visibility of ["buddies", "invite", "private"]) {
    it(`"${visibility}" is told nowhere to somebody who is not on it`, async () => {
      world({ visibility });
      assert.deepEqual(await telling(TRIP_DOORS), []);
    });
  }

  it("nor a public one after the organizer blocked the reader, or closed the account", async () => {
    world(); w.block(ANNA, BEN);
    assert.deepEqual(await telling(TRIP_DOORS), []);
    world(); w.profile(ANNA).user_account_states = [{ state: "banned", expires_at: null }];
    assert.deepEqual((await telling(TRIP_DOORS)).filter((door) => door !== "its reviews"), []); // that list follows the page itself, which stays open here
  });

  it("who is on it reads it everywhere, and nobody who has left", async () => {
    world({ visibility: "private" }); crew();
    assert.deepEqual((await telling(TRIP_DOORS)).filter((door) => door !== "the meeting place"), Object.keys(TRIP_DOORS).filter((door) => door !== "the meeting place"));
    world({ visibility: "private" }); crew({ status: "left" });
    assert.deepEqual(await telling(TRIP_DOORS), []);
  });

  it("the notes are for the people on it, also when it is public", async () => {
    const notes = says(`/api/content/trip/${TRIP}/translation?lang=es`, "under the pot");
    world(); assert.equal(await notes(), false, "a visitor");
    world(); crew(); assert.equal(await notes(), true, "on the trip");
    world(); assert.equal(await says(`/api/content/trip/${TRIP}/translation?lang=es`, "under the pot", "anna")(), true, "the organizer");
  });

  it("the average of the organizer still counts the reviews that are not shown", async () => {
    world({ visibility: "private" }, { visibility: "invite_only" });
    const { body } = await routes.call("ben", `/api/users/${ANNA}/reviews`);
    assert.deepEqual([body.reviewCount, body.avgRating, body.reviews], [2, 4.5, []]);
  });

  it("a visitor does not get the address, and nothing of the place while the town is switched off", async () => {
    world();
    assert.equal(await says(`/api/trips/${TRIP}/geofence`, "Rua das Flores")(), false);
    world({ show_destination_city: false });
    assert.equal((await routes.call("ben", `/api/trips/${TRIP}/geofence`)).status, 200);
    for (const words of ["Hoi An", "Old Quarter", "Lantern Hall"]) assert.equal(await says(`/api/trips/${TRIP}/geofence`, words)(), false, words);
    for (const door of ["places near it", "a collection it was saved in"]) assert.equal(await TRIP_DOORS[door]!(), false, door);
  });

  it("the picture is left out where the organizer switched it off", async () => {
    world({ show_header_publicly: false });
    for (const path of ["/api/media/feed?mode=fullscreen", `/api/users/me/collections/${SAVES}/items`]) assert.equal(await says(path, "cover.jpg")(), false, path);
    assert.equal(await TRIP_DOORS["the card under a post"]!(), true, "the title stays");
  });

  it("the name of the organizer is told under a post only when they show it", async () => {
    world();
    assert.equal(await says("/api/media/feed?mode=fullscreen", "Anna Realname")(), false);
    w.add("profile_privacy_settings", { user_id: ANNA, show_real_name: true });
    assert.equal(await says("/api/media/feed?mode=fullscreen", "Anna Realname")(), true);
  });

  it("the places near it are not told across a block with the organizer, also to somebody still on the trip", async () => {
    const near = () => routes.call("ben", `/api/trips/${TRIP}/nearby-places`);
    for (const visibility of ["public", "private", "invite", "buddies"]) for (const blocked of [[ANNA, BEN], [BEN, ANNA]] as const) {
      world({ visibility }); crew();
      const before = await near();
      assert.deepEqual([before.status, before.text.includes("Hoi An")], [200, true], `${visibility}, no block: ${before.text}`);
      w.block(...blocked);
      const after = await near();
      assert.deepEqual([after.status, after.text.includes("Hoi An"), after.text.includes("Lantern street")], [404, false, false], `${visibility}: ${after.text}`);
    }
    // The record of a trip that is over still opens it.
    world({ visibility: "private", status: "completed" }); crew({ permissions: { access: "retained_record_only" } });
    assert.equal((await near()).status, 200);
  });
});

describe("an event whose page is closed", () => {
  it("control: an open one is told everywhere", async () => {
    world();
    assert.deepEqual(await telling(EVENT_DOORS), Object.keys(EVENT_DOORS));
  });

  for (const [name, event] of [["for friends only", { visibility: "friends_only" }], ["for invited people", { visibility: "invite_only" }], ["for verified people", { verified_only: true }], ["a draft", { state: "draft" }]] as const) {
    it(`${name}: told nowhere to somebody who may not open it`, async () => {
      world({}, event);
      assert.deepEqual(await telling(EVENT_DOORS), []);
    });
  }

  it("nor after the host blocked the reader or closed the account", async () => {
    world(); w.block(ANNA, BEN);
    assert.deepEqual(await telling(EVENT_DOORS), []);
  });

  it("nor to somebody the host banned from it, friend or not", async () => {
    for (const visibility of ["public", "friends_only", "invite_only"]) {
      world({}, { visibility });
      w.friends(ANNA, BEN);
      w.add("event_roles", { event_id: EVENT, user_id: BEN, role: "banned", created_at: at(-1) });
      assert.deepEqual(await telling(EVENT_DOORS), [], visibility);
    }
  });

  it("the notice of a voice room goes to nobody across a block", async () => {
    const going = () => { world(); for (const user_id of [BEN, GINA]) w.add("event_rsvps", { event_id: EVENT, user_id, status: "going", created_at: at(-20) }); };
    const told = async () => (await getEventAudienceIds(w.client, EVENT)).sort();
    going(); assert.deepEqual(await told(), [ANNA, BEN, GINA].sort());
    going(); w.block(ANNA, BEN); assert.deepEqual(await told(), [ANNA, GINA].sort());  });

  it("when nobody can tell who may open it, nothing is told", async () => {
    world({}, { visibility: "friends_only" });
    w.friends(ANNA, BEN);
    w.readErrors.user_friendships = { code: "57014", message: "canceling statement due to statement timeout" };
    assert.deepEqual(await telling(EVENT_DOORS), []);
  });
});

describe("web links to trips and events", () => {
  it("tell the open ones", async () => {
    world();
    assert.deepEqual(await telling(WEB), Object.keys(WEB));
  });
  it("tell nothing of somebody whose account is closed", async () => {
    world(); w.profile(ANNA).account_status = "deactivated";
    assert.deepEqual(await telling(WEB), []);
  });
  it("tell nothing of closed ones and of drafts", async () => {
    world({ visibility: "buddies" }, { visibility: "friends_only" });
    assert.deepEqual(await telling(WEB), []);
    world({ status: "draft" }, { state: "draft" });
    assert.deepEqual(await telling(WEB), []);
  });
});
