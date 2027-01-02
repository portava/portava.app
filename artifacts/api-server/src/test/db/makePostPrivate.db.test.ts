/**
 * "Make private" on a post that is still waiting ("Publish after I leave", or at
 * a chosen time) — executed on a real PostgreSQL built from the migration chain,
 * through the routes the app calls.
 *
 * The button promises: "The post will be saved to your profile but visible only
 * to you." It used to publish the post to its old audience at once.
 *
 * EVERY ASSERTION READS THE RESULT (CONTRIBUTING.md, "verify the resulting
 * STATE"): the stored rows, and what each place in the app then tells other
 * people. `PLACES_THAT_SHOW_IT` is asked in every case; the first test is the
 * control that each of them does show a post that was released to everybody.
 *
 * All names are invented and the point is in open ocean.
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
import postsRouter from "../../routes/posts.js";
import profileTabsRouter from "../../routes/profileTabs.js";
import passportRouter from "../../routes/passport.js";
import mediaFeedRouter from "../../routes/mediaFeed.js";
import hashtagsRouter from "../../routes/hashtags.js";
import pulseRouter from "../../routes/pulse.js";
import wallRouter from "../../routes/wall.js";
import discoverySearchRouter from "../../routes/discoverySearch.js";
import locationRouter from "../../routes/location.js";
import airportRouter from "../../routes/airport.js";
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";
import { authorizeMediaAccess } from "../../lib/mediaAccess.js";

/** What an app that is already installed sends, to the letter. */
const INSTALLED_APP = { locationPrivacyMode: "hidden", publishAfterTime: null };
/** What the app sends now. */
const THIS_APP = { makePrivate: true };

const TOWN = "Testhaven";
const POINT = { lat: -31.246813, lng: -98.135792 };

interface Stored { visibility: string; post_status: string; location_privacy_mode: string; status: string }

describe("\"Make private\" keeps a waiting post to its author", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let quiet: ReturnType<typeof watchRequests>;
  let server: Server;
  let base: string;
  let author: PressedUser;
  let follower: PressedUser;
  let stranger: PressedUser;
  let crew: PressedUser;
  let tripId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("waiting-author");
    follower = await db.seedUser("waiting-follower");
    stranger = await db.seedUser("waiting-stranger");
    crew = await db.seedUser("waiting-crew");
    tripId = randomUUID();
    await db.exec(
      `INSERT INTO public.user_follows(follower_id, following_id) VALUES (${lit(follower.id)}, ${lit(author.id)});
       INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', ${lit(TOWN)}, 'Nowhere');
       INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(tripId)}, ${lit(crew.id)}, 'member', 'accepted') ON CONFLICT DO NOTHING`,
    );
    await db.setFlags({ wall_enabled: true, live_places_enabled: true, place_days_enabled: true, airport_mode_enabled: true, airport_pulse_enabled: true });
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, profileTabsRouter, passportRouter, mediaFeedRouter, hashtagsRouter, pulseRouter, wallRouter, discoverySearchRouter, locationRouter, airportRouter]) app.use(router);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    quiet = requestsOf(db);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false);
    await db?.close();
  });

  beforeEach(async () => {
    await quiet();
    _resetRateLimit();
    await db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER; DELETE FROM public.posts; DELETE FROM public.notifications`);
  });

  /** Every database request of the routes, also those they leave running after they answered. */
  function requestsOf(handle: PressedDb): ReturnType<typeof watchRequests> {
    const rest = (handle.client as any).rest;
    const real = rest.fetch;
    const engine = { request: real };
    const wait = watchRequests(engine as any);
    rest.fetch = (...args: unknown[]) => (engine.request as any)(...args);
    return wait;
  }

  async function ask(who: PressedUser | null, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  }

  async function call(who: PressedUser | null, method: string, path: string, body: unknown, expected: number): Promise<any> {
    const { status, text } = await ask(who, method, path, body);
    assert.equal(status, expected, text);
    return text ? JSON.parse(text) : null;
  }

  /** A post with a photo that waits, as the composer sends it; with "Add to Passport" on, a copy of it lies in the passport. */
  async function waitingPost(over: Record<string, unknown> = {}): Promise<string> {
    const post = await call(author, "POST", "/posts", {
      content: "paper lantern drift #lanterndrift",
      visibility: "public",
      mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`],
      mediaType: "image/jpeg",
      addToPassport: true,
      locationName: "Lantern Kiosk",
      locationCity: TOWN,
      locationCountry: "Nowhere",
      locationLat: POINT.lat,
      locationLng: POINT.lng,
      locationSource: "manual",
      locationPrivacyMode: "delayed_until_exit",
      ...over,
    }, 201);
    await quiet();
    assert.match((await stored(post.id)).post_status, /^pending_/, "the post is waiting");
    return post.id;
  }

  const stored = async (id: string) =>
    (await db.query<Stored>(`SELECT visibility::text, post_status::text, location_privacy_mode::text, status::text FROM public.posts WHERE id = ${lit(id)}`))[0]!;
  const passportCopy = async (id: string) =>
    (await db.query<{ v: string }>(`SELECT visibility::text AS v FROM public.passport_postcards WHERE post_id = ${lit(id)}`)).map((row) => row.v);
  /** May this person be handed the photo's file? */
  async function mayFetchThePhoto(who: PressedUser, id: string): Promise<boolean> {
    const [file] = await db.query<{ path: string }>(`SELECT storage_path AS path FROM public.post_media WHERE post_id = ${lit(id)}`);
    return authorizeMediaAccess(db.client, who.id, "post-media", file!.path);
  }
  const makePrivate = (id: string, body: unknown, expected = 200) => call(author, "PATCH", `/posts/${id}/location-privacy`, body, expected);
  /** Let the background job release what is due, as if the author had left long ago. */
  async function release(id: string): Promise<void> {
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(id)}`);
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
  }

  /** Where somebody else can meet a post: each place, asked by the person who would meet it there. */
  const PLACES_THAT_SHOW_IT: Array<[string, () => PressedUser | null, (id: string) => string]> = [
    ["the feed for everybody", () => stranger, () => "/posts?feed=global"],
    ["the feed of the author's followers", () => follower, () => "/posts?feed=following"],
    ["the Wall of a follower", () => follower, () => "/wall?mode=following"],
    ["the post itself", () => stranger, (id) => `/posts/${id}`],
    ["the author's profile", () => stranger, () => `/users/${author.handle}/posts`],
    ["the author's profile, for a follower", () => follower, () => `/users/${author.handle}/posts`],
    ["the author's passport", () => stranger, () => `/users/${author.handle}/passport/postcards`],
    ["the author's passport, without a sign-in", () => null, () => `/users/${author.handle}/passport/postcards`],
    ["the photos of Media", () => stranger, () => "/media/feed?mode=grid&filter=all"],
    ["the photos of people one follows", () => follower, () => "/media/feed?mode=grid&filter=following"],
    ["the photo itself", () => stranger, (id) => `/media/${id}`],
    ["the page of its hashtag", () => stranger, () => "/hashtags/lanterndrift/feed"],
    ["the search", () => stranger, () => "/discovery/search?q=paper%20lantern"],
    ["Pulse in its town", () => stranger, () => `/pulse?tab=city&city=${TOWN}`],
  ];
  const ON_A_TRIP: typeof PLACES_THAT_SHOW_IT = [
    ["the trip, for its crew", () => crew, () => `/trips/${tripId}/posts`],
    ["the trip, for a stranger", () => stranger, () => `/trips/${tripId}/posts`],
    ["the post itself", () => stranger, (id) => `/posts/${id}`],
    ["the post itself, for the crew", () => crew, (id) => `/posts/${id}`],
  ];

  /** The places that tell somebody else about the post now. */
  async function shownAt(id: string, places = PLACES_THAT_SHOW_IT): Promise<string[]> {
    const shown: string[] = [];
    for (const [name, who, path] of places) {
      const { status, text } = await ask(who(), "GET", path(id));
      assert.ok(status === 200 || status === 404, `${name} answered ${status}: ${text.slice(0, 200)}`);
      if (text.includes(id) || text.includes("paper lantern drift")) shown.push(name);
    }
    return shown;
  }

  /** The promise of the button, read back: the rows, everybody else, and the author. */
  async function assertOnlyTheAuthorHasIt(id: string, places = PLACES_THAT_SHOW_IT): Promise<void> {
    assert.deepEqual(await stored(id), { visibility: "private", post_status: "published", location_privacy_mode: "hidden", status: "active" });
    assert.deepEqual((await passportCopy(id)).filter((v) => v !== "private"), [], "the copy in the passport is the author's alone too");
    assert.deepEqual(await shownAt(id, places), [], "nobody else may meet the post anywhere");
    for (const other of [stranger, follower, crew]) assert.equal(await mayFetchThePhoto(other, id), false, "nor fetch its photo");
    assert.equal(await mayFetchThePhoto(author, id), true, "the author still has it");
  }

  it("CONTROL: a released public post is met at every one of these places", async () => {
    const id = await waitingPost();
    await release(id);
    assert.deepEqual(await shownAt(id), PLACES_THAT_SHOW_IT.map(([name]) => name));
    assert.equal(await mayFetchThePhoto(stranger, id), true);
    const onTrip = await waitingPost({ tripId });
    await release(onTrip);
    assert.deepEqual(await shownAt(onTrip, ON_A_TRIP), ON_A_TRIP.map(([name]) => name));
  });

  for (const [app, body] of [["an app that is already installed", INSTALLED_APP], ["this app", THIS_APP]] as const) {
    it(`a post waiting for its author to leave — ${app}`, async () => {
      const id = await waitingPost();
      await makePrivate(id, body);
      await quiet();
      await assertOnlyTheAuthorHasIt(id);
    });

    it(`a post waiting for a chosen time — ${app}`, async () => {
      const id = await waitingPost({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
      await makePrivate(id, body);
      await quiet();
      await assertOnlyTheAuthorHasIt(id);
    });

    it(`a post held back for a review stays in the review — ${app}`, async () => {
      // "Private" would take it out of the review, and its author could then open it to everybody.
      const id = await waitingPost();
      await db.exec(`UPDATE public.posts SET post_status = 'pending_safety_review' WHERE id = ${lit(id)}`);
      const before = await stored(id);
      assert.equal((await makePrivate(id, body, 403)).error, "forbidden");
      await quiet();
      assert.deepEqual(await stored(id), before);
      assert.deepEqual(await shownAt(id), [], "nobody else may meet the post anywhere");
    });
  }

  it("a post on a trip leaves the trip's page too, whether it was for everybody or for the crew", async () => {
    for (const visibility of ["public", "trip_only"]) {
      const id = await waitingPost({ tripId, visibility });
      await makePrivate(id, INSTALLED_APP);
      await quiet();
      await assertOnlyTheAuthorHasIt(id, ON_A_TRIP);
    }
  });

  it("the author finds it on their profile, opens it, and can delete it; it no longer waits", async () => {
    const id = await waitingPost();
    await makePrivate(id, THIS_APP);
    const profile = await call(author, "GET", `/users/${author.handle}/posts`, undefined, 200);
    assert.deepEqual(profile.items.map((p: any) => p.id), [id]);
    const opened = await call(author, "GET", `/posts/${id}`, undefined, 200);
    assert.deepEqual([opened.visibility, opened.content], ["private", "paper lantern drift #lanterndrift"]);
    assert.deepEqual((await call(author, "GET", "/posts/pending", undefined, 200)).posts, []);
    await assertOnlyTheAuthorHasIt(id);

    await call(author, "DELETE", `/posts/${id}`, undefined, 204);
    assert.deepEqual((await call(author, "GET", `/users/${author.handle}/posts`, undefined, 200)).items, []);
    assert.equal((await stored(id)).status, "deleted");
  });

  it("nothing releases it later: not the background job, not the phone that leaves the place", async () => {
    const id = await waitingPost();
    await makePrivate(id, INSTALLED_APP);
    const left = await ask(author, "POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng });
    assert.equal(left.status, 400, left.text);
    await release(id);
    await assertOnlyTheAuthorHasIt(id);
  });

  it("a background job that had already picked the post up does not give it back its old audience", async () => {
    const id = await waitingPost();
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(id)}`);
    let between = 0;
    await observing(async (method, table) => {
      if (between || method !== "PATCH" || table !== "posts") return; // the job is about to write what it read
      between++;
      await makePrivate(id, INSTALLED_APP);
    }, () => runDelayedPostPublisher({ client: db.client }));
    assert.equal(between, 1, "the author acted between the job's read and its write");
    const now = await stored(id);
    assert.deepEqual([now.visibility, now.location_privacy_mode], ["private", "hidden"]);
    assert.deepEqual(await shownAt(id), []);
  });

  it("there is no moment in which it is out for its old audience", async () => {
    const id = await waitingPost();
    const moments: string[] = [];
    const look = async () => { const s = await stored(id); moments.push(`${s.post_status}/${s.visibility}`); };
    await observing(look, () => makePrivate(id, INSTALLED_APP), look);
    assert.deepEqual([...new Set(moments)], ["pending_location_exit/public", "published/private"]);
  });

  it("somebody it mentions is told when it is released, and is not told when it is made private", async () => {
    const told = async (id: string) => (await db.query<{ who: string }>(`SELECT user_id AS who FROM public.notifications WHERE event_type = 'pulse.user_tagged' AND source_id = ${lit(id)}`)).map((row) => row.who);
    const content = `paper lantern drift with @${stranger.handle}`;
    const released = await waitingPost({ content });
    await release(released);
    assert.deepEqual(await told(released), [stranger.id], "CONTROL: the mention is one");
    const kept = await waitingPost({ content });
    await makePrivate(kept, INSTALLED_APP);
    await quiet();
    assert.deepEqual(await stored(kept), { visibility: "private", post_status: "published", location_privacy_mode: "hidden", status: "active" });
    assert.deepEqual(await told(kept), []);
  });

  it("nobody is told about it, and it opens no day at a place", async () => {
    const id = await waitingPost({ tripId });
    const told = () => db.query(`SELECT id FROM public.notifications WHERE user_id <> ${lit(author.id)}`);
    assert.deepEqual(await told(), []);
    const placeId = randomUUID();
    await db.exec(`INSERT INTO public.places(id, name, normalized_name, city, latitude, longitude, status) VALUES (${lit(placeId)}, 'Lantern Kiosk', 'lantern kiosk', ${lit(TOWN)}, ${POINT.lat}, ${POINT.lng}, 'active');
      UPDATE public.posts SET canonical_place_id = ${lit(placeId)} WHERE id = ${lit(id)}`);
    try {
      await makePrivate(id, INSTALLED_APP);
      await quiet();
      await assertOnlyTheAuthorHasIt(id, ON_A_TRIP);
      assert.deepEqual(await told(), []);
      assert.deepEqual(await db.query(`SELECT id FROM public.place_days WHERE place_id = ${lit(placeId)}`), []);
    } finally {
      await db.exec(`UPDATE public.posts SET canonical_place_id = NULL WHERE id = ${lit(id)}; DELETE FROM public.place_days WHERE place_id = ${lit(placeId)}; DELETE FROM public.places WHERE id = ${lit(placeId)}`);
    }
  });

  // ── when it cannot be done ─────────────────────────────────────────────────

  for (const [what, table] of [["the post", "posts"], ["its copy in the passport", "passport_postcards"]] as const) {
    it(`when ${what} cannot be written, the author is told, and the post still waits`, async () => {
      const id = await waitingPost();
      await observing((method, asked) => (method === "PATCH" && asked === table ? "fail" : undefined), async () => {
        const refused = await makePrivate(id, INSTALLED_APP, 500);
        assert.equal(refused.error, "db_error");
      });
      assert.deepEqual(await stored(id), { visibility: "public", post_status: "pending_location_exit", location_privacy_mode: "delayed_until_exit", status: "active" });
      assert.deepEqual((await call(author, "GET", "/posts/pending", undefined, 200)).posts.map((p: any) => p.id), [id]);
      assert.deepEqual(await shownAt(id), [], "nobody else may meet the post anywhere");
      await makePrivate(id, INSTALLED_APP);
      await quiet();
      await assertOnlyTheAuthorHasIt(id);
    });
  }

  it("a request that names neither is refused, and the post still waits", async () => {
    const id = await waitingPost();
    for (const body of [{}, { makePrivate: false }, { makePrivate: "yes" }]) await makePrivate(id, body, 400);
    assert.equal((await stored(id)).post_status, "pending_location_exit");
  });

  it("only its author can do it", async () => {
    const id = await waitingPost();
    for (const body of [INSTALLED_APP, THIS_APP]) await call(stranger, "PATCH", `/posts/${id}/location-privacy`, body, 403);
    assert.deepEqual([(await stored(id)).post_status, (await stored(id)).visibility], ["pending_location_exit", "public"]);
    assert.deepEqual(await passportCopy(id), ["public"]);
  });

  // ── what must stay as it is ────────────────────────────────────────────────

  it("the other choices still publish the post to the audience it had", async () => {
    for (const mode of ["none", "city_only", "trusted_circle_only"]) {
      const id = await waitingPost();
      await makePrivate(id, { locationPrivacyMode: mode, publishAfterTime: null });
      assert.deepEqual(await stored(id), { visibility: "public", post_status: "published", location_privacy_mode: mode, status: "active" });
      assert.deepEqual(await passportCopy(id), ["public"]);
    }
  });

  it("\"Release now\" still publishes it to everybody, without its location", async () => {
    const id = await waitingPost();
    await call(author, "POST", `/posts/${id}/publish-now-without-location`, undefined, 200);
    assert.deepEqual(await stored(id), { visibility: "public", post_status: "published", location_privacy_mode: "hidden", status: "active" });
    assert.ok((await shownAt(id)).includes("the post itself"));
  });

  /** Of the places that show this post, those that tell where it was made. */
  async function namedAt(id: string, places = [...PLACES_THAT_SHOW_IT, ...LOOKED_UP_BY_TOWN]): Promise<string[]> {
    const naming: string[] = [];
    for (const [name, who, path] of places) {
      const { text } = await ask(who(), "GET", path(id));
      if ((text.includes(id) || text.includes("paper lantern drift")) && [TOWN, "Nowhere", "Lantern Kiosk"].some((word) => text.includes(word))) naming.push(name);
    }
    return naming;
  }
  /** Lists of a town: that a post is in one says where it was made. */
  const LOOKED_UP_BY_TOWN: typeof PLACES_THAT_SHOW_IT = [
    ["Pulse for its town", () => stranger, () => `/pulse?scope=destination&city=${TOWN}`],
    ["Pulse for the town of an airport", () => stranger, () => `/pulse?tab=airport&airportCity=${TOWN}`],
    ["what people post in a town with an airport", () => stranger, () => `/airport/pulse?city=${TOWN}`],
    ["its hashtag in its town", () => stranger, () => `/hashtags/lanterndrift/feed?scope=city&city=${TOWN}`],
  ];

  it("\"Release now\" says nowhere where the post was made, and no list of the town has it", async () => {
    const left = await waitingPost();
    await release(left);
    assert.deepEqual(await shownAt(left, LOOKED_UP_BY_TOWN), LOOKED_UP_BY_TOWN.map(([name]) => name), "the control: one that is released by leaving is in every one");
    const naming = await namedAt(left);
    for (const place of ["the feed for everybody", "the post itself", "the author's profile", "the author's passport, without a sign-in", "Pulse for its town"]) assert.ok(naming.includes(place), `${place} names the place of that one`);
    await call(author, "DELETE", `/posts/${left}`, undefined, 204);
    assert.deepEqual(await shownAt(left, [...PLACES_THAT_SHOW_IT, ...LOOKED_UP_BY_TOWN]), []);

    const id = await waitingPost();
    await call(author, "POST", `/posts/${id}/publish-now-without-location`, undefined, 200);
    await quiet();
    const shown = await shownAt(id);
    for (const place of ["the feed for everybody", "the Wall of a follower", "the post itself", "the author's profile", "the author's passport, without a sign-in", "the photo itself", "the page of its hashtag"]) assert.ok(shown.includes(place), `${place} still shows the post`);
    assert.deepEqual(await namedAt(id), []);
    assert.deepEqual(await shownAt(id, LOOKED_UP_BY_TOWN), []);
    // The author's own record of the place is on their passport card.
    const [card] = (await call(author, "GET", "/me/passport/postcards", undefined, 200)).postcards;
    assert.deepEqual([card.postId, card.locationName, card.locationCity, card.locationCountry], [id, "Lantern Kiosk", TOWN, "Nowhere"]);
  });

  it("when a copy of the place cannot be cleared, \"Release now\" says so, and the post still waits", async () => {
    const id = await waitingPost();
    await observing((method, asked) => (method === "PATCH" && asked === "pulse_geo_tags" ? "fail" : undefined), async () => {
      assert.equal((await call(author, "POST", `/posts/${id}/publish-now-without-location`, undefined, 500)).error, "db_error");
    });
    assert.equal((await stored(id)).post_status, "pending_location_exit");
    assert.deepEqual(await shownAt(id), [], "nobody else may meet the post anywhere");
    await call(author, "POST", `/posts/${id}/publish-now-without-location`, undefined, 200);
    assert.deepEqual(await namedAt(id), []);
  });

  /**
   * Run `body` while every database request passes `first` before it is sent
   * ("fail" answers it with an outage) and `then` after it was answered.
   */
  async function observing(
    first: (method: string, table: string) => Promise<"fail" | void> | "fail" | void,
    body: () => Promise<unknown>,
    then?: () => Promise<void>,
  ): Promise<void> {
    const rest = (db.client as any).rest;
    const real = rest.fetch;
    rest.fetch = async (input: any, init: any = {}) => {
      const table = /\/rest\/v1\/(?:rpc\/)?([a-z_]+)/.exec(String(input?.url ?? input))?.[1] ?? "";
      if ((await first(String(init.method ?? "GET").toUpperCase(), table)) === "fail") {
        return new Response(JSON.stringify({ message: "synthetic outage", code: "57P01", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } });
      }
      const answer = await real(input, init);
      await then?.();
      return answer;
    };
    try { await body(); await quiet(); } finally { rest.fetch = real; }
  }
});
