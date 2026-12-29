/**
 * Sentry integration smoke test.
 *
 * Verifies that:
 *   1. Sentry.captureException() is callable without throwing (covers the
 *      no-DSN path where Sentry is initialized but not connected).
 *   2. Sentry.captureMessage() is callable.
 *   3. The Sentry module exports the expected surface that the rest of the
 *      server relies on (setupExpressErrorHandler).
 *
 * These tests do NOT make real network calls — the test environment has no
 * SENTRY_DSN set so all captures are silently discarded by the SDK.
 */

import { describe, it, before } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

describe("Sentry integration", () => {
  let Sentry: typeof import("@sentry/node");

  before(async () => {
    // Import AFTER the test process starts so the module-level init in
    // src/lib/sentry.ts has already run (or been skipped when no DSN is set).
    Sentry = await import("@sentry/node");
  });

  it("exports captureException as a function", () => {
    assert.strictEqual(typeof Sentry.captureException, "function");
  });

  it("exports captureMessage as a function", () => {
    assert.strictEqual(typeof Sentry.captureMessage, "function");
  });

  it("exports setupExpressErrorHandler as a function", () => {
    assert.strictEqual(typeof Sentry.setupExpressErrorHandler, "function");
  });

  it("captureException does not throw when called without a DSN", () => {
    // In the test environment SENTRY_DSN is unset, so this is a no-op that
    // must not throw.
    assert.doesNotThrow(() => {
      Sentry.captureException(new Error("test captureException — no DSN"));
    });
  });

  it("captureMessage does not throw when called without a DSN", () => {
    assert.doesNotThrow(() => {
      Sentry.captureMessage("test captureMessage — no DSN");
    });
  });
});

// Module initialization is process-global. Exercise each entry point in a fresh
// process, with an unreachable loopback DSN and no emitted events.
for (const preload of [true, false]) {
  it(`keeps transactions off with ${preload ? "preload and fallback" : "fallback only"}`, () => {
    const check = `
      import assert from "node:assert/strict";
      import { getClient } from "@sentry/node";
      if (${preload}) await import("./src/sentry-preload.ts");
      const early = getClient();
      assert.equal(Boolean(early), ${preload});
      await import("./src/lib/sentry.ts");
      const client = getClient();
      assert.ok(client);
      if (early) assert.equal(early, client);
      const options = client.getOptions();
      assert.equal(options.tracesSampleRate, 0);
      assert.equal(options.tracesSampler, undefined);
      assert.equal(options.sendDefaultPii, false);
      assert.equal(options.beforeSendTransaction({ type: "transaction", start_timestamp: 1, timestamp: 2 }), null);
      await client.close(1000);
    `;
    const result = spawnSync(process.execPath, ["--import", "tsx/esm", "--input-type=module", "-e", check], {
      cwd: new URL("../../", import.meta.url),
      env: { PATH: process.env.PATH, NODE_ENV: "production", SENTRY_DSN: "http://synthetic@127.0.0.1:9/1", SENTRY_TRACES_SAMPLE_RATE: "1" },
      timeout: 15000,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  });
}
