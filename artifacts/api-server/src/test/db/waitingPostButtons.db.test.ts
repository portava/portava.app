/**
 * The buttons of the page of waiting posts — "Release now", "Cancel" and, for a
 * cancelled post, "Edit" and "Post again" — executed on a real PostgreSQL built
 * from the migration chain, through the routes the app calls.
 *
 *   - A post under review stays under review, whatever its author presses.
 *   - A cancelled post is found, edited and posted again by its author, and its
 *     copy in the passport is nobody else's until the post is out again.
 *
 * EVERY ASSERTION READS THE RESULT (CONTRIBUTING.md, "verify the resulting
 * STATE"): the stored rows, and what other people are then told.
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
import { afterRelease } from "../../lib/postReleaseEffects.js";
import { errorCopy } from "../../../../../travel-buddy-standalone/src/lib/errorCopy.ts";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, watchRequests, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import postsRouter from "../../routes/posts.js";
import passportRouter from "../../routes/passport.js";
import profileTabsRouter from "../../routes/profileTabs.js";
import locationRouter from "../../routes/location.js";
import { publishPostcardDraft } from "../../routes/postcardDrafts.js";

const POINT = { lat: -31.246813, lng: -98.135792 };
const TOWN = { locationCity: "Testhaven", locationCountry: "Nowhere" };
const NOW = "publish-now-without-location";
const MODES = ["none", "hidden", "city_only", "trusted_circle_only", "delayed_until_exit", "delayed_until_time"] as const;

describe("the buttons of a post that is not out yet", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let quiet: ReturnType<typeof watchRequests>;
  let server: Server;
  let base: string;
  let author: PressedUser;
  let stranger: PressedUser;
  let crew: PressedUser;
  let tripId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("button-author");
    stranger = await db.seedUser("button-stranger");
    crew = await db.seedUser("button-crew");
    tripId = randomUUID();
    await db.exec(
      `INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', 'Testhaven', 'Nowhere');
       INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(tripId)}, ${lit(crew.id)}, 'member', 'accepted') ON CONFLICT DO NOTHING`,
    );
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, passportRouter, profileTabsRouter, locationRouter]) app.use(router);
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
    await db.setFlag("disable_posting", false);
    await db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER;
      DELETE FROM public.posts; DELETE FROM public.moderation_actions`);
  });

  // ── what the world looks like ───────────────────────────────────────────────

  async function ask(who: PressedUser, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(base + path, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    await quiet();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async function done(method: string, path: string, body?: unknown): Promise<any> {
    const answer = await ask(author, method, path, body);
    assert.ok(answer.status < 300, `${method} ${path} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
    return answer.body;
  }
  /** Refused, in words that the app shows as they are. */
  async function refused(method: string, path: string, body: unknown, says: RegExp): Promise<void> {
    const answer = await ask(author, method, path, body);
    assert.ok(answer.status >= 400, `${method} ${path} was carried out`);
    assert.match(errorCopy(answer.body.message, "(replaced by the app)"), says);
  }

  /** A post with a photo that waits, as the composer sends it; a copy of it lies in the passport. */
  async function waiting(over: Record<string, unknown> = {}): Promise<string> {
    const { id } = await done("POST", "/posts", {
      content: "paper lantern drift", visibility: "public", mediaType: "image/jpeg", addToPassport: true,
      mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`],
      locationName: "Lantern Kiosk", ...TOWN, locationLat: POINT.lat, locationLng: POINT.lng, locationSource: "manual",
      locationPrivacyMode: "delayed_until_exit", ...over,
    });
    return id;
  }
  const one = async <T>(sql: string) => (await db.query<T>(sql))[0]!;
  const state = async (id: string) => (await one<{ s: string }>(`SELECT post_status::text AS s FROM public.posts WHERE id = ${lit(id)}`)).s;
  const copy = async (id: string) => one<{ visibility: string; caption: string }>(`SELECT visibility::text, caption FROM public.passport_postcards WHERE post_id = ${lit(id)}`);
  const set = (id: string, column: string, value: string) => db.exec(`UPDATE public.posts SET ${column} = ${lit(value)} WHERE id = ${lit(id)}`);
  const setCopy = (id: string, visibility: string) => db.exec(`UPDATE public.passport_postcards SET visibility = ${lit(visibility)} WHERE post_id = ${lit(id)}`);
  const review = async (id: string) => { await set(id, "post_status", "pending_safety_review"); return id; };

  /** Where somebody meets it: the post itself, the author's profile, the author's passport. */
  async function seenBy(who: PressedUser, id: string): Promise<string[]> {
    const places: Array<[string, string]> = [["post", `/posts/${id}`], ["profile", `/users/${author.handle}/posts`], ["passport", `/users/${author.handle}/passport/postcards`]];
    const seen: string[] = [];
    for (const [name, path] of places) {
      const { status, body } = await ask(who, "GET", path);
      assert.ok(status === 200 || (status === 404 && name === "post"), `${name} answered ${status}`);
      if (JSON.stringify(body).includes(id)) seen.push(name);
    }
    return seen;
  }
  async function listed(): Promise<{ posts: string[]; canceled: string[] }> {
    const page = await done("GET", "/posts/pending");
    return { posts: page.posts.map((p: any) => p.id), canceled: page.canceled.map((p: any) => p.id) };
  }
  /** The background job's next round, long after everything was due. */
  async function later(): Promise<void> {
    await db.exec("UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE publish_eligible_at IS NOT NULL");
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
  }
  const leaves = async (id: string) => { await done("POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng }); await later(); };

  /** Before a request that writes to `table` is sent: "fail" answers it with an outage, anything else is done first. */
  async function whenWriting(table: string, first: () => Promise<void> | "fail", body: () => Promise<unknown>): Promise<void> {
    const rest = (db.client as any).rest, real = rest.fetch;
    let met = false;
    rest.fetch = async (input: any, init: any = {}) => {
      const asked = /\/rest\/v1\/([a-z_]+)/.exec(String(input?.url ?? input))?.[1];
      if (!met && asked === table && String(init.method ?? "GET").toUpperCase() === "PATCH") {
        met = true;
        const outcome = first();
        if (outcome === "fail") return new Response(JSON.stringify({ message: "synthetic outage", code: "57P01" }), { status: 500, headers: { "content-type": "application/json" } });
        await outcome;
      }
      return real(input, init);
    };
    try { await body(); } finally { rest.fetch = real; }
    assert.ok(met, `nothing was written to ${table}`);
  }

  // ── under review ────────────────────────────────────────────────────────────

  it("CONTROL: the same buttons do send out a post that waits", async () => {
    for (const press of [(id: string) => done("POST", `/posts/${id}/${NOW}`), (id: string) => done("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "city_only" }), leaves]) {
      const id = await waiting();
      assert.deepEqual(await seenBy(stranger, id), []);
      await press(id);
      assert.equal(await state(id), "published");
      assert.deepEqual(await seenBy(stranger, id), ["post", "profile", "passport"]);
    }
  });

  it("whatever its author presses, a post under review stays there, and the author reads why", async () => {
    const id = await review(await waiting());
    const day = new Date(Date.now() + 86_400_000).toISOString();
    await refused("POST", `/posts/${id}/${NOW}`, undefined, /under review/);
    for (const locationPrivacyMode of MODES) await refused("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode, publishAfterTime: day }, /under review/);
    await refused("POST", `/posts/${id}/cancel-delayed-publish`, undefined, /under review.*delete it/);
    assert.equal((await ask(author, "POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng })).status, 400);
    assert.equal(await state(id), "pending_safety_review");
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() WHERE id = ${lit(id)}`);
    await later();
    assert.equal(await state(id), "pending_safety_review");
    assert.deepEqual(await seenBy(stranger, id), []);
    assert.deepEqual(await listed(), { posts: [id], canceled: [] });
  });

  it("the same for the post that the server itself holds: the fourth at one place in a day", async () => {
    const here = { venueName: "Lantern Kiosk", locationSource: "gps", userGpsLat: POINT.lat, userGpsLng: POINT.lng };
    const ids: string[] = [];
    for (let n = 0; n < 4; n++) ids.push(await waiting(here));
    assert.deepEqual(await Promise.all(ids.map(state)), ["pending_location_exit", "pending_location_exit", "pending_location_exit", "pending_safety_review"]);
    await refused("POST", `/posts/${ids[3]}/${NOW}`, undefined, /under review/);
    assert.equal(await state(ids[3]!), "pending_safety_review");
  });

  it("a review that begins while the author presses is kept too", async () => {
    for (const [method, path, body] of [["POST", NOW, undefined], ["PATCH", "location-privacy", { locationPrivacyMode: "none" }], ["PATCH", "location-privacy", { makePrivate: true }], ["POST", "cancel-delayed-publish", undefined]] as const) {
      const id = await waiting();
      await whenWriting("posts", async () => { await review(id); }, () => refused(method, `/posts/${id}/${path}`, body, /has changed in the meantime/));
      assert.equal(await state(id), "pending_safety_review", path);
      assert.equal((await copy(id)).visibility, "public", "its copy waits as before");
    }
  });

  it("a postcard whose publication broke off, and is finished now, does not leave the review by it", async () => {
    for (const [held, wanted] of [["published", "pending_location_exit"], ["pending_safety_review", "pending_safety_review"]] as const) { // the first is the control
      const id = await waiting();
      await db.exec(
        `UPDATE public.posts SET postcard_draft_state = 'published', visibility = 'private', publish_after_exit = true, location_privacy_mode = 'none', post_status = ${lit(held)} WHERE id = ${lit(id)};
         UPDATE public.delayed_post_location_events SET metadata = '{"visibility":"public"}' WHERE post_id = ${lit(id)} AND event_type = 'created_pending'`);
      assert.equal((await publishPostcardDraft(db.client, author.id, id)).ok, true);
      await quiet();
      assert.equal(await state(id), wanted);
      await db.exec(`UPDATE public.posts SET publish_eligible_at = now() WHERE id = ${lit(id)}`);
      await later();
      assert.deepEqual(await seenBy(stranger, id), held === "published" ? ["post", "profile", "passport"] : []);
    }
  });

  it("the author can still delete it", async () => {
    const id = await review(await waiting());
    await done("DELETE", `/posts/${id}`);
    assert.deepEqual(await listed(), { posts: [], canceled: [] });
    assert.deepEqual(await seenBy(stranger, id), []);
  });

  // ── "Release now": what its text says ───────────────────────────────────────

  it("\"Release now\" names no place, town or country, and keeps the audience", async () => {
    for (const [visibility, reader] of [["public", stranger], ["trip_only", crew], ["private", author]] as const) {
      const id = await waiting({ visibility, tripId });
      await done("POST", `/posts/${id}/${NOW}`);
      const read = (await ask(reader, "GET", `/posts/${id}`)).body;
      assert.deepEqual([read.visibility, read.location_city, read.location_country], [visibility, null, null]);
      if (reader !== author) assert.equal(JSON.stringify(read).includes("Lantern Kiosk"), false);
      assert.deepEqual(await seenBy(stranger, id), visibility === "public" ? ["post", "profile", "passport"] : []);
    }
  });

  // ── "Cancel" ────────────────────────────────────────────────────────────────

  it("a cancelled post is out nowhere, its copy is private, and its author finds and opens it", async () => {
    for (const over of [{}, { locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() }]) {
      const id = await waiting(over);
      assert.equal((await copy(id)).visibility, "public");
      await done("POST", `/posts/${id}/cancel-delayed-publish`);
      await done("POST", `/posts/${id}/cancel-delayed-publish`); // twice is the same
      await later();
      assert.equal(await state(id), "canceled");
      assert.equal((await copy(id)).visibility, "private");
      assert.deepEqual(await seenBy(stranger, id), []);
      const page = await listed();
      assert.deepEqual([page.posts, page.canceled[0]], [[], id]);
      assert.equal((await ask(author, "GET", `/posts/${id}`)).body.content, "paper lantern drift");
    }
  });

  it("one that is out already is not taken back by it, also when the background job was quicker", async () => {
    const id = await waiting();
    await done("POST", `/posts/${id}/${NOW}`);
    await refused("POST", `/posts/${id}/cancel-delayed-publish`, undefined, /already out/);
    const raced = await waiting();
    await whenWriting("posts", async () => { await set(raced, "post_status", "published"); }, () => refused("POST", `/posts/${raced}/cancel-delayed-publish`, undefined, /has changed/));
    for (const one of [id, raced]) assert.deepEqual([await state(one), (await copy(one)).visibility, await seenBy(stranger, one)], ["published", "public", ["post", "profile", "passport"]]);
  });

  it("when it cannot be done, the post waits as before", async () => {
    for (const table of ["posts", "passport_postcards"]) {
      const id = await waiting();
      await whenWriting(table, () => "fail", async () => assert.ok((await ask(author, "POST", `/posts/${id}/cancel-delayed-publish`)).status >= 500));
      assert.deepEqual([await state(id), (await copy(id)).visibility], ["pending_location_exit", "public"], table);
      await done("POST", `/posts/${id}/cancel-delayed-publish`);
      assert.deepEqual([await state(id), (await copy(id)).visibility], ["canceled", "private"], table);
    }
  });

  // ── "Edit" and "Post again" ─────────────────────────────────────────────────

  const canceled = async (over: Record<string, unknown> = {}) => { const id = await waiting(over); await done("POST", `/posts/${id}/cancel-delayed-publish`); return id; };

  it("edited and posted again now: everybody reads the new text, and no place", async () => {
    const id = await canceled();
    await done("PATCH", `/posts/${id}`, { content: "paper lantern tide" });
    assert.equal(await state(id), "canceled");
    await done("POST", `/posts/${id}/${NOW}`);
    assert.equal(await state(id), "published");
    assert.deepEqual(await seenBy(stranger, id), ["post", "profile", "passport"]);
    const read = (await ask(stranger, "GET", `/posts/${id}`)).body;
    assert.deepEqual([read.content, read.location_name], ["paper lantern tide", null]);
    assert.deepEqual(await copy(id), { visibility: "public", caption: "paper lantern tide" });
    assert.deepEqual(await listed(), { posts: [], canceled: [] });
  });

  it("posted again for when they have left: it waits like a new one, and its copy stays theirs until then", async () => {
    const id = await canceled();
    await done("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "delayed_until_exit" });
    await later();
    assert.deepEqual([await state(id), (await copy(id)).visibility], ["pending_location_exit", "private"]);
    assert.deepEqual(await seenBy(stranger, id), []);
    assert.deepEqual(await listed(), { posts: [id], canceled: [] });
    await done("POST", `/posts/${id}/cancel-delayed-publish`); // and once more
    await done("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "delayed_until_exit" });
    await leaves(id);
    assert.deepEqual([await state(id), (await copy(id)).visibility], ["published", "public"]);
    assert.deepEqual(await seenBy(stranger, id), ["post", "profile", "passport"]);
  });

  it("a post that is posted again is a new one in the lists; one that has only waited keeps its date", async () => {
    const old = await canceled(), waited = await waiting(), between = await waiting();
    const age = (id: string, days: number) => db.exec(`UPDATE public.posts SET created_at = now() - interval '${days} days' WHERE id = ${lit(id)}; UPDATE public.passport_postcards SET created_at = now() - interval '${days} days' WHERE post_id = ${lit(id)}`);
    await age(old, 30); await age(waited, 20); await age(between, 10);
    for (const id of [waited, between, old]) await done("POST", `/posts/${id}/${NOW}`);
    const order = (body: any) => (body.posts ?? body.items ?? body.postcards).map((p: any) => p.postId ?? p.id);
    assert.deepEqual(order((await ask(stranger, "GET", "/posts?feed=global")).body), [old, between, waited]);
    assert.deepEqual(order((await ask(stranger, "GET", `/users/${author.handle}/passport/postcards`)).body), [old, between, waited]);
    const again = await canceled();
    await age(again, 5);
    await done("PATCH", `/posts/${again}/location-privacy`, { locationPrivacyMode: "delayed_until_exit" });
    await leaves(again);
    assert.equal(order((await ask(stranger, "GET", "/posts?feed=global")).body)[0], again);
  });

  it("a place that was not to be named is not named when it waits again", async () => {
    const id = await canceled();
    await set(id, "location_privacy_mode", "city_only"); // as "Use delayed posting by default" holds a hotel
    await done("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "delayed_until_exit" });
    await leaves(id);
    const read = (await ask(stranger, "GET", `/posts/${id}`)).body;
    assert.deepEqual([read.post_status, read.location_name, read.location_city], ["published", null, "Testhaven"]);
  });

  it("a time for it has to be chosen", async () => {
    const id = await canceled();
    await refused("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "delayed_until_time" }, /Choose a time/);
    assert.equal(await state(id), "canceled");
  });

  it("the copy is for nobody who may not see the post, and its owner's own choice counts", async () => {
    const cases: Array<[string, string, string, string]> = [ // the post, its copy, the post after the edit → the copy
      ["public", "public", "trip_only", "trip_only"], ["public", "public", "private", "private"], ["trip_only", "trip_only", "public", "public"],
      ["public", "private", "public", "private"], ["public", "trip_only", "public", "trip_only"], ["trip_only", "private", "public", "private"],
    ];
    for (const [post, own, edited, wanted] of cases) {
      const id = await waiting({ visibility: post, tripId });
      await setCopy(id, own);
      await done("POST", `/posts/${id}/cancel-delayed-publish`);
      assert.equal((await copy(id)).visibility, "private");
      await done("PATCH", `/posts/${id}`, { visibility: edited });
      await done("POST", `/posts/${id}/${NOW}`);
      assert.equal((await copy(id)).visibility, wanted, `${post}/${own} edited to ${edited}`);
    }
  });

  it("the owner's later choice for the copy is not undone by another release", async () => {
    const id = await canceled();
    await done("POST", `/posts/${id}/${NOW}`);
    await setCopy(id, "private");
    await review(id);
    await set(id, "post_status", "published");
    await afterRelease(db.client, id, logger as never); // as the moderator's approval ends (routes/adminMedia.ts)
    assert.equal((await copy(id)).visibility, "private");
  });

  it("nobody but its author can do it", async () => {
    const id = await canceled();
    for (const [method, path, body] of [["POST", NOW, undefined], ["PATCH", "location-privacy", { locationPrivacyMode: "none" }], ["POST", "cancel-delayed-publish", undefined]] as const) {
      assert.equal((await ask(stranger, method, `/posts/${id}/${path}`, body)).status, 403);
    }
    assert.equal(await state(id), "canceled");
    assert.deepEqual((await ask(stranger, "GET", "/posts/pending")).body, { posts: [], canceled: [] });
  });

  it("deleted, it is gone from the list and cannot be posted again", async () => {
    const id = await canceled();
    await done("DELETE", `/posts/${id}`);
    assert.deepEqual(await listed(), { posts: [], canceled: [] });
    assert.equal((await ask(author, "POST", `/posts/${id}/${NOW}`)).status, 404);
  });

  it("what is asked of a new post is asked of one that is posted again", async () => {
    const id = await canceled({ tripId, visibility: "trip_only" });
    await db.setFlag("disable_posting", true);
    await refused("POST", `/posts/${id}/${NOW}`, undefined, /temporarily disabled/);
    await db.setFlag("disable_posting", false);
    const elsewhere = randomUUID();
    await db.exec(`INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(elsewhere)}, ${lit(crew.id)}, 'Another trip', 'Testhaven', 'Nowhere')`);
    await set(id, "trip_id", elsewhere);
    await refused("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "delayed_until_exit" }, /no longer a member/);
    assert.equal(await state(id), "canceled");
    await db.exec(`INSERT INTO public.trip_members(trip_id, user_id, role, status, permissions) VALUES (${lit(elsewhere)}, ${lit(author.id)}, 'member', 'accepted', '{"access":"retained_record_only"}')`);
    await refused("POST", `/posts/${id}/${NOW}`, undefined, /no longer a member/);
    assert.equal(await state(id), "canceled", "the record of a trip is read, not written to");
    await db.exec(`UPDATE public.trip_members SET permissions = '{}' WHERE trip_id = ${lit(elsewhere)} AND user_id = ${lit(author.id)}`);
    await done("POST", `/posts/${id}/${NOW}`);
  });

  // ── cancelled by the server before this repair ──────────────────────────────

  describe("a post that was cancelled earlier", () => {
    const formerly = async () => { const id = await waiting(); await set(id, "post_status", "canceled"); assert.equal((await copy(id)).visibility, "public"); return id; };
    const decided = (id: string, action: string, minutesAgo: number) => db.exec(
      `INSERT INTO public.moderation_actions(target_user_id, action_type, metadata, created_at) VALUES (${lit(author.id)}, ${lit(action)}, jsonb_build_object('target_id', ${lit(id)}::text), now() - interval '${minutesAgo} minutes')`);
    const both = [["POST", NOW, undefined], ["PATCH", "location-privacy", { locationPrivacyMode: "delayed_until_exit" }]] as const;

    it("is listed and can be posted again; its copy follows what the author chose since", async () => {
      const id = await formerly();
      assert.deepEqual(await listed(), { posts: [], canceled: [id] });
      await done("PATCH", `/posts/${id}`, { visibility: "private" });
      await done("POST", `/posts/${id}/${NOW}`);
      assert.deepEqual([await state(id), (await copy(id)).visibility], ["published", "private"]);
      assert.deepEqual(await seenBy(stranger, id), []);
    });

    it("goes back under review when it was cancelled there: held by the server, or by a moderator", async () => {
      const holds: Array<(id: string) => Promise<void>> = [
        (id) => db.exec(`INSERT INTO public.delayed_post_location_events(post_id, user_id, event_type) VALUES (${lit(id)}, ${lit(author.id)}, 'credit_rate_limited')`),
        async (id) => { await decided(id, "content_approved", 9); await decided(id, "content_flagged", 5); },
      ];
      for (const hold of holds) for (const [method, path, body] of both) {
        const id = await formerly();
        await hold(id);
        await refused(method, `/posts/${id}/${path}`, body, /under review again/);
        assert.equal(await state(id), "pending_safety_review");
        assert.deepEqual(await seenBy(stranger, id), []);
      }
    });

    it("goes out when the review had ended well, and when it was about another post", async () => {
      const id = await formerly();
      await decided(id, "content_flagged", 9);
      await decided(id, "content_approved", 5);
      await decided(randomUUID(), "content_flagged", 1);
      await done("POST", `/posts/${id}/${NOW}`);
      assert.equal(await state(id), "published");
    });

    it("does not go out when that cannot be read", async () => {
      const id = await formerly();
      await db.exec("ALTER TABLE public.moderation_actions RENAME TO moderation_actions_away");
      try { await refused("POST", `/posts/${id}/${NOW}`, undefined, /could not check/); }
      finally { await db.exec("ALTER TABLE public.moderation_actions_away RENAME TO moderation_actions"); }
      assert.equal(await state(id), "canceled");
    });
  });
});
