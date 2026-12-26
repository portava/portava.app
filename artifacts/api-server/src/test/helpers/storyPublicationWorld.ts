/**
 * A disposable PostgreSQL 16 or 17 holding the real Story migrations, behind the real
 * API routes and the real supabase-js client. Socket only, synthetic rows, removed on
 * close. Also the server for the combined app and server run (storyPublicationServer.ts).
 */
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { makeBridge, type Bridge, type BridgeEngine } from "../db/postgrestSqlBridge.js";

const run = promisify(execFile);
const migration = (name: string) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");
export const MIGRATION = migration("4410_story_publication_receipts.sql");
export const ROLLBACK = readFileSync(new URL("../../../../../db/rollback/2026-12-22-4410-story-publication-receipts-rollback.sql", import.meta.url), "utf8");
export const people = {
  alice: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", token: "alice-token" },
  bob: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", token: "bob-token" },
} as const;
export const trip = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Deleting is far quicker than TRUNCATE for a few rows. Triggers that refuse a delete are off here only. */
export const RESET = `BEGIN; SET LOCAL session_replication_role=replica; DELETE FROM recording_capture_stamps; DELETE FROM story_views;
 DELETE FROM stories; DELETE FROM story_publication_receipts; DELETE FROM storage.objects; COMMIT`;

/** Stand-ins for what the Story migrations refer to. The Story tables come from their own files. */
const SURROUNDINGS = `
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE SCHEMA storage;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (NULLIF(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
 CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,version text,updated_at timestamptz DEFAULT now(),UNIQUE(bucket_id,name));
 ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
 CREATE TABLE public.feature_flags(flag text PRIMARY KEY,enabled boolean NOT NULL DEFAULT false,description text);
 CREATE TABLE public.profiles(id uuid PRIMARY KEY,handle text,name text,avatar_url text,verified boolean,account_status text DEFAULT 'active');
 CREATE TABLE public.user_account_states(user_id uuid CONSTRAINT user_account_states_user_id_fkey REFERENCES public.profiles(id),state text,expires_at timestamptz);
 CREATE TABLE public.trips(id uuid PRIMARY KEY,owner_id uuid);
 CREATE TABLE public.trip_members(trip_id uuid,user_id uuid,role text,status text,permissions jsonb);
 CREATE TABLE public.posts(id uuid PRIMARY KEY,author_id uuid,status text,deleted_at timestamptz,post_status text);
 CREATE TABLE public.post_media(post_id uuid,media_type text,storage_bucket text,storage_path text,processing_status text,moderation_status text);
 CREATE TABLE public.job_health(job_name text PRIMARY KEY,expected_interval_seconds integer,description text,enabled boolean,updated_at timestamptz);
 CREATE TABLE public.schema_migration_ledger(filename text PRIMARY KEY,checksum text);
 GRANT USAGE ON SCHEMA public,storage,auth TO anon,authenticated,service_role;
 ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
 GRANT ALL ON ALL TABLES IN SCHEMA public,storage TO service_role;`;

export async function openStoryWorld(binaries: string, { installed = true } = {}) {
  // macOS limits a socket path to 104 bytes, so not the usual temporary folder.
  const root = await realpath(await mkdtemp("/tmp/claude/story-pg-").catch(() => mkdtemp("/tmp/story-pg-")));
  const env = { PATH: "/usr/bin:/bin", HOME: root, LC_ALL: "C" };
  await mkdir(join(root, "s"), { mode: 0o700 });
  await run(join(binaries, "initdb"), ["-D", join(root, "data"), "-U", "postgres", "--auth-local=trust", "--auth-host=reject", "--no-locale", "-E", "UTF8"], { env, timeout: 60_000 });
  await run(join(binaries, "pg_ctl"), ["-D", join(root, "data"), "-l", join(root, "log"), "-w", "-t", "60", "-o",
    `-F -h '' -k '${root}/s' -p 5432 -c unix_socket_permissions=0700 -c deadlock_timeout=200ms`, "start"], { env, timeout: 70_000 });
  const pool = new pg.Pool({ host: join(root, "s"), user: "postgres", database: "postgres", max: 24 });
  pool.on("error", () => {});
  const sql = async (text: string, values?: unknown[]) => { const r = await pool.query(text, values); return (Array.isArray(r) ? r.at(-1) : r).rows as any[]; };
  const install = () => sql(MIGRATION);
  await sql(SURROUNDINGS);
  await sql(migration("0068_stories.sql"));
  await sql(migration("2998_story_retention.sql"));
  await sql(migration("4019_recording_capture_stamps.sql"));
  // What 4399 does to this table on the release.
  await sql("REVOKE ALL ON TABLE public.stories FROM PUBLIC,anon,authenticated");
  await sql(`INSERT INTO auth.users SELECT unnest($1::uuid[])`, [Object.values(people).map((p) => p.id)]);
  await sql(`INSERT INTO profiles(id,handle,name) SELECT id,left(id::text,5),left(id::text,5) FROM auth.users`);
  await sql(`INSERT INTO trips VALUES('${trip}','${people.alice.id}'); INSERT INTO trip_members VALUES('${trip}','${people.alice.id}','owner','accepted')`);
  await sql(`INSERT INTO feature_flags VALUES('stories_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true`);
  if (installed) await install();

  const engine: BridgeEngine = {
    query: (text) => sql(text),
    async request(statements, role, claims) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`SELECT set_config('request.jwt.claims',$1,true)`, [JSON.stringify(claims)]);
        await c.query(`SET LOCAL ROLE ${role}`);
        let last: any;
        for (const s of statements) last = await c.query(s);
        await c.query("COMMIT");
        const row = (Array.isArray(last) ? last.at(-1) : last).rows[0];
        const value = row && Object.values(row)[0];
        return value === undefined || value === null ? "null" : typeof value === "string" ? value : JSON.stringify(value);
      } catch (error) { await c.query("ROLLBACK").catch(() => {}); throw error; } finally { c.release(); }
    },
  };
  /** A new one after each migration: like PostgREST, it remembers the schema. */
  const connect = (tokens: Record<string, string> = {}): Bridge => {
    const b = makeBridge(engine, { url: "http://story-fixture.invalid", tokens: () => ({ ...Object.fromEntries(Object.values(people).map((p) => [p.token, p.id])), ...tokens }) });
    return b;
  };
  return {
    sql, install, connect, version: Number((await sql("SHOW server_version_num"))[0].server_version_num),
    async close() {
      await pool.end().catch(() => {});
      await run(join(binaries, "pg_ctl"), ["-D", join(root, "data"), "-m", "immediate", "-w", "stop"], { env, timeout: 30_000 }).catch(() => {});
      await rm(root, { recursive: true, force: true });
    },
  };
}
export type StoryWorld = Awaited<ReturnType<typeof openStoryWorld>>;

export async function listen(app: any, port = 0): Promise<{ url: string; server: Server; close(): Promise<void> }> {
  const server = createServer(app);
  await new Promise<void>((ready, failed) => { server.once("error", failed); server.listen(port, "127.0.0.1", ready); });
  return { server, url: `http://127.0.0.1:${(server.address() as any).port}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}
