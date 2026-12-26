/**
 * A post that a moderator rejects (POST /admin/media/:id/moderate, target "post").
 *
 * The route used to write post_status = 'removed'. The column's type,
 * delayed_post_status, has no such label, so PostgreSQL refused the write
 * (22P02) and the post stayed up. The suites with an in-memory client accepted
 * the word. So this one runs the real routes and supabase-js against the real
 * schema, reads the stored row, and asks as somebody else who saw the post before.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

type Reply = { status: number; body: any };
const CITY = "Testville", REASON = "It shows somebody else's address.";

describe("a post that a moderator rejects", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, server: Server, origin: string;
  let moderator: PressedUser, author: PressedUser, stranger: PressedUser, trip: string;
  const errors: string[] = [];

  before(async () => {
    db = await openPressedLayoverDb();
    moderator = await db.seedUser("moderator"); author = await db.seedUser("author"); stranger = await db.seedUser("stranger");
    trip = randomUUID();
    await db.exec(`
      UPDATE profiles SET role='admin' WHERE id='${moderator.id}';
      UPDATE profiles SET username=handle, current_city='${CITY}' WHERE id IN ('${author.id}','${stranger.id}');
      INSERT INTO user_follows(follower_id,following_id) VALUES ('${stranger.id}','${author.id}');
      INSERT INTO trips(id,owner_id,title,destination_city) VALUES ('${trip}','${author.id}','Synthetic trip','${CITY}');
      INSERT INTO trip_members(trip_id,user_id,role,status) VALUES ('${trip}','${stranger.id}','member','accepted') ON CONFLICT DO NOTHING;`);
    await db.setFlags({ wall_enabled: true });
    _setTestClient(db.client, true);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error: (o: any, m: string) => { errors.push(`${m} ${o?.err?.message ?? ""}`); } }; next(); });
    for (const name of ["adminMedia", "featured", "posts", "pulse", "mediaFeed", "wall", "discoverySearch", "profileTabs", "notifications", "contentStamps", "admin", "reportedContentRemoval", "appeals", "placeLiving"]) {
      app.use("/api", (await import(`../../routes/${name}.js`)).default);
    }
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(async () => {
    if (server) await new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); });
    _setTestClient(null, false);
    await db?.close();
  });

  async function call(who: PressedUser | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    _resetRateLimit();
    const r = await fetch(origin + path, {
      method, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }
  const moderate = (id: string, body: Record<string, unknown>) => call(moderator, "POST", `/admin/media/${id}/moderate`, body);
  const stored = async (id: string) => (await db.query(`SELECT status::text, post_status::text, deleted_at FROM posts WHERE id='${id}'`))[0] as any;
  const audits = (id: string) => db.query(`SELECT action_type, target_user_id, performed_by, reason, report_id, metadata FROM moderation_actions WHERE metadata->>'target_id'='${id}' ORDER BY created_at, id`) as Promise<any[]>;

  /** A post with a photo, as POST /posts leaves it. `columns` is SQL. */
  async function post(columns: Record<string, string> = {}): Promise<string> {
    const id = randomUUID(), row = { visibility: "'public'", location_city: `'${CITY}'`, ...columns };
    await db.exec(`INSERT INTO posts(id,author_id,content,${Object.keys(row).join(",")}) VALUES ('${id}','${author.id}','synthetic ${id}',${Object.values(row).join(",")});
      INSERT INTO post_media(post_id,user_id,media_type,mime_type,storage_path,public_url,width,height,processing_status,moderation_status)
        VALUES ('${id}','${author.id}','image','image/jpeg','${author.id}/${id}.jpg','post-media/${author.id}/${id}.jpg',800,800,'ready','approved');`);
    return id;
  }

  /** Everywhere somebody else can come across the post. */
  const PLACES: Record<string, (id: string) => Promise<Reply>> = {
    "the feed": () => call(stranger, "GET", "/posts?limit=50"),
    "the feed of people they follow": () => call(stranger, "GET", "/posts?feed=following&limit=50"),
    "Pulse": () => call(stranger, "GET", "/pulse?limit=50"),
    "the Wall": () => call(stranger, "GET", "/wall?limit=20"),
    "the media grid": () => call(stranger, "GET", "/media/feed?mode=grid&limit=50"),
    "one media item": (id) => call(stranger, "GET", `/media/${id}`),
    "search": (id) => call(stranger, "GET", `/discovery/search?type=posts&q=${encodeURIComponent(`synthetic ${id}`)}`),
    "the author's profile": () => call(stranger, "GET", `/users/${author.handle}/posts?limit=50`),
    "Featured, signed out": () => call(null, "GET", "/featured"),
    "the post itself": (id) => call(stranger, "GET", `/posts/${id}`),
  };
  async function whereSeen(id: string, places = Object.keys(PLACES)): Promise<string[]> {
    const seen: string[] = [];
    for (const place of places) {
      const answer = await PLACES[place]!(id);
      assert.ok(answer.status === 200 || (answer.status === 404 && /item|itself/.test(place)), `${place}: ${answer.status} ${JSON.stringify(answer.body)}`);
      if (answer.status === 200 && JSON.stringify(answer.body).includes(`"${id}"`)) seen.push(place);
    }
    return seen;
  }
  const feature = (id: string) => db.exec(`INSERT INTO portava_featured(post_id,category,status) VALUES ('${id}','best_photo','live')`);

  const HIDDEN_FROM_ALL: string[] = [];

  it("leaves every list and page, and comes back when it is approved", async () => {
    const id = await post(); await feature(id);
    assert.deepEqual(await whereSeen(id), Object.keys(PLACES), "control: seen everywhere before");

    const answer = await moderate(id, { action: "reject", target: "post", reason: REASON });
    assert.deepEqual([answer.status, answer.body], [200, { ok: true, id, action: "reject", target: "post", audit: "recorded", notified: true, postStatus: "private" }], errors.join("; "));
    assert.deepEqual(await stored(id), { status: "active", post_status: "private", deleted_at: null });
    assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);

    assert.equal((await moderate(id, { action: "approve", target: "post" })).status, 200);
    assert.deepEqual(await stored(id), { status: "active", post_status: "published", deleted_at: null });
    assert.deepEqual(await whereSeen(id), Object.keys(PLACES));
  });

  it("leaves the posts of a trip for the others who are on it", async () => {
    const id = await post({ visibility: "'trip_only'", trip_id: `'${trip}'` });
    const seen = async () => { const r = await call(stranger, "GET", `/trips/${trip}/posts`); assert.equal(r.status, 200); return JSON.stringify(r.body).includes(id); };
    assert.equal(await seen(), true, "control");
    assert.equal((await moderate(id, { action: "reject", target: "post", reason: REASON })).status, 200);
    assert.equal(await seen(), false);
  });

  it("tells its author why, and not which moderator; they can still open it", async () => {
    const id = await post();
    assert.equal((await moderate(id, { action: "reject", target: "post", reason: REASON })).status, 200);
    const inbox = await call(author, "GET", "/me/notifications?limit=100");
    const told = inbox.body.notifications.filter((n: any) => n.metadata?.postId === id);
    assert.equal(told.length, 1, JSON.stringify(inbox.body));
    assert.match(told[0].body, /somebody else's address/);
    assert.equal(told[0].actionUrl, `/appeals?targetType=post&targetId=${id}`);
    assert.ok(told[0].body.startsWith(`A moderator removed your post “synthetic ${id}”. `), told[0].body);
    assert.equal(JSON.stringify(told).includes(moderator.id), false);
    assert.equal((await call(author, "GET", `/posts/${id}`)).body.post_status, "private");

    // Rejected again after an approval: the new reason arrives as well.
    for (const next of [{ action: "approve" }, { action: "reject", reason: "It advertises a shop." }]) assert.equal((await moderate(id, { ...next, target: "post" })).status, 200);
    assert.deepEqual((await db.query(`SELECT metadata->>'reason' AS reason FROM notifications WHERE metadata->>'postId'='${id}' ORDER BY created_at`)).map((n) => n["reason"]), [REASON, "It advertises a shop."]);

    const unexplained = await post();
    assert.equal((await moderate(unexplained, { action: "reject", target: "post" })).status, 200);
    assert.deepEqual((await db.query(`SELECT user_id, body, actor_id FROM notifications WHERE metadata->>'postId'='${unexplained}'`)),
      [{ user_id: author.id, body: `A moderator removed your post “synthetic ${unexplained}”. No reason was given.`, actor_id: null }]);
  });

  it("taken down twice, its author is told once; and once more if the first time could not be recorded", async () => {
    const [twice, hidden, unrecorded] = [await post(), await post(), await post()];
    const reject = (id: string) => moderate(id, { action: "reject", target: "post", reason: REASON });
    assert.deepEqual([(await reject(twice)).body.notified, (await reject(twice)).body.notified], [true, undefined]);
    assert.deepEqual([(await hide(hidden)).body.notified, (await reject(hidden)).body.notified], [true, undefined]);
    await db.exec(`ALTER TABLE moderation_actions ADD CONSTRAINT synthetic_no_record CHECK (action_type <> 'content_removed') NOT VALID`);
    try { assert.equal((await reject(unrecorded)).status, 500); } finally { await db.exec("ALTER TABLE moderation_actions DROP CONSTRAINT synthetic_no_record"); }
    assert.deepEqual([(await stored(unrecorded)).post_status, (await inbox(unrecorded)).length], ["private", 0]);
    assert.equal((await reject(unrecorded)).body.notified, true);
    for (const id of [twice, hidden, unrecorded]) assert.equal((await inbox(id)).length, 1);
  });

  it("deleted by its author, from either page, it is not hidden from a report, and nobody is told", async () => {
    for (const path of ["/posts/", "/media/"]) {
      const id = await post();
      assert.ok((await call(author, "DELETE", path + id)).status < 300, path);
      const left = await stored(id), answer = await hide(id);
      assert.deepEqual([left.status, left.deleted_at !== null, answer.status, answer.body.error], ["deleted", true, 409, "conflict"], path);
      assert.deepEqual([await stored(id), await audits(id), await inbox(id)], [left, [], []], path);
    }
  });

  it("deleted by its author on the media page, it stays deleted: there is nothing to remove, and an appeal does not bring it back", async () => {
    const id = await post(), report = randomUUID(), appealed = await post();
    await db.exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES ('${report}','${stranger.id}','post','${id}','${author.id}','spam')`);
    const path = `/admin/moderation/reports/${report}/content/post/${id}/removal`, before = await call(moderator, "GET", path);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal((await call(author, "DELETE", `/media/${id}`)).status, 200);
    const left = await stored(id), now = await call(moderator, "GET", path); // asked for again: the tokens of before are refused after any change
    assert.deepEqual([now.status, now.body.contentToken], [409, undefined], JSON.stringify(now.body));
    const confirm = { reason: REASON, expected_content_token: before.body.contentToken, expected_report_token: before.body.reportToken };
    assert.equal((await call(moderator, "POST", path, confirm, { "idempotency-key": randomUUID() })).status, 409);
    assert.deepEqual([await stored(id), await audits(id)], [left, []]);

    await moderate(appealed, { action: "reject", target: "post", reason: REASON });
    const filed = await call(author, "POST", "/appeals", { targetType: "post", targetId: appealed, reason: "Synthetic appeal text." });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.equal((await call(author, "DELETE", `/media/${appealed}`)).status, 200);
    for (const state of ["under_review", "approved"]) assert.equal((await call(moderator, "PATCH", `/appeals/${filed.body.id}`, { state })).status, 200);
    assert.deepEqual([(await stored(appealed)).status, await whereSeen(appealed)], ["deleted", HIDDEN_FROM_ALL]);
  });

  it("is audited with the state that it replaced and linked to its report, and the report stays open", async () => {
    const id = await post(), report = randomUUID();
    await db.exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES ('${report}','${stranger.id}','post','${id}','${author.id}','spam')`);
    assert.equal((await moderate(id, { action: "reject", target: "post", reason: REASON, report_id: report })).status, 200);
    const [row, ...more] = await audits(id);
    assert.equal(more.length, 0);
    assert.deepEqual(row, { action_type: "content_removed", target_user_id: author.id, performed_by: moderator.id, reason: REASON, report_id: report,
      metadata: { target: "post", target_type: "post", target_id: id, previous_post_status: "published", report_id: report, report_table: "moderation_reports" } });
    assert.deepEqual(await db.query(`SELECT status, resolver_id FROM moderation_reports WHERE id='${report}'`), [{ status: "open", resolver_id: null }]);
  });

  it("is not put back by its author", async () => {
    const id = await post();
    assert.equal((await moderate(id, { action: "reject", target: "post", reason: REASON })).status, 200);
    assert.equal((await call(author, "PATCH", `/posts/${id}`, { status: "active", visibility: "public" })).status, 200);
    assert.equal((await call(author, "POST", `/posts/${id}/publish-now-without-location`)).status, 403);
    assert.equal((await call(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "none" })).status, 403);
    assert.deepEqual(await stored(id), { status: "active", post_status: "private", deleted_at: null });
    assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
    // Nor can they cancel it, which would put their own word in the place of the moderator's. One that was cancelled before that was refused goes back under review.
    assert.equal((await call(author, "POST", `/posts/${id}/cancel-delayed-publish`)).status, 403);
    assert.equal((await stored(id)).post_status, "private");
    await db.exec(`UPDATE posts SET post_status='canceled' WHERE id='${id}'`);
    await call(author, "PATCH", `/posts/${id}`, { status: "active", visibility: "public" });
    assert.notEqual((await call(author, "POST", `/posts/${id}/publish-now-without-location`)).status, 200);
    assert.notEqual((await call(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "none" })).status, 200);
    assert.equal((await stored(id)).post_status, "pending_safety_review");
    assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
  });

  it("stays archived or deleted if its author did that, whatever is decided", async () => {
    for (const [method, path, status] of [["POST", "/archive", "hidden"], ["DELETE", "", "deleted"]] as const) {
      const id = await post(); await feature(id);
      assert.ok((await call(author, method, `/posts/${id}${path}`)).status < 300);
      // About a deleted post there is nothing to decide, and the moderator is told so.
      for (const action of ["reject", "approve"]) assert.equal((await moderate(id, { action, target: "post", reason: REASON })).status, status === "deleted" ? 409 : 200);
      assert.equal((await stored(id)).status, status);
      assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
    }
  });

  it("does not go out by itself if it was still waiting; approved, it waits again, and whoever it mentions is told when it is out", async () => {
    const waits = { post_status: "'pending_delay'", publish_eligible_at: "now() - interval '1 minute'" };
    const [rejected, control] = [await post(waits), await post(waits)];
    await db.exec(`UPDATE posts SET content = content || ' @${stranger.handle}' WHERE id='${rejected}'`);
    assert.equal((await moderate(rejected, { action: "reject", target: "post", reason: REASON })).status, 200);
    await runDelayedPostPublisher({ client: db.client });
    assert.deepEqual([(await stored(control)).post_status, (await stored(rejected)).post_status], ["published", "private"]);

    const told = () => db.query(`SELECT user_id FROM notifications WHERE source_type='post' AND source_id='${rejected}' AND event_type='pulse.user_tagged'`);
    assert.deepEqual(await told(), []);
    assert.equal((await moderate(rejected, { action: "approve", target: "post" })).status, 200);
    assert.deepEqual([(await stored(rejected)).post_status, await told()], ["pending_delay", []]);
    await runDelayedPostPublisher({ client: db.client });
    assert.equal((await stored(rejected)).post_status, "published");
    assert.deepEqual(await told(), [{ user_id: stranger.id }]);
  });

  /** A legacy report about the post, as "Report" in the app files it. */
  async function reported(id: string): Promise<string> {
    const report = randomUUID();
    await db.exec(`INSERT INTO reports(id,reporter_id,target_type,target_id,reason_code) VALUES ('${report}','${stranger.id}','post','${id}','spam')`);
    return report;
  }
  const hide = async (id: string) => call(moderator, "POST", `/admin/reports/${await reported(id)}/hide-content`, { reason: REASON });
  /** The audited removal of a reported post, as the admin app does it: previewed, then confirmed. It leaves status 'deleted'. */
  async function remove(id: string, reason = REASON, times = 1): Promise<Reply[]> {
    const report = randomUUID();
    await db.exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES ('${report}','${stranger.id}','post','${id}','${author.id}','spam')`);
    const path = `/admin/moderation/reports/${report}/content/post/${id}/removal`, preview = await call(moderator, "GET", path);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const confirm = { reason, expected_content_token: preview.body.contentToken, expected_report_token: preview.body.reportToken }, operation = randomUUID(), answers: Reply[] = [];
    for (let n = 0; n < times; n++) answers.push(await call(moderator, "POST", path, confirm, { "idempotency-key": operation }));
    for (const answer of answers) assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal((await stored(id)).status, "deleted");
    return answers;
  }
  /** hide-content as it was before it wrote post_status: the value of the author's own archive, and the audit entry. */
  async function hiddenTheOldWay(id: string): Promise<void> {
    assert.equal((await hide(id)).status, 200);
    await db.exec(`UPDATE posts SET status='hidden', post_status='published' WHERE id='${id}'; UPDATE moderation_actions SET metadata = metadata - 'previous_post_status' WHERE metadata->>'target_id'='${id}'`);
  }
  async function appeal(id: string): Promise<Reply> {
    const filed = await call(author, "POST", "/appeals", { targetType: "post", targetId: id, reason: "Synthetic appeal text." });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.equal((await call(moderator, "PATCH", `/appeals/${filed.body.id}`, { state: "under_review" })).status, 200);
    return call(moderator, "PATCH", `/appeals/${filed.body.id}`, { state: "approved" });
  }
  const TAKEN_DOWN: Record<string, (id: string) => Promise<unknown>> = {
    "rejected": (id) => moderate(id, { action: "reject", target: "post", reason: REASON }),
    "hidden from a report": hide,
    "hidden from a report before this change": hiddenTheOldWay,
    "removed from a report": (id) => remove(id),
  };

  it("hidden from a report, leaves every list as well; the report moves to review and the audit is as before", async () => {
    const id = await post(); await feature(id);
    const answer = await hide(id);
    assert.deepEqual([answer.status, answer.body.contentHidden, answer.body.status], [200, true, "in_review"]);
    assert.deepEqual(await stored(id), { status: "active", post_status: "private", deleted_at: null });
    assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
    assert.deepEqual((await audits(id)).map((a) => [a.action_type, a.target_user_id, a.reason]), [["content_removed", author.id, REASON]]);
    assert.equal((await moderate(id, { action: "approve", target: "post" })).status, 200);
    assert.deepEqual(await whereSeen(id), Object.keys(PLACES));
  });

  /** What the author finds in their inbox about this post. */
  const inbox = async (id: string) => ((await call(author, "GET", "/me/notifications?limit=100")).body.notifications as any[]).filter((n) => n.metadata?.postId === id);

  it("hidden from a report: its author is told why, once, and not who reported or hid it", async () => {
    const [id, unexplained] = [await post(), await post()];
    assert.equal((await hide(id)).body.notified, true);
    const again = await hide(id); // a second report about the same post
    assert.deepEqual([again.status, again.body.contentHidden, again.body.notified], [200, true, undefined]);
    const told = await inbox(id);
    assert.deepEqual(told.map((n) => [n.title, n.body, n.actionUrl]), [["Your post was removed", `A moderator removed your post “synthetic ${id}”. Reason: ${REASON}`, `/appeals?targetType=post&targetId=${id}`]]);
    for (const somebody of [moderator, stranger]) assert.equal(JSON.stringify(told).includes(somebody.id), false);

    // The audit's stand-in for a missing reason is not passed on as if somebody had written it.
    assert.equal((await call(moderator, "POST", `/admin/reports/${await reported(unexplained)}/hide-content`, {})).status, 200);
    assert.deepEqual((await inbox(unexplained)).map((n) => n.body), [`A moderator removed your post “synthetic ${unexplained}”. No reason was given.`]);
  });

  it("removed from a report: its author is told which post and why, once, and is led to the appeal", async () => {
    const id = await post(), silent = await post(), LONG = "A long evening at the harbour, ".repeat(5);
    await db.exec(`UPDATE posts SET content='${LONG}' WHERE id='${id}'; UPDATE posts SET content='', media_urls=ARRAY['https://example.test/a.jpg'], created_at='2026-12-03T10:00:00Z' WHERE id='${silent}'`);
    const [first, repeated] = await remove(id, REASON, 2);
    assert.deepEqual([first!.body.replayed, first!.body.notified, repeated!.body.replayed, repeated!.body.notified], [false, true, true, true]);
    const told = await inbox(id);
    assert.deepEqual(told.map((n) => n.body), [`A moderator removed your post “${Array.from(LONG).slice(0, 80).join("").trimEnd()}…”. Reason: ${REASON}`]);
    assert.equal(told[0].actionUrl, `/appeals?targetType=post&targetId=${id}`);
    for (const somebody of [moderator, stranger]) assert.equal(JSON.stringify(told).includes(somebody.id), false);
    assert.equal((await call(author, "GET", `/posts/${id}`)).status, 404, "which is why the notice names it");

    await remove(silent);
    assert.match((await inbox(silent))[0].body, /^A moderator removed your post of 3 December 2026\. Reason: /);
  });

  it("a removal stands, and says that nobody was told, when the notice cannot be stored", async () => {
    const [id, hidden] = [await post(), await post()];
    await db.exec(`ALTER TABLE notifications ADD CONSTRAINT synthetic_no_notice CHECK (event_type <> 'admin.moderation_action') NOT VALID`);
    try {
      const [answer] = await remove(id);
      assert.deepEqual([answer!.status, answer!.body.notified], [200, false]);
      assert.deepEqual([(await hide(hidden)).body.notified, (await stored(hidden)).post_status], [false, "private"]);
    } finally { await db.exec("ALTER TABLE notifications DROP CONSTRAINT synthetic_no_notice"); }
    assert.ok(errors.some((e) => /its author was NOT told/.test(e)));
    assert.deepEqual((await audits(id)).map((a) => a.action_type), ["content_removed"]);
  });

  for (const [how, takeDown] of Object.entries(TAKEN_DOWN)) {
    it(`${how}: its author cannot bring it back, an approved appeal does`, async () => {
      const id = await post(); await feature(id); await takeDown(id);
      assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
      for (const [method, path, body] of [["PATCH", "", { status: "active" }], ["POST", "/archive", undefined], ["PATCH", "", { status: "active", visibility: "public" }],
        ["POST", "/publish-now-without-location", undefined], ["PATCH", "", { status: "hidden" }]] as const) {
        await call(author, method, `/posts/${id}${path}`, body);
        assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL, `after ${method} ${path} ${JSON.stringify(body)}`);
      }

      // Where the author could, they archived it last. What they did themselves is left alone.
      const answer = await appeal(id);
      assert.deepEqual([answer.status, answer.body.state], [200, "approved"], JSON.stringify(answer.body));
      assert.equal(answer.body.restored, true, JSON.stringify(answer.body));
      if ((await stored(id)).status === "hidden") assert.equal((await call(author, "PATCH", `/posts/${id}`, { status: "active" })).status, 200);
      assert.deepEqual(await stored(id), { status: "active", post_status: "published", deleted_at: null });
      assert.deepEqual(await whereSeen(id), Object.keys(PLACES));
      assert.equal((await audits(id)).at(-1)!.action_type, "content_approved");

      // It is an ordinary post again: archiving it and taking it out again is the author's own business.
      assert.equal((await call(author, "POST", `/posts/${id}/archive`)).status, 200);
      assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
      assert.equal((await call(author, "PATCH", `/posts/${id}`, { status: "active" })).status, 200);
      assert.deepEqual(await whereSeen(id), Object.keys(PLACES));
    });
  }

  it("a post hidden before this change comes back when a moderator approves it; an archived one does not", async () => {
    const [hidden, archived] = [await post(), await post()];
    await hiddenTheOldWay(hidden);
    assert.equal((await call(author, "POST", `/posts/${archived}/archive`)).status, 200);
    for (const id of [hidden, archived]) assert.equal((await moderate(id, { action: "approve", target: "post" })).status, 200);
    assert.deepEqual([(await stored(hidden)).status, (await stored(archived)).status], ["active", "hidden"]);
  });

  it("an appeal does not bring back what no moderator took down, and does not say so", async () => {
    const [deleted, both] = [await post(), await post()];
    assert.equal((await call(author, "DELETE", `/posts/${deleted}`)).status, 204);
    // Removed by a moderator, and then deleted by its author: the deletion stays.
    await remove(both);
    assert.equal((await call(author, "DELETE", `/posts/${both}`)).status, 204);
    for (const id of [deleted, both]) {
      const { status, body } = await appeal(id);
      assert.deepEqual([status, body.restored, body.reversalAction], [200, false, "decision_not_in_force"], JSON.stringify(body));
      const said = (await db.query(`SELECT body FROM notifications WHERE metadata->>'appealId'='${body.id}'`))[0]!["body"];
      assert.doesNotMatch(String(said), /has been reversed/);
    }
    for (const id of [deleted, both]) { assert.equal((await stored(id)).status, "deleted"); assert.notEqual((await stored(id)).deleted_at, null); }
  });

  it("does not go out, and nobody is told that it is live, if it was deleted, archived or hidden while it waited", async () => {
    const waits = { post_status: "'pending_delay'", publish_eligible_at: "now() - interval '1 minute'" };
    const [deleted, archived, hidden, control] = [await post(waits), await post(waits), await post(waits), await post(waits)];
    assert.equal((await call(author, "DELETE", `/posts/${deleted}`)).status, 204);
    assert.equal((await call(author, "POST", `/posts/${archived}/archive`)).status, 200);
    assert.equal((await hide(hidden)).status, 200);
    const report = await runDelayedPostPublisher({ client: db.client });
    assert.deepEqual([report.published, report.errors], [1, 0]);
    assert.deepEqual(await Promise.all([deleted, archived, hidden, control].map(async (id) => (await stored(id)).post_status)), ["pending_delay", "pending_delay", "private", "published"]);
    // Taken out of the archive, it goes out on the next run.
    assert.equal((await call(author, "PATCH", `/posts/${archived}`, { status: "active" })).status, 200);
    assert.equal((await runDelayedPostPublisher({ client: db.client })).published, 1);
    assert.equal((await stored(archived)).post_status, "published");
  });

  it("takes no likes, comments, saves or reactions from others; its author can still read the comments", async () => {
    await db.setFlags({ MEDIA_COMMENTS_ENABLED: true });
    const id = await post(), comment = randomUUID();
    await db.exec(`INSERT INTO posts_comments(id,post_id,user_id,body) VALUES ('${comment}','${id}','${author.id}','synthetic')`);
    const ENGAGE: [string, string, unknown?][] = [
      ["POST", `/posts/${id}/like`], ["POST", `/posts/${id}/save`], ["POST", `/posts/${id}/comments`, { body: "synthetic" }], ["GET", `/posts/${id}/comments`],
      ["GET", `/posts/${id}/reactions`], ["POST", `/posts/${id}/reactions`, { emoji: "❤️" }], ["POST", `/posts/${id}/comments/${comment}/like`],
      ["GET", `/posts/${id}/comments/${comment}/replies`], ["POST", `/posts/${id}/comments/${comment}/replies`, { body: "synthetic" }],
      ["POST", `/media/${id}/like`], ["POST", `/media/${id}/save`], ["GET", `/media/${id}/comments`],
      ["POST", "/stamps", { entityType: "post", entityId: id }], ["POST", "/stamps", { entityType: "media", entityId: id }],
    ];
    const tryAll = async () => { const out: Record<string, number> = {}; for (const [m, p, b] of ENGAGE) out[`${m} ${p.replace(id, ":id").replace(comment, ":comment")} ${(b as any)?.entityType ?? ""}`] = (await call(stranger, m, p, b)).status; return out; };
    const count = async () => (await db.query(`SELECT (SELECT count(*) FROM content_stamps WHERE entity_id='${id}') + (SELECT count(*) FROM post_saves WHERE post_id='${id}') + (SELECT count(*) FROM posts_comments WHERE post_id='${id}')
      + (SELECT count(*) FROM post_reactions WHERE post_id='${id}') + (SELECT count(*) FROM comment_likes WHERE comment_id='${comment}') AS n`))[0]!["n"];

    const before = await tryAll();
    assert.deepEqual(Object.entries(before).filter(([, status]) => status >= 300), [], "control: all of it works on a post that is out");
    const written = await count();
    await moderate(id, { action: "reject", target: "post", reason: REASON });
    const after = await tryAll();
    assert.deepEqual(Object.entries(after).filter(([, status]) => status !== 404), []);
    assert.equal(await count(), written);
    // Taking one's own back stays possible.
    for (const [m, p] of [["DELETE", `/posts/${id}/like`], ["DELETE", `/posts/${id}/save`], ["DELETE", `/posts/${id}/reactions`], ["DELETE", `/posts/${id}/comments/${comment}/like`]] as const) assert.equal((await call(stranger, m, p)).status, 200, p);
    assert.equal((await call(author, "GET", `/posts/${id}/comments`)).status, 200);
    assert.equal((await call(author, "GET", `/posts/${id}/comments/${comment}/replies`)).status, 200);
  });

  it("is not a source of stamps, and its likes count for nothing", async () => {
    const [id, control] = [await post(), await post()];
    const { awardStamp } = await import("../../services/passport/StampAwardEngine.js"), { CreatorSignalAggregator } = await import("../../services/ranking/CreatorActivityScoreService.js");
    await moderate(id, { action: "reject", target: "post", reason: REASON });
    const award = async (sourceId: string) => JSON.stringify(await awardStamp(db.client, { userId: author.id, definitionSlug: "first_trip_completed", sourceType: "posts", sourceId }));
    assert.match(await award(id), /"awarded":false.*source_invalid_status:private/);
    assert.doesNotMatch(await award(control), /source_invalid_status/);
    const counted: string[] = await (new CreatorSignalAggregator(db.client) as any)._fetchAuthoredPostIds(new Set(), author.id, "2000-01-01");
    assert.deepEqual([counted.includes(id), counted.includes(control)], [false, true]);
  });

  it("does not count for the rating of its place, nor towards the stamp for ten posts", async () => {
    const { awardSocialPostStamps } = await import("../../routes/posts.js");
    const place = randomUUID(), busy = await db.seedUser("tenposts"), own = Array.from({ length: 10 }, () => randomUUID());
    await db.setFlags({ external_places_enabled: true, live_places_enabled: true });
    await db.exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES ('${place}','Synthetic','synthetic','${CITY}','active');
      UPDATE stamp_definitions SET is_active=true WHERE slug='storyteller';
      ${own.map((id) => `INSERT INTO posts(id,author_id,content,visibility) VALUES ('${id}','${busy.id}','synthetic','public');`).join("")}`);
    const [id, liked] = [await post({ canonical_place_id: `'${place}'` }), await post({ canonical_place_id: `'${place}'` })];
    const rated = async () => {
      await db.exec(`DELETE FROM place_living_cache WHERE place_id='${place}'`);
      const page = await call(null, "GET", `/places/${place}/living`);
      assert.equal(page.status, 200, JSON.stringify(page.body));
      return page.body.rating?.voteCount;
    };
    assert.equal(await rated(), 2, "control");
    await moderate(id, { action: "reject", target: "post", reason: REASON });
    assert.equal(await rated(), 1);
    assert.ok(liked);

    await moderate(own[9]!, { action: "reject", target: "post", reason: REASON });
    assert.deepEqual(await awardSocialPostStamps(db.client, busy.id, own[0]!, false), []);
    await moderate(own[9]!, { action: "approve", target: "post" });
    const given = await db.query(`SELECT 1 FROM user_stamps s JOIN stamp_definitions d ON d.id = s.stamp_definition_id WHERE s.user_id='${busy.id}' AND d.slug='storyteller'`);
    assert.equal(given.length, 1, "control: with ten that are out it is given, by the approval itself (lib/postReleaseEffects.ts)");
  });

  it("delete is refused for everything but a file, and nothing is changed", async () => {
    const id = await post(), gem = randomUUID(), report = await reported(id);
    await db.exec(`INSERT INTO hidden_gems(id,name,category,city,submitted_by,status) VALUES ('${gem}','Synthetic','food','${CITY}','${author.id}','active')`);
    for (const [target, thing] of [["post", id], [undefined, id], ["hidden_gem", gem], ["report", report]] as const) {
      const answer = await moderate(thing, { action: "delete", ...(target ? { target } : {}), reason: REASON });
      assert.deepEqual([answer.status, answer.body.error], [400, "invalid_payload"], `${target}: ${JSON.stringify(answer.body)}`);
    }
    assert.deepEqual(await stored(id), { status: "active", post_status: "published", deleted_at: null });
    assert.deepEqual(await db.query(`SELECT status::text FROM hidden_gems WHERE id='${gem}' UNION ALL SELECT status FROM reports WHERE id='${report}'`), [{ status: "active" }, { status: "open" }]);
    assert.equal((await audits(id)).length + (await audits(gem)).length, 0);
  });

  it("every other decision of this route stores a value that its column has", async () => {
    const file = async () => { const id = await post(); return String((await db.query(`SELECT id FROM post_media WHERE post_id='${id}'`))[0]!["id"]); };
    const gem = async () => { const id = randomUUID(); await db.exec(`INSERT INTO hidden_gems(id,name,category,city,submitted_by,status) VALUES ('${id}','Synthetic','food','${CITY}','${author.id}','pending')`); return id; };
    const report = async () => { const id = randomUUID(); await db.exec(`INSERT INTO reports(id,reporter_id,target_type,target_id,reason_code) VALUES ('${id}','${stranger.id}','post','${await post()}','spam')`); return id; };
    const cases: [target: string, make: () => Promise<string>, column: string, stored: Record<string, string>][] = [
      ["post", () => post(), "posts.post_status", { approve: "published", reject: "private", flag: "pending_safety_review" }],
      ["post_media", file, "post_media.moderation_status", { approve: "approved", reject: "rejected", flag: "flagged" }],
      ["hidden_gem", gem, "hidden_gems.status", { approve: "active", reject: "hidden", flag: "hidden" }],
      ["report", report, "reports.status", { approve: "resolved", reject: "dismissed", flag: "in_review" }],
    ];
    for (const [target, make, where, expected] of cases) for (const [action, value] of Object.entries(expected)) {
      const id = await make(), [table, column] = where.split(".");
      const answer = await moderate(id, { action, target, reason: REASON });
      assert.deepEqual([answer.status, answer.body.audit], [200, "recorded"], `${action} ${target}: ${JSON.stringify(answer.body)} ${errors.join("; ")}`);
      assert.equal((await db.query(`SELECT ${column}::text AS value FROM ${table} WHERE id='${id}'`))[0]!["value"], value, `${action} ${target}`);
    }
  });
});
