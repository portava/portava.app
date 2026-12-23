import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { Request, Response } from "express";
import { _setTestServiceClient } from "../lib/supabase.js";
import { tripRetainedRecordWriteGuard } from "../lib/tripRetainedRecordGuard.js";

afterEach(() => _setTestServiceClient(null));

async function check(error: { status: number; name?: string }, action = "notes") {
  const client = { auth: { getUser: async () => ({ data: { user: null }, error }) } };
  _setTestServiceClient(client as never);
  const req = {
    method: "POST",
    path: `/trips/10000000-0000-4000-8000-000000000000/${action}`,
    headers: { authorization: "Bearer synthetic" },
  } as Request;
  const result = { status: 0, body: {} as Record<string, unknown>, forwarded: 0 };
  const res = {
    status(code: number) { result.status = code; return this; },
    json(body: Record<string, unknown>) { result.body = body; },
  } as Response;
  await tripRetainedRecordWriteGuard()(req, res, (err?: unknown) => {
    assert.ifError(err);
    result.forwarded++;
  });
  return result;
}

for (const error of [{ status: 408, name: "AuthRetryableFetchError" }, { status: 429 }, { status: 503 }]) {
  it(`stops trip writes with a retryable response when sign-in is unavailable (${error.status})`, async () => {
    const { status, body, forwarded } = await check(error);
    assert.equal(status, 503);
    assert.equal(body.error, "degraded_unavailable");
    assert.equal(body.reason, "sign_in_unchecked");
    assert.equal(body.retryable, true);
    assert.equal(forwarded, 0);
  });
}

it("leaves a definitive sign-in refusal to the route's required sign-in check", async () => {
  assert.deepEqual(await check({ status: 401 }), { status: 0, body: {}, forwarded: 1 });
});

for (const action of ["rescue", "regroup", "meeting-checkpoints/id/arrival", "meeting-checkpoints/id/close",
  "crew/live-share/stop", "crew/ghost-mode/enable"]) {
  it(`lets the route authenticate ${action} after a guard timeout`, async () => {
    assert.deepEqual(await check({ status: 408, name: "AuthRetryableFetchError" }, action),
      { status: 0, body: {}, forwarded: 1 });
  });
}

it("does not retry rate limits or other commands as safety timeouts", async () => {
  assert.equal((await check({ status: 429 }, "rescue")).status, 503);
  assert.equal((await check({ status: 408 }, "commands")).status, 503);
});
