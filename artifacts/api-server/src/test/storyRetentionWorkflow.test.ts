/**
 * The two scheduled jobs that ask the deployed API, run for real.
 *
 * On 2026-11-19 the API stopped answering at the address both jobs had as a
 * default. The story purge did not run for five weeks. Its log said "the body
 * does not say succeeded", which is true and names nothing, and every run sent
 * the clean-up key to whatever answered there.
 *
 * So this executes the steps as they stand in the workflow files, in order and
 * stopping at the first failure as GitHub does, against small local servers,
 * and asks what came out: did the purge run, was the key sent, what does the
 * log tell the person who reads it.
 *
 * It cannot show which address the repository variable holds, nor that GitHub
 * starts the schedule.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WORKFLOWS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.github/workflows");
const RETENTION = readFileSync(join(WORKFLOWS, "story-retention.yml"), "utf8");
const HEALTH = readFileSync(join(WORKFLOWS, "scheduler-health.yml"), "utf8");
const KEY = "test-key-not-a-secret";

interface Step { name: string; env: Record<string, string>; run: string }

/** The steps of a workflow with one job: name, `env:` and the `run: |` block. */
function stepsOf(source: string): Step[] {
  const parts = source.split(/^ {6}- name: /m).slice(1);
  return parts.map((part) => {
    const lines = part.split("\n");
    const at = lines.indexOf("        run: |");
    assert.ok(at > 0, `step "${lines[0]}" has no run block this test can read`);
    const run: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (line.trim() !== "" && !line.startsWith("          ")) break;
      run.push(line.slice(10));
    }
    const env: Record<string, string> = {};
    for (const line of lines.slice(1, at)) {
      const m = /^ {10}([A-Z_]+): (.*)$/.exec(line);
      if (m) env[m[1]!] = m[2]!;
    }
    return { name: lines[0]!, env, run: run.join("\n") };
  });
}

/** `${{ vars.X || 'text' }}` the way GitHub answers it; a quoted text as itself. */
function valueOf(expression: string, settings: Record<string, string>): string {
  const m = /^\$\{\{ (?:vars|secrets)\.([A-Z_]+)(?: \|\| '([^']*)')? \}\}$/.exec(expression);
  if (m) return settings[m[1]!] || (m[2] ?? "");
  assert.ok(!expression.includes("${{"), `cannot read ${expression}`);
  return expression.replace(/^'(.*)'$/, "$1");
}

const dir = mkdtempSync(join(tmpdir(), "story-retention-workflow-"));
const servers: Server[] = [];
after(() => {
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  rmSync(dir, { recursive: true, force: true });
});

interface Seen { method: string; url: string; key: string | undefined }
type Answer = (req: IncomingMessage, res: ServerResponse, seen: Seen[]) => void;

async function serve(answer: Answer): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, key: req.headers["x-cleanup-secret"] as string | undefined });
    req.resume();
    answer(req, res, seen);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

function json(res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(code, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

const PASS = {
  ran: true, succeeded: true, lastSuccessAt: "2026-12-26T00:00:00.000Z", backlog: 0,
  report: { completed: 3, objectsDeleted: 2, retained: 1, external: 0, deferred: 0 },
};

/** The API: its health page, and the job's own answer. */
function api(job: { code: number; body: unknown }): Answer {
  return (req, res) => {
    if (req.method === "GET" && req.url === "/api/healthz") json(res, 200, { status: "ok" }, { "X-Portava-Build": "test" });
    else if (req.method === "POST" && req.url === "/api/admin/jobs/story-retention") json(res, job.code, job.body);
    else json(res, 404, { error: "not_found" });
  };
}

/** What answered at the old address in December: 404 to a GET, an empty 200 to a POST. */
const otherHost: Answer = (req, res) => {
  res.writeHead(req.method === "POST" ? 200 : 404, { "content-type": "text/plain" });
  res.end(req.method === "POST" ? "" : "Not Found\n");
};

let runs = 0;
async function runWorkflow(source: string, settings: Record<string, string>) {
  const summary = join(dir, `summary-${++runs}.md`);
  writeFileSync(summary, "");
  let log = "";
  for (const step of stepsOf(source)) {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", TMPDIR: dir, GITHUB_STEP_SUMMARY: summary, no_proxy: "127.0.0.1" };
    for (const [name, expression] of Object.entries(step.env)) env[name] = valueOf(expression, settings);
    if (env.RETRY_PAUSE_SECONDS) env.RETRY_PAUSE_SECONDS = "1";
    // A step must never leave this machine, whatever the file says.
    if (env.APP_BASE_URL && !/^http:\/\/127\.0\.0\.1:/.test(env.APP_BASE_URL)) {
      env.https_proxy = env.http_proxy = "http://127.0.0.1:9";
    }
    const code = await new Promise<number | null>((done, fail) => {
      const child = spawn("bash", ["-e", "-c", step.run], { env });
      child.stdout.on("data", (chunk) => { log += chunk; });
      child.stderr.on("data", (chunk) => { log += chunk; });
      child.on("error", fail);
      child.on("close", done);
    });
    if (code !== 0) return { ok: false, failedAt: step.name, log, summary: readFileSync(summary, "utf8") };
  }
  return { ok: true, failedAt: null, log, summary: readFileSync(summary, "utf8") };
}

const keysSent = (seen: Seen[]) => seen.filter((r) => r.key !== undefined);
const posts = (seen: Seen[]) => seen.filter((r) => r.method === "POST");

describe("story-retention.yml", () => {
  const settings = (url: string) => ({ PORTAVA_APP_BASE_URL: url, CLEANUP_ADMIN_SECRET: KEY });

  it("runs one pass on the API, with the key, and says what it did", async () => {
    const { url, seen } = await serve(api({ code: 200, body: PASS }));
    const run = await runWorkflow(RETENTION, settings(url));
    assert.equal(run.ok, true, run.log);
    assert.deepEqual(seen, [
      { method: "GET", url: "/api/healthz", key: undefined },
      { method: "POST", url: "/api/admin/jobs/story-retention", key: KEY },
    ]);
    assert.match(run.summary, /objects deleted: 2/);
  });

  it("takes an address with a slash at the end", async () => {
    const { url, seen } = await serve(api({ code: 200, body: PASS }));
    const run = await runWorkflow(RETENTION, settings(`${url}/`));
    assert.equal(run.ok, true, run.log);
    assert.deepEqual(seen.map((r) => r.url), ["/api/healthz", "/api/admin/jobs/story-retention"]);
  });

  it("another host at the address: no key leaves, and the log names the setting", async () => {
    const { url, seen } = await serve(otherHost);
    const run = await runWorkflow(RETENTION, settings(url));
    assert.equal(run.ok, false);
    assert.deepEqual(keysSent(seen), []);
    assert.deepEqual(posts(seen), []);
    assert.match(run.log, /not the API server.*PORTAVA_APP_BASE_URL/);
  });

  for (const [what, answer] of [
    ["a page of HTML for every address", (_q: IncomingMessage, res: ServerResponse) => { res.writeHead(200, { "content-type": "text/html", "x-portava-build": "x" }); res.end("<!doctype html>"); }],
    ["a health page without the build header", (_q: IncomingMessage, res: ServerResponse) => json(res, 200, { status: "ok" })],
    ["the build header with another state", (_q: IncomingMessage, res: ServerResponse) => json(res, 200, { status: "down" }, { "X-Portava-Build": "x" })],
    ["a redirect to another host", (_q: IncomingMessage, res: ServerResponse) => { res.writeHead(302, { location: "https://example.invalid/", "x-portava-build": "x" }); res.end('{"status":"ok"}'); }],
  ] as const) {
    it(`${what} is not the API: no key leaves`, async () => {
      const { url, seen } = await serve(answer);
      const run = await runWorkflow(RETENTION, settings(url));
      assert.equal(run.ok, false);
      assert.deepEqual(keysSent(seen), []);
    });
  }

  it("waits for a server that is still starting", async () => {
    const { url, seen } = await serve((req, res, all) => {
      if (all.length <= 2) json(res, 503, { error: "starting" });
      else api({ code: 200, body: PASS })(req, res, all);
    });
    const run = await runWorkflow(RETENTION, settings(url));
    assert.equal(run.ok, true, run.log);
    assert.equal(posts(seen).length, 1);
  });

  it("nothing answers: says so, and that the purge did not run", async () => {
    const closed = await serve(otherHost);
    const server = servers.pop()!;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    const run = await runWorkflow(RETENTION, settings(closed.url));
    assert.equal(run.ok, false);
    assert.match(run.log, /nothing answers.*purge did not run/);
  });

  it("without an address it asks nobody, not even an old default", async () => {
    const run = await runWorkflow(RETENTION, { CLEANUP_ADMIN_SECRET: KEY });
    assert.equal(run.failedAt, "Refuse to run unconfigured", run.log);
    assert.match(run.log, /PORTAVA_APP_BASE_URL/);
  });

  it("without a key, or over plain HTTP, it stops before the first request", async () => {
    const { url, seen } = await serve(api({ code: 200, body: PASS }));
    const noKey = await runWorkflow(RETENTION, { PORTAVA_APP_BASE_URL: url });
    assert.equal(noKey.failedAt, "Refuse to run unconfigured");
    assert.match(noKey.log, /CLEANUP_ADMIN_SECRET is not set/);
    assert.deepEqual(seen, []);
    const plain = await runWorkflow(RETENTION, settings("http://api.example.invalid"));
    assert.equal(plain.failedAt, "Refuse to run unconfigured");
    assert.match(plain.log, /must start with https/);
  });

  it("another pass at work is no failure", async () => {
    const { url } = await serve(api({ code: 409, body: { ran: false } }));
    assert.equal((await runWorkflow(RETENTION, settings(url))).ok, true);
  });

  for (const [what, job, says] of [
    ["the server has another key", { code: 401, body: { error: "unauthorized" } }, /refused the key.*not the value on the API server/],
    ["the server has no key", { code: 500, body: { error: "cleanup_secret_not_configured" } }, /API server has no CLEANUP_ADMIN_SECRET/],
    ["the pass failed", { code: 500, body: { ran: true, succeeded: false, failures: ["storage"] } }, /did not succeed \(HTTP 500\)/],
    ["a 200 that does not say it succeeded", { code: 200, body: { ran: true, succeeded: false } }, /does not say succeeded/],
  ] as const) {
    it(`fails and says why: ${what}`, async () => {
      const { url, seen } = await serve(api(job));
      const run = await runWorkflow(RETENTION, settings(url));
      assert.equal(run.ok, false);
      assert.equal(posts(seen).length, 1);
      assert.match(run.log, says);
      assert.ok(!run.log.includes(KEY), "the key stands in the log");
    });
  }
});

describe("scheduler-health.yml", () => {
  const report = (code: number, jobs: unknown[], overall: string): Answer => (_req, res) =>
    json(res, code, { overall, reportsOn: "1 of 1", failingCount: 0, staleCount: jobs.length, neverRanCount: 0, unknownCount: 0, coverage: { unobservableCount: 0 }, jobs });

  it("passes on a healthy API", async () => {
    const { url, seen } = await serve(report(200, [], "healthy"));
    const run = await runWorkflow(HEALTH, { PORTAVA_APP_BASE_URL: url });
    assert.equal(run.ok, true, run.log);
    assert.deepEqual(seen.map((r) => r.url), ["/api/healthz/schedulers"]);
  });

  it("names the job that has stopped", async () => {
    const { url } = await serve(report(503, [{ job: "storyRetention", status: "stale", consecutiveFailures: 0, detail: "too old" }], "stale"));
    const run = await runWorkflow(HEALTH, { PORTAVA_APP_BASE_URL: url });
    assert.equal(run.ok, false);
    assert.match(run.log, /storyRetention is stale: too old/);
  });

  it("another host at the address: says that it is not the API", async () => {
    for (const answer of [otherHost, ((_q, res) => json(res, 200, { hello: "world" })) as Answer]) {
      const { url } = await serve(answer);
      const run = await runWorkflow(HEALTH, { PORTAVA_APP_BASE_URL: url });
      assert.equal(run.ok, false);
      assert.match(run.log, /not the API server.*PORTAVA_APP_BASE_URL/);
    }
  });

  it("without an address it asks nobody, not even an old default", async () => {
    const run = await runWorkflow(HEALTH, {});
    assert.equal(run.ok, false);
    assert.match(run.log, /no server address/);
  });
});
