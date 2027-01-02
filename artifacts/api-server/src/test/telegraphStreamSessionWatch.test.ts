/**
 * D32-1 — signing out ends an open chat stream within one check (25 s), not at
 * its 30 minutes.
 *
 * The app treats the three endings differently, so each is asserted: a refusal
 * says access.revoked, an expired token of a signed-in person says reconnect,
 * and a sign-in service that does not answer says nothing.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/telegraphStreamSessionWatch.test.ts
 */
import { EventEmitter } from "node:events";
import { isUserConnected } from "../lib/telegraphEvents.js";

import type { Request, Response } from "express";
import { describe, it, before, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import streamRouter, { watchStreamSession } from "../routes/telegraphStream.js";
import { _markHotPathCacheableForTest, rememberVerifiedUser, authCacheGeneration, _resetHotPathCachesForTest } from "../lib/hotPathCache.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { startRouter } from "./telegraphCertificationHarness.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";

before(async () => { await awaitLoggerTransportReady(); });

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-22T12:00:00Z");
const token = (seconds: number, from = NOW) => `x.${Buffer.from(JSON.stringify({ sub: USER, exp: from / 1000 + seconds })).toString("base64url")}.x`;
const OK = { data: { user: { id: USER, app_metadata: {} } }, error: null };
const REFUSED = { data: { user: null }, error: { name: "AuthApiError", message: "Session not found", status: 403 } };
const SILENT = { data: { user: null }, error: { name: "AuthRetryableFetchError", message: "fetch failed", status: 0 } };

let answer: unknown, state: string | null, stateError: unknown, asked: number;
const client: any = {
  auth: { getUser: async () => { asked += 1; if (answer instanceof Error) throw answer; return answer; } },
  from: () => { const q: any = new Proxy({}, { get: (_t, name) => name === "then" ? (done: any) => done({ data: [], error: null })
    : name === "maybeSingle" || name === "single" ? async () => stateError ? { data: null, error: stateError }
      : { data: { id: USER, account_status: "active", user_account_states: state ? [{ state, expires_at: null }] : [] }, error: null } : () => q }); return q; },
};
beforeEach(() => { answer = OK; state = null; stateError = null; asked = 0; });

describe("watchStreamSession", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW }));
  afterEach(() => mock.timers.reset());
  const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

  function watch(bearer = token(3600)) {
    const ended: string[] = [];
    let closed = false;
    const end = (how: string) => () => { ended.push(how); closed = true; };
    const stop = watchStreamSession({ client, token: bearer, userId: USER, closed: () => closed, deny: end("deny"), reconnect: end("reconnect"), drop: end("drop") });
    return { ended, stop, close: () => { closed = true; }, async period() { mock.timers.tick(25_000); await settle(); } };
  }

  it("a person who stays signed in keeps the stream; one check at a time, one per period", async () => {
    const s = watch();
    for (let i = 1; i <= 4; i += 1) { await s.period(); assert.ok(asked === i || asked === i + 1, `${asked} checks after ${i} periods`); }
    assert.deepEqual(s.ended, []);
    s.stop();
    const before = asked;
    await s.period(); await s.period();
    assert.equal(asked, before, "nothing is asked after the stream closed");
  });

  for (const [name, change] of [
    ["signed out", () => { answer = REFUSED; }],
    ["suspended", () => { state = "suspended"; }],
    ["another person's answer", () => { answer = { data: { user: { id: "other", app_metadata: {} } }, error: null }; }],
  ] as const) {
    it(`${name}: refused within one period, and never asked again`, async () => {
      const s = watch();
      change();
      await s.period();
      assert.deepEqual(s.ended, ["deny"]);
      const before = asked;
      await s.period();
      assert.equal(asked, before);
    });
  }

  it("the token ran out while the person is signed in: reconnect, not access.revoked, and nobody is asked", async () => {
    answer = REFUSED;
    const s = watch(token(6));
    await s.period();
    assert.deepEqual([s.ended, asked], [["reconnect"], 0]);
  });

  for (const [name, change] of [
    ["the service does not answer", () => { answer = SILENT; }],
    ["the call throws", () => { answer = new Error("fetch failed"); }],
    ["the account state cannot be read", () => { stateError = { message: "timeout" }; }],
  ] as const) {
    it(`${name}: once is allowed, twice in a row closes without a claim`, async () => {
      const s = watch();
      change();
      while (asked < 1) await s.period();
      assert.deepEqual(s.ended, []);
      await s.period();
      assert.deepEqual(s.ended, ["drop"]);
    });
  }

  it("two checks that never settle drop the stream without claiming sign-out", async () => {
    answer = new Promise(() => {});
    const s = watch();
    for (let i = 0; i < 6 && !s.ended.length; i++) await s.period();
    assert.deepEqual([s.ended,asked], [["drop"],2]);
  });

  it("the service stays silent: 4 seconds count as no answer, twice in a row closes without a claim", async () => {
    const s = watch();
    answer = new Promise(() => {});
    while (asked < 1) await s.period();
    for (const [ms, ended, times] of [[4_000, [], 1], [25_000, [], 2], [3_999, [], 2], [1, ["drop"], 2], [60_000, ["drop"], 2]] as const) {
      mock.timers.tick(ms); await settle();
      assert.deepEqual([s.ended, asked], [ended, times], `after another ${ms} ms`);
    }
  });

  it("a good answer in between starts the count again", async () => {
    const s = watch();
    for (const next of [SILENT, OK, SILENT, OK]) { answer = next; const target = asked + 1; while (asked < target) await s.period(); }
    assert.deepEqual(s.ended, []);
    s.stop();
  });

  it("an answer that arrives after the stream closed does nothing", async () => {
    const s = watch();
    answer = REFUSED;
    mock.timers.tick(25_000);
    s.close();
    await settle();
    assert.deepEqual(s.ended, []);
  });
});

// Exercise the registered GET handler itself. No socket, real credentials or database.
describe("mounted stream lifecycle", () => {
  beforeEach(() => {
    mock.timers.enable({apis:["Date","setTimeout","setInterval"], now:NOW});
    // Run with the same cache eligibility even when this suite runs alone.
    _markHotPathCacheableForTest(client);
    _setTestServiceClient(client);
    _setTestClient(client, true);
  });
  afterEach(() => {
    _setTestServiceClient(null);
    _clearTestClient();
    _resetHotPathCachesForTest();
    mock.timers.reset();
  });

  const settle = () => new Promise<void>(done => setImmediate(done));
  function connect(since?: string) {
    const route = streamRouter.stack.find(layer => layer.route?.path === "/telegraph/stream")?.route;
    assert.ok(route);
    const get = route.stack.find((layer:any) => layer.method === "get");
    assert.ok(get);
    const req = Object.assign(new EventEmitter(), {
      method:"GET", headers:{authorization:"Bearer " + token(3600)}, query:{since},
      log:{warn(){},error(){},info(){}},
    });
    const frames: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      writableEnded:false, destroyed:false,
      setHeader() {}, writeHead(status:number) { assert.equal(status,200); },
      write(frame:string) { frames.push(frame); return true; },
      end() { this.writableEnded = true; res.emit("finish"); res.emit("close"); },
    });
    const ready = get.handle(req as unknown as Request, res as unknown as Response, () => assert.fail("unexpected fallthrough"));
    return {req,res,frames,ready};
  }

  it("starts the watch on admission and closes a revoked live connection once", async () => {
    const s = connect();
    try {
      await s.ready;
      assert.ok(isUserConnected(USER));
      assert.ok(s.frames.some(frame => frame.includes("event: stream.resumed")));
      answer = REFUSED;
      mock.timers.tick(25000);
      await settle();
      assert.equal(asked,2);
      assert.equal(s.frames.filter(frame => frame.includes("event: access.revoked")).length,1);
      assert.equal(s.res.writableEnded,true);
      assert.equal(isUserConnected(USER),false);
    } finally { s.res.emit("close"); }
  });

  for (const event of ["close","error","finish"] as const) {
    it("stops checks and heartbeat on response " + event, async () => {
      const s = connect();
      try {
        await s.ready;
        const count = s.frames.length;
        s.res.emit(event);
        assert.equal(isUserConnected(USER),false);
        mock.timers.tick(60000);
        await settle();
        assert.equal(asked,1);
        assert.equal(s.frames.length,count);
      } finally { s.res.emit("close"); }
    });
  }

  it("does not register a stream after a disconnect during sign-in", async () => {
    let release!: (value:unknown) => void;
    answer = new Promise(resolve => { release = resolve; });
    const s = connect();
    try {
      s.res.destroyed = true;
      s.res.emit("close");
      release(OK);
      await s.ready;
      assert.equal(isUserConnected(USER),false);
      assert.deepEqual(s.frames,[]);
    } finally { s.res.emit("close"); }
  });
  for (const [reason, jitter, firstCheck] of [
    ["disconnect", 0, 5000],
    ["revocation", 0, 5000],
    ["revocation", 0.999999, 25000],
  ] as const) it("stops a pending replay on " + reason + " (first check at " + firstCheck + "ms)", async (t) => {
    t.mock.method(Math, "random", () => jitter);
    const original = client.from;
    let release!: (value:unknown) => void;
    const roster = new Promise(resolve => { release = resolve; });
    let reading = false;
    const query:any = new Proxy({}, {get:(_,key) => key === "then" ? roster.then.bind(roster) : () => query});
    client.from = (table:string) => {
      if (table !== "message_thread_members") return original(table);
      reading = true;
      return query;
    };
    const s = connect(new Date(NOW-1000).toISOString());
    try {
      await settle();
      assert.ok(reading && isUserConnected(USER));
      if (reason === "disconnect") {
        s.req.emit("close");
      } else {
        answer = REFUSED;
        // Settle the check at its actual deadline before advancing past its
        // four-second response budget. The last slot also fires a heartbeat.
        mock.timers.tick(firstCheck - 1);
        await settle();
        assert.equal(asked, 1);
        assert.equal(isUserConnected(USER), true);
        mock.timers.tick(1);
        await settle();
        assert.equal(s.frames.filter(frame => frame.includes("event: access.revoked")).length, 1);
      }
      const count = s.frames.length;
      assert.equal(isUserConnected(USER),false);
      release({data:[],error:null});
      await s.ready;
      mock.timers.tick(60000);
      await settle();
      assert.equal(asked, reason === "disconnect" ? 1 : 2);
      assert.equal(s.frames.length,count);
    } finally {
      client.from = original;
      release({data:[],error:null});
      await s.ready;
      s.res.emit("close");
    }
  });
});

// Last on purpose: this is the one test here with a real socket. The HTTP client
// keeps timers for its connection after the reply. If a fake clock is running, it
// arms them on that clock and clears them after the clock was reset, which leaves
// Node's timer queue out of step: no later fake timer fires, so a revoked stream
// in the suite above would look as if it were never checked.
describe("GET /telegraph/stream", () => {
  it("a remembered sign-in does not open a stream after signing out", async () => {
    const api = await startRouter(streamRouter);
    try {
      const bearer = token(3600, Date.now());
      _setTestServiceClient(client); _setTestClient(client, true); _markHotPathCacheableForTest(client);
      rememberVerifiedUser(bearer, { id: USER, app_metadata: {} } as any, authCacheGeneration());
      answer = REFUSED;
      const reply = await fetch(`${api.base}/telegraph/stream`, { headers: { authorization: `Bearer ${bearer}` }, signal: AbortSignal.timeout(3000) });
      await reply.body?.cancel();
      assert.deepEqual([reply.status, asked], [401, 1]);
    } finally { _setTestServiceClient(null); _clearTestClient(); _resetHotPathCachesForTest(); await api.close(); }
  });
});
