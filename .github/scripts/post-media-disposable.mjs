// A private runner-local Supabase stack. No project link, remote URL, hosted
// credentials or real objects. Even cancellation leaves no remote policy.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

export function migrations() {
  const root = new URL("../../artifacts/api-server/src/migrations/", import.meta.url);
  const read = name => readFileSync(new URL(name, root), "utf8");
  const seed = read("0103_post_media.sql").match(/CREATE POLICY "post_media_storage_public_read"[^;]+;/g);
  assert.equal(seed?.length, 1);
  assert.equal(seed[0].replace(/\s+/g, " "),
    'CREATE POLICY "post_media_storage_public_read" ON storage.objects FOR SELECT TO public USING (bucket_id = \'post-media\');');
  const drop = read("2089_revoke_post_media_public_read.sql");
  assert.equal(createHash("sha256").update(drop).digest("hex"),
    "2bed2e350d004ac860ada0b444817f53b3896c5d6544dccaddb582b45684c8df");
  return [seed[0], drop];
}

export function fixtureKeys(output) {
  // Parse only the three local CLI fields. Never source shell text.
  const entries = output.split(/\r?\n/).map(line =>
    /^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)="([^"]+)"$/.exec(line)).filter(Boolean);
  assert.equal(entries.length, 3);
  const v = Object.fromEntries(entries.map(([, name, value]) => [name, value]));
  if (v.API_URL !== "http://127.0.0.1:54321" || !v.SERVICE_ROLE_KEY || !v.ANON_KEY ||
      v.SERVICE_ROLE_KEY === v.ANON_KEY) throw new Error("Local storage controls unavailable");
  return { anon: v.ANON_KEY, service: v.SERVICE_ROLE_KEY };
}

export function localUrl(path) {
  const origin = "http://127.0.0.1:54321";
  const url = new URL("/storage/v1" + path, origin);
  if (url.origin !== origin || !url.pathname.startsWith("/storage/v1/")) throw new Error("Unknown storage endpoint");
  return url;
}

export function checkProbe({ open, read, count, negative, positive, signed }) {
  const denied = code => [400, 401, 403, 404].includes(code);
  assert.ok(denied(negative), "private control must deny");
  assert.equal(positive, 200);
  assert.equal(signed, 200);
  assert.ok(open ? read === 200 : denied(read), "unexpected anonymous GET");
  assert.equal(count, open ? 1 : 0, "unexpected anonymous LIST");
}

async function main() {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      process.platform !== "linux" || Object.keys(process.env).some(k =>
        /^(SUPABASE_|EXPO_PUBLIC_SUPABASE_|PGHOST|PGPASSWORD|DATABASE_URL|DOCKER_HOST|DOCKER_CONTEXT)/.test(k))) {
    throw new Error("Requires a fresh GitHub-hosted runner with no database environment");
  }
  const [seed, drop] = migrations();
  const cwd = mkdtempSync(join(tmpdir(), "mediafixture"));
  const project = cwd.split("/").at(-1);
  const env = { PATH: process.env.PATH, HOME: cwd, CI: "true" };
  function run(tool, args, input) {
    try {
      return execFileSync(tool, args, { cwd, input, env, stdio: ["pipe", "pipe", "pipe"],
        encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      // In particular, never print CLI status, credentials or signed URLs.
      const operation = tool === "npx" ? args[2] : args[0];
      const category = /timed? ?out/i.test(error.stderr) ? "timeout" :
        /unknown flag|unknown command/i.test(error.stderr) ? "CLI options" :
        /not healthy|unhealthy/i.test(error.stderr) ? "service health" : "command failure";
      throw new Error(tool + " " + operation + " failed with status " + error.status + " (" + category + ")");
    }
  }
  const cli = (...args) => run("npx", ["--yes", "supabase@3.8.0", ...args]);
  const db = "supabase_db_" + project;
  const sql = stmt => run("docker", ["exec", "-i", db, "psql", "-U", "supabase_admin",
    "-d", "postgres", "-XqAt", "-v", "ON_ERROR_STOP=1"], stmt).trim();
  const present = () => sql("select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname='post_media_storage_public_read';");
  cli("init");
  assert.ok(readFileSync(join(cwd, "supabase/config.jsonc"), "utf8").includes('"project_id": "' + project + '"'));
  try {
    console.log("Starting empty local Supabase storage");
    cli("start", "-x", "studio,postgres-meta,edge-runtime,logflare,vector,supavisor,realtime,mailpit");
    const { anon, service } = fixtureKeys(cli("status", "-o", "env"));
    assert.equal(sql("select count(*) from storage.objects;"), "0");
    assert.equal(present(), "0");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const req = (path, key, data) => fetch(localUrl(path), {
      method: data ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { ...(key ? { apikey: key, Authorization: "Bearer " + key } : {}),
        "Content-Type": Buffer.isBuffer(data) ? "image/png" : "application/json" },
      body: Buffer.isBuffer(data) ? data : JSON.stringify(data)
    });
    async function create(path, data) {
      const response = await req(path, service, data);
      assert.ok(response.ok, "Fixture create failed: " + response.status);
    }
    for (const id of ["post-media", "profile-media", "stamp-artwork"]) {
      await create("/bucket", { id, name: id, public: id === "stamp-artwork" });
      await create("/object/" + id + "/before.png", png);
    }
    async function proof(open) {
      const name = open ? "before.png" : "canary.png";
      const get = await req("/object/post-media/" + name, anon);
      const list = await req("/object/list/post-media", anon, {prefix: "", limit: 100});
      assert.equal(list.status, 200);
      const rows = await list.json();
      assert.ok(Array.isArray(rows));
      if (open) {
        assert.equal(rows[0]?.name, name);
        assert.deepEqual(Buffer.from(await get.arrayBuffer()), png);
      } else {
        const original = await req("/object/post-media/before.png", anon);
        assert.ok([400, 401, 403, 404].includes(original.status), "Original fixture must also be denied");
      }
      const negative = await req("/object/profile-media/before.png", anon);
      const positive = await req("/object/public/stamp-artwork/before.png");
      const mint = await req("/object/sign/profile-media/before.png", service, {expiresIn: 60});
      assert.ok(mint.ok);
      const { signedURL } = await mint.json();
      assert.ok(signedURL?.startsWith("/object/sign/profile-media/before.png?"));
      const signed = await req(signedURL);
      checkProbe({ open, read: get.status, count: rows.length, negative: negative.status,
        positive: positive.status, signed: signed.status });
      assert.deepEqual(Buffer.from(await signed.arrayBuffer()), png);
      assert.deepEqual(Buffer.from(await positive.arrayBuffer()), png);
      console.log(open ? "Fixture GET and LIST confirmed before 2089" : "Fixture GET and LIST denied after 2089");
    }
    sql(seed);
    assert.equal(present(), "1");
    await proof(true);
    sql(drop);
    assert.equal(present(), "0");
    await create("/object/post-media/canary.png", png);
    await proof(false);
  } finally {
    cli("stop", "--no-backup");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
