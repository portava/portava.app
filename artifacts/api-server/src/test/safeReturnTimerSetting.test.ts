/**
 * SAFE_RETURN_TIMER_WORKER=off: a second server on the same database leaves the
 * expired Safe Return timers to the main one (lib/safeReturnScheduler.ts).
 * Every test runs the loop that index.ts starts and looks at what it reads.
 */
import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
import { SAFE_RETURN_TIMER_SETTING, safeReturnTimersHere, startSafeReturnScheduler, stopSafeReturnScheduler } from "../lib/safeReturnScheduler.js";

const TIMERS = ["safe_return_pending_alerts", "safe_return_sessions"];
const saved = process.env[SAFE_RETURN_TIMER_SETTING];
let touched: string[] = [];

/** Safe Return is switched on and every other read finds nothing. What was asked for is kept in `touched`. */
function emptyDatabase(): SupabaseClient {
  const query = (data: unknown): unknown => {
    const same: unknown = new Proxy(() => {}, {
      get: (_t, key) => key === "then" ? (done: (v: unknown) => void) => done({ data, error: null, count: 0 }) : same,
      apply: () => same,
    });
    return same;
  };
  return {
    from: (table: string) => { touched.push(table); return query(table === "feature_flags" ? { enabled: true } : []); },
    rpc: (name: string) => { touched.push(name); return Promise.resolve({ data: { published: 0, failed: 0 }, error: null }); },
  } as unknown as SupabaseClient;
}

async function passes(seconds: number): Promise<string[]> {
  touched = [];
  mock.timers.tick(seconds * 1000);
  for (let i = 0; i < 200; i += 1) await new Promise((done) => setImmediate(done));
  return [...new Set(touched)].filter((name) => TIMERS.includes(name) || name === "safe_return_live_shares" || name === "publish_safe_return_starts").sort();
}

before(async () => { await awaitLoggerTransportReady(); });

describe("the setting for a second server", () => {
  beforeEach(() => { mock.timers.enable({ apis: ["setInterval", "setTimeout"] }); _setTestServiceClient(emptyDatabase()); });
  afterEach(() => {
    stopSafeReturnScheduler(); mock.timers.reset(); _setTestServiceClient(null);
    if (saved === undefined) delete process.env[SAFE_RETURN_TIMER_SETTING]; else process.env[SAFE_RETURN_TIMER_SETTING] = saved;
  });

  const all = ["publish_safe_return_starts", "safe_return_live_shares", ...TIMERS];

  it("without it the first pass and every minute after it handle the timers", async () => {
    delete process.env[SAFE_RETURN_TIMER_SETTING];
    startSafeReturnScheduler();
    assert.deepEqual(await passes(5), all);
    assert.deepEqual(await passes(60), all);
  });

  it("off: no expired timer and no open alert is looked for, the rest of the loop goes on", async () => {
    process.env[SAFE_RETURN_TIMER_SETTING] = "off";
    startSafeReturnScheduler();
    assert.deepEqual(await passes(5), ["publish_safe_return_starts", "safe_return_live_shares"]);
    assert.deepEqual(await passes(60), ["publish_safe_return_starts", "safe_return_live_shares"]);
  });

  it("a typing error does not stop the alerts", () => {
    for (const value of [undefined, "", "on", "1", "true", "of", "no", "disabled"]) assert.equal(safeReturnTimersHere(value), true, String(value));
    for (const value of ["off", " OFF ", "false", "0"]) assert.equal(safeReturnTimersHere(value), false, value);
  });
});
