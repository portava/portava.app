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
    for (const name of ["adminMedia", "featured", "posts", "pulse", "mediaFeed", "wall", "discoverySearch", "profileTabs", "notifications"]) {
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

  async function call(who: PressedUser | null, method: string, path: string, body?: unknown): Promise<Reply> {
    _resetRateLimit();
    const r = await fetch(origin + path, {
      method, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), "content-type": "application/json" },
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
    assert.deepEqual([answer.status, answer.body], [200, { ok: true, id, action: "reject", target: "post", audit: "recorded", notified: true }], errors.join("; "));
    assert.deepEqual(await stored(id), { status: "active", post_status: "canceled", deleted_at: null });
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
    assert.equal(told[0].actionUrl, `/post/${id}`);
    assert.equal(JSON.stringify(told).includes(moderator.id), false);
    assert.equal((await call(author, "GET", `/posts/${id}`)).body.post_status, "canceled");

    // Rejected again after an approval: the new reason arrives as well.
    for (const next of [{ action: "approve" }, { action: "reject", reason: "It advertises a shop." }]) assert.equal((await moderate(id, { ...next, target: "post" })).status, 200);
    assert.deepEqual((await db.query(`SELECT metadata->>'reason' AS reason FROM notifications WHERE metadata->>'postId'='${id}' ORDER BY created_at`)).map((n) => n["reason"]), [REASON, "It advertises a shop."]);

    const unexplained = await post();
    assert.equal((await moderate(unexplained, { action: "reject", target: "post" })).status, 200);
    assert.deepEqual((await db.query(`SELECT user_id, body, actor_id FROM notifications WHERE metadata->>'postId'='${unexplained}'`)),
      [{ user_id: author.id, body: "A moderator removed your post. No reason was given.", actor_id: null }]);
  });

  it("is audited and linked to its report as before, and the report stays open", async () => {
    const id = await post(), report = randomUUID();
    await db.exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES ('${report}','${stranger.id}','post','${id}','${author.id}','spam')`);
    assert.equal((await moderate(id, { action: "reject", target: "post", reason: REASON, report_id: report })).status, 200);
    const [row, ...more] = await audits(id);
    assert.equal(more.length, 0);
    assert.deepEqual(row, { action_type: "content_removed", target_user_id: author.id, performed_by: moderator.id, reason: REASON, report_id: report,
      metadata: { target: "post", target_type: "post", target_id: id, report_id: report, report_table: "moderation_reports" } });
    assert.deepEqual(await db.query(`SELECT status, resolver_id FROM moderation_reports WHERE id='${report}'`), [{ status: "open", resolver_id: null }]);
  });

  it("is not put back by its author", async () => {
    const id = await post();
    assert.equal((await moderate(id, { action: "reject", target: "post", reason: REASON })).status, 200);
    assert.equal((await call(author, "PATCH", `/posts/${id}`, { status: "active", visibility: "public" })).status, 200);
    assert.equal((await call(author, "POST", `/posts/${id}/publish-now-without-location`)).status, 403);
    assert.equal((await call(author, "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "none" })).status, 400);
    assert.equal((await call(author, "POST", `/posts/${id}/cancel-delayed-publish`)).status, 200);
    assert.deepEqual(await stored(id), { status: "active", post_status: "canceled", deleted_at: null });
    assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
  });

  it("stays archived or deleted if its author did that, whatever is decided", async () => {
    for (const [method, path, status] of [["POST", "/archive", "hidden"], ["DELETE", "", "deleted"]] as const) {
      const id = await post(); await feature(id);
      assert.ok((await call(author, method, `/posts/${id}${path}`)).status < 300);
      for (const action of ["reject", "approve"]) assert.equal((await moderate(id, { action, target: "post", reason: REASON })).status, 200);
      assert.equal((await stored(id)).status, status);
      assert.deepEqual(await whereSeen(id), HIDDEN_FROM_ALL);
    }
  });

  it("does not go out by itself if it was still waiting; approved, whoever it mentions is told", async () => {
    const waits = { post_status: "'pending_delay'", publish_eligible_at: "now() - interval '1 minute'" };
    const [rejected, control] = [await post(waits), await post(waits)];
    await db.exec(`UPDATE posts SET content = content || ' @${stranger.handle}' WHERE id='${rejected}'`);
    assert.equal((await moderate(rejected, { action: "reject", target: "post", reason: REASON })).status, 200);
    await runDelayedPostPublisher({ client: db.client });
    assert.deepEqual([(await stored(control)).post_status, (await stored(rejected)).post_status], ["published", "canceled"]);

    const told = () => db.query(`SELECT user_id FROM notifications WHERE source_type='post' AND source_id='${rejected}' AND event_type='pulse.user_tagged'`);
    assert.deepEqual(await told(), []);
    assert.equal((await moderate(rejected, { action: "approve", target: "post" })).status, 200);
    assert.equal((await stored(rejected)).post_status, "published");
    assert.deepEqual(await told(), [{ user_id: stranger.id }]);
  });

  it("every other decision of this route stores a value that its column has", async () => {
    const file = async () => { const id = await post(); return String((await db.query(`SELECT id FROM post_media WHERE post_id='${id}'`))[0]!["id"]); };
    const gem = async () => { const id = randomUUID(); await db.exec(`INSERT INTO hidden_gems(id,name,category,city,submitted_by,status) VALUES ('${id}','Synthetic','food','${CITY}','${author.id}','pending')`); return id; };
    const report = async () => { const id = randomUUID(); await db.exec(`INSERT INTO reports(id,reporter_id,target_type,target_id,reason_code) VALUES ('${id}','${stranger.id}','post','${await post()}','spam')`); return id; };
    const cases: [target: string, make: () => Promise<string>, column: string, stored: Record<string, string>][] = [
      ["post", () => post(), "posts.post_status", { approve: "published", reject: "canceled", flag: "pending_safety_review" }],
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
