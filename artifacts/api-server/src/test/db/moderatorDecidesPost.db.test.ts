/**
 * What a moderator decides about a post — "reject", "approve", "flag" on
 * POST /admin/media/:id/moderate — executed on a real PostgreSQL built from the
 * migration chain, through the routes the app calls.
 *
 *   - A rejected post is its author's alone, and its author cannot send it out
 *     again. The route once wrote a state that `delayed_post_status` does not
 *     have: PostgreSQL refused it, and the post stayed where it was.
 *   - A post that its author has cancelled is not published by an approval.
 *   - An approved appeal takes a rejection back, and says so only then.
 *
 * EVERY ASSERTION READS THE RESULT (CONTRIBUTING.md, "verify the resulting
 * STATE"): the stored rows, and what other people are then shown. A case that
 * says "nobody sees it" sees it somewhere first, or sees it come back.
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
import adminMediaRouter from "../../routes/adminMedia.js";
import appealsRouter from "../../routes/appeals.js";
import locationRouter from "../../routes/location.js";
import passportRouter from "../../routes/passport.js";
import postcardsRouter from "../../routes/postcards.js";
import postsRouter from "../../routes/posts.js";
import profileTabsRouter from "../../routes/profileTabs.js";

const POINT = { lat: -31.246813, lng: -98.135792 };
/** Where others meet a public post: everybody's feed has only those without a trip, and the trip's own list the rest. */
const EVERYWHERE = { alone: ["post", "profile", "passport", "feed"], onTrip: ["post", "profile", "passport", "trip"] };
const MODES = ["none", "hidden", "city_only", "trusted_circle_only", "delayed_until_exit", "delayed_until_time"] as const;
type Action = "approve" | "reject" | "flag";

describe("a moderator decides about a post", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let quiet: ReturnType<typeof watchRequests>;
  let server: Server;
  let base: string;
  let author: PressedUser;
  let stranger: PressedUser;
  let crew: PressedUser;
  let moderator: PressedUser;
  let tripId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("decided-author");
    stranger = await db.seedUser("decided-stranger");
    crew = await db.seedUser("decided-crew");
    moderator = await db.seedUser("decided-moderator");
    tripId = randomUUID();
    await db.exec(
      `INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', 'Testhaven', 'Nowhere');
       INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(tripId)}, ${lit(crew.id)}, 'member', 'accepted') ON CONFLICT DO NOTHING;
       UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(moderator.id)}`,
    );
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, postcardsRouter, passportRouter, profileTabsRouter, locationRouter, adminMediaRouter, appealsRouter]) app.use(router);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const rest = (db.client as any).rest, engine = { request: rest.fetch };
    quiet = watchRequests(engine as any);
    rest.fetch = (...args: unknown[]) => (engine.request as any)(...args);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false);
    await db?.close();
  });

  beforeEach(async () => {
    await quiet();
    _resetRateLimit();
    await db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER;
      DELETE FROM public.posts; DELETE FROM public.moderation_actions; DELETE FROM public.appeals`);
  });

  // ── what people do ──────────────────────────────────────────────────────────

  async function ask(who: PressedUser, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(base + path, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    await quiet();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  const decide = (id: string, action: Action) => ask(moderator, "POST", `/admin/media/${id}/moderate`, { target: "post", action, reason: "synthetic" });
  async function decided(id: string, action: Action): Promise<void> {
    const answer = await decide(id, action);
    assert.equal(answer.status, 200, `${action} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
  }

  /** A post with a photo and "Add to Passport", as the composer sends it. Out at once unless `over` says otherwise. */
  async function posted(over: Record<string, unknown> = {}): Promise<string> {
    const made = await ask(author, "POST", "/posts", {
      content: "paper lantern drift", visibility: "public", mediaType: "image/jpeg", addToPassport: true,
      mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`],
      locationName: "Lantern Kiosk", locationCity: "Testhaven", locationCountry: "Nowhere", locationLat: POINT.lat, locationLng: POINT.lng, locationSource: "manual",
      locationPrivacyMode: "none", showPlaceNow: true, ...over,
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return made.body.id;
  }
  const waiting = () => posted({ locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined });

  /** Everything its author can press that ever sends a post out, and then the background job, long after everything was due. */
  async function authorTriesEverything(id: string): Promise<void> {
    const day = new Date(Date.now() + 86_400_000).toISOString();
    await ask(author, "PATCH", `/posts/${id}`, { content: "paper lantern tide", visibility: "public" });
    await ask(author, "POST", `/posts/${id}/publish-now-without-location`);
    for (const locationPrivacyMode of MODES) await ask(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode, publishAfterTime: day });
    await ask(author, "POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng });
    await ask(author, "POST", `/postcards/${id}/publish`);
    await later();
  }
  /** The author's cancellation arrives after the server has read the post, and before it writes it. */
  async function whileCancelling<T>(id: string, press: () => Promise<T>): Promise<T> {
    const rest = (db.client as any).rest, real = rest.fetch;
    let met = false;
    rest.fetch = async (input: any, init: any = {}) => {
      const writesPosts = /\/rest\/v1\/posts\b/.test(String(input?.url ?? input)) && String(init.method ?? "GET").toUpperCase() === "PATCH";
      if (writesPosts && !met) { met = true; await set(id, "post_status = 'canceled'"); }
      return real(input, init);
    };
    try { return await press(); } finally { rest.fetch = real; assert.ok(met, "the post was not written, so nothing came in between"); }
  }
  const cancels = (id: string) => ask(author, "POST", `/posts/${id}/cancel-delayed-publish`);
  async function later(): Promise<void> {
    await db.exec("UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE publish_eligible_at IS NOT NULL");
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
  }

  // ── what the world looks like ───────────────────────────────────────────────

  const one = async <T>(sql: string) => (await db.query<T>(sql))[0]!;
  const row = (id: string) => one<{ post_status: string; status: string; deleted: boolean }>(`SELECT post_status::text, status::text, deleted_at IS NOT NULL AS deleted FROM public.posts WHERE id = ${lit(id)}`);
  const state = async (id: string) => (await row(id)).post_status;
  const set = (id: string, change: string) => db.exec(`UPDATE public.posts SET ${change} WHERE id = ${lit(id)}`);
  const records = async (id: string) =>
    (await db.query<{ action_type: string }>(`SELECT action_type FROM public.moderation_actions WHERE metadata->>'target_id' = ${lit(id)} AND target_user_id = ${lit(author.id)} AND performed_by = ${lit(moderator.id)} ORDER BY created_at`)).map((r) => r.action_type);

  /** Where somebody meets it: the post itself, its author's profile and passport, everybody's feed, and the trip's. */
  async function seenBy(who: PressedUser, id: string): Promise<string[]> {
    const places: Array<[string, string]> = [
      ["post", `/posts/${id}`], ["profile", `/users/${author.handle}/posts`], ["passport", `/users/${author.handle}/passport/postcards`], ["feed", "/posts?feed=global"], ["trip", `/trips/${tripId}/posts`],
    ];
    const seen: string[] = [];
    for (const [name, path] of places) {
      const { status, body } = await ask(who, "GET", path);
      assert.ok(status === 200 || (status === 404 && name === "post"), `${name} answered ${status}: ${JSON.stringify(body)}`);
      if (JSON.stringify(body).includes(id)) seen.push(name);
    }
    return seen;
  }
  async function assertOthersSee(id: string, where: readonly string[]): Promise<void> {
    for (const who of [stranger, crew]) assert.deepEqual(await seenBy(who, id), where, who === crew ? "somebody on the trip" : "a stranger");
  }

  // ── "reject" ────────────────────────────────────────────────────────────────

  it("\"reject\" takes a post that is out away from everybody but its author", async () => {
    for (const [over, where] of [[{}, EVERYWHERE.alone], [{ tripId }, EVERYWHERE.onTrip]] as const) {
      const id = await posted(over);
      await assertOthersSee(id, where);
      await decided(id, "reject");
      assert.deepEqual(await row(id), { post_status: "private", status: "active", deleted: false });
      await assertOthersSee(id, []);
      const own = await ask(author, "GET", `/posts/${id}`);
      assert.deepEqual([own.status, own.body.content], [200, "paper lantern drift"], "its author still reads it");
      assert.deepEqual(await records(id), ["content_removed"]);
    }
  });

  it("\"reject\" ends the review of a post that was held, and nobody ever sees it", async () => {
    const id = await posted();
    await decided(id, "flag");
    assert.equal(await state(id), "pending_safety_review");
    await decided(id, "reject");
    assert.equal(await state(id), "private");
    await assertOthersSee(id, []);
    assert.deepEqual((await ask(author, "GET", "/posts/pending")).body.posts, [], "nothing is left to wait for");
    assert.deepEqual(await records(id), ["content_flagged", "content_removed"]);
  });

  it("a rejected post stays away, whatever its author presses", async () => {
    const id = await waiting();
    assert.equal(await state(id), "pending_location_exit");
    await decided(id, "reject");
    await authorTriesEverything(id);
    assert.equal(await state(id), "private");
    await cancels(id); // and by way of a cancelled post, which its author may post again
    await authorTriesEverything(id);
    assert.notEqual(await state(id), "published");
    await assertOthersSee(id, []);
  });

  it("CONTROL: the same presses do send out a post that nobody rejected", async () => {
    const id = await waiting();
    await assertOthersSee(id, []);
    await authorTriesEverything(id);
    assert.equal(await state(id), "published");
    await assertOthersSee(id, EVERYWHERE.alone);
  });

  it("nor does a postcard whose publication broke off come back when its author finishes it", async () => {
    for (const rejected of [false, true]) { // not rejected: the control, it is finished and goes out
      const id = await waiting();
      await set(id, "postcard_draft_state = 'published', visibility = 'private', publish_after_exit = true, location_privacy_mode = 'none', post_status = 'published'");
      await db.exec(`UPDATE public.delayed_post_location_events SET metadata = '{"visibility":"public"}' WHERE post_id = ${lit(id)} AND event_type = 'created_pending'`);
      if (rejected) await decided(id, "reject");
      assert.equal((await ask(author, "POST", `/postcards/${id}/publish`)).status, 200);
      assert.equal(await state(id), rejected ? "private" : "pending_location_exit");
      await ask(author, "POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng });
      await later();
      await assertOthersSee(id, rejected ? [] : EVERYWHERE.alone);
    }
  });

  it("a moderator can take a rejection back", async () => {
    const id = await posted();
    await decided(id, "reject");
    await assertOthersSee(id, []);
    await decided(id, "approve");
    assert.equal(await state(id), "published");
    await assertOthersSee(id, EVERYWHERE.alone);
    assert.deepEqual(await records(id), ["content_removed", "content_approved"]);
  });

  it("and then whoever is mentioned in it hears of it, once", async () => {
    const id = await posted({ content: `paper lantern drift with @${stranger.handle}`, locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined });
    const told = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM public.notifications WHERE user_id = ${lit(stranger.id)} AND source_id = ${lit(id)} AND event_type = 'pulse.user_tagged'`)).n;
    await decided(id, "reject");
    assert.equal(await told(), 0);
    for (const again of ["approve", "reject", "approve"] as const) await decided(id, again);
    assert.equal(await told(), 1);
  });

  // ── "approve" ───────────────────────────────────────────────────────────────

  it("\"approve\" lets a post out of the review", async () => {
    const id = await posted();
    await decided(id, "flag");
    await assertOthersSee(id, []);
    await decided(id, "approve");
    assert.equal(await state(id), "published");
    await assertOthersSee(id, EVERYWHERE.alone);
  });

  it("\"approve\" does not publish a post that its author has cancelled, and says so", async () => {
    const id = await waiting();
    assert.equal((await cancels(id)).status, 200);
    const answer = await decide(id, "approve");
    assert.deepEqual([answer.status, answer.body.error], [409, "conflict"]);
    assert.match(answer.body.message, /author has cancelled/);
    assert.equal(await state(id), "canceled");
    await assertOthersSee(id, []);
    assert.deepEqual(await records(id), [], "no decision is on record that was not carried out");
  });

  it("nor one that its author cancels while the moderator presses", async () => {
    const id = await waiting();
    assert.equal((await whileCancelling(id, () => decide(id, "approve"))).status, 409);
    assert.equal(await state(id), "canceled");
    await assertOthersSee(id, []);
    assert.deepEqual(await records(id), []);
  });

  it("a cancelled post can still be rejected, and then its author cannot send it out", async () => {
    const id = await waiting();
    await cancels(id);
    await decided(id, "reject");
    assert.equal(await state(id), "private");
    await authorTriesEverything(id);
    await assertOthersSee(id, []);
  });

  // ── an appeal against "reject" ──────────────────────────────────────────────

  /** Its author appeals, and a moderator is about to approve. What the queue says of the post, and the appeal. */
  async function appeals(id: string): Promise<{ was: string | null; approve: () => Promise<{ status: number; body: any }>; appeal: string }> {
    const made = await ask(author, "POST", "/appeals", { targetType: "post", targetId: id, reason: "synthetic appeal about a post" });
    assert.ok(made.status < 300, JSON.stringify(made.body));
    const { id: appeal } = await one<{ id: string }>(`SELECT id::text FROM public.appeals WHERE target_id::text = ${lit(id)}`);
    const queue = await ask(moderator, "GET", "/appeals?state=submitted");
    const entry = queue.body.appeals.find((a: any) => a.id === appeal);
    assert.equal((await ask(moderator, "PATCH", `/appeals/${appeal}`, { state: "under_review" })).status, 200);
    return { was: entry.about.status, appeal, approve: () => ask(moderator, "PATCH", `/appeals/${appeal}`, { state: "approved" }) };
  }
  async function appealed(id: string): Promise<{ was: string | null; restored: boolean; action: string }> {
    const { was, approve } = await appeals(id), done = await approve();
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return { was, restored: done.body.restored, action: done.body.reversalAction };
  }

  it("an approved appeal brings a rejected post back, and its author is told so", async () => {
    const id = await posted();
    await decided(id, "reject");
    await assertOthersSee(id, []);
    assert.deepEqual(await appealed(id), { was: "hidden", restored: true, action: "post_restored" });
    assert.deepEqual(await row(id), { post_status: "published", status: "active", deleted: false });
    await assertOthersSee(id, EVERYWHERE.alone);
  });

  it("what its author did with a rejected post stays: archived, deleted or cancelled", async () => {
    const archived = await posted(), deleted = await posted(), cancelled = await posted();
    for (const id of [archived, deleted, cancelled]) await decided(id, "reject");
    assert.equal((await ask(author, "POST", `/posts/${archived}/archive`)).status, 200);
    assert.equal((await ask(author, "DELETE", `/posts/${deleted}`)).status, 204);
    await set(cancelled, "post_status = 'canceled'");
    assert.deepEqual([(await appealed(archived)).restored, (await row(archived)).status], [true, "hidden"], "the rejection goes, the archive stays");
    assert.deepEqual(await appealed(deleted), { was: "removed", restored: false, action: "decision_not_in_force" });
    assert.deepEqual([(await appealed(cancelled)).restored, await state(cancelled)], [false, "canceled"]);
    assert.deepEqual(await row(deleted), { post_status: "private", status: "deleted", deleted: true });
    for (const id of [deleted, cancelled]) await assertOthersSee(id, []);
    assert.equal((await ask(stranger, "GET", `/posts/${archived}`)).status, 404);
  });

  it("an appeal does not send out a rejected post that its author cancels while it is approved", async () => {
    const id = await posted();
    await decided(id, "reject");
    const { appeal, approve } = await appeals(id);
    const answer = await whileCancelling(id, approve);
    assert.deepEqual([answer.status, answer.body.error], [422, "reversal_failed"]);
    assert.equal(await state(id), "canceled");
    await assertOthersSee(id, []);
    assert.equal((await one<{ state: string }>(`SELECT state::text FROM public.appeals WHERE id = ${lit(appeal)}`)).state, "under_review", "it can still be decided");
  });

  // ── every state ─────────────────────────────────────────────────────────────

  it("the database knows every state that a decision writes, from every state a post can be in", async () => {
    const labels = (await db.query<{ label: string }>("SELECT enumlabel AS label FROM pg_enum WHERE enumtypid = 'public.delayed_post_status'::regtype ORDER BY enumsortorder")).map((r) => r.label);
    assert.ok(labels.length > 0);
    const wanted: Record<Action, string> = { approve: "published", reject: "private", flag: "pending_safety_review" };
    const id = await posted();
    for (const from of labels) for (const action of Object.keys(wanted) as Action[]) {
      await set(id, `post_status = ${lit(from)}`);
      const refused = action === "approve" && from === "canceled";
      assert.equal((await decide(id, action)).status, refused ? 409 : 200, `${action} from ${from}`);
      assert.equal(await state(id), refused ? from : wanted[action], `${action} from ${from}`);
    }
  });

  it("a post that is not there is 404 for every decision, and nothing is recorded", async () => {
    for (const action of ["approve", "reject", "flag"] as const) {
      const id = randomUUID();
      assert.equal((await decide(id, action)).status, 404, action);
      assert.deepEqual(await records(id), []);
    }
  });
});
