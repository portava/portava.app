/**
 * An answer to somebody who is signed in is not kept by anybody, unless its route says so.
 *
 * The real application answers here, over a real connection, so the place where the default is mounted is part of what
 * is tested: after the static files, and before every API route.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync } from "node:fs";
import app from "../app.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";

const PRIVATE = "private, no-store";
const USER = "00000000-0000-4000-8000-0000000000c1";
const COVER = readdirSync(new URL("../../static/covers/", import.meta.url))[0]!;

/** A database without a row for this person. `down` names the table that cannot be read. */
let down: string | null = null;
const query = (table: string): any => {
  const q: any = new Proxy({}, { get: (_t, key) => {
    const answer = down === table ? { data: null, error: { message: "synthetic failure" } } : { data: null, error: null };
    if (key === "then") return (done: (v: unknown) => unknown) => Promise.resolve({ ...answer, data: answer.error ? null : [] }).then(done);
    if (key === "maybeSingle" || key === "single") return async () => answer;
    return () => q;
  } });
  return q;
};

describe("who may keep an answer", () => {
  let server: Server, base = "";
  const realFetch = globalThis.fetch, realKey = process.env["GOOGLE_MAPS_API_KEY"];
  before(async () => {
    _setTestClient({ from: query, rpc: async () => ({ data: null, error: null }), auth: { getUser: async (token: string) => token === "good"
      ? { data: { user: { id: USER } }, error: null } : { data: { user: null }, error: { message: "bad token", status: 401 } } } } as any, true);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env["GOOGLE_MAPS_API_KEY"]; else process.env["GOOGLE_MAPS_API_KEY"] = realKey;
    _clearTestClient();
    server.closeAllConnections(); server.close();
  });
  async function ask(path: string, token: string | null = "good", init: RequestInit = {}) {
    const r = await realFetch(base + path, { ...init, headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) } });
    await r.arrayBuffer();
    return [r.status, r.headers.get("cache-control")];
  }

  it("a signed-in read of private data that says nothing itself is private and not stored", async () => {
    assert.deepEqual(await ask("/api/compass/me/preferences"), [200, PRIVATE]);
  });

  it("an error is no exception: a failed read, a refused body, a token that is no good and an unknown address", async () => {
    down = "compass_user_preferences";
    try {
      const [status, cache] = await ask("/api/compass/me/preferences");
      assert.ok(Number(status) >= 500, String(status));
      assert.equal(cache, PRIVATE);
    } finally { down = null; }
    assert.deepEqual(await ask("/api/compass/me/preferences", "good", { method: "PATCH", body: JSON.stringify({ hidden_categories: 5 }) }), [400, PRIVATE]);
    assert.deepEqual(await ask("/api/compass/me/preferences", "bad"), [401, PRIVATE]);
    assert.deepEqual(await ask("/api/no-such-address"), [404, PRIVATE]);
  });

  it("a stream is not kept either, also when the sign-in stands in the address", async () => {
    // A stream does not end, so only its head is read.
    const head = async (path: string, token: string | null) => {
      const stop = new AbortController();
      const r = await realFetch(base + path, { signal: stop.signal, headers: token === null ? {} : { authorization: `Bearer ${token}` } });
      const seen = [r.status, r.headers.get("content-type")?.split(";")[0], r.headers.get("cache-control")];
      stop.abort();
      return seen;
    };
    assert.deepEqual(await head("/api/telegraph/stream?token=good", null), [200, "text/event-stream", "private, no-store, no-transform"]);
    assert.deepEqual(await head("/api/telegraph/stream?token=bad", null), [401, "application/json", PRIVATE], "a refusal is no exception");
    assert.deepEqual(await head("/api/telegraph/stream", "good"), [200, "text/event-stream", "private, no-store, no-transform"]);
    assert.deepEqual(await head("/api/me/notifications/stream", "good"), [200, "text/event-stream", "private, no-store, no-transform"]);
  });

  it("what is public stays as it was, for somebody signed in too", async () => {
    for (const token of [null, "good"]) assert.deepEqual(await ask(`/api/static/covers/${COVER}`, token), [200, "public, max-age=604800"], "a static file");
    process.env["GOOGLE_MAPS_API_KEY"] = "synthetic";
    globalThis.fetch = (async () => new Response("bytes", { headers: { "content-type": "image/jpeg" } })) as typeof fetch;
    try {
      for (const token of [null, "good"]) assert.deepEqual(await ask("/api/places/photo/media?ref=places/a/photos/b", token), [200, "public, max-age=604800, immutable"], "a route that sets its own");
    } finally { globalThis.fetch = realFetch; }
  });

  it("without a sign-in nothing is added", async () => {
    assert.deepEqual(await ask("/api/compass/me/preferences", null), [401, null]);
  });
});
