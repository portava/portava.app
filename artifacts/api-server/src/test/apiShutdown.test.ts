import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { it, type TestContext } from "node:test";
import ts from "typescript";
import { apiShutdownTimeout } from "../lib/apiShutdown.js";
import { STARTED_SCHEDULERS } from "../lib/schedulerCoverage.js";

async function fixture(t: TestContext, timeout = 5_000) {
  const child = fork(new URL("./helpers/apiShutdownProcess.ts", import.meta.url), [], {
    execArgv: ["--import", "tsx/esm"],
    env: { PATH: process.env.PATH, NODE_ENV: "test", API_SHUTDOWN_TIMEOUT_MS: String(timeout) },
    silent: true,
  });
  const closed = once(child, "close");
  const limit = setTimeout(() => child.kill("SIGKILL"), 15_000);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    clearTimeout(limit);
  });
  let output = "", errors = "";
  child.stdout!.on("data", chunk => { output += String(chunk); });
  child.stderr!.on("data", chunk => { errors += String(chunk); });
  const receive = () => Promise.race([
    once(child, "message").then(([message]) => message),
    closed.then(() => { throw new Error("Child exited before acknowledgement: " + errors); }),
  ]);
  const port = await receive();
  assert.equal(typeof port, "number");
  const origin = "http://127.0.0.1:" + port;
  return {
    origin, child, receive,
    async stop() {
      const stopping = receive();
      child.kill("SIGTERM");
      assert.equal(await stopping, "draining");
    },
    async exit(code = 0) {
      assert.deepEqual(await closed, [code, null], errors);
      return { output, errors };
    },
  };
}

it("preserves liveness, refuses both reused and new sockets and drains a write and its effect", async t => {
  const f = await fixture(t);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const probe = (path: string, method: string) => new Promise<number | undefined>((resolve, reject) => {
    const call = request(f.origin + path, { method, agent }, res => {
      if (method === "POST") {
        assert.equal(call.reusedSocket, true);
        assert.equal(res.headers.connection, "close");
      }
      res.on("end", () => resolve(res.statusCode));
      res.resume();
    });
    call.on("error", reject);
    call.end();
  });
  assert.equal(await probe("/api/healthz/ready", "GET"), 200);
  const subscription = await fetch(f.origin + "/stream");
  const writing = f.receive();
  const reply = fetch(f.origin + "/write", { method: "POST" });
  assert.equal(await writing, "writing");
  await f.stop();
  f.child.kill("SIGTERM"); // another signal cannot cut the grace period short
  assert.equal(await probe("/write", "POST"), 503);
  assert.equal(await subscription.text(), ": hello\n\n");
  assert.equal((await fetch(f.origin + "/api/healthz/ready")).status, 503);
  const live = await fetch(f.origin + "/api/healthz");
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: "ok" });
  assert.equal((await fetch(f.origin + "/write", { method: "POST" })).status, 503);
  f.child.send("release");
  assert.deepEqual(await (await reply).json(), { saved: true });
  assert.equal((await f.exit()).output, "committed\neffect\n");
});

it("a client disconnect does not finish a pending write", async t => {
  const f = await fixture(t);
  const writing = f.receive();
  const post = request(f.origin + "/write", { method: "POST" });
  post.on("error", () => {}); // destroying our own request
  post.end();
  assert.equal(await writing, "writing");
  const disconnected = f.receive();
  post.destroy();
  assert.equal(await disconnected, "disconnected");
  await f.stop();
  assert.equal((await fetch(f.origin + "/api/healthz/ready")).status, 503);
  f.child.send("release");
  assert.equal((await f.exit()).output, "committed\neffect\n");
});

it("a claimed delivery finishes, without another claim or a delayed startup pass", async t => {
  const f = await fixture(t);
  const claimed = f.receive();
  f.child.send("poll");
  assert.equal(await claimed, "claimed");
  await f.stop();
  const ticked = f.receive();
  f.child.send("delayed");
  assert.equal(await ticked, "ticked");
  f.child.send("release");
  assert.equal((await f.exit()).output, "claim_trip_departure_notice\nfinish_trip_departure_notice\n");
});

it("an unfinished claim produces an actionable timeout and a nonzero exit", async t => {
  const f = await fixture(t, 120);
  const claimed = f.receive();
  f.child.send("poll");
  assert.equal(await claimed, "claimed");
  await f.stop();
  const { errors, output } = await f.exit(1);
  assert.equal(output, "claim_trip_departure_notice\n");
  assert.deepEqual(JSON.parse(errors.trim()), {
    event: "api_shutdown_timeout", signal: "SIGTERM", timeoutMs: 120,
    activeRequests: 0, activeJobs: 1, activeEffects: 0, closingListener: false,
  });
});

it("handles throwing and rejected passes once and releases their counts", async t => {
  const f = await fixture(t);
  const failures = f.receive();
  f.child.send("failures");
  assert.equal(await failures, "settled");
  await f.stop();
  const { output, errors } = await f.exit();
  assert.equal(errors, "");
  assert.deepEqual(output.trim().split("\n").sort(), ["failed pass", "failed pass", "handled"]);
});

it("bounds the API deadline even with invalid configuration", () => {
  for (const raw of [undefined, "", "0", "-1", "0.5", "garbage", "300001", "Infinity"]) {
    assert.equal(apiShutdownTimeout(raw), 25_000);
  }
  assert.equal(apiShutdownTimeout("300000"), 300_000);
});

// The registry already pins the exact set of starters in index.ts. A new
// starter with no admission check must not bypass the drain silently.
it("every registered scheduler starts its work through the shutdown controller", () => {
  const missing = new Set(STARTED_SCHEDULERS.map(row => row.start));
  function usesJob(node: ts.Node): boolean {
    if (ts.isCallExpression(node) && node.expression.getText() === "apiShutdown.job") return true;
    return !!ts.forEachChild(node, usesJob);
  }
  function parse(url: URL) {
    return ts.createSourceFile(url.pathname, readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true);
  }
  function inspect(entry: URL, projection = false) {
    for (const statement of parse(entry).statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const binding of bindings.elements) {
        const name = binding.name.text;
        if (projection && name.startsWith("start")) missing.add(name);
        if (!missing.has(name)) continue;
        const file = new URL(statement.moduleSpecifier.text.replace(/\.js$/, "") + ".ts", entry);
        if (name === "startTripProjectionWorkers") {
          inspect(file, true);
          missing.delete(name);
          continue;
        }
        const registered = parse(file).statements.some(node =>
          ts.isFunctionDeclaration(node) && node.name?.text === name && usesJob(node));
        if (registered) missing.delete(name);
      }
    }
  }
  inspect(new URL("../index.ts", import.meta.url));
  assert.deepEqual([...missing], []);
});
