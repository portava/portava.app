/**
 * The passport shows others a post only as long as everybody may read that post,
 * and with the words the post has now — executed on a real PostgreSQL built from
 * the migration chain, through the routes the app calls.
 *
 * With "Add to Passport" a copy of the post is written when the post is made.
 * The copy stayed "public" and "active" whatever became of the post, so an
 * archived, deleted or taken-down post was still on the author's public
 * passport, with its caption and town, also without a sign-in.
 *
 * EVERY ASSERTION READS THE RESULT (CONTRIBUTING.md, "verify the resulting
 * STATE"): each case first sees the postcard in the passport, or sees it come
 * out at the end, so none can pass because nothing was there.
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
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, watchRequests, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import adminRouter from "../../routes/admin.js";
import passportRouter from "../../routes/passport.js";
import postsRouter from "../../routes/posts.js";

const WORDS = "paper lantern drift";
const TOWN = "Testhaven";
const VENUE = "Lantern Kiosk";
interface Card { postId: string; caption: string | null; locationName: string | null; locationCity: string | null }

describe("a postcard in the passport follows its post", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let server: Server;
  let base: string;
  let quiet: ReturnType<typeof watchRequests>;
  let author: PressedUser;
  let follower: PressedUser;
  let stranger: PressedUser;
  let moderator: PressedUser;
  /** The posts table cannot be read. */
  let postsUnread = false;

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("card-author");
    follower = await db.seedUser("card-follower");
    stranger = await db.seedUser("card-stranger");
    moderator = await db.seedUser("card-moderator");
    await db.exec(
      `INSERT INTO public.user_follows(follower_id, following_id) VALUES (${lit(follower.id)}, ${lit(author.id)});
       UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(moderator.id)}`,
    );
    const rest = (db.client as any).rest;
    const engine = { request: rest.fetch };
    quiet = watchRequests(engine as any);
    rest.fetch = (url: unknown, ...more: unknown[]) =>
      postsUnread && new URL(String(url)).pathname.endsWith("/posts")
        ? Promise.resolve(new Response(JSON.stringify({ code: "57014", message: "canceling statement due to statement timeout" }), { status: 500, headers: { "content-type": "application/json" } }))
        : (engine.request as any)(url, ...more);
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, passportRouter, adminRouter]) app.use(router);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false);
    await db?.close();
  });

  beforeEach(async () => {
    postsUnread = false;
    await quiet();
    _resetRateLimit();
    await db.exec("ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER; DELETE FROM public.posts");
  });

  async function call(who: PressedUser | null, method: string, path: string, body?: unknown, expected = 200): Promise<any> {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, text);
    return text ? JSON.parse(text) : null;
  }

  /** A post with a photo and "Add to Passport", as the composer sends it. Shown at once unless `over` says otherwise. */
  async function post(over: Record<string, unknown> = {}): Promise<string> {
    const { id } = await call(author, "POST", "/posts", {
      content: WORDS, visibility: "public", mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`], mediaType: "image/jpeg", addToPassport: true,
      locationName: VENUE, locationCity: TOWN, locationCountry: "Nowhere", locationLat: -31.246813, locationLng: -98.135792, locationSource: "manual",
      locationPrivacyMode: "none", showPlaceNow: true, ...over,
    }, 201);
    await quiet();
    const [copy] = await db.query<{ visibility: string; status: string }>(`SELECT visibility::text, status::text FROM public.passport_postcards WHERE post_id = ${lit(id)}`);
    assert.deepEqual(copy, { visibility: over.visibility ?? "public", status: "active" }, "a copy lies in the passport");
    return id;
  }
  const row = async (id: string) =>
    (await db.query<{ status: string; post_status: string; visibility: string }>(`SELECT status::text, post_status::text, visibility::text FROM public.posts WHERE id = ${lit(id)}`))[0]!;

  const passport = async (who: PressedUser | null): Promise<Card[]> => (await call(who, "GET", `/users/${author.handle}/passport/postcards`)).postcards;
  const ownPassport = async (): Promise<Card[]> => (await call(author, "GET", "/me/passport/postcards")).postcards;
  const facts = (cards: Card[]) => cards.map(({ postId, caption, locationName, locationCity }) => ({ postId, caption, locationName, locationCity }));

  async function assertOthersSeeIt(id: string, caption = WORDS, locationName: string | null = VENUE): Promise<void> {
    for (const who of [null, stranger, follower]) assert.deepEqual(facts(await passport(who)), [{ postId: id, caption, locationName, locationCity: TOWN }]);
  }
  async function assertOnlyTheAuthorSeesIt(id: string): Promise<void> {
    for (const who of [null, stranger, follower]) assert.deepEqual(await passport(who), [], "nobody else may learn of it from the passport");
    assert.deepEqual((await ownPassport()).map((card) => card.postId), [id], "the author keeps it");
  }

  const WAITING: Array<[string, Record<string, unknown>, string]> = [
    ["its author has left", { locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined }, "pending_location_exit"],
    ["a chosen time", { locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString(), showPlaceNow: undefined }, "pending_delay"],
  ];
  for (const [until, over, state] of WAITING) {
    it(`a post that waits until ${until} is not in it, and comes when it is published`, async () => {
      const id = await post(over);
      assert.equal((await row(id)).post_status, state);
      await assertOnlyTheAuthorSeesIt(id);
      await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(id)}`);
      await runDelayedPostPublisher({ client: db.client });
      await quiet();
      assert.equal((await row(id)).post_status, "published");
      await assertOthersSeeIt(id);
    });
  }

  it("a waiting post that its author cancels never comes", async () => {
    const id = await post(WAITING[0]![1]);
    await call(author, "POST", `/posts/${id}/cancel-delayed-publish`);
    assert.equal((await row(id)).post_status, "canceled");
    await assertOnlyTheAuthorSeesIt(id);
  });

  /** A stranger reports it and a moderator takes it down, as in the admin's list of reports. */
  async function takeDown(id: string): Promise<void> {
    const report = randomUUID();
    await db.exec(`INSERT INTO public.reports(id, reporter_id, target_type, target_id, reason_code) VALUES (${lit(report)}, ${lit(stranger.id)}, 'post', ${lit(id)}, 'spam')`);
    await call(moderator, "POST", `/admin/reports/${report}/hide-content`, { reason: "synthetic" });
  }

  const TAKEN_BACK: Array<[string, (id: string) => Promise<unknown>, Partial<Awaited<ReturnType<typeof row>>>]> = [
    ["archived by its author", (id) => call(author, "POST", `/posts/${id}/archive`), { status: "hidden" }],
    ["deleted by its author", (id) => call(author, "DELETE", `/posts/${id}`, undefined, 204), { status: "deleted" }],
    ["made private by its author", (id) => call(author, "PATCH", `/posts/${id}`, { visibility: "private" }), { visibility: "private" }],
    ["taken down by a moderator", takeDown, { status: "hidden" }],
    // No route writes these three today; the database knows them, and the post itself is refused in each.
    ["reported", (id) => db.exec(`UPDATE public.posts SET status = 'reported' WHERE id = ${lit(id)}`), { status: "reported" }],
    ["held back for a review", (id) => db.exec(`UPDATE public.posts SET post_status = 'pending_safety_review' WHERE id = ${lit(id)}`), { post_status: "pending_safety_review" }],
    ["for followers only", (id) => db.exec(`UPDATE public.posts SET visibility = 'followers_only' WHERE id = ${lit(id)}`), { visibility: "followers_only" }],
  ];
  for (const [how, act, state] of TAKEN_BACK) {
    it(`a post that is ${how} is in it no longer`, async () => {
      const id = await post();
      await assertOthersSeeIt(id);
      await act(id);
      await quiet();
      assert.deepEqual({ ...(await row(id)), ...state }, await row(id), "the post is in the state this case is about");
      await call(stranger, "GET", `/posts/${id}`, undefined, 404);
      await assertOnlyTheAuthorSeesIt(id);
    });
  }

  it("a post that comes back from the archive is in it again", async () => {
    const id = await post();
    await call(author, "POST", `/posts/${id}/archive`);
    await assertOnlyTheAuthorSeesIt(id);
    await call(author, "PATCH", `/posts/${id}`, { status: "active" });
    await assertOthersSeeIt(id);
  });

  it("a caption that was changed is read as it is now, by everybody and by its author", async () => {
    const id = await post();
    await assertOthersSeeIt(id);
    await call(author, "PATCH", `/posts/${id}`, { content: "a quiet evening" });
    await assertOthersSeeIt(id, "a quiet evening");
    assert.equal((await ownPassport())[0]!.caption, "a quiet evening");
    await call(author, "PATCH", `/posts/${id}`, { content: "" });
    await assertOthersSeeIt(id, "");
  });

  it("while the posts cannot be read, others see nothing and the author sees the copies", async () => {
    const id = await post();
    await assertOthersSeeIt(id);
    postsUnread = true;
    await assertOnlyTheAuthorSeesIt(id);
    assert.equal((await ownPassport())[0]!.caption, WORDS);
    postsUnread = false;
    await assertOthersSeeIt(id);
  });

  it("many archived posts do not push the older postcards out", async () => {
    const id = await post();
    await db.exec(
      `INSERT INTO public.posts(id, author_id, created_by, content, visibility, status, post_status)
         SELECT ('00000000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid, ${lit(author.id)}, ${lit(author.id)}, 'put away', 'public', 'hidden', 'published' FROM generate_series(1, 120) n;
       INSERT INTO public.passport_postcards(post_id, user_id, caption, visibility, status, created_at)
         SELECT id, author_id, content, 'public', 'active', now() + interval '1 hour' FROM public.posts WHERE content = 'put away'`,
    );
    await assertOthersSeeIt(id);
    await db.exec("UPDATE public.posts SET status = 'active' WHERE content = 'put away'");
    assert.equal((await passport(null)).length, 50, "and never more than fifty are shown");
  });
});
