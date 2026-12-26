/**
 * Every script behind the guard, started in a child process as a person starts it.
 *
 * With an address that is not on this machine it must stop before it does anything. That
 * is read from two places and not from the exit code: helpers/contactRecorder.mjs writes
 * down every load of supabase-js, every client, request, socket and name lookup, and two
 * servers stand in for the database and the API and count what reaches them. With local
 * addresses the same script must get past the guard, and there both of them do see it.
 *
 * SAFETY. The recorder lets a child reach the two stand-ins and nothing else, the keys
 * are dummies, and the hosted names are invented. Only production's name is the real one.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/localTargetScripts.test.ts
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_SUPABASE_REF } from "../lib/deploymentEnvironment.js";
import { LOCAL_TARGET_SCRIPTS, type LocalTargetScript } from "./helpers/localTargetScripts.js";

const REPO = resolve(fileURLToPath(import.meta.url), "../../../../..");
const RECORDER = join(REPO, "artifacts/api-server/src/test/helpers/contactRecorder.mjs");
const HOSTED_DATABASE = "https://inventedproject.supabase.co";
const HOSTED_API = "https://api.invented-hosted-name.example";
const PRODUCTION = `https://${PRODUCTION_SUPABASE_REF}.supabase.co`;
const USER = "00000000-0000-4000-8000-000000000001";

const dir = mkdtempSync(join(tmpdir(), "local-target-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A server on this machine that answers through `reply` and keeps a list of what it was asked. */
async function standIn(reply: (question: string, res: ServerResponse) => void) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const question = `${req.method} ${(req.url ?? "").split("?")[0]}`;
    asked.push(question);
    req.resume().on("end", () => reply(question, res));
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  const { port } = server.address() as AddressInfo;
  return { asked, port, url: `http://127.0.0.1:${port}`, close: () => new Promise((down) => { server.close(down); server.closeAllConnections(); }) };
}
function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

/** As much of a Supabase stack as the scripts need to come as far as the API: users, sign-in and empty tables. */
const databaseStandIn = () => standIn((question, res) => {
  const user = { id: USER, email: "nobody@example.com" };
  switch (question) {
    case "GET /auth/v1/admin/users": return json(res, 200, { users: [] });
    case "POST /auth/v1/admin/users": return json(res, 200, user);
    case "POST /auth/v1/admin/generate_link": return json(res, 200, { ...user, action_link: "http://127.0.0.1/verify?token=t" });
    case "POST /auth/v1/token": case "POST /auth/v1/verify":
      return json(res, 200, { access_token: "a.b.c", token_type: "bearer", expires_in: 3600, refresh_token: "r", user });
    default: return json(res, 200, []);
  }
});
const apiStandIn = () => standIn((_question, res) => json(res, 500, { error: "stand-in" }));

type Urls = { database: string; api: string };
type Start = { env: Record<string, string>; args: string[] };
let runs = 0;

/** Starts one script with only the environment named here, beside its own two stand-ins. */
async function run(file: string, start: (urls: Urls) => Start) {
  const [database, api] = await Promise.all([databaseStandIn(), apiStandIn()]);
  try {
    const { env, args } = start({ database: database.url, api: api.url });
    const log = join(dir, `${++runs}.log`);
    const loader = file.endsWith(".ts") ? ["--import", "tsx/esm"] : []; // a .mjs script is started by node alone
    const child = spawn(process.execPath, [...loader, "--import", RECORDER, join(REPO, file), ...args], {
      cwd: join(REPO, file.startsWith("scripts/") ? "scripts" : "artifacts/api-server"), stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env["PATH"], HOME: dir, TMPDIR: tmpdir(), CONTACT_LOG: log, CONTACT_PORTS: `${database.port},${api.port}`, ...env },
    });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.stderr.on("data", (chunk) => { err += String(chunk); });
    const timer = setTimeout(() => child.kill("SIGKILL"), 240_000);
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("close", done); });
    clearTimeout(timer);
    return { code, out, err, record: readFileSync(log, "utf8").trim().split("\n"), database: database.asked, api: api.asked, databaseUrl: database.url };
  } finally {
    await Promise.all([database.close(), api.close()]);
  }
}

/** A start with everything local, except for what `change` names. */
function started(script: LocalTargetScript, urls: Urls, change: { database?: string; api?: string; env?: Record<string, string> } = {}): Start {
  const api = `${change.api ?? urls.api}${script.apiPath ?? ""}`;
  return {
    args: script.api === "argument" ? [api] : [],
    // A script that nobody tells where the API is still has API_BASE judged, like every other one.
    env: { SUPABASE_URL: change.database ?? urls.database, SUPABASE_SERVICE_ROLE_KEY: "dummy", SUPABASE_ANON_KEY: "dummy", ...(script.api === "argument" ? {} : { [script.api ?? "API_BASE"]: api }), ...change.env },
  };
}

it("the record sees every way out, and blocks it", async () => {
  const [log, name] = [join(dir, "ways-out.log"), "invented-hosted-name.example"];
  const probe = `
    import dgram from "node:dgram"; import { lookup } from "node:dns"; import { promises } from "node:dns"; import net from "node:net";
    const ways = {
      fetch: () => fetch("https://${name}/x"),
      connect: () => new Promise((_, fail) => net.connect(443, "${name}").on("error", fail)),
      dns: () => new Promise((_, fail) => lookup("${name}", fail)),
      "dns, promised": () => promises.lookup("${name}"),
      udp: async () => dgram.createSocket("udp4").send("x", 53, "${name}"),
    };
    for (const [way, go] of Object.entries(ways)) await go().then(() => console.log(way, "WENT OUT"), (error) => console.log(way, error?.message));
    process.exit(0);`;
  const child = spawn(process.execPath, ["--import", RECORDER, "--input-type=module", "--eval", probe], { env: { PATH: process.env["PATH"], CONTACT_LOG: log }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk) => { out += String(chunk); });
  await new Promise((done) => child.once("close", done));
  assert.deepEqual(out.trim().split("\n"), [`fetch contactRecorder blocked fetch https://${name}`, `connect contactRecorder blocked connect ${name}:443`,
    `dns contactRecorder blocked dns ${name}`, `dns, promised contactRecorder blocked dns ${name}`, `udp contactRecorder blocked udp 53 ${name}`]);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["recording started", `fetch GET https://${name}/x`, `connect ${name}:443`, `dns ${name}`, `dns ${name}`, `udp 53 ${name}`]);
});

for (const script of LOCAL_TARGET_SCRIPTS) {
  const apiName = script.api === "argument" ? "argument 1" : script.api ?? "API_BASE";
  const refused: Array<[string, (urls: Urls) => Start, string[]]> = [
    ["a hosted database beside a local API", (urls) => started(script, urls, { database: HOSTED_DATABASE }), ["SUPABASE_URL: not an address of this machine."]],
    ["a hosted API beside a local database", (urls) => started(script, urls, { api: HOSTED_API }), [`${apiName}: not an address of this machine.`]],
    ["production", (urls) => started(script, urls, { database: PRODUCTION }), ["SUPABASE_URL: this is the PRODUCTION project."]],
    ["nothing set", () => ({ env: {}, args: [] }), ["SUPABASE_URL: not set."]],
  ];
  if (script.file.endsWith("/verify-approval-and-reconcile.ts")) refused.push( // its old guard had a switch, and so had that of seed-test-media
    ["a hosted database, and every switch there ever was", (urls) => started(script, urls, { database: HOSTED_DATABASE, env: { ALLOW_REMOTE_VERIFY: "1", ALLOW_TEST_MEDIA_SEED: "true", CI: "1", NODE_ENV: "test" } }),
      ["SUPABASE_URL: not an address of this machine."]],
    ["a proxy that Node is told to use", (urls) => started(script, urls, { env: { NODE_USE_ENV_PROXY: "1", HTTP_PROXY: "http://proxy.invented-hosted-name.example:3128" } }),
      ["NODE_USE_ENV_PROXY: sends every request through a proxy, which can be on another machine."]]);
  if (script.file.endsWith("/verifyModerationFkE2E.ts")) refused.push( // the app it runs has two more ways out
    ["a hosted Redis and a second, hosted project", (urls) => started(script, urls, { env: { REDIS_URL: "redis://cache.invented-hosted-name.example:6379", EXPO_PUBLIC_SUPABASE_URL: HOSTED_DATABASE } }),
      ["REDIS_URL: not an address of this machine.", "EXPO_PUBLIC_SUPABASE_URL: not an address of this machine."]]);

  describe(script.file, () => {
    for (const [what, start, why] of refused) {
      it(`stops before it does anything: ${what}`, async () => {
        const r = await run(script.file, start);
        assert.match(r.err, /^\[localTargetGuard\] REFUSED\./m);
        for (const line of why) assert.ok(r.err.includes(`  ${line}`), r.err);
        assert.equal(r.code, 2, r.err);
        assert.deepEqual(r.record, ["recording started"], "something was loaded, built or contacted before the refusal");
        assert.deepEqual([r.database, r.api], [[], []], "a request reached a server");
        assert.equal(r.out, "", "the script's own code ran");
      });
    }

    it("gets past the guard with local addresses, and there the record and the servers do see it", async () => {
      const r = await run(script.file, (urls) => started(script, urls));
      assert.doesNotMatch(r.err, /\[localTargetGuard\] REFUSED/);
      assert.notEqual(r.code, 2, r.err);
      if (script.file.endsWith(".ts")) for (const line of ["load supabase-js", `client ${r.databaseUrl}`]) assert.ok(r.record.includes(line), `${line} is missing in:\n${r.record.join("\n")}\n${r.err}`);
      assert.ok(r.record.some((line) => line.startsWith("fetch ") && line.includes(r.databaseUrl)), `no request in the record:\n${r.record.join("\n")}`);
      assert.equal(r.database[0], script.asksDatabase, r.err);
      if (script.asksApi) assert.equal(r.api[0], script.asksApi, r.err);
      for (const line of r.record.filter((l) => /^(fetch|connect|dns|udp) /.test(l))) assert.match(line, /(127\.0\.0\.1|localhost):\d+/, "it reached for something that is not this machine");
    });
  });
}
