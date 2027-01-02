/**
 * Runs the two suites that ask the Map gateway and the Wall's first page of a real schema:
 *
 *   mapProjectionLiveDb   wallFirstPageLiveDb
 *
 * They want a Supabase address on this computer with a sign-in answer, so this file starts PostgREST
 * on a copy of the test database and, in front of it, a server that names the person a request asks
 * for. Each suite runs in a process of its own and keeps its own guard against any other target.
 * No time is judged here: the Wall suite reports what it measured.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { HAVE_DB, LOCAL_DB_URL, exec, useDatabase } from "./localDb.ts";
import { pressedPostgresServer } from "./pressedPostgres.ts";

const api = fileURLToPath(new URL("../../../", import.meta.url));
const urlFor = (name: string) => { const url = pressedPostgresServer(LOCAL_DB_URL); url.pathname = `/${name}`; return url.toString(); };
const copy = `real_reads_${randomUUID().replaceAll("-", "")}`;
const listening = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
};

describe("the Map gateway and the Wall's first page, on the real schema", { skip: !HAVE_DB }, () => {
  let gateway: ChildProcess | undefined, front: Server | undefined, origin = "", key = "";
  const admin = (sql: string) => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(null); } };

  before(async () => {
    const binary = process.env["TRIPS_LOCAL_POSTGREST"];
    assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
    admin(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}";`);
    useDatabase(urlFor(copy));
    try { // The Wall suite makes its people itself, as the sign-in service would.
      exec(`GRANT USAGE ON SCHEMA auth TO service_role; GRANT SELECT, INSERT, UPDATE, DELETE ON auth.users TO service_role;`);
    } finally { useDatabase(null); }

    const probe = createServer(), port = await listening(probe);
    await new Promise<void>((done) => probe.close(() => done()));
    const secret = randomBytes(32).toString("hex");
    const body = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 1800 }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
    key = `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
    gateway = spawn(binary, [], { stdio: "ignore", env: { PATH: process.env["PATH"], PGRST_DB_URI: urlFor(copy), PGRST_DB_ANON_ROLE: "anon",
      PGRST_DB_SCHEMAS: "public,auth", PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });

    front = createServer((req, res) => {
      if (req.url!.startsWith("/auth/v1/")) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: req.headers["x-fixture-viewer"], aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {} }));
        return;
      }
      const onward = request({ host: "127.0.0.1", port, method: req.method, path: req.url!.replace(/^\/rest\/v1/, ""), headers: req.headers },
        (answer) => { res.writeHead(answer.statusCode!, answer.headers); answer.pipe(res); });
      onward.on("error", () => { res.statusCode = 502; res.end(); });
      req.pipe(onward);
    });
    origin = `http://127.0.0.1:${await listening(front)}`;
    let ready = false;
    for (let i = 0; i < 300 && !ready && gateway.exitCode === null; i++) {
      ready = await fetch(`${origin}/rest/v1/feature_flags?limit=0`, { headers: { authorization: `Bearer ${key}` } }).then((r) => r.ok, () => false);
      if (!ready) await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(ready, "the local database gateway did not start");
  });
  after(async () => {
    front?.closeAllConnections(); front?.close();
    if (gateway && gateway.exitCode === null) { gateway.kill("SIGKILL"); await once(gateway, "exit"); } // PostgREST does not always end on SIGTERM, and it keeps nothing
    admin(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE);`);
  });

  /** Runs one suite and returns the names of its cases that passed and that were skipped. */
  async function run(file: string, settings: Record<string, string>) {
    const child = spawn(process.execPath, ["--import", "tsx/esm", "--test", "--test-reporter=tap", `src/test/${file}.test.ts`],
      { cwd: api, stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: process.env["TMPDIR"], ...settings } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => { output += text; });
    const [code] = await once(child, "close");
    assert.equal(code, 0, `${file} failed:\n${output.slice(-6000)}`);
    const cases = [...output.matchAll(/^ {4,}ok \d+ - (.*?)( # SKIP.*)?$/gm)].map((line) => ({ name: line[1]!, skipped: Boolean(line[2]) }));
    return { passed: cases.filter((c) => !c.skipped).map((c) => c.name), skipped: cases.filter((c) => c.skipped).map((c) => c.name) };
  }
  const LATCHED = ["seedMapCorpus", "teardownMapCorpus", "setExistingFlag"].map((write) => `${write} throws before touching the client`);

  it("the Map gateway serves seeded places through its real reads", { timeout: 300_000 }, async () => {
    const live = await run("mapProjectionLiveDb", { SUPABASE_URL: origin, MAP_LIVE_LOCAL_DB_URL: origin, SUPABASE_SERVICE_ROLE_KEY: key });
    assert.deepEqual(live.skipped, LATCHED, "only the cases that need a shut latch may be skipped");
    assert.ok(live.passed.includes("seeded places INSIDE the viewport are served, and the one outside is not"), live.passed.join("\n"));
  });
  it("without a target the Map suite cannot write", { timeout: 120_000 }, async () => {
    assert.deepEqual((await run("mapProjectionLiveDb", {})).passed, LATCHED);
  });
  it("the Wall's first page is full, and its ranking rows land", { timeout: 600_000 }, async () => {
    const live = await run("wallFirstPageLiveDb", { SUPABASE_URL: origin, W146_LOCAL_DB_URL: origin, SUPABASE_SERVICE_ROLE_KEY: key });
    assert.deepEqual(live.skipped, []);
    assert.ok(live.passed.includes("CLOSED FINDING — the first page's ranking analytics now LAND in the real schema"), live.passed.join("\n"));
  });
});
