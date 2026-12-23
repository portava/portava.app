/**
 * D27-2 retired the keyed route. Rehearse the current operation ID path without
 * the old function. Keep the earlier draft proposal as historical coverage
 * (fixtures/postcardShellDraftProposal.sql, on top of 4338), in a throwaway clone.
 * The control runs the same request on 4338 alone and must see it answer "published" while private.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const LAYER = fixture("postcardShellDraftProposal"), UNDO = fixture("postcardShellDraftRollbackProposal");
const CATALOG = `SELECT jsonb_build_array(md5(prosrc),prosecdef,proconfig,proacl::text,proowner) v
  FROM pg_proc WHERE oid='public.create_postcard_once(text,text,jsonb)'::regprocedure`;

describe("Postcard operation receipts and historical keyed shell compatibility", { skip: !HAVE_DB }, () => {
  let w: World, api: Awaited<ReturnType<World["session"]>>, author: string, original: any;
  before(async () => {
    w = await bookingOwnerWorld("postcard_shell");
    api = await w.session();
    author = await seedUser("author");
    original = await w.root.one(CATALOG);
  });
  after(async () => { await w?.close(); });

  /** Synthetic input for the historical keyed draft prototype. */
  const payload = (over: Record<string, unknown> = {}) => ({
    author_id: author, content: "Synthetic caption", visibility: "private", add_to_passport: true, post_status: "draft",
    postcard_draft_state: "draft", postcard_requested_visibility: "public", postcard_draft_operation_id: null,
    postcard_publish_on_complete: true, ...over,
  });
  const create = async (key: string, post: Record<string, unknown> = payload(), digest = "a") =>
    (await api.all("SELECT public.create_postcard_once($1,$2,$3) v", [key, digest.repeat(64), JSON.stringify(post)]))[0].v as { id: string; replayed: boolean };
  const ready = (id: string) => w.root.all(`INSERT INTO public.post_media(post_id,user_id,media_type,mime_type,storage_path,processing_status,moderation_status)
    VALUES ($1,$2,'image','image/jpeg',$3,'ready','approved')`, [id, author, `${author}/${id}.jpg`]);
  const publish = async (id: string) => (await api.all("SELECT public.publish_postcard_draft($1,$2) v", [author, id]))[0].v;
  const cancel = async (id: string) => (await api.all("SELECT public.cancel_postcard_draft($1,$2) v", [author, id]))[0].v;
  const row = (id: string) => w.root.all(`SELECT visibility::text,post_status::text,postcard_draft_state state,
    postcard_requested_visibility::text requested,postcard_publish_on_complete auto FROM public.posts WHERE id=$1`, [id]).then((r: any[]) => r[0]);

  it("CONTROL: on 4338 alone, publishing answers ok and the postcard stays private", async () => {
    const { id } = await create("control_01");
    await ready(id);
    assert.equal((await publish(id)).ok, true);
    assert.deepEqual(await row(id), { visibility: "private", post_status: "published", state: null, requested: null, auto: false });
    assert.equal((await cancel(id)).error, "not_a_draft");
  });

  it("current operation receipts survive retiring the unused writer and rolling that retirement back", async () => {
    // This is a transaction on this suite's disposable clone. Never discard
    // earlier receipts or change the 4338 migration on the release branch.
    const operation = randomUUID();
    const legacy = await create("legacy_retirement_01");
    const existing = "SELECT post_id FROM public.postcard_shell_receipts WHERE author_id=$1 AND request_key=$2";
    const args = [author, "legacy_retirement_01"];
    const insert = `INSERT INTO public.posts(author_id,content,visibility,post_status,postcard_draft_state,
      postcard_requested_visibility,postcard_draft_operation_id,postcard_publish_on_complete,
      add_to_passport,created_by,updated_by,source,primary_media_type,media_count,has_video,media_urls,status)
      VALUES($1,'Synthetic caption','private','draft','draft','public',$2,false,
        true,$1,$1,'api_server','none',0,false,'{}','active') RETURNING id`;
    const match = "SELECT id,postcard_draft_state AS state FROM public.posts WHERE author_id=$1 AND postcard_draft_operation_id=$2";
    const id = await api.one<string>(insert, [author, operation]);
    assert.equal(await w.root.one(existing, args), legacy.id);
    await w.root.all("BEGIN");
    try {
      await w.root.all("DROP FUNCTION public.create_postcard_once(text,text,jsonb) RESTRICT");
      assert.equal(await w.root.one("SELECT to_regprocedure('public.create_postcard_once(text,text,jsonb)')"), null);
      assert.equal(await w.root.one(existing, args), legacy.id);
      await w.root.all("SET LOCAL ROLE service_role");
      await w.root.all("SAVEPOINT duplicate_create");
      await assert.rejects(w.root.all(insert, [author, operation]), { code: "23505", constraint: "posts_postcard_draft_operation_idx" });
      await w.root.all("ROLLBACK TO SAVEPOINT duplicate_create");
      assert.deepEqual(await w.root.all(match, [author, operation]), [{ id, state: "draft" }]);
      const fresh = randomUUID();
      const newer = await w.root.one<string>(insert, [author, fresh]);
      assert.notEqual(newer, id);
      assert.deepEqual(await w.root.all(match, [author, fresh]), [{ id: newer, state: "draft" }]);
    } finally {
      await w.root.all("ROLLBACK");
    }
    assert.deepEqual(await w.root.one(CATALOG), original);
    assert.equal(await w.root.one(existing, args), legacy.id);
    assert.deepEqual(await api.all(match, [author, operation]), [{ id, state: "draft" }]);
    assert.equal((await cancel(id)).ok, true);
    assert.deepEqual(await api.all(match, [author, operation]), [{ id, state: "cancelled" }]);
  });

  it("installs once, changes only the function body, and refuses an unknown body", async () => {
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.notEqual(next[0], original[0]);
    assert.deepEqual(next.slice(1), original.slice(1));
    await assert.rejects(w.root.all(LAYER), /not the 4338 body/);
    await w.root.all("ROLLBACK");
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  it("stays a private draft until published, then has the requested audience", async () => {
    const { id } = await create("public_01");
    assert.deepEqual(await row(id), { visibility: "private", post_status: "draft", state: "draft", requested: "public", auto: true });
    assert.equal((await publish(id)).error, "media_not_ready");
    await ready(id);
    assert.deepEqual(await publish(id), { ok: true, repeated: false });
    assert.deepEqual(await row(id), { visibility: "public", post_status: "published", state: "published", requested: null, auto: true });
  });

  it("keeps a deferred trip photo private until explicitly published, including a lost reply", async () => {
    const trip = randomUUID();
    await w.root.all("INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ($1,$2,'Postcard','Lisbon')", [trip, author]);
    const draft = payload({ trip_id: trip, postcard_requested_visibility: "trip_only", postcard_publish_on_complete: false });
    const { id } = await create("deferred_trip", draft);
    assert.deepEqual(await create("deferred_trip", draft), { id, replayed: true });
    await ready(id);
    assert.deepEqual(await row(id), { visibility: "private", post_status: "draft", state: "draft", requested: "trip_only", auto: false });
    assert.deepEqual(await publish(id), { ok: true, repeated: false });
    assert.deepEqual(await publish(id), { ok: true, repeated: true });
    assert.deepEqual(await row(id), { visibility: "trip_only", post_status: "published", state: "published", requested: null, auto: false });
    await assert.rejects(create("deferred_trip", draft), { code: "P4338" });
  });

  it("a completed upload withdrawn before publication cannot be published by a retry", async () => {
    const draft = payload({ postcard_publish_on_complete: false });
    const { id } = await create("withdraw_ready", draft);
    await ready(id);
    assert.equal((await cancel(id)).ok, true);
    assert.equal((await publish(id)).error, "draft_cancelled");
    assert.equal((await row(id)).visibility, "private");
    await assert.rejects(create("withdraw_ready", draft), { code: "P4338" });
  });

  it("can be cancelled, and the key does not bring it back", async () => {
    const { id } = await create("cancel_01");
    assert.equal((await cancel(id)).ok, true);
    assert.equal((await row(id)).state, "cancelled");
    await assert.rejects(create("cancel_01"), { code: "P4338" });
  });

  it("replays only the same draft: another audience, choice or operation is refused", async () => {
    const operation = randomUUID(), post = payload({ postcard_draft_operation_id: operation });
    const { id } = await create("replay_01", post);
    assert.deepEqual(await create("replay_01", post), { id, replayed: true });
    for (const other of [{ postcard_requested_visibility: "private" }, { postcard_publish_on_complete: false }, { postcard_draft_operation_id: randomUUID() }]) {
      await assert.rejects(create("replay_01", { ...post, ...other }), { code: "P4338" });
    }
  });

  it("does not replay a shell that 4338 made without the draft fields", async () => {
    await w.root.all(UNDO);
    await create("before_01");
    await w.root.all(LAYER);
    await assert.rejects(create("before_01"), { code: "P4338" });
  });

  it("a payload without the draft fields behaves as in 4338", async () => {
    const { postcard_draft_state: _s, postcard_requested_visibility: _v, postcard_draft_operation_id: _o, postcard_publish_on_complete: _p, post_status: _t, ...plain } = payload();
    const { id } = await create("plain_01", plain);
    assert.deepEqual(await row(id), { visibility: "private", post_status: "published", state: null, requested: null, auto: false });
    assert.deepEqual(await create("plain_01", plain), { id, replayed: true });
  });

  it("suspends and restores writer access without losing the draft or receipt", async () => {
    const stop = fixture("postcardShellDraftSuspendProposal");
    const resume = fixture("postcardShellDraftResumeProposal");
    const { id } = await create("pause_key");
    // The CI clone can be built by SQL replay without the deployment ledger.
    await w.root.all(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by, notes)
      VALUES ('4338_postcard_shell_receipts.sql','81d8c839669beac560101d8dada0b325e7446b5071a92f1a9ffcdeac94eba552','ci','D27-2 isolated fixture')
      ON CONFLICT (filename) DO NOTHING`);
    await w.root.all("SET rumazi.postcard_writers_paused = 'off'");
    await assert.rejects(w.root.all(stop), /Pause writers/);
    await w.root.all("ROLLBACK");
    await w.root.all("SET rumazi.postcard_writers_paused = 'on'");
    try {
      await w.root.all(stop);
      await assert.rejects(create("pause_key"), { code: "42501" });
      assert.equal((await row(id)).state, "draft");
      await w.root.all(resume);
      assert.deepEqual(await create("pause_key"), { id, replayed: true });
    } finally {
      await w.root.all("RESET rumazi.postcard_writers_paused");
    }
  });

  it("rolls back to the exact 4338 function, keeps open drafts usable, and installs again", async () => {
    const { id } = await create("rollback_01");
    await ready(id);
    await w.root.all(UNDO);
    assert.deepEqual(await w.root.one(CATALOG), original);
    await assert.rejects(w.root.all(UNDO), /not the draft-field body/);
    await w.root.all("ROLLBACK");
    assert.deepEqual(await publish(id), { ok: true, repeated: false });
    assert.equal((await row(id)).visibility, "public");
    await w.root.all(LAYER);
    assert.equal((await row((await create("again_01")).id)).state, "draft");
  });
});
