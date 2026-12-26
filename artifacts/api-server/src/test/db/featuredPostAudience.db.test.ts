/**
 * Featured is open without a sign-in. A post the team chose for it stays there
 * only while everybody may read it — executed on a real PostgreSQL built from
 * the migration chain, through the routes the app calls.
 *
 * The page used to look only at the author's account. A post that its author
 * made private, limited to followers or to a trip, archived or deleted after it
 * was featured stayed on it, with its caption and photo, and so did the posts
 * of an account that was deactivated, on its way to deletion, suspended or banned.
 *
 * EVERY ASSERTION READS WHAT A STRANGER IS TOLD (CONTRIBUTING.md, "verify the
 * resulting STATE"): the author or an admin acts, then `/featured` is
 * asked without a sign-in and the whole answer is searched for the post, its
 * caption and its photo. Each case first finds all three there, so that an
 * answer that never could name the post does not pass for one that withholds it.
 *
 * All names are invented.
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
import adminRouter from "../../routes/admin.js";
import featuredRouter from "../../routes/featured.js";
import postsRouter from "../../routes/posts.js";
import profileRouter from "../../routes/profile.js";

interface Post { id: string; caption: string; photo: string }
type Told = "the post" | "its caption" | "its photo";
const ALL_OF_IT: Told[] = ["the post", "its caption", "its photo"];

describe("Featured shows a post only while everybody may read it", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, quiet: ReturnType<typeof watchRequests>, server: Server, base: string;
  let author: PressedUser, house: PressedUser, admin: PressedUser, tripOf: Map<string, string>;

  before(async () => {
    db = await openPressedLayoverDb();
    [author, house, admin] = [await db.seedUser("featured-author"), await db.seedUser("featured-house"), await db.seedUser("featured-admin")];
    tripOf = new Map([author, house].map((one) => [one.id, randomUUID()]));
    await db.exec(
      `UPDATE public.profiles SET username = handle, account_status = 'active' WHERE id IN (${lit(author.id)}, ${lit(house.id)});
       UPDATE public.profiles SET handle = 'portava', username = 'portava' WHERE id = ${lit(house.id)};
       UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(admin.id)};
       INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country)
         VALUES ${[...tripOf].map(([owner, id]) => `(${lit(id)}, ${lit(owner)}, 'Synthetic trip', 'Elsewhere', 'Nowhere')`).join(", ")}`,
    );
    db.client.auth.admin.updateUserById = async () => ({ data: {}, error: null }); // the sign-in service, which a ban also locks, is not part of this database
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, featuredRouter, profileRouter, adminRouter]) app.use(router);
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

  beforeEach(async () => {
    await quiet();
    await db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER;
      DELETE FROM public.portava_featured; DELETE FROM public.posts`);
  });

  async function call(who: PressedUser, method: string, path: string, body: unknown, expected: number): Promise<any> {
    _resetRateLimit();
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, text);
    await quiet();
    return text ? JSON.parse(text) : null;
  }

  /** A post with a photo, as the composer sends it. */
  async function post(who: PressedUser, over: Record<string, unknown> = {}): Promise<Post> {
    const name = randomUUID().slice(0, 8), caption = `paper lantern drift ${name}`, photo = `${who.id}/${name}.jpg`;
    const made = await call(who, "POST", "/posts", { content: caption, visibility: "public", mediaUrls: [`post-media/${photo}`], mediaType: "image/jpeg", ...over }, 201);
    await db.exec(`UPDATE public.post_media SET moderation_status = 'approved', processing_status = 'ready' WHERE post_id = ${lit(made.id)}`);
    return { id: made.id, caption, photo };
  }
  /** The team chose the post for Featured. */
  const feature = (one: Post) => db.exec(`INSERT INTO public.portava_featured(post_id, category, status, featured_at) VALUES (${lit(one.id)}, 'best_photo', 'live', now())`);
  const edit = (who: PressedUser, one: Post, patch: Record<string, unknown>) => call(who, "PATCH", `/posts/${one.id}`, patch, 200);

  /** Featured, asked without a sign-in. */
  async function featured(query = ""): Promise<{ isFallback: boolean; total: number; ids: string[]; text: string }> {
    const res = await fetch(`${base}/featured${query}`), text = await res.text();
    assert.equal(res.status, 200, text);
    const body = JSON.parse(text);
    return { isFallback: body.isFallback, total: body.total, ids: body.groups.flatMap((group: any) => group.posts.map((one: any) => one.postId)), text };
  }
  /** What the page, and the page of this author alone, tell a stranger about the post. */
  async function told(one: Post, who: PressedUser = author): Promise<Told[]> {
    const text = (await featured()).text + (await featured(`?creatorId=${who.id}`)).text;
    return ALL_OF_IT.filter((part) => text.includes({ "the post": one.id, "its caption": one.caption, "its photo": one.photo }[part]));
  }

  const onTheTrip = (who: PressedUser) => ({ tripId: tripOf.get(who.id) });
  /** The stored post knows this audience and its readers keep to it, but no route sets it yet. */
  const forFollowers = (_who: PressedUser, one: Post) => db.exec(`UPDATE public.posts SET visibility = 'followers_only' WHERE id = ${lit(one.id)}`);
  /** What an author can do to a post that is out already, each through the route of the app where there is one. */
  const STEPS: Array<[what: string, step: (who: PressedUser, one: Post) => Promise<unknown>, over?: (who: PressedUser) => Record<string, unknown>]> = [
    ["made private", (who, one) => edit(who, one, { visibility: "private" })],
    ["limited to followers", forFollowers],
    ["limited to a trip", (who, one) => edit(who, one, { visibility: "trip_only" }), onTheTrip],
    ["archived", (who, one) => call(who, "POST", `/posts/${one.id}/archive`, undefined, 200)],
    ["deleted", (who, one) => call(who, "DELETE", `/posts/${one.id}`, undefined, 204)],
    ["deleted, and an edit does not set it to active again", async (who, one) => {
      await call(who, "DELETE", `/posts/${one.id}`, undefined, 204);
      await call(who, "PATCH", `/posts/${one.id}`, { status: "active" }, 404);
    }],
  ];

  for (const [what, step, over] of STEPS) {
    it(`a featured post that its author ${what} is gone; the one beside it stays`, async () => {
      const gone = await post(author, over?.(author)), stays = await post(author);
      await feature(gone);
      await feature(stays);
      assert.deepEqual(await told(gone), ALL_OF_IT, "CONTROL: it was on the page");
      await step(author, gone);
      assert.deepEqual(await told(gone), []);
      const page = await featured();
      assert.deepEqual([page.isFallback, page.total, page.ids], [false, 1, [stays.id]]);
      assert.deepEqual(await told(stays), ALL_OF_IT);
    });

    it(`a post of the house account that was ${what} is not among those shown instead`, async () => {
      const gone = await post(house, over?.(house)), stays = await post(house);
      assert.deepEqual(await told(gone, house), ALL_OF_IT, "CONTROL: it was on the page");
      await step(house, gone);
      assert.deepEqual(await told(gone, house), []);
      const page = await featured();
      assert.deepEqual([page.isFallback, page.total, page.ids], [true, 1, [stays.id]]);
    });
  }

  it("a post that still waits for its author to leave comes only once it is released", async () => {
    const waits = await post(author, {
      locationName: "Lantern Kiosk", locationCity: "Testhaven", locationCountry: "Nowhere", locationLat: -31.246813, locationLng: -98.135792,
      locationSource: "manual", locationPrivacyMode: "delayed_until_exit",
    });
    await feature(waits);
    assert.deepEqual(await told(waits), []);
    await call(author, "POST", `/posts/${waits.id}/publish-now-without-location`, undefined, 200);
    assert.deepEqual(await told(waits), ALL_OF_IT);
  });

  it("a post that is opened again comes back: its place on Featured was kept", async () => {
    const one = await post(author);
    await feature(one);
    for (const [what, close] of [["private", () => edit(author, one, { visibility: "private" })], ["for followers", () => forFollowers(author, one)]] as const) {
      await close();
      assert.deepEqual(await told(one), [], what);
      await edit(author, one, { visibility: "public" });
      assert.deepEqual(await told(one), ALL_OF_IT, `${what}, then public again`);
    }
  });

  it("when no featured post may be read, the house account's posts come instead, and without any the page is empty", async () => {
    const closed = await post(author), own = await post(house);
    await feature(closed);
    await edit(author, closed, { visibility: "private" });
    const instead = await featured();
    assert.deepEqual([instead.isFallback, instead.ids], [true, [own.id]]);
    await edit(house, own, { visibility: "private" });
    const empty = await featured();
    assert.deepEqual([empty.isFallback, empty.total, empty.ids], [true, 0, []]);
  });

  it("the house account's closed posts do not use up the places of its open ones", async () => {
    const open = await post(house);
    await db.exec(`INSERT INTO public.posts(author_id, content, visibility, status, post_status, like_count)
      SELECT ${lit(house.id)}, 'closed ' || n, 'private', 'active', 'published', 100 + n FROM generate_series(1, 18) n`);
    assert.deepEqual((await featured()).ids, [open.id]);
  });

  // ── the account behind the post ────────────────────────────────────────────

  const TOMORROW = () => new Date(Date.now() + 86_400_000).toISOString();
  const byAdmin = (who: PressedUser, what: string, body: Record<string, unknown> = {}) => call(admin, "POST", `/admin/users/${who.id}/${what}`, { reason: "Synthetic", ...body }, 200);
  const itself = (who: PressedUser, path: string) => call(who, "POST", path, undefined, 200);
  /** What takes an account out of public view, and what brings it back, each through the route of the app. */
  const ACCOUNTS: Array<[what: string, out: (who: PressedUser) => Promise<unknown>, back: (who: PressedUser) => Promise<unknown>]> = [
    ["was deactivated", (who) => itself(who, "/me/deactivate"), (who) => itself(who, "/me/reactivate")],
    ["asked to be deleted", (who) => itself(who, "/me/delete-request"), (who) => itself(who, "/me/reactivate")],
    ["was suspended for a time", (who) => byAdmin(who, "suspend", { expires_at: TOMORROW() }), (who) => byAdmin(who, "restore")],
    ["was banned", (who) => byAdmin(who, "ban"), (who) => byAdmin(who, "restore")],
  ];

  for (const [what, out, back] of ACCOUNTS) {
    it(`a featured post whose author's account ${what} is gone until the account is back; another author's stays`, async () => {
      const someone = await db.seedUser("featured-someone"), gone = await post(someone), stays = await post(author);
      await feature(gone);
      await feature(stays);
      assert.deepEqual(await told(gone, someone), ALL_OF_IT, "CONTROL: it was on the page");
      await out(someone);
      assert.deepEqual(await told(gone, someone), []);
      const page = await featured();
      assert.deepEqual([page.isFallback, page.total, page.ids], [false, 1, [stays.id]]);
      await back(someone);
      assert.deepEqual(await told(gone, someone), ALL_OF_IT, "the account is back, and so is its post");
    });

    it(`the house account's posts are not shown instead once that account ${what}`, async () => {
      const own = await post(house);
      assert.deepEqual((await featured()).ids, [own.id], "CONTROL: it was on the page");
      await out(house);
      const without = await featured();
      await back(house);
      assert.deepEqual([without.isFallback, without.total, without.ids], [true, 0, []]);
      assert.deepEqual((await featured()).ids, [own.id], "the account is back, and so is its post");
    });
  }

  it("a suspension that is over no longer keeps the post away", async () => {
    const someone = await db.seedUser("featured-someone"), one = await post(someone);
    await feature(one);
    await byAdmin(someone, "suspend", { expires_at: TOMORROW() });
    assert.deepEqual(await told(one, someone), []);
    await db.exec(`UPDATE public.user_account_states SET expires_at = now() - interval '1 minute' WHERE user_id = ${lit(someone.id)}`);
    assert.deepEqual(await told(one, someone), ALL_OF_IT);
  });

  it("when the authors cannot be read, the page says it is unavailable: it shows no post and does not say there is none", async () => {
    const unread = async () => {
      db.bridge.faults.push(({ method, target, params }) => (method === "GET" && target === "profiles" && params.get("select")?.includes("user_account_states")
        ? { status: 500, body: { message: "synthetic outage", code: "57P01", details: null, hint: null } } : null));
      try {
        const res = await fetch(`${base}/featured`);
        return { status: res.status, body: await res.json() as Record<string, unknown> };
      } finally { db.bridge.faults.length = 0; }
    };
    const refusal = { status: 503, body: { error: "degraded_unavailable", message: "Featured content is temporarily unavailable. Please try again later.", retryable: true } };
    const own = await post(house);
    assert.deepEqual(await unread(), refusal, "the house account's posts");
    const one = await post(author);
    await feature(one);
    assert.deepEqual(await unread(), refusal, "the featured posts");
    assert.deepEqual((await featured()).ids, [one.id], "CONTROL: read again, it is there");
    await db.exec("DELETE FROM public.portava_featured");
    assert.deepEqual((await featured()).ids, [own.id]);
  });
});
