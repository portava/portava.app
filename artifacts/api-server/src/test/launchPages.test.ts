import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import app from "../app.js";

test("only old landing page URLs redirect to the waitlist on API-only builds", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const request = (path: string, method = "GET") =>
    fetch(`http://127.0.0.1:${address.port}${path}`, { method, redirect: "manual" });

  for (const path of ["/", "/index.html", "/photo-credits.html", "/route-credits.html",
    "/st-augustine/", "/st-augustine/index.html", "/assets/brand/share.jpg"]) {
    const res = await request(path + "?token=private");
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get("location"), "https://comingsoon.rumazi.com" + path);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal((await request("/", "HEAD")).status, 302);
  assert.equal((await request("/", "POST")).status, 404);
  assert.equal((await request("/not-a-page")).status, 404);
  assert.equal((await request("/api/healthz")).status, 200);
  for (const path of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"]) {
    const res = await request(path);
    assert.ok([200, 503].includes(res.status));
    assert.equal(res.headers.get("location"), null);
  }
});

test("only the app homepage asks the launch site to try iOS, until Apple IDs are ready", async (t) => {
  const { get } = await import("node:http");
  const saved = process.env.APPLE_APP_ID_PREFIX;
  delete process.env.APPLE_APP_ID_PREFIX;
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    if (saved === undefined) delete process.env.APPLE_APP_ID_PREFIX;
    else process.env.APPLE_APP_ID_PREFIX = saved;
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const redirect = (path: string, ua = "iPhone", host = "rumazi.com") =>
    new Promise<string | undefined>((resolve, reject) => {
      get(origin + path, { headers: { host, "user-agent": ua } }, res => {
        res.resume();
        resolve(res.headers.location);
      }).on("error", reject);
    });

  const site = "https://comingsoon.rumazi.com/";
  assert.equal(await redirect("/?redirect=secret"), site + "#open-rumazi");
  assert.equal(await redirect("/index.html", "iPad"), site + "index.html#open-rumazi");
  assert.equal(await redirect("/", "Macintosh"), site + "#open-rumazi");
  assert.equal(await redirect("/", "Android"), site);
  assert.equal(await redirect("/", "iPhone", "example.com"), site);
  assert.equal(await redirect("/photo-credits.html"), site + "photo-credits.html");
  process.env.APPLE_APP_ID_PREFIX = "A1B2C3D4E5";
  assert.equal(await redirect("/"), site);
});
