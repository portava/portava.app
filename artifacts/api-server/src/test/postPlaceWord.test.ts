/**
 * "Pulse posts" on the location settings page: what each choice promises, and
 * what somebody else is told about a post, through the real routes.
 *
 *   No location    "No location info on posts"
 *   Exact hidden   "Location type shown but no specific area"
 *   City only      "Only city name is shown on posts"
 *   Neighborhood   "Neighborhood label shown (no exact address)"
 *   Venue tagged   "Venue name shown if tagged"
 *
 * Every case reads the whole answer that somebody else gets and looks for the
 * names of the place in it. The control asks the same page about "Venue tagged",
 * so that a page which never names a place does not pass for one that keeps quiet.
 *
 * Run: node --import tsx/esm --test src/test/postPlaceWord.test.ts
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type Router } from "express";
import { invalidateFlagsCache } from "../compass/flags.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { runDelayedPostPublisher } from "../lib/delayedPostPublisher.js";
import { getPopularCities } from "../lib/popularCities.js";
import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { postsThatHideTheirTown } from "../services/passport/stampOccurrenceEvidence.js";
import { placeModeOf, PLACE_WORD, postPlaceForViewer } from "../lib/postPlaceWord.js";
import { withPlaceWords, wordInForce } from "../lib/postPlaceWordRead.js";
import { mapPublicPost, postPlaceWithheld, postTownWithheld } from "../lib/postSchemas.js";
import { writePulseGeoTag } from "../services/location/PulseGeoTagService.js";
import airportRouter from "../routes/airport.js";
import postsRouter from "../routes/posts.js";
import profileTabsRouter from "../routes/profileTabs.js";
import pulseRouter from "../routes/pulse.js";
import { HOST, makeWorld, person, VIEWER } from "./helpers/secondPerson.js";

const POST = "00000000-0000-4000-8000-0000000000e1", TRIP = "00000000-0000-4000-8000-0000000000d1", PLACE = "00000000-0000-4000-8000-0000000000f1";
const VENUE = "Lantern Kiosk", DISTRICT = "Harbour Quarter", TOWN = "Testhaven", COUNTRY = "Nowhereland";
type Word = "no_location" | "exact_hidden" | "city_only" | "neighborhood" | "venue_tagged";
type Row = Record<string, any>;
/** What each word lets somebody else read. */
const TOLD: Record<Word, string[]> = {
  no_location: [], exact_hidden: [], city_only: [TOWN, COUNTRY], neighborhood: [DISTRICT, TOWN, COUNTRY], venue_tagged: [VENUE, DISTRICT, TOWN, COUNTRY],
};
const WORDS = Object.keys(TOLD) as Word[];
/** As the settings route stores a choice (lib/locationPreferenceWords). */
const stored = (word: Word) => (word === "no_location" ? "nobody" : word);

const tagOf = (word: string, over: Row = {}) => ({
  post_id: POST, user_id: HOST, location_visibility: word, city: TOWN, district: DISTRICT, country: COUNTRY, country_code: "NL", venue_name: VENUE, hotel_blur_applied: false, ...over,
});
const setting = (over: Row = {}) => ({ user_id: HOST, location_mode: "nearby", sharing_paused: false, pulse_visibility: "everyone", hotel_blur_enabled: true, ...over });

/** One published post with everything a place can be told by, as an older server stored it. Pulse joins the tag to the post; the others do not (`joined: false`). */
function world(o: { tag?: Row | null; setting?: Row | null; post?: Row; joined?: boolean } = {}) {
  const tag = o.tag === undefined ? null : o.tag, at = new Date(Date.now() - 60_000).toISOString();
  const post = {
    id: POST, author_id: HOST, trip_id: null, content: "paper lantern drift", media_urls: [], visibility: "public", status: "active", post_status: "published",
    created_at: at, updated_at: at, published_at: at, deleted_at: null, location_name: VENUE, location_city: TOWN, location_country: COUNTRY, location_source: "gps",
    public_lat: 12.345678, public_lng: 98.765432, public_location_label: VENUE, canonical_place_id: PLACE, location_place_id: "osm-1", location_privacy_mode: "none",
    category: "food", post_media: [], ...(o.joined === false ? {} : { pulse_geo_tags: tag ? [tag] : null, "pulse_geo_tags.location_visibility": tag?.location_visibility }), ...o.post, // the second key: a filter on the joined table
  } as Row;
  const db = makeWorld({
    feature_flags: ["airport_mode_enabled", "airport_pulse_enabled"].map((flag) => ({ flag, enabled: true })),
    profiles: [person(VIEWER), person(HOST)], posts: [{ ...post, profiles: person(HOST) }], pulse_geo_tags: tag ? [tag] : [],
    location_preferences: o.setting ? [o.setting] : [], user_follows: [{ follower_id: VIEWER, following_id: HOST }], user_friendships: [{ user_a: VIEWER, user_b: HOST }],
    trips: [{ id: TRIP, owner_id: VIEWER, status: "active" }], trip_members: [{ trip_id: TRIP, user_id: VIEWER, role: "member", status: "accepted" }],
  });
  (db as any).auth.getUser = async (token: string) => ({ data: { user: { id: token } }, error: null });
  return db;
}

async function ask(db: any, router: Router, path: string, who: string | null): Promise<{ status: number; text: string }> {
  _setTestClient(db, true); invalidateFlagsCache();
  const app = express();
  app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use(router);
  const server = createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, { headers: { connection: "close", ...(who ? { Authorization: `Bearer ${who}` } : {}) } });
    return { status: answer.status, text: await answer.text() };
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
afterEach(() => _clearTestClient());

/** Which of the names of the place stand in an answer, and whether it gives the point. */
const named = (text: string) => [VENUE, DISTRICT, TOWN, COUNTRY].filter((name) => text.includes(name));
const pointed = (text: string) => /12\.345678|98\.765432/.test(text) || text.includes(PLACE);

/** Pages that show the post whatever its place is; and what they name of a place at most. */
const PAGES: Array<[name: string, router: Router, path: string, who: string | null, most: string[], trip?: true]> = [
  ["Pulse, a stranger", pulseRouter, "/pulse", VIEWER, [VENUE, DISTRICT, TOWN, COUNTRY]],
  ["Pulse, a follower's crew tab", pulseRouter, "/pulse?tab=crew", VIEWER, [VENUE, DISTRICT, TOWN, COUNTRY]],
  ["the global feed", postsRouter, "/posts?feed=global", VIEWER, [VENUE, TOWN, COUNTRY]],
  ["the following feed", postsRouter, "/posts?feed=following", VIEWER, [VENUE, TOWN, COUNTRY]],
  ["the post's own page", postsRouter, `/posts/${POST}`, VIEWER, [VENUE, TOWN, COUNTRY]],
  ["the posts of a trip", postsRouter, `/trips/${TRIP}/posts`, VIEWER, [VENUE, TOWN, COUNTRY], true],
  ["the profile, signed in", profileTabsRouter, `/users/${HOST}/posts`, VIEWER, [TOWN, COUNTRY]],
  ["the profile, signed out", profileTabsRouter, `/users/${HOST}/posts`, null, [TOWN, COUNTRY]],
];

describe("what somebody else is told about a post of a person who chose a word", () => {
  for (const [page, router, path, who, most, trip] of PAGES) for (const word of WORDS) {
    it(`${page}: ${word}`, async () => {
      const db = world({ tag: tagOf(word), setting: setting({ pulse_visibility: stored(word) }), post: trip ? { trip_id: TRIP } : {}, joined: router === pulseRouter });
      const { status, text } = await ask(db, router, path, who);
      assert.equal(status, 200, text);
      assert.ok(text.includes("paper lantern drift"), "the post itself is shown");
      const told = named(text);
      assert.deepEqual(told.filter((name) => !TOLD[word].includes(name)), [], `${word} does not allow this`);
      if (word === "venue_tagged") assert.deepEqual(told, most, "the control: this page does name a place that may be named");
      else assert.equal(pointed(text), false, "nor the point or the id of the place");
    });
  }

  it("signed out, Pulse shows nothing at all", async () => {
    assert.equal((await ask(world({ tag: tagOf("venue_tagged") }), pulseRouter, "/pulse", null)).status, 401);
  });

  it("the author still reads their own place, and which word holds for the others", async () => {
    for (const word of WORDS) {
      const db = world({ tag: tagOf(word), setting: setting({ pulse_visibility: stored(word) }) });
      const mine = JSON.parse((await ask(db, pulseRouter, "/pulse", HOST)).text).posts[0];
      assert.deepEqual([mine.locationName, mine.locationCity, mine.locationVisibility], [VENUE, TOWN, word]);
      const own = world({ tag: tagOf(word), setting: setting({ pulse_visibility: stored(word) }), joined: false });
      assert.deepEqual(named((await ask(own, postsRouter, `/posts/${POST}`, HOST)).text), [VENUE, TOWN, COUNTRY]);
    }
  });

  it("an older app that knows no word gets nothing it could show", async () => {
    const db = world({ tag: tagOf("no_location"), setting: setting({ pulse_visibility: "nobody" }) });
    const post = JSON.parse((await ask(db, pulseRouter, "/pulse", VIEWER)).text).posts[0];
    assert.deepEqual([post.locationName, post.locationCity, post.locationCountry, post.locationDistrict, post.venueName, post.canonical_place_id], [null, null, null, null, null, null]);
    assert.equal(post.locationVisibility, "no_location");
  });
});

describe("a post without a place for others is not found by its place", () => {
  const LISTS: Array<[string, Router, string]> = [
    ["Pulse for a destination", pulseRouter, `/pulse?scope=destination&city=${TOWN}`],
    ["Pulse of an airport's town", pulseRouter, `/pulse?tab=airport&airportCity=${TOWN}`],
    ["Pulse, city", pulseRouter, "/pulse?tab=city"], ["Pulse, nearby", pulseRouter, "/pulse?tab=nearby"], ["Pulse, neighborhood", pulseRouter, "/pulse?tab=neighborhood"],
    ["Airport Pulse", airportRouter, `/airport/pulse?city=${TOWN}`],
  ];
  for (const [list, router, path] of LISTS) it(list, async () => {
    for (const word of ["no_location", "exact_hidden"] as const) {
      // Stored as city_only before the person chose: the setting of today holds.
      const { status, text } = await ask(world({ tag: tagOf("city_only"), setting: setting({ pulse_visibility: stored(word) }), joined: router === pulseRouter }), router, path, VIEWER);
      assert.equal(status, 200, text);
      assert.equal(text.includes("paper lantern drift"), false, `${word}: listed because of its place`);
    }
    const shown = await ask(world({ tag: tagOf("venue_tagged"), setting: setting({ pulse_visibility: "venue_tagged" }), joined: router === pulseRouter }), router, path, VIEWER);
    assert.ok(shown.text.includes("paper lantern drift"), "the control: a post that shows its place is listed");
  });
});

describe("which word holds for a post", () => {
  it("what the composer said about one post stays, as long as nobody chose a word in the settings", async () => {
    // "Default (City only)" on the settings page; the composer said "with the place you tagged".
    for (const held of [setting({ pulse_visibility: "everyone" }), null]) for (const tag of [tagOf("city_only"), tagOf("neighborhood"), null]) {
      const post = JSON.parse((await ask(world({ tag, setting: held }), pulseRouter, "/pulse", VIEWER)).text).posts[0];
      assert.deepEqual([post.locationName, post.locationVisibility], [VENUE, "venue_tagged"], "and an app that keeps to the word shows it");
    }
  });
  it("the choice in the composer still holds where it is the narrower one", async () => {
    const db = world({ tag: tagOf("venue_tagged"), setting: setting({ pulse_visibility: "venue_tagged" }), post: { location_privacy_mode: "city_only" } });
    assert.deepEqual(named((await ask(db, pulseRouter, "/pulse", VIEWER)).text), [TOWN, COUNTRY]);
  });
  it("in every other case the narrower of the stored word and today's choice", () => {
    assert.equal(wordInForce([tagOf("venue_tagged")], setting({ pulse_visibility: "nobody" })), "no_location");
    assert.equal(wordInForce([tagOf("no_location")], setting({ pulse_visibility: "venue_tagged" })), "no_location");
    assert.equal(wordInForce([tagOf("exact_hidden")], null), "exact_hidden", "never a default");
    assert.equal(wordInForce([tagOf("city_only"), tagOf("no_location")], null), "no_location", "two tags: the narrower");
    assert.equal(wordInForce([tagOf("neighborhood", { hotel_blur_applied: true })], null), "neighborhood", "near a stay");
    assert.equal(wordInForce([tagOf("city_only", { hotel_blur_applied: true })], null), "city_only", "near a stay");
  });
  it("while sharing is paused or off no place, whatever is stored", () => {
    for (const away of [{ sharing_paused: true }, { location_mode: "off" }]) for (const word of WORDS) {
      assert.equal(wordInForce([tagOf(word)], setting({ ...away, pulse_visibility: "venue_tagged" })), "no_location", word);
    }
  });
  it("without a stored word, or with one nobody knows, the setting of today", () => {
    for (const tags of [[], [tagOf("a_word_from_later")]]) {
      assert.equal(wordInForce(tags, setting({ sharing_paused: true })), "no_location");
      assert.equal(wordInForce(tags, setting({ location_mode: "off" })), "no_location");
      assert.equal(wordInForce(tags, setting({ pulse_visibility: "city_only" })), "city_only");
      assert.equal(wordInForce(tags, setting({ pulse_visibility: "circle" })), "no_location");
      assert.equal(wordInForce(tags, null), null);
    }
  });
  it("what cannot be read shows no place", async () => {
    for (const table of ["pulse_geo_tags", "location_preferences", "compass_user_preferences"]) {
      const db = world({ tag: tagOf("venue_tagged") }); db.unreadable.add(table);
      const [row] = await withPlaceWords(db as any, [{ id: POST, author_id: HOST, location_name: VENUE }], VIEWER);
      assert.equal(mapPublicPost(row).location_name, null, table);
    }
  });
});

describe("the one decision", () => {
  const place = { location_name: VENUE, district: DISTRICT, location_city: TOWN, location_country: COUNTRY, public_lat: 1, public_lng: 2, public_location_label: VENUE, content: "x" };
  it("empties what the word does not allow, coordinates included, and hands the author the very same object", () => {
    for (const word of WORDS) {
      const seen = JSON.stringify(postPlaceForViewer(place, word, false));
      assert.deepEqual(named(seen), TOLD[word]);
      assert.equal(seen.includes('"public_lat":1'), word === "venue_tagged");
      assert.equal(postPlaceForViewer(place, word, true), place);
    }
  });
  it("mapPublicPost and everything built on it keep to the word; the word itself is never served", () => {
    for (const word of WORDS) {
      const row = { ...place, location_privacy_mode: "none", post_status: "published", [PLACE_WORD]: word };
      assert.deepEqual([postPlaceWithheld(row), postTownWithheld(row)], [word !== "venue_tagged", ["no_location", "exact_hidden"].includes(word)]);
      assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(mapPublicPost(row)))).sort(), [...Object.keys(place), "location_privacy_mode", "post_status"].sort());
    }
  });
  it("as a mode, for the readers of Media", () => {
    const as = (mode: string | null, word: Word) => placeModeOf({ location_privacy_mode: mode, post_status: "published", [PLACE_WORD]: word } as any);
    assert.deepEqual(WORDS.map((word) => as("none", word)), ["hidden", "hidden", "city_only", "neighborhood_only", "none"]);
    assert.deepEqual([as("hidden", "venue_tagged"), as("city_only", "neighborhood"), as("delayed_until_exit", "neighborhood")], ["hidden", "city_only", "neighborhood_only"]);
  });
});

describe("what is stored with a new post", () => {
  async function write(pref: Row | null, over: Row = {}) {
    const db = world({ setting: pref });
    await writePulseGeoTag(db as any, { postId: POST, userId: HOST, locationCity: TOWN, locationCountry: COUNTRY, locationDistrict: DISTRICT, venueName: VENUE, ...over });
    return db.tables.pulse_geo_tags![0]!;
  }
  it("only what the chosen word allows", async () => {
    for (const word of WORDS) {
      const row = await write(setting({ pulse_visibility: stored(word) }));
      assert.equal(row.location_visibility, word);
      assert.deepEqual(named(JSON.stringify(row)), TOLD[word]);
    }
  });
  it("near a stay never the venue, and never wider than the person chose", async () => {
    const near = { userGpsLat: 1, userGpsLng: 1 };
    const db = (pref: Row) => { const w = world({ setting: pref }); w.unreadable.add("user_private_stays"); w.unreadable.add("geo_zones"); w.unreadable.add("trip_stays"); return w; };
    const w = db(setting({ pulse_visibility: "exact_hidden" }));
    const from = w.from; (w as any).from = (t: string) => (["pulse_geo_tags", "location_preferences", "compass_user_preferences"].includes(t) ? from(t) : { select() { throw new Error("unread"); } });
    await writePulseGeoTag(w as any, { postId: POST, userId: HOST, locationCity: TOWN, venueName: VENUE, ...near });
    assert.equal(w.tables.pulse_geo_tags![0]!.location_visibility, "exact_hidden");
  });
});

describe("what the server works out from a post for everybody", () => {
  const chosen = (word: Word, post: Row = {}) => world({ tag: tagOf("venue_tagged"), setting: setting({ pulse_visibility: stored(word) }), joined: false, post });

  it("a town does not become popular through a post that names none", async () => {
    let limit = 12; // each length of the list has a cache of its own
    for (const [word, counts] of [["no_location", false], ["exact_hidden", false], ["city_only", true]] as const) {
      const db = chosen(word), own = db.tables.posts![0]!, others = Array.from({ length: PRIVACY_THRESHOLD_V1.minUniqueActors - 1 }, (_, n) => `00000000-0000-4000-8000-0000000001${10 + n}`);
      db.tables.profiles = [HOST, ...others].map((id) => person(id, { user_account_states: [] })); // with these it is one person short of a town that everybody is told of
      db.tables.posts!.push(...others.map((id, n) => ({ ...own, id: `other-${n}`, author_id: id })));
      const cities = await getPopularCities(db as any, { limit: limit++ });
      assert.equal(cities.some((city) => JSON.stringify(city).includes(TOWN)), counts, word);
    }
  });
  // This case used to ask that a word takes the post away as evidence. That was the defect: it removed towns from the
  // author's OWN Passport. What others see of such a stamp is tested in stampReaderPresenceEvidence.
  it("but it stays the author's evidence for a stamp of its town, unless the post itself hides the place", async () => {
    for (const word of WORDS) for (const mode of ["none", "hidden"]) {
      const { ids, unread } = await postsThatHideTheirTown(chosen(word, { location_privacy_mode: mode }) as any, [POST]);
      assert.deepEqual([ids.has(POST), unread], [mode === "hidden", false], `${word}, ${mode}`);
    }
    const db = chosen("venue_tagged"); db.unreadable.add("posts");
    const unknown = await postsThatHideTheirTown(db as any, [POST]);
    assert.deepEqual([unknown.ids.has(POST), unknown.unread], [true, true], "unreadable is told apart from hidden");
  });
  it("a post that waited goes out without the point, unless the word allows the venue", async () => {
    const waiting = { post_status: "pending_delay", location_privacy_mode: "delayed_until_time", published_at: null, public_lat: null, public_lng: null, original_lat: 12.345678, original_lng: 98.765432,
      publish_eligible_at: new Date(Date.now() - 60_000).toISOString(), canonical_place_id: null, location_name: null };
    for (const word of WORDS) {
      const db = chosen(word, waiting);
      assert.equal((await runDelayedPostPublisher({ client: db })).published, 1, word);
      assert.equal(db.tables.posts![0]!.public_lat, word === "venue_tagged" ? 12.345678 : null, word);
    }
    const db = chosen("venue_tagged", waiting); db.unreadable.add("location_preferences");
    assert.equal((await runDelayedPostPublisher({ client: db })).published, 0, "what cannot be read: the next tick tries again");
  });
});

describe("every reader that hands out a post with a place asks for the word", () => {
  // A reader that is missing here shows what the settings page says is not shown.
  const READERS = [
    "routes/pulse.ts", "routes/posts.ts", "routes/profileTabs.ts", "routes/airport.ts", "routes/featured.ts", "routes/hashtags.ts", "routes/passport.ts",
    "routes/mediaFeed.ts", "routes/wall.ts", "routes/placeLiving.ts", "routes/placeDays.ts", "routes/placeRecaps.ts", "routes/roamOutings.ts",
    "lib/eventPostsDiscovery.ts", "lib/popularCities.ts", "lib/places/placeCollections.ts", "lib/places/placeCollectionsWorker.ts", "lib/places/placeLivingCommunity.ts",
    "lib/places/placeLivingDedup.ts", "lib/places/postPlace.ts", "lib/postReleaseEffects.ts", "lib/delayedPostPublisher.ts",
    "services/media/MediaProjectionService.ts", "services/trails/TrailService.ts", "services/wall/WallCandidateLoaders.ts", "services/wall/LiveForYouService.ts",
    "services/wall/ContextThreadService.ts", "services/passport/stampPresenceView.ts",
    "compass/CompassItemHydrator.ts", "compass/CompassFrontLoadEngine.ts", "compass/CompassFallbackFeedBuilder.ts", "compass/CompassCardRecheck.ts",
  ];
  for (const file of READERS) it(file, () => {
    assert.match(readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8"), /\bwithPlaceWords(<any>)?\(/);
  });
});
