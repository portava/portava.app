/**
 * "Featured" is open without a sign-in. The row that features a post outlives
 * what happens to the post, so the page has to ask the post each time —
 * executed on a real PostgreSQL built from the migration chain, through the
 * routes the app calls.
 *
 * EVERY ASSERTION READS THE PAGE (CONTRIBUTING.md, "verify the resulting
 * STATE"): it is asked without a sign-in, as a whole and for one creator, and
 * searched for the post's id, its words and its photo. Each case first finds the
 * post there, so that a page that never shows it does not pass for one that
 * leaves it out.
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
import featuredRouter from "../../routes/featured.js";
import postsRouter from "../../routes/posts.js";

const CAPTION = "paper lantern drift";

describe("Featured shows a post only while everybody may read it", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, quiet: ReturnType<typeof watchRequests>, server: Server, base: string, author: PressedUser, portava: PressedUser, tripId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    [author, portava] = [await db.seedUser("featured-author"), await db.seedUser("featured-house")];
    tripId = randomUUID();
    await db.exec(
      `UPDATE public.profiles SET username = handle WHERE id = ${lit(author.id)};
       UPDATE public.profiles SET handle = 'portava', username = 'portava' WHERE id = ${lit(portava.id)};
       INSERT INTO public.trips(id, owner_id, title, destination_city) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', 'Elsewhere')`,
    );
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, featuredRouter]) app.use(router);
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

  async function call(method: string, path: string, body: unknown, expected: number, who: PressedUser | null = author): Promise<any> {
    _resetRateLimit();
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, text);
    await quiet();
    return text ? JSON.parse(text) : null;
  }

  /** A public post with a photo, which the team chose for "Featured". */
  async function featured(content = CAPTION): Promise<string> {
    const { id } = await call("POST", "/posts", { content, visibility: "public", tripId, mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`], mediaType: "image/jpeg", addToPassport: false }, 201);
    await db.exec(`UPDATE public.post_media SET moderation_status = 'approved', processing_status = 'ready' WHERE post_id = ${lit(id)};
      INSERT INTO public.portava_featured(post_id, category, status, featured_at) VALUES (${lit(id)}, 'best_photo', 'live', now())`);
    return id;
  }
  const set = (id: string, sql: string) => db.exec(`UPDATE public.posts SET ${sql} WHERE id = ${lit(id)}`);
  const page = (query = "") => call("GET", `/featured${query}`, undefined, 200, null);

  /** Does somebody without a sign-in learn anything about this post there: its id, its words, its photo? */
  async function met(id: string): Promise<boolean> {
    const [photo] = await db.query<{ path: string }>(`SELECT storage_path AS path FROM public.post_media WHERE post_id = ${lit(id)}`);
    const signs = [id, CAPTION, ...(photo ? [photo.path] : [])];
    const answers = [await page(), await page(`?creatorId=${author.id}`)].map((one) => JSON.stringify(one));
    const found = answers.map((text) => signs.some((sign) => text.includes(sign)));
    assert.equal(found[0], found[1], "the whole page and the page of one creator agree");
    return found[0]!;
  }

  const audience = (visibility: string) => (id: string) => call("PATCH", `/posts/${id}`, { visibility }, 200);
  const WAYS: Array<[string, (id: string) => Promise<unknown>]> = [
    ["made private by its author", audience("private")],
    ["kept for followers", (id) => set(id, "visibility = 'followers_only'")], // the app offers this audience nowhere yet; the database has it
    ["kept for the crew of a trip", audience("trip_only")],
    ["archived", (id) => call("POST", `/posts/${id}/archive`, {}, 200)],
    ["deleted", (id) => call("DELETE", `/posts/${id}`, undefined, 204)],
    ["taken down after reports", (id) => set(id, "status = 'reported'")],
    ["held back for a review", (id) => set(id, "post_status = 'pending_safety_review'")],
    ["marked as deleted only by its date", (id) => set(id, "deleted_at = now()")],
  ];
  for (const [how, take] of WAYS) {
    it(`a post that is ${how} is on the page no longer; the others stay`, async () => {
      const other = await featured("somebody still reads this");
      const id = await featured();
      assert.equal(await met(id), true, "control: it was there");
      await take(id);
      assert.equal(await met(id), false, how);
      const now = await page();
      assert.deepEqual([now.total, now.isFallback, now.groups[0].posts.map((one: any) => one.postId), now.thisWeeksWinners.map((one: any) => one.postId)], [1, false, [other], [other]]);
      assert.equal((await db.query(`SELECT id FROM public.portava_featured WHERE status = 'live'`)).length, 2, "the choice of the team is left alone");
    });
  }

  const profile = (sql: string) => db.exec(`UPDATE public.profiles SET ${sql} WHERE id = ${lit(author.id)}`);
  const AUTHORS: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
    ["closed the account", () => profile("account_status = 'deactivated'"), () => profile("account_status = 'active'")],
    ["is suspended", () => db.exec(`INSERT INTO public.user_account_states(user_id, state) VALUES (${lit(author.id)}, 'suspended')`), () => db.exec(`DELETE FROM public.user_account_states WHERE user_id = ${lit(author.id)}`)],
    ["made the account private", () => profile("is_private = true"), () => profile("is_private = false")],
  ];
  for (const [how, begin, end] of AUTHORS) {
    it(`the posts of somebody who ${how} are not on the page, and are again when that is over`, async () => {
      const id = await featured();
      try {
        assert.equal(await met(id), true, "control: it was there");
        await begin();
        assert.equal(await met(id), false, how);
      } finally { await end(); }
      assert.equal(await met(id), true, "over");
    });
  }

  it("when the authors cannot be read, the page says so and shows nothing", async () => {
    const id = await featured();
    const rest = (db.client as any).rest, real = rest.fetch;
    let failed = 0;
    rest.fetch = async (input: any, init: any = {}) => (/\/rest\/v1\/profiles\?.*user_account_states/.test(decodeURIComponent(String(input?.url ?? input))) && ++failed
      ? new Response(JSON.stringify({ message: "synthetic outage", code: "57P01", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } })
      : real(input, init));
    try {
      const answer = await call("GET", "/featured", undefined, 500, null);
      assert.deepEqual([failed > 0, answer.error, JSON.stringify(answer).includes(id)], [true, "db_error", false]);
    } finally { rest.fetch = real; }
    assert.equal(await met(id), true, "readable again");
  });

  it("a post that is opened to everybody again is shown again", async () => {
    const id = await featured();
    await audience("private")(id);
    assert.equal(await met(id), false);
    await audience("public")(id);
    assert.equal(await met(id), true);
  });

  it("when nothing may be shown, the house's own posts stand in, and of those only the public ones", async () => {
    const id = await featured();
    const house = async (visibility: string) => (await call("POST", "/posts", { content: `house post, ${visibility}`, visibility }, 201, portava)).id;
    const [open, closed, followers] = [await house("public"), await house("private"), await house("public")];
    await set(followers, "visibility = 'followers_only'");
    await audience("private")(id);
    const now = await page();
    assert.equal(now.isFallback, true);
    assert.deepEqual(now.groups.flatMap((group: any) => group.posts.map((one: any) => one.postId)), [open]);
    for (const hidden of [id, closed, followers]) assert.ok(!JSON.stringify(now).includes(hidden));
  });
});
