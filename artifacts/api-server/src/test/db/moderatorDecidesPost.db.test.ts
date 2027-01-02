/**
 * What a moderator decides about a post — "reject", "approve", "flag" on
 * POST /admin/media/:id/moderate — executed on a real PostgreSQL built from the
 * migration chain, through the routes the app calls.
 *
 *   - A rejected post is its author's alone, and its author cannot send it out
 *     again. The route once wrote a state that `delayed_post_status` does not
 *     have: PostgreSQL refused it, and the post stayed where it was.
 *   - An approval says that nothing is wrong with a post, and no more. When a
 *     post goes out, and whether it does, stays its author's choice: one that
 *     waited waits again, and one that they have cancelled stays cancelled.
 *   - An approved appeal takes a rejection back, and says so only then. It sends out
 *     no more than an approval does.
 *   - The answer names the state that the post is in now, so that the moderator
 *     can be told why others do not see a post that was approved.
 *   - A postcard whose photo has not arrived is a draft, and publishes itself or is
 *     published when it has. One that is rejected or escalated does neither, and an
 *     approval makes it the draft again that it was. PostgreSQL once refused both.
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
import adminRouter from "../../routes/admin.js";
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
    for (const router of [postsRouter, postcardsRouter, passportRouter, profileTabsRouter, locationRouter, adminRouter, adminMediaRouter, appealsRouter]) app.use(router);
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
  const leaves = (id: string) => ask(author, "POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng });
  const waitingAfterLeaving = async () => { const id = await waiting(); assert.equal((await leaves(id)).status, 200); return id; };
  const waitingForATime = (over: Record<string, unknown> = {}) =>
    posted({ locationPrivacyMode: "delayed_until_time", showPlaceNow: undefined, publishAfterTime: new Date(Date.now() + 86_400_000).toISOString(), ...over });

  /** A postcard that its author has posted, and whose photo is still on its way. The app of today publishes it itself, afterwards (`deferPublication`); without that, the server does when the photo is there. */
  async function draft(over: Record<string, unknown> = {}): Promise<string> {
    const made = await ask(author, "POST", "/postcards", {
      caption: "paper lantern drift", visibility: "public", locationName: "Lantern Kiosk", locationCity: "Testhaven", locationCountry: "Nowhere", locationLat: POINT.lat, locationLng: POINT.lng, ...over,
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const file = randomUUID();
    await db.exec(`INSERT INTO public.post_media(id, post_id, user_id, media_type, mime_type, storage_bucket, storage_path, public_url, processing_status, moderation_status)
      VALUES (${lit(file)}, ${lit(made.body.id)}, ${lit(author.id)}, 'image', 'image/jpeg', 'post-media', ${lit(`${author.id}/${made.body.id}/${file}.jpg`)}, ${lit(`post-media/${author.id}/${made.body.id}/${file}.jpg`)}, 'pending', 'pending')`);
    return made.body.id;
  }
  /** The photo is there, and the app says so. What the server does to the file itself has its own suites (postcardCaptureUpload). */
  async function photoArrives(id: string): Promise<{ status: number; body: any }> {
    await db.exec(`UPDATE public.post_media SET processing_status = 'ready', moderation_status = 'approved', width = 8, height = 8 WHERE post_id = ${lit(id)}`);
    const { id: file } = await one<{ id: string }>(`SELECT id FROM public.post_media WHERE post_id = ${lit(id)}`);
    return ask(author, "POST", `/postcards/${id}/media/${file}/complete`, { mimeType: "image/jpeg", fileSizeBytes: 1 });
  }
  const publishes = (id: string) => ask(author, "POST", `/postcards/${id}/publish`);

  /** Everything its author can press that ever sends a post out, and then the background job, long after everything was due. */
  async function authorTriesEverything(id: string): Promise<void> {
    const day = new Date(Date.now() + 86_400_000).toISOString();
    await ask(author, "PATCH", `/posts/${id}`, { content: "paper lantern tide", visibility: "public" });
    await ask(author, "POST", `/posts/${id}/publish-now-without-location`);
    for (const locationPrivacyMode of MODES) await ask(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode, publishAfterTime: day });
    await leaves(id);
    await ask(author, "POST", `/postcards/${id}/publish`);
    await later();
  }
  const cancels = (id: string) => ask(author, "POST", `/posts/${id}/cancel-delayed-publish`);
  async function later(): Promise<void> {
    await db.exec("UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE publish_eligible_at IS NOT NULL");
    await jobRuns();
  }
  async function jobRuns(): Promise<void> {
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
  }

  /** What the server asks the database passes through here, until `press` is answered. */
  async function between<T>(press: () => Promise<T>, meets: (table: string, method: string) => Promise<Response | void>): Promise<T> {
    const rest = (db.client as any).rest, real = rest.fetch;
    rest.fetch = async (input: any, init: any = {}) => {
      const table = /\/rest\/v1\/((?:rpc\/)?\w+)/.exec(String(input?.url ?? input))?.[1] ?? "";
      return (await meets(table, String(init.method ?? "GET").toUpperCase())) ?? real(input, init);
    };
    try { return await press(); } finally { rest.fetch = real; }
  }
  /** The author cancels after a decision has read the post, and before it is written. */
  async function cancelledMeanwhile<T>(id: string, press: () => Promise<T>): Promise<T> {
    let met = false;
    const answer = await between(press, async (table, method) => {
      if (table === "posts" && method === "PATCH" && !met) { met = true; await set(id, "post_status = 'canceled'"); }
    });
    assert.ok(met, "the decision wrote nothing, so nothing came in between");
    return answer;
  }

  // ── what the world looks like ───────────────────────────────────────────────

  const one = async <T>(sql: string) => (await db.query<T>(sql))[0]!;
  const row = (id: string) => one<{ post_status: string; status: string; deleted: boolean }>(`SELECT post_status::text, status::text, deleted_at IS NOT NULL AS deleted FROM public.posts WHERE id = ${lit(id)}`);
  const state = async (id: string) => (await row(id)).post_status;
  const set = (id: string, change: string) => db.exec(`UPDATE public.posts SET ${change} WHERE id = ${lit(id)}`);
  /** A postcard as it is stored: all that says whether, when and to whom it goes out. */
  const postcard = (id: string) => one<Record<string, unknown>>(`SELECT post_status::text, visibility::text, postcard_draft_state AS lifecycle, postcard_requested_visibility::text AS "for", postcard_publish_on_complete AS "publishesItself",
    postcard_cleanup_pending AS "beingRemoved", publish_after_exit AS "waitsForExit", published_at IS NOT NULL AS "wasOut", status::text, deleted_at IS NOT NULL AS deleted FROM public.posts WHERE id = ${lit(id)}`);
  const DRAFT = { post_status: "draft", visibility: "private", lifecycle: "draft", for: "public", publishesItself: true, beingRemoved: false, waitsForExit: false, wasOut: false, status: "active", deleted: false };
  /** What the passport shows of a post is a row of its own. */
  const inPassport = async (id: string) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM public.passport_postcards WHERE post_id = ${lit(id)}`)).n;
  const records = async (id: string) =>
    (await db.query<{ action_type: string }>(`SELECT action_type FROM public.moderation_actions WHERE metadata->>'target_id' = ${lit(id)} AND target_user_id = ${lit(author.id)} AND performed_by = ${lit(moderator.id)} ORDER BY created_at`)).map((r) => r.action_type);

  /** How often the stranger was told that this post mentions them. */
  const told = async (id: string) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM public.notifications WHERE user_id = ${lit(stranger.id)} AND source_id = ${lit(id)} AND event_type = 'pulse.user_tagged'`)).n;

  /** Where somebody meets each of them: the post itself, its author's profile and passport, everybody's feed, and the trip's. */
  async function seenBy(who: PressedUser, ids: readonly string[]): Promise<string[][]> {
    const lists: Array<[string, string]> = [
      ["profile", `/users/${author.handle}/posts`], ["passport", `/users/${author.handle}/passport/postcards`], ["feed", "/posts?feed=global"], ["trip", `/trips/${tripId}/posts`],
    ];
    const seen: string[][] = ids.map(() => []);
    for (const [name, path] of [...ids.map((id) => ["post", `/posts/${id}`]), ...lists] as Array<[string, string]>) {
      const { status, body } = await ask(who, "GET", path);
      assert.ok(status === 200 || (status === 404 && name === "post"), `${name} answered ${status}: ${JSON.stringify(body)}`);
      ids.forEach((id, i) => { if (JSON.stringify(body).includes(id)) seen[i]!.push(name); });
    }
    return seen;
  }
  async function assertOthersSee(which: string | readonly string[], where: readonly string[]): Promise<void> {
    const ids = typeof which === "string" ? [which] : which;
    for (const who of [stranger, crew]) assert.deepEqual(await seenBy(who, ids), ids.map(() => where), who === crew ? "somebody on the trip" : "a stranger");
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
      await leaves(id);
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

  it("and then whoever its author has mentioned in it meanwhile hears of it, once", async () => {
    const id = await posted();
    await decided(id, "reject");
    await ask(author, "PATCH", `/posts/${id}`, { content: `paper lantern drift with @${stranger.handle}` });
    assert.equal(await told(id), 0);
    for (const again of ["approve", "reject", "approve"] as const) await decided(id, again);
    assert.equal(await told(id), 1);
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

  it("\"approve\" leaves a post that waits waiting, whatever was decided about it before", async () => {
    const cases: Array<[() => Promise<string>, string, Action[]]> = [
      ...([[], ["flag"], ["reject"], ["flag", "reject"], ["reject", "flag"], ["flag", "approve", "reject"]] as Action[][])
        .map((before): [() => Promise<string>, string, Action[]] => [waiting, "pending_location_exit", before]),
      [waitingAfterLeaving, "pending_delay", ["flag"]],
      [waitingForATime, "pending_delay", ["reject"]],
    ];
    const ids: string[] = [];
    for (const [post, waits, before] of cases) {
      const id = await post();
      assert.equal(await state(id), waits);
      for (const action of [...before, "approve"] as const) await decided(id, action);
      assert.equal(await state(id), waits, `${waits}: ${[...before, "approve"].join(", ")}`);
      assert.equal((await records(id)).at(-1), "content_approved");
      ids.push(id);
    }
    await jobRuns(); // nothing is due
    await assertOthersSee(ids, []);

    // The wait is a real one: it ends as it would have without a moderator.
    for (const id of ids) if (await state(id) === "pending_location_exit") assert.equal((await leaves(id)).status, 200);
    await later();
    await assertOthersSee(ids, EVERYWHERE.alone);
  });

  it("nobody who is mentioned hears of a waiting post by an approval, but when it goes out", async () => {
    const id = await posted({ content: `paper lantern drift with @${stranger.handle}`, locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined });
    for (const action of ["approve", "flag", "approve"] as const) await decided(id, action);
    assert.equal(await told(id), 0);
    await leaves(id);
    await later();
    assert.equal(await told(id), 1);
  });

  it("the place of a waiting post does not get on the list that everybody sees by an approval, but when the post goes out", async () => {
    await db.setFlag("external_places_enabled", true);
    const listed = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM public.places WHERE name = 'Lantern Pier'")).n;
    const id = await waitingForATime({ locationName: "Lantern Pier" });
    for (const action of ["approve", "flag", "approve"] as const) await decided(id, action);
    assert.equal(await listed(), 0);
    await later();
    assert.equal(await listed(), 1);
    await decided(id, "reject");
    assert.equal(await listed(), 0);
    await decided(id, "approve");
    assert.equal(await listed(), 1);
    await db.setFlag("external_places_enabled", false);
  });

  it("a post whose time comes during the review goes out with the next run of the job, not by the approval", async () => {
    const id = await waitingForATime();
    await decided(id, "flag");
    await later();
    assert.equal(await state(id), "pending_safety_review");
    await decided(id, "approve");
    assert.equal(await state(id), "pending_delay");
    await assertOthersSee(id, []);
    await jobRuns();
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
    assert.equal((await cancelledMeanwhile(id, () => decide(id, "approve"))).status, 409);
    assert.equal(await state(id), "canceled");
    await assertOthersSee(id, []);
    assert.deepEqual(await records(id), []);
  });

  it("nor one that was cancelled before the review, during it, or after an earlier one", async () => {
    const ids: string[] = [];
    for (const before of [["flag"], ["reject"], ["flag", "reject"]] as Action[][]) {
      const id = await waiting();
      await cancels(id);
      for (const action of [...before, "approve"] as const) await decided(id, action);
      assert.equal(await state(id), "canceled", before.join(", "));
      ids.push(id);
    }
    const during = await waiting();
    await decided(during, "flag");
    assert.equal((await cancels(during)).status, 403, "a review is not ended by its author (lib/authorRelease.ts)");
    await set(during, "post_status = 'canceled'"); // until 2026-12-26 it was
    assert.equal((await decide(during, "approve")).status, 409);
    const twice = await waiting();
    await decided(twice, "flag");
    await decided(twice, "approve");
    await cancels(twice);
    await decided(twice, "flag");
    await decided(twice, "approve");
    for (const id of [during, twice]) assert.equal(await state(id), "canceled");
    ids.push(during, twice);
    for (const id of ids) await leaves(id);
    await later();
    await assertOthersSee(ids, []);
  });

  it("nor one that its author cancels while a moderator flags or rejects it", async () => {
    for (const action of ["flag", "reject"] as const) {
      const id = await waiting();
      assert.equal((await cancelledMeanwhile(id, () => decide(id, action))).status, 200);
      assert.equal(await state(id), action === "flag" ? "pending_safety_review" : "private");
      await decided(id, "approve");
      assert.equal(await state(id), "canceled", action);
      await assertOthersSee(id, []);
    }
  });

  it("a post that no moderator put under review goes back to what its author chose, too", async () => {
    // The third geotag credit in a day at one venue was the last: the next post there is held as it is created.
    const credited = await posted();
    await db.exec(`INSERT INTO public.delayed_post_location_events(post_id, user_id, event_type, metadata) SELECT ${lit(credited)}, ${lit(author.id)}, 'geotag_credit_awarded', '{"venue_name":"Lantern Kiosk"}' FROM generate_series(1, 3)`);
    const there = { locationSource: "gps", userGpsLat: POINT.lat, userGpsLng: POINT.lng, venueName: "Lantern Kiosk" };
    for (const [over, back, where] of [
      [{}, "published", EVERYWHERE.alone],
      [{ locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined }, "pending_location_exit", []],
    ] as const) {
      const id = await posted({ ...there, ...over });
      assert.equal(await state(id), "pending_safety_review");
      await decided(id, "approve");
      assert.equal(await state(id), back);
      await assertOthersSee(id, where);
    }
  });

  it("and so does one that was put under review before the decisions kept what they replaced", async () => {
    const out = async () => { const id = await waiting(); await leaves(id); await later(); return id; };
    const cancelled = async () => { const id = await waiting(); await cancels(id); return id; };
    const reviewedThenCancelled = async () => { const id = await waiting(); await decided(id, "flag"); await decided(id, "approve"); await cancels(id); return id; };
    for (const [post, was] of [[posted, "published"], [out, "published"], [waiting, "pending_location_exit"], [waitingAfterLeaving, "pending_delay"], [waitingForATime, "pending_delay"], [cancelled, "canceled"], [reviewedThenCancelled, "canceled"]] as const) {
      for (const held of ["pending_safety_review", "private"]) {
        const id = await post();
        assert.equal(await state(id), was);
        await set(id, `post_status = ${lit(held)}`);
        await decided(id, "approve");
        assert.equal(await state(id), was, `${was}, held as ${held}`);
      }
    }
  });

  it("an approval that cannot find out what the post was changes nothing, and is not on record", async () => {
    for (const unread of ["moderation_actions", "delayed_post_location_events"]) {
      const id = await waiting();
      await set(id, "post_status = 'pending_safety_review'");
      let met = false;
      const answer = await between(() => decide(id, "approve"), async (table, method) => {
        if (table !== unread || method !== "GET") return;
        met = true;
        return new Response(JSON.stringify({ code: "XX000", message: "synthetic failure" }), { status: 500, headers: { "content-type": "application/json" } });
      });
      assert.ok(met, `${unread} was not asked`);
      assert.equal(answer.status, 500, JSON.stringify(answer.body));
      assert.equal(await state(id), "pending_safety_review");
      assert.deepEqual(await records(id), []);
      await decided(id, "approve");
      assert.equal(await state(id), "pending_location_exit");
    }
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

  it("a rejected post that waited waits again after an approved appeal, and one that was cancelled stays so", async () => {
    const mentions = (over: Record<string, unknown> = {}) => posted({ content: `paper lantern drift with @${stranger.handle}`, locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined, ...over });
    const cancelled = async () => { const id = await mentions(); await cancels(id); return id; };
    const forATime = () => mentions({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 86_400_000).toISOString() });
    const ids: string[] = [], waits: string[] = [];
    for (const [post, was, before] of [[mentions, "pending_location_exit", ["reject"]], [forATime, "pending_delay", ["flag", "reject"]], [cancelled, "canceled", ["reject"]]] as const) {
      const id = await post();
      assert.equal(await state(id), was);
      for (const action of before) await decided(id, action);
      assert.deepEqual(await appealed(id), { was: "hidden", restored: true, action: "post_restored" });
      assert.deepEqual(await row(id), { post_status: was, status: "active", deleted: false });
      ids.push(id);
      if (was !== "canceled") waits.push(id);
    }
    await jobRuns(); // nothing is due
    await assertOthersSee(ids, []);
    for (const id of ids) assert.equal(await told(id), 0);

    // The wait is a real one: it ends as it would have without a moderator.
    assert.equal((await leaves(ids[0]!)).status, 200);
    await later();
    await assertOthersSee(waits, EVERYWHERE.alone);
    for (const id of waits) assert.equal(await told(id), 1);
    assert.equal(await state(ids[2]!), "canceled");
    await assertOthersSee(ids[2]!, []);
  });

  it("an approved appeal does its work also where the table of place links is not there yet", async () => {
    const id = await posted({ content: `paper lantern drift with @${stranger.handle}` });
    await decided(id, "reject");
    await ask(author, "PATCH", `/posts/${id}`, { content: `paper lantern tide with @${stranger.handle}` });
    await db.exec("DELETE FROM public.notifications; ALTER TABLE public.post_entity_mentions RENAME TO post_entity_mentions_away");
    try { assert.deepEqual(await appealed(id), { was: "hidden", restored: true, action: "post_restored" }); }
    finally { await db.exec("ALTER TABLE public.post_entity_mentions_away RENAME TO post_entity_mentions"); }
    assert.equal(await state(id), "published");
    await assertOthersSee(id, EVERYWHERE.alone);
    assert.equal(await told(id), 1, "whoever is mentioned hears of it");
  });

  it("a rejected post that was then removed for a report is back from both after an approved appeal", async () => {
    const id = await posted();
    await decided(id, "reject");
    // As remove_reported_content (migration 4004) leaves it: the post and its record in one moment.
    await db.exec(`WITH gone AS (UPDATE public.posts SET deleted_at = now(), status = 'deleted' WHERE id = ${lit(id)} RETURNING id, author_id, deleted_at)
      INSERT INTO public.moderation_actions(target_user_id, performed_by, action_type, created_at, metadata)
      SELECT author_id, ${lit(moderator.id)}, 'content_removed', deleted_at, jsonb_build_object('command', 'REMOVE_REPORTED_CONTENT_V1', 'target_type', 'post', 'target_id', id, 'previous_status', 'active', 'previous_post_status', 'private') FROM gone`);
    assert.deepEqual(await appealed(id), { was: "removed", restored: true, action: "post_restored" });
    assert.deepEqual(await row(id), { post_status: "published", status: "active", deleted: false });
    await assertOthersSee(id, EVERYWHERE.alone);
  });

  it("an appeal that cannot find out what the post was gives nothing back, and can still be decided", async () => {
    const id = await waiting();
    await set(id, "post_status = 'private'");
    const { appeal, approve } = await appeals(id);
    let met = false;
    const answer = await between(approve, async (table, method) => {
      if (table !== "delayed_post_location_events" || method !== "GET") return;
      met = true;
      return new Response(JSON.stringify({ code: "XX000", message: "synthetic failure" }), { status: 500, headers: { "content-type": "application/json" } });
    });
    assert.ok(met, "it was not asked");
    assert.deepEqual([answer.status, answer.body.error, await state(id)], [422, "reversal_failed", "private"]);
    assert.equal((await one<{ state: string }>(`SELECT state::text FROM public.appeals WHERE id = ${lit(appeal)}`)).state, "under_review");
    assert.equal((await approve()).status, 200);
    assert.equal(await state(id), "pending_location_exit");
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
    const answer = await cancelledMeanwhile(id, approve);
    assert.deepEqual([answer.status, answer.body.error], [422, "reversal_failed"]);
    assert.equal(await state(id), "canceled");
    await assertOthersSee(id, []);
    assert.equal((await one<{ state: string }>(`SELECT state::text FROM public.appeals WHERE id = ${lit(appeal)}`)).state, "under_review", "it can still be decided");
  });

  // ── a postcard that is still a draft ────────────────────────────────────────

  /** How a draft is stored while a moderator holds it. */
  const HELD = { reject: "private", flag: "pending_safety_review" } as const;

  it("\"reject\" and \"flag\" take a draft out of its author's hands: it does not go out by itself, nor by anything that its author presses", async () => {
    const ids: string[] = [];
    for (const action of ["reject", "flag"] as const) for (const deferPublication of [false, true]) {
      const id = await draft({ deferPublication });
      const answer = await decide(id, action);
      assert.deepEqual([answer.status, answer.body], [200, { ok: true, id, action, target: "post", audit: "recorded", ...(action === "reject" ? { notified: true } : {}), postStatus: HELD[action] }]);
      const held = { ...DRAFT, publishesItself: !deferPublication, post_status: HELD[action], lifecycle: "published", visibility: "public" };
      assert.deepEqual(await postcard(id), held);
      assert.deepEqual(await records(id), [action === "reject" ? "content_removed" : "content_flagged"]);

      assert.equal((await photoArrives(id)).status, 200, "its photo is complete all the same");
      assert.deepEqual(await postcard(id), held, "and it has not published itself");
      await authorTriesEverything(id);
      await photoArrives(id);
      assert.deepEqual(await postcard(id), held);
      assert.equal(await inPassport(id), 0);
      const own = await ask(author, "GET", `/posts/${id}`);
      assert.deepEqual([own.status, own.body.content], [200, "paper lantern tide"], "its author still reads it");
      ids.push(id);
    }
    const escalated = ids.at(-1)!; // it is on the page of waiting posts
    assert.equal((await cancels(escalated)).status, 403, "a review is not ended by its author (lib/authorRelease.ts)");
    await authorTriesEverything(escalated);
    assert.equal(await state(escalated), "pending_safety_review");
    await assertOthersSee(ids, []);
  });

  it("the author is told that a review ended well, once, and what becomes of the post", async () => {
    const news = async (id: string) => (await db.query<{ body: string; action_url: string }>(`SELECT body, action_url FROM public.notifications WHERE user_id = ${lit(author.id)} AND source_id = ${lit(id)} AND event_type = 'pulse.post_approved' ORDER BY created_at`)).map((n) => [n.body.replace(/^“.*” /, ""), n.action_url]);
    const alone = await posted({ visibility: "private", locationPrivacyMode: "none" }), archived = await posted();
    assert.equal((await ask(author, "POST", `/posts/${archived}/archive`)).status, 200);
    const cases: Array<[string, string, string]> = [
      [alone, "was approved.", "/post/"], [archived, "was approved.", "/post/"], // nobody else sees either of them
      [await posted(), "is out now.", "/post/"], [await waiting(), "goes out once you have left the place.", "/pending-posts"], [await draft(), "is your draft again.", "/post/"],
    ];
    for (const [id, text, link] of cases) {
      await decided(id, "approve"); // nothing was held, so there is nothing to tell
      assert.deepEqual(await news(id), []);
      for (const held of ["flag", "reject"] as const) { await decided(id, held); await decided(id, "approve"); await decided(id, "approve"); }
      const said = [text, link === "/post/" ? link + id : link];
      assert.deepEqual(await news(id), [said, said]);
    }
    const stored = JSON.stringify(await db.query(`SELECT * FROM public.notifications WHERE event_type = 'pulse.post_approved'`));
    assert.equal(stored.includes(moderator.id), false, "not who decided");
  });

  it("CONTROL: a draft that nobody decided about does go out, by itself or when its author publishes it", async () => {
    const itself = await draft(), pressed = await draft({ deferPublication: true });
    assert.deepEqual([await postcard(itself), await postcard(pressed)], [DRAFT, { ...DRAFT, publishesItself: false }]);
    await assertOthersSee([itself, pressed], []);
    for (const id of [itself, pressed]) assert.equal((await photoArrives(id)).status, 200);
    assert.deepEqual([await state(itself), await state(pressed)], ["published", "draft"]);
    assert.deepEqual([(await publishes(pressed)).status, await state(pressed)], [200, "published"]);
    assert.deepEqual([await inPassport(itself), await inPassport(pressed)], [1, 1]);
    await assertOthersSee([itself, pressed], EVERYWHERE.alone);
  });

  it("whoever publishes a draft that a moderator holds is told so, in the word on which the app keeps it", async () => {
    // Any other refusal makes the app give up and delete the draft (publicationWait, postcardUploadPipeline.ts).
    const id = await draft({ deferPublication: true });
    await photoArrives(id);
    for (const action of ["flag", "reject"] as const) {
      await decided(id, action);
      const { status, body } = await publishes(id);
      assert.deepEqual([status, body], [409, { ok: false, error: "held_for_review" }], action);
      assert.equal(await state(id), HELD[action]);
    }
  });

  it("an approval makes it the draft again that it was, and then it goes out as its author wanted it to", async () => {
    const cases: Array<[Record<string, unknown>, Action[], readonly string[]]> = [
      [{}, ["reject"], EVERYWHERE.alone], [{ deferPublication: true }, ["flag"], EVERYWHERE.alone],
      [{ tripId, visibility: "trip_only", deferPublication: true }, ["flag", "reject"], []], [{ visibility: "private" }, ["reject", "flag", "approve", "reject"], []],
    ];
    for (const [over, before, strangerSees] of cases) {
      const id = await draft(over);
      const was = await postcard(id);
      for (const action of before) await decided(id, action);
      await authorTriesEverything(id);
      if (over.visibility) assert.equal((await ask(author, "PATCH", `/posts/${id}`, { visibility: over.visibility })).status, 200); // one of the things that they pressed made it public
      const answer = await decide(id, "approve");
      assert.deepEqual([answer.status, answer.body.postStatus], [200, "draft"], before.join(", "));
      assert.deepEqual(await postcard(id), was, before.join(", "));
      assert.equal((await records(id)).at(-1), "content_approved");
      assert.deepEqual(await seenBy(stranger, [id]), [[]], "the approval has not sent it out");

      await photoArrives(id);
      if (over.deferPublication) assert.equal((await publishes(id)).status, 200);
      assert.deepEqual([await state(id), (await postcard(id)).visibility], ["published", over.visibility ?? "public"]);
      assert.equal(await inPassport(id), 1);
      assert.deepEqual(await seenBy(stranger, [id]), [strangerSees]);
      if (over.tripId) assert.ok((await seenBy(crew, [id]))[0]!.includes("trip"), "the trip sees it");
    }
  });

  it("whom its author chooses during the review is whom it goes out to, and until then they read whom it is for", async () => {
    for (const [action, chosen] of [["flag", "private"], ["reject", "private"], ["flag", undefined]] as const) {
      const id = await draft({ deferPublication: true });
      await photoArrives(id);
      await decided(id, action);
      assert.equal((await ask(author, "GET", `/posts/${id}`)).body.visibility, "public", "not \"private\", which is how a draft is stored");
      const saved = await ask(author, "PATCH", `/posts/${id}`, { content: "paper lantern tide", ...(chosen ? { visibility: chosen } : {}) });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      await decided(id, "approve");
      assert.deepEqual(await postcard(id), { ...DRAFT, publishesItself: false, for: chosen ?? "public" });
      assert.equal((await publishes(id)).status, 200);
      assert.equal((await postcard(id)).visibility, chosen ?? "public");
      await assertOthersSee(id, chosen ? [] : EVERYWHERE.alone);
    }
  });

  it("a photo that arrives during the review does not send the draft out by the approval", async () => {
    const id = await draft();
    await decided(id, "flag");
    await photoArrives(id);
    await decided(id, "approve");
    assert.deepEqual(await postcard(id), DRAFT);
    await assertOthersSee(id, []);
    assert.equal((await photoArrives(id)).status, 200); // the app may ask again, or its author publish it
    await assertOthersSee(id, EVERYWHERE.alone);
  });

  it("a draft goes back to being one even if the decision that held it did not get on record", async () => {
    const id = await draft();
    const answer = await between(() => decide(id, "reject"), async (table, method) =>
      table === "moderation_actions" && method === "POST" ? new Response(JSON.stringify({ code: "XX000", message: "synthetic failure" }), { status: 500, headers: { "content-type": "application/json" } }) : undefined);
    assert.equal(answer.status, 500, "the moderator is told that nothing is on record");
    assert.deepEqual([await state(id), await records(id)], ["private", []]);
    await decided(id, "approve");
    assert.deepEqual(await postcard(id), DRAFT);
  });

  it("nor does a draft go out that is rejected while it is being published", async () => {
    for (const deferPublication of [true, false]) {
      const id = await draft({ deferPublication });
      if (deferPublication) await photoArrives(id);
      let met = false;
      const answer = await between(() => (deferPublication ? publishes : photoArrives)(id), async (table) => {
        if (table === "rpc/publish_postcard_draft" && !met) { met = true; await decided(id, "reject"); }
      });
      assert.ok(met, "nothing came in between");
      assert.deepEqual([answer.status, answer.body.error], deferPublication ? [409, "held_for_review"] : [200, undefined]);
      assert.deepEqual(await postcard(id), { ...DRAFT, publishesItself: !deferPublication, post_status: "private", lifecycle: "published", visibility: "public" });
      assert.equal(await inPassport(id), 0);
      await assertOthersSee(id, []);
    }
  });

  it("nor one that was to wait until its author has left, and whose publication broke off", async () => {
    for (const rejected of [false, true]) { // not rejected: the control
      const id = await draft({ deferPublication: true });
      await photoArrives(id);
      await set(id, "postcard_requested_visibility = 'private', publish_after_exit = true"); // prepareHeldPostcard, up to where it broke off
      await db.exec(`INSERT INTO public.delayed_post_location_events(post_id, user_id, event_type, metadata) VALUES (${lit(id)}, ${lit(author.id)}, 'created_pending', '{"visibility":"public"}')`);
      const was = await postcard(id);
      if (rejected) {
        await decided(id, "reject");
        assert.equal((await publishes(id)).status, 409);
        await leaves(id);
        await later();
        assert.equal(await state(id), "private");
        await assertOthersSee(id, []);
        await decided(id, "approve");
        assert.deepEqual(await postcard(id), was);
      }
      assert.equal((await publishes(id)).status, 200);
      assert.equal(await state(id), "pending_location_exit");
      await leaves(id);
      await later();
      await assertOthersSee(id, EVERYWHERE.alone);
    }
  });

  it("a draft that goes out while the moderator presses is rejected as the post that it is by then", async () => {
    const id = await draft({ deferPublication: true });
    await photoArrives(id);
    let met = false;
    await between(() => decided(id, "reject"), async (table, method) => {
      if (table === "posts" && method === "PATCH" && !met) { met = true; assert.equal((await publishes(id)).status, 200); }
    });
    assert.ok(met);
    assert.equal(await state(id), "private");
    await assertOthersSee(id, []);
    await decided(id, "approve");
    await assertOthersSee(id, EVERYWHERE.alone);
  });

  it("a draft that its author has discarded stays discarded, also when that happens while the moderator presses", async () => {
    // Its files wait to be removed, so the list of the page still names it, and an approval must not call it a draft.
    const discards = (id: string) => ask(author, "DELETE", `/postcards/${id}/draft`);
    for (const action of ["reject", "flag", "approve"] as const) for (const meanwhile of [false, true]) {
      const id = await draft();
      let met = !meanwhile;
      if (!meanwhile) assert.equal((await discards(id)).status, 200);
      const answer = await between(() => decide(id, action), async (table, method) => {
        if (table === "posts" && method === "PATCH" && !met) { met = true; assert.equal((await discards(id)).status, 200); }
      });
      assert.ok(met);
      assert.deepEqual([answer.status, answer.body.error], [409, "conflict"], JSON.stringify(answer.body));
      assert.match(answer.body.message, /author has discarded/);
      assert.deepEqual(await postcard(id), { ...DRAFT, lifecycle: "cancelled", for: null, beingRemoved: true, status: "deleted", deleted: true });
      assert.deepEqual(await records(id), [], "no decision is on record that was not carried out");
    }
  });

  it("its author can still discard a draft that a moderator holds, and then an approval does not bring it back", async () => {
    const id = await draft();
    await decided(id, "flag");
    assert.equal((await ask(author, "DELETE", `/postcards/${id}/draft`)).status, 200);
    assert.equal((await decide(id, "approve")).status, 409);
    assert.deepEqual(await records(id), ["content_flagged"]);
    assert.deepEqual(await postcard(id), { ...DRAFT, lifecycle: "cancelled", for: null, beingRemoved: true, status: "deleted", deleted: true });
    await assertOthersSee(id, []);
  });

  it("an approved appeal makes a rejected draft the draft again that it was, also when a report had it hidden", async () => {
    for (const hide of [false, true]) {
      const id = await draft({ deferPublication: true }), was = await postcard(id);
      if (hide) {
        const report = randomUUID();
        await db.exec(`INSERT INTO public.reports(id, reporter_id, target_type, target_id, reason_code) VALUES (${lit(report)}, ${lit(stranger.id)}, 'post', ${lit(id)}, 'spam')`);
        const hidden = await ask(moderator, "POST", `/admin/reports/${report}/hide-content`, { reason: "synthetic" });
        assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
      } else await decided(id, "reject");
      assert.deepEqual(await postcard(id), { ...was, post_status: "private", lifecycle: "published", visibility: "public" });
      const { approve } = await appeals(id);
      const answer = await approve();
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.deepEqual(await postcard(id), was);
      await assertOthersSee(id, []);
      await photoArrives(id);
      assert.equal((await publishes(id)).status, 200);
      await assertOthersSee(id, EVERYWHERE.alone);
    }
  });

  // ── what the moderator is told ──────────────────────────────────────────────

  it("the answer to an approval says whether the post is out, waits, is a draft or stays cancelled, and nothing about where its author is", async () => {
    const cancelled = async () => { const id = await waiting(); await cancels(id); await decided(id, "flag"); return id; };
    const seen: string[] = [], unseen: string[] = [];
    for (const [post, postStatus, those] of [
      [posted, "published", seen], [waiting, "pending_location_exit", unseen], [waitingAfterLeaving, "pending_delay", unseen],
      [waitingForATime, "pending_delay", unseen], [draft, "draft", unseen], [cancelled, "canceled", unseen],
    ] as const) {
      const id = await post();
      const { status, body } = await decide(id, "approve");
      assert.deepEqual([status, body], [200, { ok: true, id, action: "approve", target: "post", audit: "recorded", postStatus }]);
      assert.equal(await state(id), postStatus);
      those.push(id);
    }
    await assertOthersSee(seen, EVERYWHERE.alone);
    await assertOthersSee(unseen, []);
  });

  it("an answer that is not about a post, and one to a decision that was not carried out, name no state", async () => {
    const id = await waiting();
    const file = await one<{ id: string }>(`INSERT INTO public.post_media(post_id, user_id, media_type, mime_type, storage_bucket, storage_path) VALUES (${lit(id)}, ${lit(author.id)}, 'image', 'image/jpeg', 'post-media', ${lit(`${author.id}/${randomUUID()}.jpg`)}) RETURNING id`);
    const aboutTheFile = await ask(moderator, "POST", `/admin/media/${file.id}/moderate`, { target: "post_media", action: "approve" });
    assert.deepEqual([aboutTheFile.status, aboutTheFile.body.target, "postStatus" in aboutTheFile.body], [200, "post_media", false], JSON.stringify(aboutTheFile.body));
    await cancels(id);
    const refused = await decide(id, "approve");
    assert.deepEqual([refused.status, "postStatus" in refused.body], [409, false]);
  });

  // ── every state ─────────────────────────────────────────────────────────────

  it("the database knows every state that a decision writes, from every state a post can be in", async () => {
    const labels = (await db.query<{ label: string }>("SELECT enumlabel AS label FROM pg_enum WHERE enumtypid = 'public.delayed_post_status'::regtype ORDER BY enumsortorder")).map((r) => r.label);
    assert.ok(labels.length > 0);
    const held: Record<string, string> = { reject: "private", flag: "pending_safety_review" };
    const id = await posted(); // which waits for nothing
    const press = async (action: Action, from: string, becomes: string) => {
      const refused = action === "approve" && from === "canceled";
      const answer = await decide(id, action);
      assert.deepEqual([answer.status, answer.body.postStatus], refused ? [409, undefined] : [200, becomes], `${action} from ${from}`);
      assert.equal(await state(id), becomes, `${action} from ${from}`);
    };
    for (const from of labels) {
      const back = Object.values(held).includes(from) ? "published" : from;
      for (const pressed of [["approve"], ["reject", "approve"], ["flag", "approve"]] as Action[][]) {
        await db.exec("DELETE FROM public.moderation_actions");
        await set(id, `post_status = ${lit(from)}`);
        for (const [i, action] of pressed.entries()) await press(action, i === 0 ? from : held[pressed[0]!]!, action === "approve" ? back : held[action]!);
      }
    }
  });

  it("a post that is not there is 404 for every decision, and nothing is recorded", async () => {
    for (const action of ["approve", "reject", "flag"] as const) {
      const id = randomUUID();
      assert.equal((await decide(id, action)).status, 404, action);
      assert.deepEqual(await records(id), []);
    }
  });

  it("a post that its author deleted is not decided about any more, and nothing is recorded", async () => {
    const id = await posted();
    assert.equal((await ask(author, "DELETE", `/posts/${id}`)).status, 204);
    for (const action of ["approve", "reject", "flag"] as const) {
      const { status, body } = await decide(id, action);
      assert.deepEqual([status, body.error], [409, "conflict"], action);
    }
    assert.deepEqual([await row(id), await records(id)], [{ post_status: "published", status: "deleted", deleted: true }, []]);
  });

  it("a moderator does not decide about a post of their own, whoever put it under review; a colleague does", async () => {
    const colleague = stranger, asOwn = author; // this once, the author is a moderator too
    await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id IN (${lit(colleague.id)}, ${lit(asOwn.id)})`);
    try {
      const decides = (who: PressedUser, id: string, action: Action) => ask(who, "POST", `/admin/media/${id}/moderate`, { target: "post", action, reason: "synthetic" });
      const listed = async (who: PressedUser) => { const { items, pagination } = (await ask(who, "GET", "/admin/media/posts-in-review")).body; return [items.map((p: any) => p.id), pagination.total]; };
      const out = await posted(), held = await posted(), rejected = await posted();
      await set(held, "post_status = 'pending_safety_review'"); // as the server holds one
      await decided(rejected, "reject");
      for (const [id, was] of [[out, "published"], [held, "pending_safety_review"], [rejected, "private"]] as const) {
        const before = await records(id);
        for (const action of ["approve", "reject", "flag"] as const) {
          const { status, body } = await decides(asOwn, id, action);
          assert.deepEqual([status, body.error], [403, "own_post"], `${was}: ${action}`);
        }
        assert.deepEqual([await state(id), await records(id)], [was, before]);
      }
      assert.deepEqual([await listed(asOwn), await listed(colleague)], [[[], 0], [[held], 1]]);
      for (const id of [held, rejected]) assert.equal((await decides(colleague, id, "approve")).status, 200);
      assert.deepEqual([await state(held), await state(rejected)], ["published", "published"]);
    } finally { await db.exec(`UPDATE public.profiles SET role = 'user' WHERE id IN (${lit(colleague.id)}, ${lit(asOwn.id)})`); }
  });

  // ── what still has to be decided ────────────────────────────────────────────

  it("moderators find what is under review, the oldest first, with the reason; nobody else does", async () => {
    const list = (who: PressedUser) => ask(who, "GET", "/admin/media/posts-in-review");
    assert.deepEqual((await list(moderator)).body.items, []);
    const flagged = await posted({ content: "paper lantern tide" }), rejected = await posted(), gone = await posted(), archived = await posted(), out = await posted();
    const visits: string[] = [];
    for (let n = 0; n < 4; n++) visits.push(await posted({ venueName: "Lantern Kiosk", locationSource: "gps", userGpsLat: POINT.lat, userGpsLng: POINT.lng }));
    const held = visits[3]!;
    assert.deepEqual([await state(visits[2]!), await state(held)], ["published", "pending_safety_review"], "the server holds the fourth at one place in a day");
    for (const id of [flagged, gone, archived]) await decided(id, "flag");
    await decided(rejected, "reject");
    assert.equal((await ask(author, "DELETE", `/posts/${gone}`)).status, 204);
    assert.equal((await ask(author, "POST", `/posts/${archived}/archive`)).status, 200);
    const { items, pagination } = (await list(moderator)).body;
    assert.deepEqual(items.map((p: any) => [p.id, p.content, p.heldBy, p.reason]), [[flagged, "paper lantern tide", "moderator", "synthetic"], [held, "paper lantern drift", "server", null]]);
    assert.equal(pagination.total, 2);
    for (const who of [author, stranger]) assert.equal((await list(who)).status, 403);
    await decided(held, "approve");
    await decided(flagged, "reject");
    assert.deepEqual((await list(moderator)).body.items, []);
    await assertOthersSee([held, out], EVERYWHERE.alone);
    await assertOthersSee([flagged], []);
  });
});
