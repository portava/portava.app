/**
 * The clean-up of old stories asks many tables whether a file is still in use
 * (services/stories/storyFileUses.ts). Here those questions go to PostgreSQL with
 * the release schema, over PostgREST. A question the database refuses is no
 * danger to a file, but it stops every removal from then on, and the stand-in
 * for the database in storyFileUses.test.ts would not notice.
 *
 * Only the file store is a stand-in: a set of names.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { it } from "node:test";
import { createClient } from "@supabase/supabase-js";

import { referenceUses, runStoryRetention } from "../../services/stories/storyRetention.ts";
import { resolveStoryRetentionConfig } from "../../services/stories/storyRetentionPolicy.ts";
import { usesOfFiles } from "../../services/stories/storyFileUses.ts";
import { LOCAL_DB_URL, exec, rows, seedUser } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const binary = process.env["TRIPS_LOCAL_POSTGREST"];
const DAY = 86_400_000;

/** What each owner has beside the story that is due, and how that use ends. */
const USES: Record<string, { make(owner: string, file: string): string; end(owner: string): string }> = {
  post: {
    make: (o, f) => `WITH p AS (INSERT INTO posts(author_id, content) VALUES('${o}','x') RETURNING id)
      INSERT INTO post_media(post_id,user_id,media_type,storage_path,public_url,mime_type,processing_status) SELECT id,'${o}','image','${f.slice("post-media/".length)}','${f}','image/jpeg','ready' FROM p`,
    end: (o) => `UPDATE posts SET status='deleted', deleted_at=now() WHERE author_id='${o}'`,
  },
  oldPost: { make: (o, f) => `INSERT INTO posts(author_id, media_urls) VALUES('${o}', ARRAY['${f}'])`, end: (o) => `UPDATE posts SET status='deleted' WHERE author_id='${o}'` },
  message: {
    make: (o, f) => `WITH t AS (INSERT INTO message_threads DEFAULT VALUES RETURNING id) INSERT INTO messages(thread_id,sender_id,body,msg_type,media_url,media_type) SELECT id,'${o}','','media','${f}','image' FROM t`,
    end: (o) => `UPDATE messages SET deleted_at=now(), body='' WHERE sender_id='${o}'`,
  },
  album: {
    make: (o, f) => `WITH t AS (INSERT INTO message_threads DEFAULT VALUES RETURNING id) INSERT INTO messages(thread_id,sender_id,body,msg_type)
      SELECT id,'${o}','{"kind":"MEDIA_ALBUM","envelopeVersion":"1","schema":"media_album.v1","payload":{"assets":[{"url":"${f}","mediaType":"image"}]}}','media_album' FROM t`,
    end: (o) => `UPDATE messages SET deleted_at=now(), body='' WHERE sender_id='${o}'`,
  },
  secondStory: {
    make: (o, f) => `INSERT INTO stories(owner_id,media_url,media_type,expires_at) VALUES('${o}','${f}','image/jpeg',now()+interval '5 hours')`,
    end: (o) => `DELETE FROM stories WHERE owner_id='${o}'`,
  },
  tripCover: { make: (o, f) => `INSERT INTO trips(owner_id,title,destination_city,cover_url) VALUES('${o}','Lisbon','Lisbon','${f}')`, end: (o) => `UPDATE trips SET cover_url=NULL WHERE owner_id='${o}'` },
  profileCover: { make: (o, f) => `UPDATE profiles SET cover_photo_url='${f}' WHERE id='${o}'`, end: (o) => `UPDATE profiles SET cover_photo_url=NULL WHERE id='${o}'` },
  highlight: { make: (o, f) => `INSERT INTO highlights(owner_id,media_url,media_type,expires_at) VALUES('${o}','${f}','image/jpeg',now()+interval '9 days')`, end: (o) => `UPDATE highlights SET deleted_at=now() WHERE owner_id='${o}'` },
  memory: {
    make: (o, f) => `WITH m AS (INSERT INTO memories(owner_id,title) VALUES('${o}','x') RETURNING id) INSERT INTO memory_items(memory_id,media_url,media_type) SELECT id,'${f}','image/jpeg' FROM m`,
    end: (o) => `DELETE FROM memory_items USING memories m WHERE m.id=memory_id AND m.owner_id='${o}'`,
  },
  nothing: { make: () => "SELECT 1", end: () => "SELECT 1" },
};

it("keeps and removes the files of old stories on the real schema", { skip: !LOCAL_DB_URL }, () => onOwnCopy("story_file_uses", async (database) => {
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  const rest = `http://127.0.0.1:${port}`, secret = randomBytes(32).toString("hex");
  const body = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 600 }].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
  const gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env, PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon", PGRST_DB_MAX_ROWS: "1000",
    PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });
  const ended = once(gateway, "exit");
  try {
    let ready = false;
    for (let i = 0; i < 200 && !ready && gateway.exitCode === null; i++) {
      ready = await fetch(`${rest}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false);
      if (!ready) await new Promise((done) => setTimeout(done, 50));
    }
    assert.ok(ready, "Local database gateway is available");

    const files = new Set<string>();
    const client = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init) } });
    Object.defineProperty(client, "storage", { value: { from: (bucket: string) => ({
      remove: async (paths: string[]) => ({ data: paths.filter((p) => files.delete(`${bucket}/${p}`)).map((name) => ({ name })), error: null }),
      list: async (dir: string, { search }: { search: string }) => ({ data: [...files].filter((f) => f.startsWith(`${bucket}/${dir}/${search}`)).map((f) => ({ name: f.slice(`${bucket}/${dir}/`.length) })), error: null }),
    }) } });

    // Every question by itself, about a name with the signs that a list, an array and a pattern give a meaning of their own.
    const awkward = randomUUID(), now = Date.now();
    for (const use of referenceUses(resolveStoryRetentionConfig({}), now)) {
      assert.deepEqual(rows(`SELECT to_regclass('public.${use.table}') IS NOT NULL AS there`), [{ there: true }], use.table); // a table that is not there counts as an answer
      const found = await usesOfFiles(client, [use], awkward, "post-media", [{ path: `${awkward}/l'été, {a} (1)_&=.jpg` }, { path: `${awkward}/l'été, {a} (1)_&=.thumb.jpg` }]);
      assert.deepEqual([...found.values()], [], `${use.table}.${use.column}`);
    }

    exec("ALTER TABLE stories DISABLE TRIGGER stories_record_publication"); // two stories on one file are from before migration 4410
    const people = Object.entries(USES).map(([name, use]) => {
      const owner = seedUser(`uses_${name.toLowerCase()}`), upload = `post-media/${owner}/1718000000000`;
      for (const ending of [".jpg", ".thumb.jpg", ".feed.jpg"]) files.add(upload + ending);
      exec(`INSERT INTO stories(owner_id,media_url,media_type,state,expires_at,deleted_at) VALUES('${owner}','${upload}.jpg','image/jpeg','deleted',now()-interval '41 days',now()-interval '40 days')`);
      exec(use.make(owner, `${upload}.jpg`));
      return { name, owner, use, stored: () => [...files].filter((f) => f.startsWith(upload)).length };
    });
    const stored = () => Object.fromEntries(people.map(({ name, stored }) => [name, stored()]));
    const all = (count: number, nothing = 0) => Object.fromEntries(people.map(({ name }) => [name, name === "nothing" ? nothing : count]));

    const first = await runStoryRetention(client, { now, env: {} });
    assert.deepEqual(first.failures, []);
    assert.deepEqual(stored(), all(3));
    assert.deepEqual(rows("SELECT state::text FROM stories"), [{ state: "active" }], "the stories that were due are gone, and the one that runs is not");
    assert.equal(first.backlog, 0);

    await runStoryRetention(client, { now: now + 2 * DAY / 24, env: {} });
    assert.deepEqual(stored(), all(3), "the uses are still there");
    for (const { owner, use } of people) exec(use.end(owner));
    const last = await runStoryRetention(client, { now: now + 2 * DAY, env: {} });
    assert.deepEqual(last.failures, []);
    assert.deepEqual(stored(), all(0));
    assert.deepEqual(rows("SELECT story_id FROM story_purge_queue"), []);
  } finally {
    if (gateway.exitCode === null) gateway.kill();
    await ended;
  }
}));
