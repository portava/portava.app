/**
 * The clean-up of a story recorded with a stamp ends on time, also while its owner's account is closed.
 *
 * Such a file lies under <owner>/capture-stamps/, and the database refuses every ordinary change of its
 * record while the owner's account is not active (migration 4028). So the file was deleted, its record
 * stayed "ready", and the story stayed behind with its caption, place and audience: past the 30 days that
 * were promised, and for as long as the account was closed.
 *
 * The record is written in a real PostgreSQL with the triggers of 4028 and 4041. The rest is ownedFilesWorld.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyCleanUpClosedAccount.pglite.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { isAdmissibleCapture } from "../services/memory/episodeCandidates.js";
import { runStoryRetention } from "../services/stories/storyRetention.js";
import { makeSqlClient } from "./db/sqlPostgrestAdapter.js";
import { ownedFilesWorld } from "./helpers/ownedFilesWorld.js";

const OWNER = "11111111-1111-4111-8111-111111111111", STORY = "ac000000-0000-4000-a000-000000000001";
const DAY = 86_400_000, NOW = Date.parse("2026-12-27T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();
const STAMPED = `${OWNER}/capture-stamps/ac000000-0000-4000-b000-000000000001.jpg`;
const migration = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text, public boolean); INSERT INTO storage.buckets VALUES('post-media', false);
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); INSERT INTO auth.users VALUES('${OWNER}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, account_status text); INSERT INTO profiles VALUES('${OWNER}', 'active');
    CREATE TYPE public.post_visibility AS ENUM('public', 'private', 'trip_only');
    CREATE TABLE posts(id uuid PRIMARY KEY, author_id uuid, visibility post_visibility, post_status text, status text, deleted_at timestamptz);
    CREATE TABLE post_media(id uuid PRIMARY KEY, post_id uuid, user_id uuid, processing_status text);
    CREATE TABLE passport_postcards(post_id uuid, user_id uuid);
    CREATE TABLE media_assets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid, uploader_user_id uuid, storage_bucket text, storage_path text,
      thumbnail_path text, processing_status text, moderation_status text DEFAULT 'active', source_type text DEFAULT 'user', caption text, purge_status text NOT NULL DEFAULT 'not_requested',
      recovery_generation uuid, recovery_snapshot jsonb, deleted_at timestamptz, updated_at timestamptz);
    CREATE TABLE user_deletion_requests(user_id uuid, status text, execution_token uuid, execution_started_at timestamptz);
    CREATE TABLE media_asset_lifecycle_events(media_asset_id uuid, event_type text, details jsonb);
    -- Asked only about a permanent deletion, which nothing here starts.
    CREATE FUNCTION public.media_retention_transfer_settled(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION public.media_permanent_purge_paths(uuid) RETURNS SETOF text LANGUAGE sql AS $$ SELECT 'none' $$;`);
  await db.exec(migration("4028_postcard_private_draft_publication.sql"));
  const kept = migration("4041_media_recovery_retention.sql"), end = "FOR EACH ROW EXECUTE FUNCTION public.guard_retained_media_purge();";
  await db.exec(kept.slice(kept.indexOf("CREATE FUNCTION public.guard_retained_media_purge()"), kept.indexOf(end) + end.length));
  await db.exec("GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; SET ROLE service_role;");
});
after(() => db.close());

let w: ReturnType<typeof ownedFilesWorld>;
const record = async () => (await db.query<any>("SELECT * FROM media_assets")).rows[0];
beforeEach(async () => {
  await db.exec(`RESET ROLE; ALTER TABLE media_assets DISABLE TRIGGER USER; DELETE FROM media_assets; ALTER TABLE media_assets ENABLE TRIGGER USER;
    UPDATE profiles SET account_status='active'; SET ROLE service_role;
    INSERT INTO media_assets(owner_user_id, uploader_user_id, storage_bucket, storage_path, processing_status) VALUES('${OWNER}', '${OWNER}', 'post-media', '${STAMPED}', 'ready');`);
  w = ownedFilesWorld();
  const url = `post-media/${STAMPED}`, from = w.client.from.bind(w.client);
  w.tables.stories = [{ id: STORY, owner_id: OWNER, media_url: url, caption: "at my flat", state: "deleted", deleted_at: daysAgo(31), expires_at: daysAgo(32), saved_to_highlight_id: null }];
  w.files.add(url);
  const sql = makeSqlClient(async (statement) => (await db.query(statement)).rows);
  (w.client as any).from = (table: string) => (table === "media_assets" ? sql.from(table) : from(table));
});
const cleanUp = (now = NOW) => runStoryRetention(w.client, { now, env: {} });
const left = () => ({ files: w.files.size, stories: w.tables.stories!.length, entries: w.tables.story_purge_queue!.length });
const NOTHING = { files: 0, stories: 0, entries: 0 };

describe("the clean-up of a story recorded with a stamp", () => {
  for (const status of ["active", "deactivated", "suspended"]) {
    it(`ends in one pass while the account is ${status}`, async () => {
      await db.exec(`UPDATE profiles SET account_status='${status}'`);
      const { failures } = await cleanUp();
      assert.deepEqual([failures, left()], [[], NOTHING]);
      const row = await record();
      assert.equal(row.processing_status, "expired");
      assert.equal(isAdmissibleCapture(row), false, "no memory is suggested from it");
      assert.ok(row.deleted_at, "the record says that the file is gone");
      assert.deepEqual([row.purge_status, row.recovery_generation, row.recovery_snapshot], ["not_requested", null, null], "and nobody is told that it can be restored");
    });
  }
  it("ends for an entry that the refusal had already put off", async () => {
    await db.exec("UPDATE profiles SET account_status='deactivated'");
    w.files.clear();
    w.tables.story_purge_queue = [{ story_id: STORY, owner_id: OWNER, media_url: `post-media/${STAMPED}`, storage_bucket: "post-media", storage_path: STAMPED, reason: "owner_deleted", attempts: 9, enqueued_at: daysAgo(5),
      next_attempt_at: daysAgo(1), last_attempt_at: daysAgo(1.5), object_deleted_at: daysAgo(5), object_retained_reason: null, row_deleted_at: null, last_error: "draft_upload_unavailable" }];
    const { failures } = await cleanUp();
    assert.deepEqual([failures, left(), (await record()).processing_status], [[], NOTHING, "expired"]);
  });
  it("control: the database refuses any other change of that record while the account is closed", async () => {
    await db.exec("UPDATE profiles SET account_status='deactivated'");
    await assert.rejects(db.exec("UPDATE media_assets SET caption='late'"), /draft_upload_unavailable/);
    await assert.rejects(db.exec("UPDATE media_assets SET processing_status='expired'"), /draft_upload_unavailable/);
  });
});
