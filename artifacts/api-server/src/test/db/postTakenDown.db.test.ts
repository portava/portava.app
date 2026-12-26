/**
 * A post that a moderator takes down stays down until a moderator gives it back.
 *
 * The real routes and supabase-js run against the migrated schema. Each case
 * reads the stored row and asks as somebody else who saw the post before. An
 * answer of 200 proves nothing here: an appeal used to answer "post_restored"
 * about a post that stayed away.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import { _setTestClient } from "../../lib/http.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";
import { afterRelease } from "../../lib/postReleaseEffects.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

type Reply = { status: number; body: any };
const CITY = "Testville", REASON = "It shows somebody else's address.";
const NOWHERE: string[] = [];

describe("a post that a moderator takes down", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, server: Server, origin: string;
  let moderator: PressedUser, author: PressedUser, stranger: PressedUser;
  const errors: string[] = [], pushes: any[] = [];

  before(async () => {
    db = await openPressedLayoverDb();
    moderator = await db.seedUser("moderator"); author = await db.seedUser("author"); stranger = await db.seedUser("stranger");
    await db.exec(`
      UPDATE profiles SET role='admin' WHERE id='${moderator.id}';
      UPDATE profiles SET username=handle, current_city='${CITY}' WHERE id IN ('${author.id}','${stranger.id}');
      UPDATE profiles SET expo_push_token='ExponentPushToken[synthetic]' WHERE id='${author.id}';
      INSERT INTO user_follows(follower_id,following_id) VALUES ('${stranger.id}','${author.id}');`);
    await db.setFlags({ wall_enabled: true, push_notifications_enabled: true, MEDIA_COMMENTS_ENABLED: true });
    _setTestClient(db.client, true);
    _setTestFetch((async (_url: any, init?: any) => {
      const sent = [JSON.parse(String(init?.body))].flat(); pushes.push(...sent);
      return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: randomUUID() })) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error: (o: any, m: string) => { errors.push(`${m} ${o?.err?.message ?? o?.reason ?? ""}`); } }; next(); });
    for (const name of ["admin", "appeals", "posts", "postcards", "location", "contentStamps", "pulse", "mediaFeed", "wall", "discoverySearch", "profileTabs", "notifications", "reportedContentRemoval"]) {
      app.use("/api", (await import(`../../routes/${name}.js`)).default);
    }
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(async () => {
    if (server) await new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); });
    _setTestFetch(null);
    _setTestClient(null, false);
    await db?.close();
  });

  async function call(who: PressedUser, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    _resetRateLimit();
    const r = await fetch(origin + path, {
      method, headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }
  const stored = async (id: string) => {
    const row = (await db.query(`SELECT status::text, post_status::text, deleted_at IS NOT NULL AS deleted FROM posts WHERE id='${id}'`))[0] as any;
    return [row.status, row.post_status, row.deleted];
  };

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
    "the post itself": (id) => call(stranger, "GET", `/posts/${id}`),
  };
  const EVERYWHERE = Object.keys(PLACES);
  async function whereSeen(id: string): Promise<string[]> {
    const seen: string[] = [];
    for (const place of EVERYWHERE) {
      const answer = await PLACES[place]!(id);
      assert.ok(answer.status === 200 || (answer.status === 404 && /item|itself/.test(place)), `${place}: ${answer.status} ${JSON.stringify(answer.body)}`);
      if (answer.status === 200 && JSON.stringify(answer.body).includes(`"${id}"`)) seen.push(place);
    }
    return seen;
  }

  /** Taken down from its report. */
  async function hide(id: string): Promise<void> {
    const report = randomUUID();
    await db.exec(`INSERT INTO reports(id,reporter_id,target_type,target_id,reason_code) VALUES ('${report}','${stranger.id}','post','${id}','spam')`);
    const answer = await call(moderator, "POST", `/admin/reports/${report}/hide-content`, { reason: REASON });
    assert.deepEqual([answer.status, answer.body?.contentHidden, answer.body?.status], [200, true, "in_review"], `${JSON.stringify(answer.body)} ${errors.join("; ")}`);
  }
  /** Removed for good with its report (migration 4004). */
  async function remove(id: string): Promise<void> {
    const report = randomUUID(), path = `/admin/moderation/reports/${report}/content/post/${id}/removal`;
    await db.exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES ('${report}','${stranger.id}','post','${id}','${author.id}','spam')`);
    const context = await call(moderator, "GET", path);
    assert.equal(context.status, 200, JSON.stringify(context.body));
    const answer = await call(moderator, "POST", path, { reason: REASON, expected_content_token: context.body.contentToken, expected_report_token: context.body.reportToken }, { "idempotency-key": randomUUID() });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
  /** The row that a rejection in the panel leaves, and its audit entry (POST /admin/media/:id/moderate). */
  const reject = (id: string) => db.exec(`UPDATE posts SET post_status='canceled' WHERE id='${id}';
    INSERT INTO moderation_actions(target_user_id,performed_by,action_type,reason,metadata) VALUES ('${author.id}','${moderator.id}','content_removed','${REASON.replace("'", "''")}','{"target":"post","target_type":"post","target_id":"${id}"}')`);
  /** A post that was hidden through its report before this repair: the row, and the audit entry. */
  const hiddenBefore = (id: string) => db.exec(`UPDATE posts SET status='hidden' WHERE id='${id}';
    INSERT INTO moderation_actions(target_user_id,performed_by,action_type,reason,metadata) VALUES ('${author.id}','${moderator.id}','content_removed','x','{"report_id":"${randomUUID()}","report_table":"reports","target_type":"post","target_id":"${id}"}')`);

  /** The author appeals and a moderator agrees. */
  async function appeal(id: string): Promise<Reply> {
    const filed = await call(author, "POST", "/appeals", { targetType: "post", targetId: id, reason: "This is my own address." });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    const appealId = String((await db.query(`SELECT id FROM appeals WHERE target_id='${id}' ORDER BY created_at DESC LIMIT 1`))[0]!["id"]);
    assert.equal((await call(moderator, "PATCH", `/appeals/${appealId}`, { state: "under_review" })).status, 200);
    return call(moderator, "PATCH", `/appeals/${appealId}`, { state: "approved" });
  }
  const toldAbout = async (id: string) => (await db.query(`SELECT n.body FROM notifications n JOIN appeals a ON a.id::text=n.metadata->>'appealId' WHERE a.target_id='${id}' ORDER BY n.created_at DESC LIMIT 1`))[0]?.["body"] as string | undefined;

  /** What an author can do with a post of theirs. Deletion is a case of its own. */
  const AUTHOR_CAN: [method: string, path: (id: string) => string, body?: unknown][] = [
    ["PATCH", (id) => `/posts/${id}`, { status: "active", visibility: "public", category: "food" }],
    ["POST", (id) => `/posts/${id}/archive`],
    ["PATCH", (id) => `/posts/${id}`, { status: "active" }],
    ["POST", (id) => `/posts/${id}/cancel-delayed-publish`],
    ["POST", (id) => `/posts/${id}/publish-now-without-location`],
    ["PATCH", (id) => `/posts/${id}/location-privacy`, { locationPrivacyMode: "none" }],
    ["PATCH", (id) => `/media/${id}`, { visibility: "public" }],
    ["POST", (id) => `/postcards/${id}/publish`],
    ["PATCH", (id) => `/posts/${id}`, { status: "active" }],
  ];

  const WAYS: Record<string, (id: string) => Promise<unknown>> = {
    "hidden through its report": hide,
    "removed with its report": remove,
    "rejected in the panel": reject,
    "hidden through its report before the repair": hiddenBefore,
  };
  for (const [way, takeDown] of Object.entries(WAYS)) {
    it(`${way}: stays away whatever its author does, and is back everywhere after an approved appeal`, async () => {
      const id = await post();
      assert.deepEqual(await whereSeen(id), EVERYWHERE, "control: seen everywhere before");

      await takeDown(id);
      assert.deepEqual(await whereSeen(id), NOWHERE);
      const down = await stored(id);
      for (const [method, path, body] of AUTHOR_CAN) {
        await call(author, method, path(id), body);
        assert.deepEqual(await whereSeen(id), NOWHERE, `after ${method} ${path(":id")} ${JSON.stringify(body)}: ${await stored(id)}`);
      }
      await runDelayedPostPublisher({ client: db.client });
      assert.deepEqual((await stored(id)).slice(1), down.slice(1), "what the moderator stored is still there");

      // Back to where the moderator left it: an archive by its author is another case, below.
      await db.exec(`UPDATE posts SET status='${down[0]}' WHERE id='${id}'`);
      const answer = await appeal(id);
      assert.deepEqual([answer.status, answer.body?.reversalAction, answer.body?.restored], [200, "post_restored", true], `${JSON.stringify(answer.body)} ${errors.join("; ")}`);
      assert.deepEqual(await stored(id), ["active", "published", false]);
      assert.deepEqual(await whereSeen(id), EVERYWHERE);

      // From now on it is its author's own again.
      assert.equal((await call(author, "POST", `/posts/${id}/archive`)).status, 200);
      assert.deepEqual(await whereSeen(id), NOWHERE);
      assert.equal((await call(author, "PATCH", `/posts/${id}`, { status: "active" })).status, 200);
      assert.deepEqual(await whereSeen(id), EVERYWHERE);
    });
  }

  it("takes no reaction, comment or stamp from others, and does not show them its comments", async () => {
    const id = await post(), comment = randomUUID();
    await db.exec(`INSERT INTO posts_comments(id,post_id,user_id,body) VALUES ('${comment}','${id}','${author.id}','a comment');
      INSERT INTO posts_comments(post_id,user_id,body,parent_comment_id) VALUES ('${id}','${author.id}','a reply','${comment}')`);
    const doors: [method: string, path: string, body?: unknown][] = [
      ["GET", `/posts/${id}/comments`], ["GET", `/posts/${id}/comments/${comment}/replies`], ["GET", `/posts/${id}/reactions`], ["GET", `/media/${id}/comments`],
      ["POST", `/posts/${id}/like`], ["POST", `/posts/${id}/save`], ["POST", `/posts/${id}/reactions`, { emoji: "❤️" }],
      ["POST", `/posts/${id}/comments`, { body: "synthetic" }], ["POST", `/posts/${id}/comments/${comment}/replies`, { body: "synthetic" }],
      ["POST", `/posts/${id}/comments/${comment}/like`], ["POST", `/stamps`, { entityType: "post", entityId: id }], ["POST", `/stamps`, { entityType: "media", entityId: id }],
      ["POST", `/media/${id}/like`], ["POST", `/media/${id}/save`],
    ];
    const answers = async () => { const out: string[] = []; for (const [method, path, body] of doors) out.push(`${(await call(stranger, method, path, body)).status < 300 ? "open" : "closed"} ${method} ${path} ${JSON.stringify(body)}`); return out; };
    assert.deepEqual((await answers()).filter((a) => a.startsWith("closed")), [], "control: every one is open before");
    const kept = () => db.query(`SELECT (SELECT count(*) FROM posts_comments WHERE post_id='${id}')::int AS comments, (SELECT count(*) FROM content_stamps WHERE entity_id::text='${id}')::int AS stamps`);
    const before = await kept();
    await hide(id);
    assert.deepEqual((await answers()).filter((a) => a.startsWith("open")), []);
    assert.deepEqual(await kept(), before);
  });

  it("records what the moderator found, against its author", async () => {
    const id = await post(); await hide(id); await hide(id);
    const rows = await db.query(`SELECT action_type, target_user_id, performed_by, reason, metadata->>'previous_post_status' AS found FROM moderation_actions WHERE metadata->>'target_id'='${id}' ORDER BY created_at`);
    const row = { action_type: "content_removed", target_user_id: author.id, performed_by: moderator.id, reason: REASON };
    assert.deepEqual(rows, [{ ...row, found: "published" }, { ...row, found: "canceled" }]);
    assert.equal((await appeal(id)).body.reversalAction, "post_restored");
    assert.deepEqual(await whereSeen(id), EVERYWHERE, "hidden twice, given back once");
  });

  it("an approved appeal does not undo what its author did", async () => {
    const own: Record<string, [method: string, path: string, status: string]> = { archived: ["POST", "/archive", "hidden"], deleted: ["DELETE", "", "deleted"] };
    for (const [what, [method, path, status]] of Object.entries(own)) for (const takeDown of [hide, reject]) {
      const id = await post();
      assert.ok((await call(author, method, `/posts/${id}${path}`)).status < 300);
      await takeDown(id);
      assert.equal((await appeal(id)).body.reversalAction, "post_restored");
      assert.deepEqual(await stored(id), [status, "published", what === "deleted"], what);
      assert.deepEqual(await whereSeen(id), NOWHERE, what);
    }
  });

  it("an appeal that finds nothing to give back changes nothing and does not say that it did", async () => {
    for (const [method, path] of [["POST", "/archive"], ["DELETE", ""], ["POST", "/cancel-delayed-publish"]] as const) {
      const id = await post(), theirs = await post(); await hide(theirs);
      assert.ok((await call(author, method, `/posts/${id}${path}`)).status < 300);
      const before = await stored(id), answer = await appeal(id);
      assert.deepEqual([answer.status, answer.body.restored], [200, false], JSON.stringify(answer.body));
      assert.notEqual(answer.body.reversalAction, "post_restored");
      assert.deepEqual(await stored(id), before);
      assert.doesNotMatch(String(await toldAbout(id)), /has been reversed/);
    }
    const visible = await post(), answer = await appeal(visible);
    assert.deepEqual([answer.body.reversalAction, await stored(visible)], ["post_restored", ["active", "published", false]]);
  });

  it("a post that was still waiting goes back to waiting after an appeal, and out when its time comes", async () => {
    for (const takeDown of [hide, reject]) {
      const byTime = await post({ post_status: "'pending_delay'", location_privacy_mode: "'delayed_until_time'", publish_eligible_at: "now() + interval '1 hour'" });
      const byPlace = await post({ post_status: "'pending_location_exit'", location_privacy_mode: "'delayed_until_exit'", publish_after_exit: "true" });
      for (const [id, waiting] of [[byTime, "pending_delay"], [byPlace, "pending_location_exit"]] as const) {
        await takeDown(id);
        assert.equal((await appeal(id)).body.reversalAction, "post_restored");
        assert.deepEqual(await stored(id), ["active", waiting, false]);
        assert.deepEqual(await whereSeen(id), NOWHERE, "its author has not left yet");
        await db.exec(`UPDATE posts SET post_status='pending_delay', publish_eligible_at=now() - interval '1 minute' WHERE id='${id}'`);
        await runDelayedPostPublisher({ client: db.client });
        assert.deepEqual(await whereSeen(id), EVERYWHERE);
      }
    }
  });

  it("tells whoever it mentions once it is out, and nobody twice", async () => {
    for (const wasOut of [false, true]) {
      const id = await post(wasOut ? {} : { post_status: "'pending_safety_review'" });
      await db.exec(`UPDATE posts SET content = content || ' @${stranger.handle}' WHERE id='${id}'`);
      if (wasOut) await afterRelease(db.client, id, {}); // as POST /posts did
      const told = () => db.query(`SELECT user_id FROM notifications WHERE source_type='post' AND source_id='${id}' AND event_type='pulse.user_tagged'`);
      await reject(id);
      assert.equal((await told()).length, wasOut ? 1 : 0, "control");
      assert.equal((await appeal(id)).body.reversalAction, "post_restored");
      assert.deepEqual(await stored(id), ["active", "published", false]);
      assert.deepEqual(await told(), [{ user_id: stranger.id }]);
    }
  });

  it("a waiting post that is away when its time comes does not go out, and its author is not told that it did", async () => {
    const due = { post_status: "'pending_delay'", publish_eligible_at: "now() - interval '1 minute'" };
    const [control, archived, deleted, hidden, removed, mediaDeleted] = [await post(due), await post(due), await post(due), await post(due), await post(due), await post(due)];
    assert.equal((await call(author, "POST", `/posts/${archived}/archive`)).status, 200);
    assert.equal((await call(author, "DELETE", `/posts/${deleted}`)).status, 204);
    assert.equal((await call(author, "DELETE", `/media/${mediaDeleted}`)).status, 200);
    await hide(hidden); await remove(removed);
    const away = [archived, deleted, hidden, removed, mediaDeleted], before = await Promise.all(away.map(stored));
    /** The pushes are not waited for by the publisher: until `most` are there, and then a moment for one too many. */
    const told = async (most: number) => {
      for (let i = 0; i < 100 && pushes.length < most; i++) await new Promise((ok) => setTimeout(ok, 50));
      await new Promise((ok) => setTimeout(ok, 300));
      return pushes.map((p) => [p.data?.postId, p.body]);
    };

    pushes.length = 0;
    const tick = await runDelayedPostPublisher({ client: db.client });
    assert.deepEqual([tick.published, tick.errors], [1, 0]);
    assert.deepEqual(await told(1), [[control, "Your post is now live"]]);
    assert.equal((await stored(control))[1], "published");
    assert.deepEqual(await Promise.all(away.map(stored)), before);
    assert.deepEqual(await db.query(`SELECT post_id FROM delayed_post_location_events WHERE event_type='published' AND post_id IN ('${away.join("','")}')`), []);

    // Put back by its author, it goes out on the next run.
    assert.equal((await call(author, "PATCH", `/posts/${archived}`, { status: "active" })).status, 200);
    await runDelayedPostPublisher({ client: db.client });
    assert.deepEqual((await told(2)).map(([id]) => id), [control, archived]);
    assert.deepEqual(await whereSeen(archived), EVERYWHERE);
  });

  it("a waiting post that is archived while the publisher is at work does not go out either", async () => {
    const id = await post({ post_status: "'pending_delay'", publish_eligible_at: "now() - interval '1 minute'" });
    // The publisher asks for a Safe Return after it has read the post and before it writes: the archive comes in between.
    let archive: Promise<unknown> | undefined;
    const client = new Proxy(db.client as any, { get: (real, key) => (key !== "from" ? real[key] : (table: string) => {
      if (table === "safe_return_sessions") archive ??= db.exec(`UPDATE posts SET status='hidden' WHERE id='${id}'`);
      return real.from(table);
    }) });
    pushes.length = 0;
    assert.equal((await runDelayedPostPublisher({ client })).published, 0);
    assert.ok(archive, "control: it was archived in between"); await archive;
    assert.deepEqual(await stored(id), ["hidden", "pending_delay", false]);
    await new Promise((ok) => setTimeout(ok, 300));
    assert.deepEqual(pushes, []);
  });

  it("a postcard whose publication broke off is not finished after a moderator took it down", async () => {
    // What is there between the two writes of routes/postcardDrafts.ts: published, but still private, with its audience noted.
    const brokenOff = { visibility: "'private'", publish_after_exit: "true", location_privacy_mode: "'none'", postcard_draft_state: "'published'" };
    const [control, down] = [await post(brokenOff), await post(brokenOff)];
    for (const id of [control, down]) await db.exec(`INSERT INTO delayed_post_location_events(post_id,user_id,event_type,metadata) VALUES ('${id}','${author.id}','created_pending','{"visibility":"public"}')`);
    await hide(down);
    for (const id of [control, down]) await call(author, "POST", `/postcards/${id}/publish`);
    assert.match((await stored(control))[1], /^pending_/, "control: the next try finishes it");
    assert.deepEqual(await stored(down), ["active", "canceled", false]);
  });

  it("a deleted post is not edited, and one that its author archived is still theirs to put back", async () => {
    const deleted = await post();
    assert.equal((await call(author, "DELETE", `/posts/${deleted}`)).status, 204);
    assert.equal((await call(author, "PATCH", `/posts/${deleted}`, { content: "edited" })).status, 404);
    const archived = await post();
    assert.equal((await call(author, "POST", `/posts/${archived}/archive`)).status, 200);
    assert.equal((await call(author, "PATCH", `/posts/${archived}`, { status: "active" })).status, 200);
    assert.deepEqual(await whereSeen(archived), EVERYWHERE);
  });
});
