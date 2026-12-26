/**
 * The passport keeps a copy of a post with a photo, written when the post is
 * made. The copy says neither that the post still waits ("Publish after I
 * leave"), nor that it was hidden, deleted or closed later, and it keeps the
 * words an edit took away: every reader has to ask the post. Executed on a real
 * PostgreSQL built from the migration chain, through the routes the app and a
 * shared link call.
 *
 * EVERY ASSERTION READS WHAT SOMEBODY ELSE IS TOLD (CONTRIBUTING.md, "verify the
 * resulting STATE"): `PASSPORT` is asked by a stranger, by a follower and
 * without a sign-in, and the author's own list by the author. The first test is
 * the control: once the post is released, the same questions do find it.
 *
 * All names are invented and the point is in open ocean.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import express from "express";
import { logger } from "../../lib/logger.js";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, watchRequests, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import postsRouter from "../../routes/posts.js";
import passportRouter from "../../routes/passport.js";
import passportStampsRouter from "../../routes/passportStamps.js";
import stampsRouter from "../../routes/stamps.js";
import stampShowcaseRouter from "../../routes/stampShowcase.js";
import profileTabsRouter from "../../routes/profileTabs.js";
import mediaActionsRouter from "../../routes/mediaActions.js";
import wellKnownShareRouter from "../../routes/wellKnownShare.js";
import compassRouter from "../../routes/compass.js";
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";

const TOWN = "Testhaven", VENUE = "Lantern Kiosk", CAPTION = "paper lantern drift";
const POINT = { lat: -31.246813, lng: -98.135792 };
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = () => file("../../migrations/4425_postcard_follows_post.sql");
const ROLLBACK = () => file("../../../../../db/rollback/2026-12-26-4425-postcard-follows-post-rollback.sql");

type Who = "stranger" | "follower" | "nobody";

describe("the copy of a post in the passport follows its post", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, quiet: ReturnType<typeof watchRequests>, server: Server, base: string;
  let author: PressedUser, follower: PressedUser, stranger: PressedUser, crew: PressedUser, tripId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    [author, follower, stranger, crew] = [await db.seedUser("card-author"), await db.seedUser("card-follower"), await db.seedUser("card-stranger"), await db.seedUser("card-crew")];
    tripId = randomUUID();
    await db.exec(
      `UPDATE public.profiles SET username = handle WHERE id = ${lit(author.id)};
       INSERT INTO public.user_follows(follower_id, following_id) VALUES (${lit(follower.id)}, ${lit(author.id)});
       INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', 'Elsewhere', 'Nowhere');
       INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(tripId)}, ${lit(crew.id)}, 'member', 'accepted') ON CONFLICT DO NOTHING`,
    );
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, passportRouter, passportStampsRouter, stampsRouter, stampShowcaseRouter, profileTabsRouter, mediaActionsRouter, wellKnownShareRouter, compassRouter]) app.use(router);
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

  beforeEach(async () => { _resetRateLimit(); await nothingPosted(); });
  async function nothingPosted(): Promise<void> {
    await quiet();
    await db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER;
      DELETE FROM public.posts; DELETE FROM public.user_stamps; DELETE FROM public.passport_stamps; DELETE FROM public.stamp_award_events; DELETE FROM public.notifications`);
  }

  async function ask(who: PressedUser | null, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  }
  async function call(method: string, path: string, body: unknown, expected: number): Promise<any> {
    const { status, text } = await ask(author, method, path, body);
    assert.equal(status, expected, text);
    await quiet();
    return text ? JSON.parse(text) : null;
  }

  /** A post with a photo and "Add to Passport", as the composer sends it. It waits until its author has left. */
  async function post(over: Record<string, unknown> = {}): Promise<string> {
    const made = await call("POST", "/posts", {
      content: CAPTION, visibility: "public", mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`], mediaType: "image/jpeg", addToPassport: true,
      locationName: VENUE, locationCity: TOWN, locationCountry: "Portugal", locationLat: POINT.lat, locationLng: POINT.lng,
      locationSource: "manual", locationPrivacyMode: "delayed_until_exit", ...over,
    }, 201);
    assert.ok(made.postcard?.id, "the copy was written");
    return made.id;
  }
  /** The author's phone was at the place: such a post earns the stamp of its town. */
  const THERE = { locationSource: "gps", userGpsLat: POINT.lat, userGpsLng: POINT.lng };
  const set = (id: string, sql: string) => db.exec(`UPDATE public.posts SET ${sql} WHERE id = ${lit(id)}`);
  /** What an older server left behind: the copy never heard of a change of its post. */
  const copyStillSays = (id: string, visibility: string) => db.exec(`UPDATE public.passport_postcards SET visibility = ${lit(visibility)}, status = 'active' WHERE post_id = ${lit(id)}`);
  const copyOf = async (id: string) => (await db.query<{ id: string; visibility: string; status: string }>(`SELECT id, visibility::text, status::text FROM public.passport_postcards WHERE post_id = ${lit(id)}`))[0]!;
  /** The background job, as if the author had left long ago. */
  async function release(id: string): Promise<void> {
    await set(id, "publish_eligible_at = now() - interval '1 minute'");
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
    assert.deepEqual(await db.query(`SELECT post_status::text AS s FROM public.posts WHERE id = ${lit(id)}`), [{ s: "published" }]);
  }

  /** Every page of somebody's passport, and what a shared link to it shows. `signedIn`: refused without a sign-in. */
  const WALL = "the postcards";
  const PASSPORT: Array<{ name: string; path: (id: string) => string; signedIn?: true }> = [
    { name: "the passport", path: () => `/users/${author.handle}/passport` },
    { name: WALL, path: () => `/users/${author.handle}/passport/postcards` },
    { name: "the stamps", path: () => `/users/${author.handle}/passport/stamps` },
    { name: "the memories", path: () => `/users/${author.handle}/passport/memories` },
    { name: "the stamps of the profile", path: () => `/users/${author.handle}/stamps` },
    { name: "the showcase", path: () => `/users/${author.handle}/stamp-showcase`, signedIn: true },
    { name: "the card", path: () => `/users/${author.handle}/profile` },
    { name: "the whole passport", path: () => `/passport/${author.id}/projection` },
    { name: "what one has in common", path: () => `/passport/${author.id}/shared-context`, signedIn: true },
    { name: "the journeys", path: () => `/passport/${author.id}/journeys` },
    { name: "the contributions", path: () => `/passport/${author.id}/contributions` },
    { name: "the stamps by id", path: () => `/stamps/user/${author.id}`, signedIn: true },
    { name: "the stamps by name", path: () => `/stamps/profile/${author.handle}` },
    { name: "the stamps of a town", path: () => `/stamps/city/${TOWN}`, signedIn: true },
    { name: "the way from the photo to the passport", path: (id) => `/media/${id}/actions`, signedIn: true },
    { name: "a shared link", path: () => `/passport/${author.handle}` },
  ];

  /** Where in the passport this person learns anything about the post: its id, that of its copy, its words, its photo, its place. */
  async function metAt(who: Who, id: string): Promise<string[]> {
    const [{ photo } = { photo: "" }] = await db.query<{ photo: string }>(`SELECT media_url AS photo FROM public.passport_postcards WHERE post_id = ${lit(id)}`);
    const signs = [id, (await copyOf(id)).id, CAPTION, TOWN, VENUE, photo].map((one) => one.toLowerCase());
    const found: string[] = [];
    for (const { name, path, signedIn } of PASSPORT) {
      if (who === "nobody" && signedIn) continue;
      _resetRateLimit();
      const asked = path(id), { status, text } = await ask({ stranger, follower, nobody: null }[who], "GET", asked);
      assert.ok(status === 200 || (status === 404 && asked.endsWith("/actions")), `${name} answered ${status}: ${text.slice(0, 200)}`);
      // The page of a town names the town that was asked for.
      const said = asked.endsWith(`/${TOWN}`) ? text.replace(/^\{"city":"[^"]*"/i, "{") : text;
      if (signs.some((sign) => sign && said.toLowerCase().includes(sign))) found.push(name);
    }
    return found;
  }
  async function assertNowhere(id: string, when: string): Promise<void> {
    for (const who of ["nobody", "stranger", "follower"] as const) assert.deepEqual(await metAt(who, id), [], `${who}, ${when}`);
  }
  async function assertOnTheWall(id: string, when: string): Promise<void> {
    for (const who of ["nobody", "stranger", "follower"] as const) assert.ok((await metAt(who, id)).includes(WALL), `${who}, ${when}`);
  }
  /** Both of the author's lists: the one in their passport, and their passport as they open it by name. */
  async function assertTheAuthorHasIt(id: string, when: string): Promise<void> {
    for (const path of ["/me/passport/postcards", `/users/${author.handle}/passport/postcards`]) {
      const { postcards } = await call("GET", path, undefined, 200);
      const mine = postcards.find((card: any) => card.postId === id);
      assert.deepEqual([mine?.caption, mine?.locationCity], [CAPTION, TOWN], `${path}, ${when}`);
    }
  }

  // ── a post that waits ──────────────────────────────────────────────────────

  it("CONTROL: a post that is out is met on the wall, by its photo and by the stamp of its town, by the same questions", async () => {
    const id = await post(THERE);
    await release(id);
    assert.deepEqual(await metAt("nobody", id), [WALL, "the stamps", "the stamps of the profile", "the whole passport"]);
    assert.deepEqual(await metAt("stranger", id), [WALL, "the stamps", "the stamps of the profile", "the whole passport", "the way from the photo to the passport"]);
    assert.ok((await ask(stranger, "GET", `/media/${id}/actions`)).text.includes('"view_passport"'));
    await assertTheAuthorHasIt(id, "released");
  });

  const WAITING: Array<[string, () => Promise<string>]> = [
    ["until its author has left", () => post(THERE)],
    ["until a chosen time", () => post({ ...THERE, locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() })],
  ];
  for (const [until, make] of WAITING) {
    it(`a post that waits ${until} is found nowhere in the passport, and is there once it is released`, async () => {
      const id = await make();
      assert.deepEqual(await copyOf(id).then((c) => [c.visibility, c.status]), ["public", "active"], "the copy itself says that it is for everybody");
      await assertNowhere(id, "waiting");
      await assertTheAuthorHasIt(id, "waiting");
      await release(id);
      await assertOnTheWall(id, "released");
      await assertTheAuthorHasIt(id, "released");
    });
  }

  it("nor one that is held back for a review, until a moderator lets it out", async () => {
    const id = await post();
    await set(id, "post_status = 'pending_safety_review'");
    await assertNowhere(id, "under review");
    await assertTheAuthorHasIt(id, "under review");
    await set(id, "post_status = 'published'");
    await assertOnTheWall(id, "let out");
  });

  it("nor one that was cancelled while it waited", async () => {
    const id = await post();
    await call("POST", `/posts/${id}/cancel-delayed-publish`, {}, 200);
    await assertNowhere(id, "cancelled");
  });

  it("\"Release now\" brings it out at once", async () => {
    const id = await post();
    await call("POST", `/posts/${id}/publish-now-without-location`, {}, 200);
    await assertOnTheWall(id, "released by hand");
  });

  // ── a post that was out ────────────────────────────────────────────────────

  it("a post that is hidden, reported or deleted later takes its copy with it", async () => {
    const ways: Array<[string, (id: string) => Promise<unknown>]> = [
      ["archived", (id) => call("POST", `/posts/${id}/archive`, {}, 200)],
      ["taken down after reports", (id) => set(id, "status = 'reported'")],
      ["deleted", (id) => call("DELETE", `/posts/${id}`, undefined, 204)],
    ];
    for (const [how, take] of ways) {
      const id = await post();
      await release(id);
      await assertOnTheWall(id, `before it was ${how}`);
      await take(id);
      assert.equal((await copyOf(id)).status, "active", "the copy itself says that it is there");
      await assertNowhere(id, how);
      await nothingPosted();
    }
  });

  it("a copy left by an older server is no wider than its post is now", async () => {
    for (const visibility of ["private", "followers_only", "trip_only"]) {
      const id = await post({ tripId });
      await release(id);
      await set(id, `visibility = ${lit(visibility)}`);
      await copyStillSays(id, "public");
      for (const who of ["nobody", "stranger", "follower"] as const) assert.ok(!(await metAt(who, id)).includes(WALL), `${who}, ${visibility}`);
      assert.ok(!(await ask(follower, "GET", `/media/${id}/actions`)).text.includes("view_passport"), `no way to a card that is not there, ${visibility}`);
      await nothingPosted();
    }
  });

  // ── the words of a post that is edited ─────────────────────────────────────

  const BEFORE = "meet me at the blue door", AFTER = "a quiet evening", NOTE = "my own remark";
  const cardIn = (text: string, id: string) => JSON.parse(text).postcards.find((card: any) => card.postId === id);
  /** Every page of the passport as others get it: the wall has the card with these words, and the words of before are nowhere. */
  async function assertOthersRead(id: string, words: string, gone: string, when: string): Promise<void> {
    for (const [name, who] of Object.entries({ nobody: null, stranger, follower })) {
      for (const page of PASSPORT) {
        if (!who && page.signedIn) continue;
        _resetRateLimit();
        const { text } = await ask(who, "GET", page.path(id));
        assert.ok(!text.includes(gone), `${name}, ${page.name}, ${when}: ${text.slice(0, 300)}`);
        if (page.name === WALL) assert.equal(cardIn(text, id)?.caption, words, `${name}, ${when}`);
      }
    }
  }
  /** What Compass says that Portava remembers of the author's own cards. */
  const remembered = async () => (await call("GET", "/compass/me/passport/remembers", undefined, 200)).groups.find((group: any) => group.group === "saved_content");
  async function assertTheAuthorReads(id: string, words: string, title: string, when: string): Promise<void> {
    for (const path of ["/me/passport/postcards", `/users/${author.handle}/passport/postcards`]) {
      assert.equal(cardIn((await ask(author, "GET", path)).text, id)?.caption, words, `${path}, ${when}`);
    }
    const cardId = (await copyOf(id)).id, saved = await remembered();
    assert.deepEqual(saved.items.filter((item: any) => item.subjectId === cardId).map((item: any) => item.title), [title], `what Compass remembers, ${when}`);
  }
  const wordsOfTheCopy = async (id: string) => (await db.query<{ caption: string }>(`SELECT caption FROM public.passport_postcards WHERE post_id = ${lit(id)}`))[0]!.caption;

  it("an edit changes the words of the card for everybody at once, and the copy that was written before is not asked", async () => {
    const id = await post({ content: BEFORE });
    await release(id);
    await assertOthersRead(id, BEFORE, AFTER, "before the edit"); // the control: the same questions do find them
    await assertTheAuthorReads(id, BEFORE, BEFORE, "before the edit");
    await call("PATCH", `/posts/${id}`, { content: AFTER }, 200);
    assert.equal(await wordsOfTheCopy(id), BEFORE, "the row is one of those that exist already: nothing changed it");
    await assertOthersRead(id, AFTER, BEFORE, "edited");
    await assertTheAuthorReads(id, AFTER, AFTER, "edited");
  });

  it("words that are taken away altogether are gone, and the card stays", async () => {
    const id = await post({ content: BEFORE });
    await release(id);
    await call("PATCH", `/posts/${id}`, { content: "" }, 200);
    await assertOthersRead(id, "", BEFORE, "taken away");
    await assertTheAuthorReads(id, "", "Postcard", "taken away");
  });

  it("a post that is edited while it waits comes out with the words it has then", async () => {
    const id = await post({ content: BEFORE });
    await call("PATCH", `/posts/${id}`, { content: AFTER }, 200);
    await assertTheAuthorReads(id, AFTER, AFTER, "waiting");
    await release(id);
    await assertOthersRead(id, AFTER, BEFORE, "released");
  });

  it("the author's own note on a card is not a copy: it stays as it was written, and so does its answer", async () => {
    const id = await post({ content: BEFORE });
    await release(id);
    await call("PATCH", `/posts/${id}`, { content: AFTER }, 200);
    const answer = await call("PATCH", `/passport/postcards/${(await copyOf(id)).id}`, { note: NOTE }, 200);
    assert.deepEqual([answer.note, answer.caption], [NOTE, AFTER]);
    for (const who of [null, stranger, author]) {
      const card = cardIn((await ask(who, "GET", `/users/${author.handle}/passport/postcards`)).text, id);
      assert.deepEqual([card.note, card.caption], [NOTE, AFTER]);
    }
    await call("PATCH", `/posts/${id}`, { content: "" }, 200);
    await assertTheAuthorReads(id, "", NOTE, "without words Compass names the card by the note");
  });

  it("when the posts cannot be read, the author is told so and is not shown the words of before", async () => {
    const id = await post({ content: BEFORE });
    await release(id);
    await call("PATCH", `/posts/${id}`, { content: AFTER }, 200);
    await withoutPosts(async () => {
      for (const path of ["/me/passport/postcards", `/users/${author.handle}/passport/postcards`]) {
        const { status, text } = await ask(author, "GET", path);
        assert.deepEqual([status, JSON.parse(text).error, text.includes(BEFORE)], [500, "db_error", false], path);
      }
      const saved = await remembered();
      assert.deepEqual([saved.availability, saved.items.filter((item: any) => item.label === "Postcard")], ["unavailable", []]);
    });
    await assertTheAuthorReads(id, AFTER, AFTER, "readable again");
  });

  // ── its place ──────────────────────────────────────────────────────────────

  type Told = [string | null, string | null, string | null];
  const WITH_VENUE: Told = [VENUE, TOWN, "Portugal"], TOWN_ONLY: Told = [null, TOWN, "Portugal"], NOTHING: Told = [null, null, null];
  /** Others are told of the place on the card what the post itself tells them now; the author keeps their own record. */
  async function assertPlaceTold(id: string, told: Told, when: string): Promise<void> {
    const { status, text: itself } = await ask(stranger, "GET", `/posts/${id}`), page = JSON.parse(itself);
    assert.equal(status, 200, `the post itself, ${when}: ${itself.slice(0, 200)}`);
    assert.deepEqual([page.location_name, page.location_city, page.location_country], told, `the post itself, ${when}`);
    for (const [name, who] of Object.entries({ nobody: null, stranger, follower })) {
      const { text } = await ask(who, "GET", `/users/${author.handle}/passport/postcards`), card = cardIn(text, id);
      assert.deepEqual([card.locationName, card.locationCity, card.locationCountry], told, `${name}, ${when}`);
      assert.deepEqual([text.includes(VENUE), text.includes(TOWN)], [told[0] !== null, told[1] !== null], `${name}, anywhere in the answer, ${when}`);
    }
    for (const path of ["/me/passport/postcards", `/users/${author.handle}/passport/postcards`]) {
      const card = cardIn((await ask(author, "GET", path)).text, id);
      assert.deepEqual([card.locationName, card.locationCity, card.locationCountry], WITH_VENUE, `${path}, ${when}`);
    }
  }

  it("the card tells others no more of the place than the post does, whichever way the post came out", async () => {
    const ways: Array<[string, (id: string) => Promise<unknown>, Told, Record<string, unknown>?]> = [
      ["its author has left", (id) => release(id), WITH_VENUE],
      ["\"Release now without location\"", (id) => call("POST", `/posts/${id}/publish-now-without-location`, {}, 200), NOTHING],
      ["only the town", (id) => call("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "city_only" }, 200), TOWN_ONLY],
      ["at once, with a hidden location", async () => {}, TOWN_ONLY, { locationPrivacyMode: "hidden" }],
    ];
    for (const [when, comeOut, told, made] of ways) {
      const id = await post(made);
      await comeOut(id);
      await assertPlaceTold(id, told, when);
      await nothingPosted();
    }
  });

  it("a post released without its location earns no stamp that names the town, though the phone was there", async () => {
    const townOf = async (id: string) => {
      const pages: string[] = [];
      for (const [name, who] of Object.entries({ nobody: null, stranger, follower })) for (const page of PASSPORT) {
        if (!who && page.signedIn) continue;
        _resetRateLimit();
        const asked = page.path(id), { text } = await ask(who, "GET", asked);
        if ((asked.endsWith(`/${TOWN}`) ? text.replace(/^\{"city":"[^"]*"/i, "{") : text).toLowerCase().includes(TOWN.toLowerCase())) pages.push(`${name}: ${page.name}`);
      }
      return pages;
    };
    const left = await post(THERE);
    await release(left);
    assert.ok((await townOf(left)).includes("nobody: the stamps"), "the control: one that is released by leaving does");
    await nothingPosted();
    const id = await post(THERE);
    await call("POST", `/posts/${id}/publish-now-without-location`, {}, 200);
    await assertPlaceTold(id, NOTHING, "released without its location");
    assert.deepEqual(await townOf(id), []);
  });

  it("nor does it name a venue near a hidden gem that others may not be shown", async () => {
    const place = randomUUID();
    const tagged = `canonical_place_id = ${lit(place)}, public_lat = NULL, public_lng = NULL`, pointOnly = `canonical_place_id = NULL, public_lat = ${POINT.lat}, public_lng = ${POINT.lng}`;
    await db.exec(`INSERT INTO public.places(id, name, normalized_name, latitude, longitude) VALUES (${lit(place)}, 'Synthetic place', 'synthetic place', ${POINT.lat}, ${POINT.lng})`);
    try {
      for (const [where, sql] of [["tagged with its place", tagged], ["known by its point", pointOnly]] as const) {
        const id = await post();
        await release(id);
        await set(id, sql);
        await assertPlaceTold(id, WITH_VENUE, `no gem there, ${where}`);
        await db.exec(`INSERT INTO public.hidden_gems(name, category, city, latitude, longitude, sensitivity_level, status) VALUES ('Synthetic gem', 'food', ${lit(TOWN)}, ${POINT.lat}, ${POINT.lng}, 'protected', 'active')`);
        await assertPlaceTold(id, TOWN_ONLY, `a protected gem, ${where}`);
        await db.exec("DELETE FROM public.hidden_gems WHERE name = 'Synthetic gem'");
        await nothingPosted();
      }
    } finally {
      await nothingPosted();
      await db.exec(`DELETE FROM public.hidden_gems WHERE name = 'Synthetic gem'; DELETE FROM public.places WHERE id = ${lit(place)}`);
    }
  });

  // ── the audience the post has when it is released ──────────────────────────

  it("an audience that is changed while the post waits is the one the copy is released with", async () => {
    const closed = await post();
    await call("PATCH", `/posts/${closed}`, { visibility: "private" }, 200);
    await release(closed);
    await assertNowhere(closed, "made private while it waited");
    await assertOwnListHas(closed);

    const opened = await post({ visibility: "private" });
    await call("PATCH", `/posts/${opened}`, { visibility: "public" }, 200);
    await assertNowhere(opened, "opened, and still waiting");
    await release(opened);
    await assertOnTheWall(opened, "opened to everybody while it waited");
  });

  it("a card that its owner hid stays hidden, whatever happens to the post", async () => {
    const id = await post({ tripId });
    await call("PATCH", `/passport/postcards/${(await copyOf(id)).id}`, { visibility: "private" }, 200);
    await release(id);
    for (const visibility of ["trip_only", "public"]) await call("PATCH", `/posts/${id}`, { content: CAPTION, visibility }, 200);
    assert.equal((await copyOf(id)).visibility, "private");
    for (const who of ["nobody", "stranger"] as const) assert.ok(!(await metAt(who, id)).includes(WALL), who);
    await assertOwnListHas(id);
  });
  async function assertOwnListHas(id: string): Promise<void> {
    assert.ok((await call("GET", "/me/passport/postcards", undefined, 200)).postcards.some((card: any) => card.postId === id));
  }

  // ── the list ───────────────────────────────────────────────────────────────

  it("cards that are left out do not push the others off the wall, and it stays as long as it was", async () => {
    const many = async (count: number, state: string, age: number) => db.exec(
      `WITH p AS (INSERT INTO public.posts(author_id, content, visibility, status, post_status, created_at)
         SELECT ${lit(author.id)}, ${lit(CAPTION)} || n, 'public', 'active', ${lit(state)}, now() - make_interval(days => ${age}, mins => n) FROM generate_series(1, ${count}) n RETURNING id, content, created_at)
       INSERT INTO public.passport_postcards(post_id, user_id, media_url, caption, visibility, status, created_at)
         SELECT id, ${lit(author.id)}, 'post-media/x/' || id || '.jpg', content, 'public', 'active', created_at FROM p`);
    const wall = async () => JSON.parse((await ask(null, "GET", `/users/${author.handle}/passport/postcards`)).text).postcards.map((card: any) => card.caption);
    await many(120, "pending_location_exit", 1);
    await many(3, "published", 2);
    assert.deepEqual(await wall(), [1, 2, 3].map((n) => CAPTION + n), "newest first");
    await many(70, "published", 3);
    const full = await wall();
    assert.deepEqual([full.length, full[0], new Set(full).size], [50, `${CAPTION}1`, 50 - 3], "three of the older ones have the same words as the newest three");
  });

  it("when the posts cannot be read, nothing is shown to others", async () => {
    const id = await post();
    await release(id);
    await withoutPosts(async () => {
      const { status, text } = await ask(stranger, "GET", `/users/${author.handle}/passport/postcards`);
      assert.deepEqual([status, JSON.parse(text).postcards], [200, []]);
    });
    await assertOnTheWall(id, "readable again");
  });
  async function withoutPosts(meanwhile: () => Promise<void>): Promise<void> {
    const rest = (db.client as any).rest, real = rest.fetch;
    let failed = 0;
    rest.fetch = async (input: any, init: any = {}) => (/\/rest\/v1\/posts\?/.test(String(input?.url ?? input)) && ++failed
      ? new Response(JSON.stringify({ message: "synthetic outage", code: "57P01", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } })
      : real(input, init));
    try {
      await meanwhile();
      assert.ok(failed > 0, "the posts were asked for");
    } finally { rest.fetch = real; }
  }

  // ── stamps, counts and the map ─────────────────────────────────────────────

  it("a stamp that an older server gave for a waiting post names no town before the post is out", async () => {
    const id = await post(THERE);
    await db.exec(`INSERT INTO public.user_stamps(user_id, stamp_definition_id, source_type, source_id, city, country, visibility, display_on_passport)
      SELECT ${lit(author.id)}, id, 'posts', ${lit(id)}, ${lit(TOWN)}, 'Portugal', 'public', true FROM public.stamp_definitions WHERE slug = 'globe_trotter_5'`);
    const countries = async () => (await call("GET", "/me/passport/stats", undefined, 200));
    await assertNowhere(id, "waiting");
    const before = await countries();
    assert.deepEqual([before.countries, before.cities], [0, 0], "nor is it counted as a place that was visited");
    await release(id);
    for (const page of ["the stamps by id", "the stamps of a town"]) assert.ok((await metAt("stranger", id)).includes(page), page);
    const later = await countries();
    assert.deepEqual([later.countries, later.cities], [1, 1]);
    // Earned is earned: the visit happened, whatever becomes of the post.
    await call("POST", `/posts/${id}/archive`, {}, 200);
    assert.ok((await metAt("stranger", id)).includes("the stamps by id"));
  });

  it("a post that waits does not count towards \"20 countries\" yet", async () => {
    await db.exec(`UPDATE public.stamp_definitions SET is_active = true WHERE slug = 'world_citizen'`);
    try {
      await db.exec(`WITH p AS (INSERT INTO public.posts(author_id, content, visibility, status, post_status) SELECT ${lit(author.id)}, 'country ' || n, 'public', 'active', 'published' FROM generate_series(1, 18) n RETURNING id, content)
        INSERT INTO public.passport_postcards(post_id, user_id, media_url, location_city, location_country, stamp_eligible) SELECT id, ${lit(author.id)}, 'post-media/x/' || id || '.jpg', content, content, true FROM p`);
      const given = async () => (await db.query(`SELECT 1 FROM public.user_stamps s JOIN public.stamp_definitions d ON d.id = s.stamp_definition_id WHERE d.slug = 'world_citizen' AND s.user_id = ${lit(author.id)}`)).length;
      const waits = await post(THERE), out = await post({ ...THERE, locationCity: "Othertown", locationCountry: "Spain" });
      await release(out);
      assert.equal(await given(), 0, "19 are out, the twentieth waits");
      await release(waits);
      assert.equal(await given(), 1);
    } finally { await db.exec(`UPDATE public.stamp_definitions SET is_active = false WHERE slug = 'world_citizen'`); }
  });

  /** Everything this person is told on every page of the passport. The moment of the answer is left out of it. */
  async function told(who: Who): Promise<Record<string, string>> {
    const pages: Record<string, string> = {};
    for (const { name, path, signedIn } of PASSPORT) {
      if (who === "nobody" && signedIn) continue;
      _resetRateLimit();
      const { text } = await ask({ stranger, follower, nobody: null }[who], "GET", path(NO_POST));
      pages[name] = text.replace(/\d{4}-\d\d-\d\dT[\d:.]+(Z|\+00:00)/g, "a time");
    }
    return pages;
  }
  const NO_POST = randomUUID();
  const earned = async () => (await db.query<{ slug: string }>(`SELECT d.slug FROM public.user_stamps s JOIN public.stamp_definitions d ON d.id = s.stamp_definition_id WHERE s.user_id = ${lit(author.id)} ORDER BY 1`)).map((row) => row.slug);
  /** How often the author heard of a stamp for posting. */
  const heard = async () => (await db.query(`SELECT id FROM public.notifications WHERE user_id = ${lit(author.id)} AND event_type = 'passport.stamp_earned'`)).length;

  describe("the stamps for posting itself, which name no place but say when", () => {
    // 0093 switched these on. The local database starts after it.
    const POSTING = "('first_post','storyteller','photographer')";
    before(() => db.exec(`UPDATE public.stamp_definitions SET is_active = true WHERE slug IN ${POSTING}`));
    after(() => db.exec(`UPDATE public.stamp_definitions SET is_active = false WHERE slug IN ${POSTING}`));

    it("a first post that waits changes nothing in what others are told; released, it earns them, once", async () => {
      const people = ["nobody", "stranger", "follower"] as const;
      const before = await Promise.all(people.map(told));
      const id = await post(THERE);
      assert.deepEqual(await Promise.all(people.map(told)), before);
      assert.deepEqual([await earned(), await heard()], [[], 0]);
      await release(id);
      assert.deepEqual([await earned(), await heard()], [["first_post", "first_postcard"], 2]);
      const text = (await ask(stranger, "GET", `/stamps/user/${author.id}`)).text;
      assert.ok(text.includes('"first_post"') && text.includes('"first_postcard"'), "others see them now");
      // A second one, and one that is out at once, earn nothing twice.
      await release(await post());
      await post({ locationPrivacyMode: "city_only" });
      assert.deepEqual([await earned(), await heard()], [["first_post", "first_postcard"], 2]);
    });

    it("every way out gives them: by hand, and by another choice of place", async () => {
      const id = await post();
      await call("POST", `/posts/${id}/publish-now-without-location`, {}, 200);
      assert.deepEqual(await earned(), ["first_post", "first_postcard"]);
      await nothingPosted();
      const held = await post();
      await call("PATCH", `/posts/${held}/location-privacy`, { locationPrivacyMode: "city_only" }, 200);
      assert.deepEqual(await earned(), ["first_post", "first_postcard"]);
    });

    it("a post that is out at once earns them at once, as before", async () => {
      await post({ locationPrivacyMode: "city_only" });
      assert.deepEqual([await earned(), await heard()], [["first_post", "first_postcard"], 2]);
    });

    it("nor do others learn of one that was cancelled, or made private while it waited", async () => {
      const before = await told("stranger");
      const cancelled = await post();
      await call("POST", `/posts/${cancelled}/cancel-delayed-publish`, {}, 200);
      const kept = await post(THERE);
      await call("PATCH", `/posts/${kept}`, { visibility: "private" }, 200);
      await release(kept);
      // As the app does it: private, and then out of the waiting list. The author is still there, and their phone has proved it.
      const now = await post(THERE);
      await call("PATCH", `/posts/${now}`, { visibility: "private" }, 200);
      await call("PATCH", `/posts/${now}/location-privacy`, { locationPrivacyMode: "hidden", publishAfterTime: null }, 200);
      const byHand = await post({ ...THERE, visibility: "private" });
      await call("POST", `/posts/${byHand}/publish-now-without-location`, {}, 200);
      assert.deepEqual([await earned(), await heard()], [[], 0]);
      assert.deepEqual(await told("stranger"), before, "nor the town");
      for (const id of [kept, now, byHand]) await assertOwnListHas(id);
    });

    /** It is out at once: the author chose to show the town, or nobody. */
    const AT_ONCE = { ...THERE, locationPrivacyMode: "city_only" };
    const towns = async () => (await db.query<{ city: string }>(`SELECT city FROM public.passport_stamps WHERE user_id = ${lit(author.id)}`)).map((row) => row.city);

    it("a post that is private from the start tells others nothing, not even the town, until it is opened", async () => {
      const people = ["nobody", "stranger", "follower"] as const;
      const before = await Promise.all(people.map(told));
      const id = await post({ ...AT_ONCE, visibility: "private" });
      assert.deepEqual(await db.query(`SELECT post_status::text AS s FROM public.posts WHERE id = ${lit(id)}`), [{ s: "published" }], "it does not wait");
      assert.deepEqual(await Promise.all(people.map(told)), before);
      assert.deepEqual([await earned(), await towns(), await heard()], [[], [], 0]);
      await assertTheAuthorKeeps(id);

      await call("PATCH", `/posts/${id}`, { content: CAPTION, visibility: "public" }, 200);
      assert.deepEqual([await earned(), await towns(), await heard()], [["first_post", "first_postcard"], [TOWN.toLowerCase()], 2]);
      assert.ok((await metAt("nobody", id)).includes("the stamps"), "the town is told now");
      await assertOnTheWall(id, "opened");
      // Closed and opened again, it earns nothing twice.
      for (const visibility of ["private", "public"]) await call("PATCH", `/posts/${id}`, { visibility }, 200);
      assert.deepEqual([await earned(), await towns(), await heard()], [["first_post", "first_postcard"], [TOWN.toLowerCase()], 2]);
    });
    const assertTheAuthorKeeps = async (id: string) => {
      const mine = (await call("GET", "/me/passport/postcards", undefined, 200)).postcards.find((card: any) => card.postId === id);
      assert.deepEqual([mine?.caption, mine?.locationCity], [CAPTION, TOWN]);
    };

    it("one that is opened while it waits earns nothing before it is out", async () => {
      const id = await post({ ...THERE, visibility: "private" });
      await call("PATCH", `/posts/${id}`, { visibility: "public" }, 200);
      assert.deepEqual([await earned(), await towns()], [[], []]);
      await release(id);
      assert.deepEqual([await earned(), await towns()], [["first_post", "first_postcard"], [TOWN.toLowerCase()]]);
    });

    it("a post for a trip's crew names its town to nobody else, out at once or after waiting, until it is opened", async () => {
      const FOR_CREW = { tripId, visibility: "trip_only" };
      const townIsTold = async () => (await Promise.all((["nobody", "stranger", "follower"] as const).map(told))).some((pages) => JSON.stringify(pages).toLowerCase().includes(TOWN.toLowerCase()));
      const atOnce = await post({ ...AT_ONCE, ...FOR_CREW });
      const waited = await post({ ...THERE, ...FOR_CREW });
      await release(waited);
      const byHand = await post({ ...THERE, ...FOR_CREW });
      await call("POST", `/posts/${byHand}/publish-now-without-location`, {}, 200);
      const wasPrivate = await post({ ...AT_ONCE, tripId, visibility: "private" });
      await call("PATCH", `/posts/${wasPrivate}`, { visibility: "trip_only" }, 200);
      assert.deepEqual([await towns(), await townIsTold()], [[], false]);
      assert.deepEqual(await earned(), ["first_post", "first_postcard"], "it was shared, and these name no place");
      for (const id of [atOnce, waited, byHand, wasPrivate]) await assertTheAuthorKeeps(id);
      assert.ok((await ask(crew, "GET", `/trips/${tripId}/posts`)).text.includes(atOnce), "its crew has it");

      await call("PATCH", `/posts/${waited}`, { visibility: "public" }, 200);
      assert.deepEqual([await towns(), await townIsTold()], [[TOWN.toLowerCase()], true]);
      // Closed again, the visit stays where it was earned.
      await call("PATCH", `/posts/${waited}`, { visibility: "trip_only" }, 200);
      assert.deepEqual(await towns(), [TOWN.toLowerCase()]);
    });

    it("a post for everybody that is out at once earns the stamp of its town at once, as before", async () => {
      await post(AT_ONCE);
      assert.deepEqual(await towns(), [TOWN.toLowerCase()]);
    });

    it("somebody who posted before there were stamps earns them with a waiting post when that is out", async () => {
      await db.exec(`INSERT INTO public.posts(author_id, content, visibility, status, post_status) VALUES (${lit(author.id)}, 'earlier', 'public', 'active', 'published')`);
      const id = await post();
      assert.deepEqual(await earned(), []);
      await release(id);
      assert.deepEqual(await earned(), ["first_post", "first_postcard"]);
    });

    it("the tenth post counts when it is out", async () => {
      await db.exec(`INSERT INTO public.posts(author_id, content, visibility, status, post_status) SELECT ${lit(author.id)}, 'earlier ' || n, 'public', 'active', 'published' FROM generate_series(1, 8) n`);
      const waits = await post(), out = await post();
      await release(out);
      assert.ok(!(await earned()).includes("storyteller"), "nine are out, the tenth waits");
      await release(waits);
      assert.ok((await earned()).includes("storyteller"));
    });

    it("so does the 25th with a photo, and one without a photo does not earn that stamp", async () => {
      await db.exec(`INSERT INTO public.posts(author_id, content, visibility, status, post_status, media_count) SELECT ${lit(author.id)}, 'earlier ' || n, 'public', 'active', 'published', 1 FROM generate_series(1, 23) n`);
      const waits = await post(), out = await post();
      await release(out);
      assert.ok(!(await earned()).includes("photographer"), "24 are out, the 25th waits");
      await release(waits);
      assert.ok((await earned()).includes("photographer"));
      await db.exec(`DELETE FROM public.user_stamps; DELETE FROM public.stamp_award_events`);
      const words = (await call("POST", "/posts", { content: CAPTION, visibility: "public", locationName: VENUE, locationCity: TOWN, locationCountry: "Portugal", locationLat: POINT.lat, locationLng: POINT.lng, locationSource: "manual", locationPrivacyMode: "delayed_until_exit" }, 201)).id;
      await release(words);
      assert.deepEqual(await earned(), ["first_post", "storyteller"], "nor that of a postcard");
    });
  });

  // ── the database's own rule (4425) ─────────────────────────────────────────

  describe("read through the database, with the app's public key", () => {
    before(() => db.exec("GRANT SELECT ON public.passport_postcards TO anon, authenticated")); // as it is without 4399
    after(() => db.exec("REVOKE ALL ON public.passport_postcards FROM anon, authenticated"));

    /** Who gets the row, by the policy of the table. */
    async function readers(id: string): Promise<string[]> {
      const sql = `SELECT id FROM public.passport_postcards WHERE post_id = ${lit(id)}`;
      const got: string[] = [];
      try { if ((await db.query(`BEGIN; SET LOCAL ROLE anon; ${sql}`)).length) got.push("nobody"); } finally { await db.exec("ROLLBACK"); }
      for (const [name, who] of Object.entries({ stranger, follower, crew, author })) if ((await db.asUser(who.id, sql)).length) got.push(name);
      return got;
    }
    const EVERYBODY = ["nobody", "stranger", "follower", "crew", "author"];
    const STATES: Array<[string, string, string[]]> = [
      ["it waits for its author to leave", "post_status = 'pending_location_exit'", ["author"]],
      ["it waits for a time", "post_status = 'pending_delay'", ["author"]],
      ["it is under review", "post_status = 'pending_safety_review'", ["author"]],
      ["it was cancelled", "post_status = 'canceled'", ["author"]],
      ["it is hidden", "status = 'hidden'", ["author"]],
      ["it was reported", "status = 'reported'", ["author"]],
      ["it was deleted", "status = 'deleted', deleted_at = now()", ["author"]],
      ["it was made private", "visibility = 'private'", ["author"]],
      ["it is for followers", "visibility = 'followers_only'", ["author"]],
      ["it is for the trip", "visibility = 'trip_only'", ["crew", "author"]],
      ["it is out", "visibility = 'public'", EVERYBODY],
    ];
    it("the copy is read by whoever can read the post now", async () => {
      for (const [when, state, who] of STATES) {
        const id = await post({ tripId });
        await set(id, `post_status = 'published', ${state}`.replace(/^post_status = 'published', (?=post_status)/, ""));
        await copyStillSays(id, "public");
        assert.deepEqual(await readers(id), who, when);
      }
    });

    it("and by nobody whom the copy's own audience leaves out", async () => {
      const id = await post({ tripId });
      await set(id, "post_status = 'published'");
      await copyStillSays(id, "private");
      assert.deepEqual(await readers(id), ["author"]);
      await copyStillSays(id, "trip_only");
      assert.deepEqual(await readers(id), ["crew", "author"]);
      await db.exec(`UPDATE public.passport_postcards SET visibility = 'public', status = 'deleted' WHERE post_id = ${lit(id)}`);
      assert.deepEqual(await readers(id), ["author"]);
    });

    it("NEGATIVE CONTROL: with 4425 taken back everybody reads the copy of a waiting post, and applying it again ends that", async () => {
      const id = await post();
      try {
        await db.exec(ROLLBACK());
        assert.deepEqual(await readers(id), EVERYBODY);
      } finally { await db.exec(MIGRATION()); }
      assert.deepEqual(await readers(id), ["author"]);
      await db.exec(MIGRATION());
      assert.deepEqual(await readers(id), ["author"], "a second run changes nothing");
    });
  });
});
