/**
 * "Release now? Your post will go public immediately without showing your
 * location." A post that comes out that way (mode `hidden`) tells others neither
 * its venue nor its town nor its country — executed on a real PostgreSQL built
 * from the migration chain, through the routes the app and a shared link call.
 *
 * EVERY ASSERTION READS WHAT SOMEBODY ELSE IS TOLD (CONTRIBUTING.md, "verify the
 * resulting STATE"): every page of `PAGES` is asked by the person who would meet
 * the post there, and the whole answer is searched for the names of the place.
 * The control asks the same pages about a post that shows its town ("City only")
 * and says which of them name it, so that a page that never could does not pass
 * for one that keeps quiet.
 *
 * All names are invented, except that stamps need a real country, and the point
 * is in open ocean.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import { logger } from "../../lib/logger.js";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, watchRequests, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import airportRouter from "../../routes/airport.js";
import compassRouter from "../../routes/compass.js";
import discoverySearchRouter from "../../routes/discoverySearch.js";
import featuredRouter from "../../routes/featured.js";
import hashtagsRouter from "../../routes/hashtags.js";
import mediaActionsRouter from "../../routes/mediaActions.js";
import mediaFeedRouter from "../../routes/mediaFeed.js";
import mediaWorldRouter from "../../routes/mediaWorld.js";
import passportRouter from "../../routes/passport.js";
import passportStampsRouter from "../../routes/passportStamps.js";
import postsRouter from "../../routes/posts.js";
import profileTabsRouter from "../../routes/profileTabs.js";
import pulseRouter from "../../routes/pulse.js";
import stampShowcaseRouter from "../../routes/stampShowcase.js";
import stampsRouter from "../../routes/stamps.js";
import wallRouter from "../../routes/wall.js";
import wellKnownShareRouter from "../../routes/wellKnownShare.js";
import { getPopularCities } from "../../lib/popularCities.js"; import { PRIVACY_THRESHOLD_V1 } from "../../lib/intelContracts.js";

const TOWN = "Testhaven", VENUE = "Lantern Kiosk", COUNTRY = "Portugal", CAPTION = "paper lantern drift", TAG = "lanterndrift";
const POINT = { lat: -31.246813, lng: -98.135792 };

describe("a post that is released without its location", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, quiet: ReturnType<typeof watchRequests>, server: Server, base: string;
  let author: PressedUser, follower: PressedUser, stranger: PressedUser, crew: PressedUser, friend: PressedUser, tripId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    [author, follower, stranger, crew, friend] = [await db.seedUser("town-author"), await db.seedUser("town-follower"), await db.seedUser("town-stranger"), await db.seedUser("town-crew"), await db.seedUser("town-friend")];
    tripId = randomUUID();
    await db.exec(
      `UPDATE public.profiles SET username = handle, account_status = 'active' WHERE id IN (${[author, follower, stranger, crew, friend].map((one) => lit(one.id)).join(",")});
       UPDATE public.profiles SET current_city = ${lit(TOWN)} WHERE id = ${lit(stranger.id)};
       INSERT INTO public.user_location_state(user_id, city, country, source, permission_status) VALUES (${lit(stranger.id)}, ${lit(TOWN)}, ${lit(COUNTRY)}, 'gps', 'granted');
       INSERT INTO public.user_follows(follower_id, following_id) VALUES (${lit(follower.id)}, ${lit(author.id)}), (${lit(stranger.id)}, ${lit(friend.id)});
       INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', 'Elsewhere', 'Nowhere');
       INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(tripId)}, ${lit(crew.id)}, 'member', 'accepted') ON CONFLICT DO NOTHING;
       INSERT INTO public.hashtags(slug, name, usage_count) VALUES ('lanternfestival', 'lanternfestival', 1000000) ON CONFLICT (slug) DO NOTHING`, // used more, but nowhere in the town
    );
    await db.setFlags({ wall_enabled: true, wall_discovery_insertions_enabled: true, airport_mode_enabled: true, airport_pulse_enabled: true, COMPASS_ENABLED: true, COMPASS_FEED_ENABLED: true, COMPASS_FALLBACK_MODE_ENABLED: false });
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [
      postsRouter, profileTabsRouter, passportRouter, passportStampsRouter, stampsRouter, stampShowcaseRouter, mediaWorldRouter, mediaActionsRouter, mediaFeedRouter,
      hashtagsRouter, pulseRouter, wallRouter, discoverySearchRouter, compassRouter, airportRouter, featuredRouter,
    ]) app.use(router);
    app.use("/site", wellKnownShareRouter); // a shared link opens the website, not the API
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // Also what a route leaves running after it answered.
    const rest = (db.client as any).rest, engine = { request: rest.fetch };
    quiet = watchRequests(engine as any);
    rest.fetch = (...args: unknown[]) => (engine.request as any)(...args);
  });

  after(async () => {
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
    _setTestClient(null, false);
    await db?.close();
  });

  beforeEach(nothingPosted);
  async function nothingPosted(): Promise<void> {
    await quiet();
    await db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER;
      DELETE FROM public.portava_featured; DELETE FROM public.posts; DELETE FROM public.hashtag_usage; DELETE FROM public.compass_feed_cache;
      DELETE FROM public.user_stamps; DELETE FROM public.passport_stamps; DELETE FROM public.stamp_award_events; DELETE FROM public.notifications;
      INSERT INTO public.posts(author_id, content, visibility, status, post_status) SELECT ${lit(friend.id)}, 'somebody else, ' || n, 'public', 'active', 'published' FROM generate_series(1, 4) n`); // the Wall puts a suggestion only among posts of people one follows
  }

  async function ask(who: PressedUser | null, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
    _resetRateLimit();
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  }
  async function call(who: PressedUser, method: string, path: string, body: unknown, expected: number): Promise<any> {
    const { status, text } = await ask(who, method, path, body);
    assert.equal(status, expected, text);
    await quiet();
    return text ? JSON.parse(text) : null;
  }

  /** A post with a photo, as the composer sends it; the author's phone was at the place. It waits until its author has left. */
  async function post(over: Record<string, unknown> = {}): Promise<string> {
    const made = await call(author, "POST", "/posts", {
      content: `${CAPTION} #${TAG}`, visibility: "public", mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`], mediaType: "image/jpeg", addToPassport: true, category: "event",
      locationName: VENUE, locationCity: TOWN, locationCountry: COUNTRY, locationLat: POINT.lat, locationLng: POINT.lng,
      locationSource: "gps", userGpsLat: POINT.lat, userGpsLng: POINT.lng, locationPrivacyMode: "delayed_until_exit", ...over,
    }, 201);
    // The photo carries a stamp of the town, and the team chose the post for "Featured".
    await db.exec(`UPDATE public.post_media SET stamp_overlay = ${lit(JSON.stringify({ label: TOWN, city: TOWN, country: COUNTRY }))}::jsonb, moderation_status = 'approved', processing_status = 'ready' WHERE post_id = ${lit(made.id)};
      INSERT INTO public.portava_featured(post_id, category, status, featured_at) VALUES (${lit(made.id)}, 'best_video', 'live', now())`);
    return made.id;
  }
  const withoutLocation = (id: string) => call(author, "POST", `/posts/${id}/publish-now-without-location`, undefined, 200);
  const townOnly = (id: string) => call(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "city_only" }, 200);

  type Page = [name: string, who: () => PressedUser | null, path: (id: string) => string, lists?: (answer: any) => boolean];
  const nobody = () => null, a = { stranger: () => stranger, follower: () => follower, crew: () => crew };
  /** Every page on which somebody else can meet the post, asked by the person who would. */
  const PAGES: Page[] = [
    ["the post itself", a.stranger, (id) => `/posts/${id}`],
    ["the link to it, without a sign-in", nobody, (id) => `/site/posts/${id}`],
    ["the feed for everybody", a.stranger, () => "/posts?feed=global"],
    ["the feed of the author's followers", a.follower, () => "/posts?feed=following"],
    ["Pulse", a.stranger, () => "/pulse"],
    ["Pulse, of people one follows", a.follower, () => "/pulse?tab=crew"],
    ["the Wall of a follower", a.follower, () => "/wall?mode=following"],
    ["the Wall, chosen for a stranger", a.stranger, () => "/wall?mode=for_you"],
    ["the Wall, chosen for a follower", a.follower, () => "/wall?mode=for_you"],
    ["Compass", a.stranger, () => "/compass/feed"],
    ["what Compass loads first", a.stranger, () => "/compass/frontload"],
    ["the photos of Media", a.stranger, () => "/media/feed?mode=grid&filter=all"],
    ["the photos of people one follows", a.follower, () => "/media/feed?mode=grid&filter=following"],
    ["the photo itself", a.stranger, (id) => `/media/${id}`],
    ["what can be done with the photo", a.stranger, (id) => `/media/${id}/actions`],
    ["the world of Media", a.stranger, () => "/media/world"],
    ["the people of Media", a.follower, () => "/media/people"],
    ["the search of Media", a.stranger, () => "/media/search?q=paper%20lantern"],
    ["the search", a.stranger, () => "/discovery/search?q=paper%20lantern"],
    ["the author's posts", a.stranger, () => `/users/${author.handle}/posts`],
    ["the author's posts, without a sign-in", nobody, () => `/users/${author.handle}/posts`],
    ["the passport's postcards", a.stranger, () => `/users/${author.handle}/passport/postcards`],
    ["the passport's postcards, without a sign-in", nobody, () => `/users/${author.handle}/passport/postcards`],
    ["the passport", nobody, () => `/users/${author.handle}/passport`],
    ["the whole passport", nobody, () => `/passport/${author.id}/projection`],
    ["the stamps", nobody, () => `/users/${author.handle}/passport/stamps`],
    ["the stamps of the profile", nobody, () => `/users/${author.handle}/stamps`],
    ["the stamps by name", nobody, () => `/stamps/profile/${author.handle}`],
    ["the stamps by id", a.stranger, () => `/stamps/user/${author.id}`],
    ["the showcase", a.stranger, () => `/users/${author.handle}/stamp-showcase`],
    ["the journeys", nobody, () => `/passport/${author.id}/journeys`],
    ["what one has in common", a.stranger, () => `/passport/${author.id}/shared-context`],
    ["the featured posts, without a sign-in", nobody, () => "/featured"],
    ["the hashtag", a.stranger, () => `/hashtags/${TAG}`],
    ["the posts of the hashtag", a.stranger, () => `/hashtags/${TAG}/feed`],
  ];
  /** Lists that are chosen by the town: to be on one names it. */
  const LISTS_OF_THE_TOWN: Page[] = [
    ["Pulse of the airport's town", a.stranger, () => `/pulse?tab=airport&airportCity=${TOWN}`],
    ["the guide of the town", a.stranger, () => `/pulse?scope=destination&city=${TOWN}`],
    ["posts with a known town", a.stranger, () => "/pulse?tab=city"],
    ["the airport", a.stranger, () => `/airport/pulse?city=${TOWN}`],
    ["the hashtag in the town", a.stranger, () => `/hashtags/${TAG}/feed?scope=city&city=${TOWN}`],
    ["the hashtags that are popular in the town", a.stranger, () => `/hashtags/trending?scope=city&city_id=${TOWN}`, (list) => list.scope === "city" && list.trending.some((one: any) => one.slug === TAG)],
    ["the hashtags that are suggested first in the town", a.stranger, () => `/hashtags/suggestions?q=lantern&city=${TOWN}`, (list) => list.suggestions[0].slug === TAG],
    ["the photos of the town",a.stranger, () => `/media/world?city=${TOWN}`, (world) => world.totalPerspectives > 0],
    ["the photos of the town, searched", a.stranger, () => `/media/search?city=${TOWN}`],
    ["the map of the town", a.stranger, () => `/media/map?city=${TOWN}`, (map) => map.totalPerspectives > 0],
    ["what Compass loads first about the town", a.stranger, () => "/compass/frontload", (first) => first.tier1.find((part: any) => part.type === "city_pulse_preview").data.some((one: any) => one.content.includes(CAPTION))],
  ];

  /** The trip's own page shows only what was posted on the trip; the feeds for everybody only what was not. */
  const ON_THE_TRIP: Page[] = [
    ["the trip, for its crew", a.crew, () => `/trips/${tripId}/posts`],
    ["the trip, for a stranger", a.stranger, () => `/trips/${tripId}/posts`],
    ["the post itself", a.stranger, (id) => `/posts/${id}`],
    ["Pulse, on trips", a.stranger, () => "/pulse?tab=trip"],
  ];
  const names = (pages: Page[]) => pages.map(([name]) => name);

  async function answer([name, who, path]: Page, id: string): Promise<string> {
    const { status, text } = await ask(who(), "GET", path(id));
    assert.equal(status, 200, `${name} answered ${status}: ${text.slice(0, 300)}`);
    return text;
  }
  /** Those of these pages whose answer names the place, in any way. */
  async function thatName(pages: Page[], id: string): Promise<string[]> {
    const found: string[] = [];
    for (const page of pages) {
      const text = (await answer(page, id)).toLowerCase();
      if ([TOWN, VENUE, COUNTRY].some((word) => text.includes(word.toLowerCase()))) found.push(page[0]);
    }
    return found;
  }
  /** The lists of the town that have the post. */
  async function thatListIt(id: string): Promise<string[]> {
    const found: string[] = [];
    for (const page of LISTS_OF_THE_TOWN) {
      const text = await answer(page, id), lists = page[3];
      if (lists ? lists(JSON.parse(text)) : text.includes(id)) found.push(page[0]);
    }
    return found;
  }
  async function assertNobodyLearnsWhere(id: string, how: string): Promise<void> {
    assert.deepEqual({ namedOn: await thatName(PAGES, id), listedBy: await thatListIt(id) }, { namedOn: [], listedBy: [] }, how);
  }
  /** The author has the whole place, on the post and in their passport. "Release now" takes it off the post; the card in their passport keeps it. */
  async function assertTheAuthorKeepsIt(id: string, onThePost = true): Promise<void> {
    const own = await call(author, "GET", `/posts/${id}`, undefined, 200);
    assert.deepEqual([own.location_name, own.location_city, own.location_country], onThePost ? [VENUE, TOWN, COUNTRY] : [null, null, null]);
    assert.equal(own.media[0].stamp_overlay.city, TOWN);
    for (const path of ["/me/passport/postcards", `/users/${author.handle}/passport/postcards`]) {
      const card = (await call(author, "GET", path, undefined, 200)).postcards.find((one: any) => one.postId === id);
      assert.deepEqual([card.locationName, card.locationCity, card.locationCountry], [VENUE, TOWN, COUNTRY], path);
    }
    const [listed] = (await call(author, "GET", `/users/${author.handle}/posts`, undefined, 200)).items;
    assert.deepEqual([listed.locationCity, listed.locationCountry], onThePost ? [TOWN, COUNTRY] : [null, null]);
  }
  const stampedTowns = async () => (await db.query<{ city: string }>(`SELECT city FROM public.passport_stamps WHERE user_id = ${lit(author.id)} AND stamp_type = 'city'`)).map((row) => row.city);

  // ── the control ────────────────────────────────────────────────────────────

  it("CONTROL: a post that shows its town (\"City only\") names it on these pages, and is on every list of the town", async () => {
    const id = await post();
    await townOnly(id);
    // The others can meet the post but never say where it was: the shared link, the stamps that only count, the search.
    const NAME_NO_TOWN = [
      "the link to it, without a sign-in", "the Wall of a follower", "the Wall, chosen for a follower", "the search", "the passport", "the stamps by name", "the stamps by id",
      "the showcase", "the journeys", "what one has in common", "the posts of the hashtag",
    ];
    assert.deepEqual(await thatName(PAGES, id), names(PAGES).filter((name) => !NAME_NO_TOWN.includes(name)));
    assert.deepEqual(await thatListIt(id), names(LISTS_OF_THE_TOWN));
    assert.deepEqual(await stampedTowns(), [TOWN.toLowerCase()]);
    await assertTheAuthorKeepsIt(id);
    await nothingPosted();
    const onTrip = await post({ tripId });
    await townOnly(onTrip);
    assert.deepEqual(await thatName(ON_THE_TRIP, onTrip), names(ON_THE_TRIP));
  });

  // ── the promise ────────────────────────────────────────────────────────────

  it("\"Release now\" tells nobody where it was; the author keeps it in their own passport", async () => {
    const id = await post();
    await withoutLocation(id);
    await assertNobodyLearnsWhere(id, "released without location");
    assert.ok((await answer(PAGES[0]!, id)).includes(CAPTION), "the post itself is out");
    await assertTheAuthorKeepsIt(id, false);
    // The hashtag counts for no town: not on its page, nor in what is popular in one.
    assert.deepEqual(await db.query(`SELECT city, country FROM public.hashtag_usage WHERE source_id = ${lit(id)}`), [{ city: null, country: null }]);
    await nothingPosted();
    const onTrip = await post({ tripId });
    await withoutLocation(onTrip);
    assert.deepEqual(await thatName(ON_THE_TRIP, onTrip), []);
  });

  it("nor does one that was written with \"Hidden\", which is out at once", async () => {
    const id = await post({ locationPrivacyMode: "hidden" });
    // The composer's place may be one that the app knows; its page would name the town.
    const place = randomUUID();
    await db.exec(`INSERT INTO public.places(id, name, normalized_name, city, latitude, longitude) VALUES (${lit(place)}, ${lit(VENUE)}, 'lantern kiosk', ${lit(TOWN)}, ${POINT.lat}, ${POINT.lng});
      UPDATE public.posts SET canonical_place_id = ${lit(place)} WHERE id = ${lit(id)}`);
    try {
      await assertNobodyLearnsWhere(id, "written with Hidden");
      await assertTheAuthorKeepsIt(id);
    } finally {
      await db.exec(`UPDATE public.posts SET canonical_place_id = NULL WHERE id = ${lit(id)}; DELETE FROM public.places WHERE id = ${lit(place)}`);
    }
  });

  it("in the simple feed of Compass, a verified post of the town is listed by it only while it shows it", async () => {
    await db.setFlag("COMPASS_FALLBACK_MODE_ENABLED", true);
    try {
      const events = async () => (await call(stranger, "GET", "/compass/feed", undefined, 200)).sections.flatMap((part: any) => part.items).filter((one: any) => one.type === "event").map((one: any) => one.id);
      const shown = await post();
      await townOnly(shown);
      assert.deepEqual(await events(), [shown]);
      await nothingPosted();
      await post({ locationPrivacyMode: "hidden" });
      assert.deepEqual(await events(), []);
    } finally { await db.setFlag("COMPASS_FALLBACK_MODE_ENABLED", false); }
  });

  it("a town that only such a post tells of does not become a popular one", async () => {
    let limit = 10; // the answer is kept for a while, for each length
    const popular = async () => (await getPopularCities(db.client, { limit: limit++ })).map((place) => place.name);
    // One person too few for the list tell of the town, so the post of the author decides.
    const others: PressedUser[] = [];
    for (let n = 1; n < PRIVACY_THRESHOLD_V1.minUniqueActors; n++) others.push(await db.seedUser(`town-other-${n}`));
    const othersPost = () => db.exec(`INSERT INTO public.posts(author_id, content, visibility, status, post_status, location_city, location_country, location_privacy_mode)
      VALUES ${others.map((one) => `(${lit(one.id)}, 'also there', 'public', 'active', 'published', 'Otherhaven', ${lit(COUNTRY)}, 'city_only')`).join(", ")}`);
    await othersPost();
    assert.ok(!(await popular()).includes("Otherhaven"));
    await townOnly(await post({ locationCity: "Otherhaven" }));
    assert.ok((await popular()).includes("Otherhaven"));
    await nothingPosted();
    await othersPost();
    await post({ locationCity: "Otherhaven", locationPrivacyMode: "hidden" });
    assert.ok(!(await popular()).includes("Otherhaven"));
  });

  // ── the stamp of the town ──────────────────────────────────────────────────

  it("it earns no stamp of the town; another verified post from there, which shows the town, does", async () => {
    for (const over of [{ locationPrivacyMode: "hidden" }, {}]) {
      const id = await post(over);
      if (!("locationPrivacyMode" in over)) await withoutLocation(id);
      assert.deepEqual(await stampedTowns(), []);
    }
    await townOnly(await post());
    assert.deepEqual(await stampedTowns(), [TOWN.toLowerCase()]);
  });

  it("what an older server wrote about such a post is not told either: its stamp and the town of its hashtag", async () => {
    const id = await post({ locationPrivacyMode: "hidden" });
    await db.exec(`INSERT INTO public.user_stamps(user_id, stamp_definition_id, source_type, source_id, city, country, visibility, display_on_passport)
        SELECT ${lit(author.id)}, id, 'posts', ${lit(id)}, ${lit(TOWN)}, ${lit(COUNTRY)}, 'public', true FROM public.stamp_definitions WHERE slug = 'globe_trotter_5';
      UPDATE public.hashtag_usage SET city = ${lit(TOWN)}, country = ${lit(COUNTRY)} WHERE source_id = ${lit(id)}`);
    await assertNobodyLearnsWhere(id, "with an older stamp and hashtag");
    // The same rows do name the town once the post shows it, so the pages were asked for them.
    await db.exec(`UPDATE public.posts SET location_privacy_mode = 'city_only' WHERE id = ${lit(id)}`);
    const told = await thatName(PAGES, id);
    for (const page of ["the stamps by id", "the hashtag"]) assert.ok(told.includes(page), page);
  });

  it("the hashtag of a trip counts for the town of the trip only for whoever may see that town", async () => {
    const where = "Elsewhere", rare = "lanterntrip", people = { owner: author, crew, stranger };
    await db.exec(`INSERT INTO public.hashtags(slug, name, usage_count) VALUES (${lit(rare)}, ${lit(rare)}, 1);
      INSERT INTO public.hashtag_usage(hashtag_id, source_type, source_id, author_id, city) SELECT id, 'trip', ${lit(tripId)}, ${lit(author.id)}, ${lit(where)} FROM public.hashtags WHERE slug = ${lit(rare)}`);
    const DOORS: [path: string, tells: (answer: any) => boolean][] = [
      [`/hashtags/${rare}`, (head) => head.topCity === where],
      [`/hashtags/${rare}/feed?tab=trips&scope=city&city=${where}&limit=1`, (page) => page.items.length > 0 || page.hasMore || page.nextCursor !== null],
      [`/hashtags/trending?scope=city&city_id=${where}`, (list) => list.scope === "city" && list.trending.some((one: any) => one.slug === rare)],
      [`/hashtags/suggestions?q=lantern&city=${where}`, (list) => list.suggestions[0].slug === rare],
    ];
    try {
      for (const [visibility, shown, told] of [["public", true, ["owner", "crew", "stranger"]], ["public", false, ["owner", "crew"]], ["private", true, ["owner", "crew"]]] as const) {
        await db.exec(`UPDATE public.trips SET visibility = ${lit(visibility)}, show_destination_city = ${shown} WHERE id = ${lit(tripId)}`);
        for (const [path, tells] of DOORS) {
          const by: string[] = [];
          for (const [name, who] of Object.entries(people)) if (tells(await call(who, "GET", path, undefined, 200))) by.push(name);
          assert.deepEqual(by, told, `${path}, ${visibility}, town ${shown ? "shown" : "not shown"}`);
        }
      }
    } finally {
      await db.exec(`UPDATE public.trips SET visibility = 'private', show_destination_city = true WHERE id = ${lit(tripId)}; DELETE FROM public.hashtags WHERE slug = ${lit(rare)}`);
    }
  });
});
