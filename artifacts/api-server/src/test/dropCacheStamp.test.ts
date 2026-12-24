/**
 * The time stamp that a phone adds to its uncached reads must not reach a route.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { z } from "zod";
import app from "../app.js";
import { dropCacheStamp } from "../lib/dropCacheStamp.js";

const cleaned = (url: string, method = "GET") => { const req = { url, method } as any; let went = 0; dropCacheStamp(req, {} as any, () => { went++; }); assert.equal(went, 1); return req.url as string; };

describe("the stamp of a phone", () => {
  it("goes, and everything else stays as it was sent", () => {
    for (const [sent, kept] of [
      ["/api/x?_=1798102396563", "/api/x"],
      ["/api/x?a=1&_=1798102396563", "/api/x?a=1"],
      ["/api/x?_=1798102396563&a=1", "/api/x?a=1"],
      ["/api/x?a=b%20c&_=1&d=%26_%3D2", "/api/x?a=b%20c&d=%26_%3D2"],
      ["/api/x", "/api/x"], ["/api/x?", "/api/x?"], ["/api/_=1", "/api/_=1"],
      ["/api/x?_=abc", "/api/x?_=abc"], ["/api/x?_=", "/api/x?_="], ["/api/x?a_=1", "/api/x?a_=1"], ["/api/x?_[]=1", "/api/x?_[]=1"],
    ] as const) assert.equal(cleaned(sent), kept, sent);
    assert.equal(cleaned("/api/x?a=1&_=1", "HEAD"), "/api/x?a=1");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(cleaned("/api/x?_=1", method), "/api/x?_=1", method);
  });

  it("goes before any address is rewritten and before the API routes", () => {
    const names = ((app as any).router.stack as { name: string }[]).map((layer) => layer.name);
    const at = names.indexOf("dropCacheStamp");
    assert.ok(at >= 0, names.join(", "));
    assert.ok(at < names.indexOf("specAliasRewrite"));
    assert.ok(names.slice(at).includes("router"), "the API router comes after it");
  });

  describe("over a real connection", () => {
    let server: Server, base = "";
    before(async () => {
      const small = express();
      small.use(dropCacheStamp);
      const strict = z.object({ planId: z.string(), version: z.coerce.number() }).strict();
      small.get("/map", (req, res) => { const read = strict.safeParse(req.query); res.status(read.success ? 200 : 400).json(read.success ? read.data : {}); });
      small.get("/list", (req, res) => { res.json({ keys: Object.keys(req.query) }); });
      server = createServer(small);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    after(() => { server.close(); });
    it("a read that allows only its own parameters answers a phone", async () => {
      const read = await fetch(`${base}/map?planId=p&version=2&_=1798102396563`);
      assert.deepEqual([read.status, await read.json()], [200, { planId: "p", version: 2 }]);
      assert.equal((await fetch(`${base}/map?planId=p&version=2&other=1&_=1798102396563`)).status, 400, "an unknown parameter is still refused");
    });
    it("a read that counts its parameters sees none", async () => {
      assert.deepEqual(await (await fetch(`${base}/list?_=1798102396563`)).json(), { keys: [] });
    });
  });
});
