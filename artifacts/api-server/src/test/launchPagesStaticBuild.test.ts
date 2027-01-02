/**
 * A server that carries the built pages keeps answering with them: the redirect
 * to the launch site (routes/launchPages.ts) is for servers without them. The
 * folder is not in the repository, so this file says that it is there before
 * app.ts looks. launchPages.test.ts covers the server without it.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";

const built = path.join("travel-buddy-standalone", "static-build");
const exists = fs.existsSync;
fs.existsSync = (p) => (String(p).endsWith(built) ? true : exists(p));
const { default: app } = await import("../app.js");
const { LAUNCH_PAGES } = await import("../routes/launchPages.js");

test("the built pages win over the redirect", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.close(); fs.existsSync = exists; });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const request = (p: string) => fetch(`http://127.0.0.1:${address.port}${p}`, { redirect: "manual" });

  const home = await request("/");
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await home.text(), /Rumazi/);
  assert.equal((await request("/privacy")).status, 200);
  for (const page of LAUNCH_PAGES) assert.equal((await request(page)).headers.get("location"), null, page);
  assert.equal((await request("/api/healthz")).status, 200);
});
