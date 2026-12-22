/**
 * One upload, one Story (migration 4410), through the real routes on a disposable
 * PostgreSQL 16 or 17. Set PORTAVA_TEST_POSTGRES_BIN to that version's bin directory.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { randomUUID } from "node:crypto";
import type { StoryWorld } from "./helpers/storyPublicationWorld.js";

const binaries = process.env.PORTAVA_TEST_POSTGRES_BIN;
// The native test launcher pins this synthetic storage origin in the child process.
const storageOrigin = "http://127.0.0.1:9";

describe("Story publication receipts on PostgreSQL", { skip: binaries ? false : "requires PORTAVA_TEST_POSTGRES_BIN" }, () => {
  let world: StoryWorld, fixture: typeof import("./helpers/storyPublicationWorld.js"), http: typeof import("../lib/http.js");
  let api: { url: string; close(): Promise<void> };
  let alice: string, bob: string, uploads = 0;

  const reconnect = () => http._setTestClient(world.connect().client, true);
  const send = async (who: "alice" | "bob", path: string, body?: unknown, method = "POST") => {
    const res = await fetch(api.url + "/api" + path, { method, headers: { authorization: `Bearer ${fixture.people[who].token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const upload = (owner = alice) => `post-media/${owner}/${Date.now()}${uploads++}.jpg`;
  const draft = (over: Record<string, unknown> = {}) => ({ mediaUrl: upload(), mediaType: "image/jpeg", caption: "Lisbon", visibility: "public", closeFriendsOnly: false, tripId: null, hideViewerList: false, operationId: randomUUID(), ...over });
  const post = (body: unknown, who: "alice" | "bob" = "alice") => send(who, "/stories", body);
  const cancel = (body: { operationId: string; mediaUrl?: string | null }, who: "alice" | "bob" = "alice") => send(who, "/stories/publication/cancel", { operationId: body.operationId, ...(body.mediaUrl === undefined ? {} : { mediaUrl: body.mediaUrl }) });
  const without = <T extends object>(body: T) => { const { operationId: _, ...rest } = body as any; return rest; };
  const count = async (where = "true") => Number((await world.sql(`SELECT count(*) AS n FROM stories WHERE ${where}`))[0].n);
  const refused = (r: { status: number; body: any }, error: string) => { assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, error); };
  /** What an API version before 4410 does. */
  const insertDirectly = (mediaUrl: string, owner = alice) => world.sql(`INSERT INTO stories(owner_id,media_url,media_type) VALUES($1,$2,'image/jpeg') RETURNING id`, [owner, mediaUrl]);

  before(async () => {
    fixture = await import("./helpers/storyPublicationWorld.js");
    http = await import("../lib/http.js");
    const { default: app } = await import("../app.js");
    alice = fixture.people.alice.id; bob = fixture.people.bob.id;
    world = await fixture.openStoryWorld(binaries!);
    api = await fixture.listen(app);
    reconnect();
  });
  after(async () => { await api?.close(); http?._setTestClient(null, false); await world?.close(); });
  beforeEach(async () => { await world.sql(fixture.RESET); });

  test("a share is stored in full and answers with the row the app checks", async () => {
    const caption = "👨‍👩‍👧‍👦é漢".repeat(76).padEnd(1000, "漢"), body = draft({ caption, visibility: "trip_crew", tripId: fixture.trip });
    const r = await post(body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.caption, r.body.media_url, r.body.owner_id, r.body.state, r.body.trip_id, r.body.viewCount], [caption, body.mediaUrl, alice, "active", fixture.trip, 0]);
    assert.deepEqual([r.body.allowed_user_ids, r.body.hidden_user_ids, r.body.event_id, r.body.close_friends_only], [[], [], null, false]);
    assert.ok(Math.abs(Date.parse(r.body.expires_at) - Date.now() - 86_400_000) < 60_000);
    assert.equal("deleted_at" in r.body, false, "internal columns stay inside");
  });

  test("simultaneous and repeated requests return one story, also after a lost reply", async () => {
    for (let round = 0; round < 5; round++) {
      const body = draft(), all = await Promise.all(Array.from({ length: 12 }, () => post(body)));
      assert.deepEqual([...new Set(all.map((r) => r.status))], [201]);
      assert.equal(new Set(all.map((r) => r.body.id)).size, 1);
      reconnect(); // a restarted server has no memory of the first request
      const again = await post(body);
      assert.deepEqual(again.body, all[0]!.body);
    }
    assert.equal(await count(), 5);
  });

  test("a changed request under the same operation or upload is refused, not answered with the original", async () => {
    const body = draft();
    assert.equal((await post(body)).status, 201);
    for (const change of [{ caption: "Porto" }, { visibility: "friends_only" }, { hideViewerList: true }, { hiddenUserIds: [bob] }, { mediaUrl: upload() }]) refused(await post({ ...body, ...change }), "story_share_conflict");
    refused(await post({ ...without(body), caption: "Porto" }), "story_share_conflict");
    assert.equal(await count(), 1);
  });

  test("another operation for the same upload and request returns the original", async () => {
    const body = draft(), first = await post(body), second = await post({ ...body, operationId: randomUUID() });
    assert.equal(second.body.id, first.body.id);
    assert.equal(await count(), 1);
  });

  test("Forget cancels for good, whichever request arrives later and however it names the upload", async () => {
    const body = draft();
    assert.deepEqual((await cancel(body)).body, { outcome: "cancelled" });
    assert.deepEqual((await cancel(body)).body, { outcome: "cancelled" }, "asking again gives the same answer");
    const path = body.mediaUrl.slice("post-media/".length);
    for (const late of [body, without(body), { ...body, operationId: randomUUID() }, { ...body, mediaUrl: `${storageOrigin}/storage/v1/object/public/post-media/${path}?t=1` },
      { ...without(body), mediaUrl: `post-media/${path.replace(".jpg", "%2Ejpg")}` }]) refused(await post(late), "story_share_cancelled");
    await assert.rejects(() => insertDirectly(body.mediaUrl), /story_upload_already_used/);
    assert.equal(await count(), 0);
  });

  test("posting the same photo again is allowed with a new operation and upload", async () => {
    const shared = draft();
    assert.equal((await post(shared)).status, 201);
    assert.equal((await post({ ...shared, operationId: randomUUID(), mediaUrl: upload() })).status, 201);
    const forgotten = draft();
    await cancel(forgotten);
    assert.equal((await post({ ...forgotten, operationId: randomUUID(), mediaUrl: upload() })).status, 201);
    assert.equal(await count(), 3);
  });

  test("Forget after publication says it was shared and changes nothing", async () => {
    const body = draft(), { body: story } = await post(body);
    for (const ask of [body, { operationId: body.operationId }, { operationId: randomUUID(), mediaUrl: body.mediaUrl }]) {
      const r = await cancel(ask);
      assert.deepEqual([r.status, r.body.outcome, r.body.story.id], [200, "shared", story.id]);
    }
    await world.sql("UPDATE stories SET state='deleted'");
    assert.deepEqual((await cancel(body)).body, { outcome: "shared", story: null });
  });

  test("a share racing Forget ends one way, and both sides are told the same", async () => {
    let shared = 0, cancelled = 0;
    for (let round = 0; round < 40; round++) {
      const body = draft(), late = without(body);
      const [a, c, b] = await Promise.all(round % 2 ? [post(body), cancel(body), post(late)] : [post(late), cancel(body), post(body)]);
      const rows = await count(`media_url='${body.mediaUrl}'`);
      if (c!.body.outcome === "shared") { shared++; assert.equal(rows, 1); assert.deepEqual([a!.status, b!.status], [201, 201]); }
      else { cancelled++; assert.equal(c!.body.outcome, "cancelled"); assert.equal(rows, 0); refused(a!, "story_share_cancelled"); refused(b!, "story_share_cancelled"); }
    }
    assert.equal(shared + cancelled, 40);
  });

  test("the receipt outlives deletion, expiry and the retention purge", async () => {
    for (const end of ["UPDATE stories SET state='deleted'", "UPDATE stories SET expires_at=now()-interval '1 minute'", "UPDATE stories SET state='removed'", "DELETE FROM stories"]) {
      const body = draft(), { body: story } = await post(body);
      await world.sql(`${end} WHERE id=$1`, [story.id]);
      refused(await post(body), "story_already_shared");
      refused(await post(without(body)), "story_already_shared");
    }
  });

  test("reposting from the archive and recovering a deleted story still work", async () => {
    const body = draft(), { body: story } = await post(body);
    await world.sql("UPDATE stories SET state='expired', expires_at=now()-interval '1 hour'");
    const again = await send("alice", `/stories/${story.id}/repost`);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal((await post(body)).body.id, story.id, "live again, so a retry finds it");
    assert.equal((await send("alice", `/stories/${story.id}`, undefined, "DELETE")).status, 204);
    assert.equal((await send("alice", `/stories/${story.id}/recover`)).status, 200);
    assert.equal(await count(), 1);
  });

  test("accounts are separate", async () => {
    const body = draft(), theirs = { ...body, mediaUrl: upload(bob) };
    assert.equal((await post(body)).status, 201);
    assert.equal((await post(theirs, "bob")).status, 201, "the same operation id in another account is another share");
    assert.equal((await post(body, "bob")).status, 400);
    assert.equal((await cancel(body, "bob")).status, 400, "nobody can ask about another person's upload");
    const other = draft();
    assert.deepEqual((await cancel({ operationId: other.operationId }, "bob")).body, { outcome: "cancelled" });
    assert.equal((await post(other)).status, 201, "and cancelling in one account does not reach another");
  });

  test("an app version without operations is protected by its upload", async () => {
    const body = without(draft()), all = await Promise.all(Array.from({ length: 8 }, () => post(body)));
    assert.deepEqual([...new Set(all.map((r) => r.status))], [201]);
    assert.equal(new Set(all.map((r) => r.body.id)).size, 1);
    const operationId = randomUUID();
    assert.equal((await post({ ...body, operationId })).body.id, all[0]!.body.id, "an updated app adopts it");
    assert.equal((await cancel({ operationId })).body.outcome, "shared");
    assert.equal(await count(), 1);
  });

  test("an API version that inserts directly cannot publish an upload twice, also in a race", async () => {
    const body = draft();
    await insertDirectly(body.mediaUrl);
    await assert.rejects(() => insertDirectly(body.mediaUrl), /story_upload_already_used/);
    assert.equal((await post({ ...body, caption: null })).status, 201);
    for (let round = 0; round < 25; round++) {
      const next = draft({ caption: null });
      const [old, fresh, forget] = await Promise.all([insertDirectly(next.mediaUrl).then((r) => r[0].id as string, () => null), post(next), round % 2 ? cancel(next) : null]);
      const rows = await world.sql("SELECT id FROM stories WHERE media_url=$1", [next.mediaUrl]);
      assert.ok(rows.length <= 1);
      if (old) assert.equal(rows[0].id, old);
      if (fresh.status === 201) assert.equal(rows[0].id, fresh.body.id); else refused(fresh, "story_share_cancelled");
      if (forget) assert.deepEqual([forget.status, forget.body.outcome], [200, rows.length ? "shared" : "cancelled"]);
    }
  });

  test("a failed insert leaves no receipt, so the share can be tried again", async () => {
    const body = draft(), broken = { ...without(body), visibility: "public" };
    await assert.rejects(() => world.sql("SELECT publish_story($1,$2,$3,$4)", [alice, body.operationId, body.mediaUrl,
      JSON.stringify({ media_url: body.mediaUrl, media_type: "image/jpeg", visibility: "public", trip_id: randomUUID() })]), /foreign key/);
    assert.equal(Number((await world.sql("SELECT count(*) AS n FROM story_publication_receipts"))[0].n), 0);
    assert.equal((await post(broken)).status, 201);
  });

  test("a recorded story gets one stamp however often the share and the stamp are repeated", async () => {
    const id = randomUUID(), secret = "s".repeat(43), path = `${alice}/capture-stamps/${id}.mp4`;
    const { createHash } = await import("node:crypto"), hash = createHash("sha256").update(secret).digest("hex");
    await world.sql("SELECT open_recording_capture($1,$2,$3)", [alice, id, hash]);
    await world.sql("SELECT seal_recording_capture($1,$2,$3,$4,'mp4')", [alice, id, hash, "f".repeat(64)]);
    await world.sql("INSERT INTO storage.objects(bucket_id,name,version) VALUES('post-media',$1,'v1')", [path]);
    const body = draft({ mediaUrl: `post-media/${path}`, mediaType: "video/mp4" });
    const shares = await Promise.all(Array.from({ length: 6 }, () => post(body)));
    const targets = new Set(shares.map((r) => r.body.id));
    assert.equal(targets.size, 1);
    const issue = () => world.sql("SELECT issue_recording_capture($1,$2,$3,'story',$4) AS stamp", [alice, id, hash, [...targets][0]]);
    const stamps = await Promise.all(Array.from({ length: 6 }, issue));
    assert.equal(new Set(stamps.map((r) => r[0].stamp)).size, 1);
    assert.deepEqual((await world.sql("SELECT count(*)::int AS n FROM recording_capture_stamps WHERE stamp_id IS NOT NULL")), [{ n: 1 }]);
  });

  test("Forget works while Stories are switched off, refuses bad input and has a limit", async () => {
    await world.sql("UPDATE feature_flags SET enabled=false WHERE flag='stories_enabled'");
    try { assert.equal((await cancel(draft())).body.outcome, "cancelled"); } finally { await world.sql("UPDATE feature_flags SET enabled=true WHERE flag='stories_enabled'"); }
    assert.equal((await cancel({ operationId: "nope" })).status, 400);
    assert.equal((await cancel({ operationId: randomUUID(), mediaUrl: "https://example.com/a.jpg" })).status, 400);
    assert.equal((await fetch(`${api.url}/api/stories/publication/cancel`, { method: "POST" })).status, 401);
    await world.sql(`INSERT INTO story_publication_receipts(owner_id,operation_id,state) SELECT $1,gen_random_uuid(),'cancelled' FROM generate_series(1,60)`, [alice]);
    const limited = draft();
    assert.equal((await cancel(limited)).status, 429);
    assert.equal((await cancel(limited, "alice")).status, 429);
    assert.equal((await post(limited)).status, 201, "a refused Forget cancelled nothing");
    assert.equal((await cancel({ operationId: randomUUID() }, "bob")).status, 200);
  });

  test("clients reach neither the receipts nor the functions, and the account takes its receipts along", async () => {
    for (const role of ["anon", "authenticated"]) for (const statement of ["SELECT * FROM story_publication_receipts", `SELECT publish_story('${alice}',NULL,'x','{}')`,
      `SELECT cancel_story_publication('${alice}','${randomUUID()}',NULL)`, `INSERT INTO stories(owner_id,media_url,media_type) VALUES('${alice}','x','image/jpeg')`]) {
      await assert.rejects(() => world.sql(`BEGIN; SET LOCAL ROLE ${role}; ${statement}; COMMIT`), /permission denied/);
      await world.sql("ROLLBACK");
    }
    const gone = randomUUID();
    await world.sql("INSERT INTO auth.users VALUES($1)", [gone]);
    await insertDirectly(`post-media/${gone}/1.jpg`, gone);
    await world.sql("DELETE FROM auth.users WHERE id=$1", [gone]);
    assert.deepEqual(await world.sql("SELECT 1 FROM story_publication_receipts WHERE owner_id=$1", [gone]), []);
  });

  test("upgrade, rollback and reinstallation keep every story, receipt and cancellation", async () => {
    const forgotten = draft(), shared = draft();
    await cancel(forgotten);
    const { body: original } = await post(shared);
    await world.sql("DELETE FROM stories WHERE id=$1", [original.id]);
    const receipts = "SELECT owner_id,operation_id,upload_key,state,request_hash,story_id FROM story_publication_receipts ORDER BY id";
    const kept = await world.sql(receipts);

    await world.sql(fixture.ROLLBACK); reconnect();
    assert.deepEqual(await world.sql(receipts), kept);
    assert.equal((await post(draft())).status, 503, "a client that relies on a receipt is not told that it has one");
    assert.equal((await cancel(draft())).status, 503);
    const twice = without(draft()), odd = without(draft());
    assert.equal((await post(twice)).status, 201, "the former path still serves the former app");
    assert.equal((await post(twice)).status, 201);
    assert.equal((await post(odd)).status, 201);
    await insertDirectly("https://example.com/legacy.jpg");
    const before = await world.sql("SELECT * FROM stories ORDER BY id");
    assert.equal(before.length, 4);

    await world.install(); reconnect();
    assert.deepEqual(await world.sql("SELECT * FROM stories ORDER BY id"), before, "no story was changed or removed");
    refused(await post(forgotten), "story_share_cancelled");
    refused(await post(shared), "story_already_shared");
    const oldest = (await world.sql("SELECT id FROM stories WHERE media_url=$1 ORDER BY created_at,id LIMIT 1", [twice.mediaUrl]))[0].id;
    assert.equal((await post(twice)).body.id, oldest, "the first of an existing pair holds the receipt");
    assert.equal((await post(odd)).status, 201);
    assert.equal(await count(), 4);
  });

  test("the migration refuses a database where clients can still insert stories", async () => {
    await world.sql(fixture.ROLLBACK);
    await world.sql("GRANT INSERT ON stories TO authenticated");
    await assert.rejects(() => world.install(), /PRECONDITION FAILED \(4410\)/);
    await world.sql("ROLLBACK").catch(() => {});
    await world.sql("REVOKE INSERT ON stories FROM authenticated");
    await world.install(); reconnect();
    assert.equal((await post(draft())).status, 201);
  });
});
