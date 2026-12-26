/**
 * What a moderator's decision does to a post, and who can take it back —
 * executed on a real PostgreSQL built from the migration chain, through the
 * routes that moderators, authors and readers use.
 *
 *   - "Reject" takes the post down. (It used to fail: it wrote a state that the
 *     database does not know, and the post stayed public.)
 *   - Its author cannot put back what a moderator took down; an approved appeal
 *     or another decision can. (One request of the author used to do it.)
 *   - "Approve" ends a review and publishes nothing else: not what its author
 *     cancelled, and not before its author has left the place.
 *   - Moderators find the posts that are under review.
 *   - The author is told what was decided, once, and where to appeal.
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
import { openPressedLayoverDb, PRESSED_SKIP_REASON, watchRequests, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import adminMediaRouter from "../../routes/adminMedia.js";
import adminRouter from "../../routes/admin.js";
import appealsRouter from "../../routes/appeals.js";
import locationRouter from "../../routes/location.js";
import notificationsRouter from "../../routes/notifications.js";
import postsRouter from "../../routes/posts.js";
import reportedContentRemovalRouter from "../../routes/reportedContentRemoval.js";

const POINT = { lat: -31.246813, lng: -98.135792 };
type Decision = "approve" | "reject" | "flag" | "delete";

describe("a moderator's decision about a post", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let quiet: ReturnType<typeof watchRequests>;
  let server: Server;
  let base: string;
  let author: PressedUser;
  let stranger: PressedUser;
  let moderator: PressedUser;

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("decided-author");
    stranger = await db.seedUser("decided-stranger");
    moderator = await db.seedUser("decided-moderator");
    await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(moderator.id)}`);
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    for (const router of [postsRouter, locationRouter, adminMediaRouter, adminRouter, appealsRouter, notificationsRouter, reportedContentRemovalRouter]) app.use(router);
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
    await db.exec("ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER; DELETE FROM public.posts; DELETE FROM public.appeals; DELETE FROM public.reports; DELETE FROM public.moderation_actions; DELETE FROM public.notifications");
  });

  async function ask(who: PressedUser, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(base + path, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}`, ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    await quiet();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async function done(who: PressedUser, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<any> {
    const answer = await ask(who, method, path, body, headers);
    assert.ok(answer.status < 300, `${method} ${path} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
    return answer.body;
  }

  /** Shown at once, unless `over` says otherwise. */
  const write = async (over: Record<string, unknown> = {}): Promise<string> => (await done(author, "POST", "/posts", {
    content: "paper lantern drift", visibility: "public", locationName: "Lantern Kiosk", locationCity: "Testhaven", locationCountry: "Nowhere",
    locationLat: POINT.lat, locationLng: POINT.lng, locationSource: "manual", locationPrivacyMode: "none", showPlaceNow: true, ...over,
  })).id;
  const waiting = () => write({ locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined });
  const decide = (id: string, action: Decision) => ask(moderator, "POST", `/admin/media/${id}/moderate`, { target: "post", action, reason: "synthetic" });
  const decided = async (id: string, action: Decision) => { const answer = await decide(id, action); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body; };
  const state = async (id: string) => {
    const [row] = await db.query<{ status: string; post_status: string }>(`SELECT status::text, post_status::text FROM public.posts WHERE id = ${lit(id)}`);
    return `${row!.status}/${row!.post_status}`;
  };
  /** Somebody else opens it, and meets it in the feed for everybody. */
  async function shown(id: string): Promise<boolean> {
    const opened = await ask(stranger, "GET", `/posts/${id}`), feed = await done(stranger, "GET", "/posts?feed=global");
    const met = JSON.stringify(feed).includes(id);
    assert.equal(opened.status === 200, met, `opened: ${opened.status}, in the feed: ${met}`);
    return met;
  }
  const authorSays = (id: string, status: string) => ask(author, "PATCH", `/posts/${id}`, { status });
  async function hiddenAfterAReport(id: string): Promise<void> {
    const report = randomUUID();
    await db.exec(`INSERT INTO public.reports(id, reporter_id, target_type, target_id, reason_code) VALUES (${lit(report)}, ${lit(stranger.id)}, 'post', ${lit(id)}, 'spam')`);
    await done(moderator, "POST", `/admin/reports/${report}/hide-content`, { reason: "synthetic" });
  }
  async function removedAfterAReport(id: string): Promise<void> {
    const report = randomUUID(), path = `/admin/moderation/reports/${report}/content/post/${id}/removal`;
    await db.exec(`INSERT INTO public.moderation_reports(id, subject_type, subject_id, category) VALUES (${lit(report)}, 'post', ${lit(id)}, 'other')`);
    const seen = await done(moderator, "GET", path);
    await done(moderator, "POST", path, { reason: "synthetic", expected_content_token: seen.contentToken, expected_report_token: seen.reportToken }, { "idempotency-key": randomUUID() });
  }
  async function appealed(id: string): Promise<any> {
    const appeal = await done(author, "POST", "/appeals", { targetType: "post", targetId: id, reason: "It breaks no rule, please look again." });
    await done(moderator, "PATCH", `/appeals/${appeal.id}`, { state: "under_review" });
    return done(moderator, "PATCH", `/appeals/${appeal.id}`, { state: "approved", resolutionNote: "synthetic" });
  }

  const TAKEN_DOWN: Array<[string, (id: string) => Promise<unknown>, string]> = [
    ["rejected", (id) => decided(id, "reject"), "hidden/published"],
    ["hidden after a report", hiddenAfterAReport, "hidden/published"],
    ["removed after a report", removedAfterAReport, "deleted/published"],
  ];
  for (const [how, takeDown, stored] of TAKEN_DOWN) {
    it(`a post that is ${how} is gone for others, and its author cannot put it back`, async () => {
      const id = await write();
      assert.equal(await shown(id), true);
      await takeDown(id);
      assert.deepEqual([await state(id), await shown(id)], [stored, false]);
      const answer = await authorSays(id, "active");
      if (stored.startsWith("hidden")) { assert.equal(answer.status, 403); assert.match(answer.body.message, /moderator took this post down/); }
      else assert.equal(answer.status, 404);
      // nor by a detour through another state
      await authorSays(id, "reported");
      await authorSays(id, "active");
      await ask(author, "POST", `/posts/${id}/archive`);
      await authorSays(id, "active");
      await ask(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "none" });
      await ask(author, "POST", `/posts/${id}/publish-now-without-location`);
      assert.equal(await shown(id), false);
    });

    it(`a post that is ${how} comes back by an approved appeal, and is then its author's again`, async () => {
      const id = await write();
      await takeDown(id);
      assert.equal((await appealed(id)).restored, true);
      assert.deepEqual([await state(id), await shown(id)], ["active/published", true]);
      await done(author, "POST", `/posts/${id}/archive`);
      assert.equal(await shown(id), false);
      assert.equal((await authorSays(id, "active")).status, 200);
      assert.equal(await shown(id), true);
      await takeDown(id); // and may be taken down again
      await authorSays(id, "active");
      assert.equal(await shown(id), false);
    });
  }

  it("CONTROL: what the author archived, the author brings back", async () => {
    const id = await write();
    await done(author, "POST", `/posts/${id}/archive`);
    assert.equal(await shown(id), false);
    assert.equal((await authorSays(id, "active")).status, 200);
    assert.equal(await shown(id), true);
  });

  it("who took it down cannot be read: it stays down", async () => {
    const id = await write();
    await decided(id, "reject");
    await db.exec("ALTER TABLE public.appeals RENAME TO appeals_away");
    try { assert.equal((await authorSays(id, "active")).status, 503); assert.equal((await decide(id, "approve")).status, 503); }
    finally { await db.exec("ALTER TABLE public.appeals_away RENAME TO appeals"); }
    assert.equal(await state(id), "hidden/published");
  });

  it("a deleted post is not edited back into the lists, and there is nothing to decide about it", async () => {
    const id = await write();
    await done(author, "DELETE", `/posts/${id}`);
    assert.equal((await authorSays(id, "active")).status, 404);
    for (const action of ["approve", "reject", "flag"] as const) assert.equal((await decide(id, action)).status, 409);
    assert.deepEqual([await state(id), await shown(id)], ["deleted/published", false]);
  });

  it("approving gives back what was rejected, not what its author archived", async () => {
    const rejected = await write(), archived = await write(), both = await write();
    await decided(rejected, "reject");
    await decided(rejected, "reject"); // twice is the same
    await done(author, "POST", `/posts/${archived}/archive`);
    await done(author, "POST", `/posts/${both}/archive`);
    await decided(both, "reject");
    assert.equal((await authorSays(both, "active")).status, 403);
    await decided(both, "reject");
    for (const id of [rejected, archived]) await decided(id, "approve");
    assert.deepEqual([await shown(rejected), await shown(archived)], [true, false]);
    assert.equal((await appealed(both)).restored, true);
    assert.equal(await state(both), "hidden/published", "back in the archive, where it was");
    assert.equal((await authorSays(both, "active")).status, 200);
    const approved = await write();
    await done(author, "POST", `/posts/${approved}/archive`);
    await decided(approved, "reject");
    await decided(approved, "approve");
    assert.equal(await state(approved), "hidden/published", "an approval does not open the archive either");
    assert.equal((await authorSays(approved, "active")).status, 200, "but it is its author's again");
  });

  it("a review that ends well lets the post go on where it was: at once, when its author has left, or at its time", async () => {
    const now = await write(), leaving = await waiting();
    const timed = await write({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString(), showPlaceNow: undefined });
    for (const id of [now, leaving, timed]) { await decided(id, "flag"); assert.deepEqual([await state(id), await shown(id)], ["active/pending_safety_review", false]); }
    const left = [];
    for (const id of [now, leaving, timed]) left.push((await decided(id, "approve")).postStatus);
    assert.deepEqual(left, ["published", "pending_location_exit", "pending_delay"]);
    assert.deepEqual([await shown(now), await shown(leaving), await shown(timed)], [true, false, false], "its author may still be at the place");
    await done(author, "POST", "/location/exit-geofence", { postId: leaving, lat: POINT.lat + 1, lng: POINT.lng });
    await db.exec("UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE publish_eligible_at IS NOT NULL");
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
    assert.deepEqual([await shown(leaving), await shown(timed)], [true, true]);
    assert.equal((await ask(stranger, "GET", `/posts/${leaving}`)).body.location_name, "Lantern Kiosk");
  });

  it("one that was out before the review is out again, although it once waited: its author left, or released it", async () => {
    const left = await waiting(), released = await waiting();
    await done(author, "POST", "/location/exit-geofence", { postId: left, lat: POINT.lat + 1, lng: POINT.lng });
    await db.exec("UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE publish_eligible_at IS NOT NULL");
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
    await done(author, "POST", `/posts/${released}/publish-now-without-location`);
    for (const id of [left, released]) {
      await decided(id, "flag");
      assert.equal(await shown(id), false);
      await decided(id, "approve");
      assert.deepEqual([await state(id), await shown(id)], ["active/published", true]);
    }
  });

  it("approving publishes neither what its author cancelled nor what still waits", async () => {
    const canceled = await waiting(), leaving = await waiting();
    await done(author, "POST", `/posts/${canceled}/cancel-delayed-publish`);
    for (const id of [canceled, leaving]) await decided(id, "approve");
    assert.deepEqual([await state(canceled), await state(leaving)], ["active/canceled", "active/pending_location_exit"]);
    assert.deepEqual([await shown(canceled), await shown(leaving)], [false, false]);
  });

  it("a cancelled post that is flagged stays cancelled, and goes under review when it is posted again", async () => {
    const id = await waiting();
    await done(author, "POST", `/posts/${id}/cancel-delayed-publish`);
    await decided(id, "flag");
    assert.equal(await state(id), "active/canceled");
    const again = await ask(author, "POST", `/posts/${id}/publish-now-without-location`);
    assert.deepEqual([again.status, await state(id), await shown(id)], [403, "active/pending_safety_review", false]);
  });

  it("a post rejected during its review: the appeal ends the review too", async () => {
    const id = await write();
    await decided(id, "flag");
    await decided(id, "reject");
    assert.equal(await state(id), "hidden/pending_safety_review");
    assert.equal((await appealed(id)).restored, true);
    assert.deepEqual([await state(id), await shown(id)], ["active/published", true]);
  });

  it("a post that goes out by an approved appeal tells those it mentions, once", async () => {
    const told = async () => (await db.query(`SELECT id FROM public.notifications WHERE user_id = ${lit(stranger.id)} AND event_type = 'pulse.user_tagged'`)).length;
    const before = await told(), id = await write({ content: `paper lantern drift with @${stranger.handle}`, locationPrivacyMode: "delayed_until_exit", showPlaceNow: undefined });
    await done(author, "POST", "/location/exit-geofence", { postId: id, lat: POINT.lat + 1, lng: POINT.lng });
    await decided(id, "flag");
    await decided(id, "reject");
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(id)}`);
    assert.equal(await told(), before, "nobody hears of a post that is not out");
    await appealed(id);
    assert.deepEqual([await state(id), await shown(id), await told()], ["active/published", true, before + 1]);
  });

  it("\"delete\" is not a decision about a post: it is refused, and nothing happens to the post", async () => {
    const id = await write();
    assert.equal((await decide(id, "delete")).status, 400);
    assert.deepEqual([await state(id), await shown(id)], ["active/published", true]);
  });

  it("a post that changed since the moderator looked is not decided about", async () => {
    const id = await waiting();
    await decided(id, "flag");
    const rest = (db.client as any).rest, real = rest.fetch;
    let met = false;
    rest.fetch = async (input: any, init: any = {}) => {
      if (!met && String(init.method).toUpperCase() === "PATCH" && String(input?.url ?? input).includes("/rest/v1/posts")) { met = true; await db.exec(`UPDATE public.posts SET status = 'deleted' WHERE id = ${lit(id)}`); }
      return real(input, init);
    };
    try { assert.equal((await decide(id, "approve")).status, 409); } finally { rest.fetch = real; }
    assert.deepEqual([met, await state(id)], [true, "deleted/pending_safety_review"]);
  });

  // ── what the author is told ─────────────────────────────────────────────────

  /** The author's inbox, as the app reads it: title, text, and where a tap leads. The newest first. */
  const inbox = async (who = author): Promise<string[][]> =>
    (await done(who, "GET", "/me/notifications")).notifications.filter((n: any) => n.eventType.startsWith("pulse.post_")).map((n: any) => [n.title, n.body, n.actionUrl]);
  const appealAt = (id: string) => `/appeals?targetType=post&targetId=${id}`;

  it("the author is told how a review ended, and that a rejection can be appealed", async () => {
    const out = await write(), leaving = await waiting(), refused = await write();
    const timed = await write({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString(), showPlaceNow: undefined });
    for (const id of [out, leaving, timed, refused]) await decided(id, "flag");
    assert.deepEqual(await inbox(), []);
    for (const id of [out, leaving, timed]) await decided(id, "approve");
    await decided(refused, "reject");
    assert.deepEqual((await inbox()).reverse(), [
      ["Your post was approved", "“paper lantern drift” is out now.", `/post/${out}`],
      ["Your post was approved", "“paper lantern drift” goes out once you have left the place.", "/pending-posts"],
      ["Your post was approved", "“paper lantern drift” goes out at its time.", "/pending-posts"],
      ["Your post was not approved", "“paper lantern drift” will not go out. You can appeal this decision.", appealAt(refused)],
    ]);
    assert.deepEqual([await inbox(stranger), await inbox(moderator)], [[], []]);
    const stored = JSON.stringify(await db.query("SELECT * FROM public.notifications"));
    for (const secret of [moderator.id, moderator.handle, "synthetic"]) assert.equal(stored.includes(secret), false, "neither who decided nor what they noted");
  });

  it("a post that was out: taken down, and given back", async () => {
    const id = await write({ content: "" , mediaUrls: [`post-media/${author.id}/${randomUUID()}.jpg`], mediaType: "image/jpeg" });
    await decided(id, "reject");
    await decided(id, "approve");
    assert.deepEqual((await inbox()).reverse(), [
      ["Your post was taken down", "Nobody else can see your post any more. You can appeal this decision.", appealAt(id)],
      ["Your post is yours again", "A moderator looked again at your post, and it is no longer taken down.", null],
    ]);
  });

  it("only a decision that changes something is told, and each of those is", async () => {
    const id = await write();
    await decided(id, "approve"); // it was out anyway
    assert.deepEqual(await inbox(), []);
    for (let n = 0; n < 2; n++) { await decided(id, "reject"); await decided(id, "reject"); await decided(id, "approve"); await decided(id, "approve"); }
    assert.deepEqual((await inbox()).map(([title]) => title).reverse(), ["Your post was taken down", "Your post is yours again", "Your post was taken down", "Your post is yours again"]);
  });

  it("a moderator who decides about a post of their own is not told what they did", async () => {
    const { id } = await done(moderator, "POST", "/posts", { content: "paper lantern drift", visibility: "public" });
    await decided(id, "reject");
    assert.deepEqual(await inbox(moderator), []);
  });

  it("a decision that cannot be recorded is taken back, and nobody is told", async () => {
    const id = await write(), held = await waiting();
    await decided(held, "flag");
    await db.exec("ALTER TABLE public.moderation_actions ADD CONSTRAINT no_more_records CHECK (false) NOT VALID");
    try { for (const [post, action] of [[id, "reject"], [held, "approve"], [held, "reject"]] as const) assert.equal((await decide(post, action)).status, 500); }
    finally { await db.exec("ALTER TABLE public.moderation_actions DROP CONSTRAINT no_more_records"); }
    assert.deepEqual([await state(id), await shown(id), await state(held)], ["active/published", true, "active/pending_safety_review"]);
    assert.deepEqual(await inbox(), []);
    await decided(id, "reject");
    assert.equal(await shown(id), false);
    assert.equal((await inbox()).length, 1);
  });

  it("moderators find what is under review, the oldest first, with the reason; nobody else does", async () => {
    const list = async (who: PressedUser) => ask(who, "GET", "/admin/media/posts-in-review");
    assert.deepEqual((await list(moderator)).body.items, []);
    const here = { venueName: "Lantern Kiosk", locationSource: "gps", userGpsLat: POINT.lat, userGpsLng: POINT.lng };
    const flagged = await write({ content: "paper lantern tide" });
    const visits: string[] = [];
    for (let n = 0; n < 4; n++) visits.push(await write(here));
    await decided(flagged, "flag");
    const held = visits[3]!;
    assert.equal(await state(held), "active/pending_safety_review", "the server holds the fourth at one place in a day");
    const { items, pagination } = (await list(moderator)).body;
    assert.deepEqual(items.map((p: any) => [p.id, p.content, p.heldBy, p.reason]), [[flagged, "paper lantern tide", "moderator", "synthetic"], [held, "paper lantern drift", "server", null]]);
    assert.equal(pagination.total, 2);
    for (const who of [author, stranger]) assert.equal((await list(who)).status, 403);
    await decided(held, "approve");
    await decided(flagged, "reject");
    assert.deepEqual((await list(moderator)).body.items, []);
    assert.deepEqual([await shown(held), await shown(flagged)], [true, false]);
  });
});
