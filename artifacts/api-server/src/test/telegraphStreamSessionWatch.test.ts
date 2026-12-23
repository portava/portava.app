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
