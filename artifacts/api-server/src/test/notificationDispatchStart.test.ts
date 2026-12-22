/**
 * The start call of a dispatch (askDispatchStart): when "refused" may count as "nothing was started".
 * Review of 40bc4882e, N7: a first call that was stored with its reply lost, then a refused second
 * call, was read as "not started", and the claim of a started handoff was removed.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { askDispatchStart } from "../services/notifications/NotificationDispatch.js";
import { DispatchNotStarted } from "../services/notifications/NotificationRouter.js";

type Answer = { data: unknown; error: unknown } | "throw";
const ask = async (answers: Answer[]) => {
  let calls = 0;
  const call = async () => { const a = answers[calls++]; if (a === undefined) throw new Error("asked too often"); if (a === "throw") throw new Error("socket hang up"); return a; };
  try { return { result: await askDispatchStart(call), calls }; }
  catch (err) { return { result: err instanceof DispatchNotStarted ? "not-started" : "unconfirmed", calls }; }
};
const ok = (data: unknown): Answer => ({ data, error: null });
const refusal = (code?: string): Answer => ({ data: null, error: { message: "x", ...(code ? { code } : {}) } });

describe("the start call of a dispatch", () => {
  it("an answer is final on the first call, true or false", async () => {
    assert.deepEqual(await ask([ok(true)]), { result: true, calls: 1 });
    assert.deepEqual(await ask([ok(false)]), { result: false, calls: 1 });
  });

  it("a refusal by the database on the first call is 'not started', with no second call", async () => {
    for (const code of ["57014", "55P03", "XX000", "PGRST202"]) assert.deepEqual(await ask([refusal(code)]), { result: "not-started", calls: 1 }, code);
  });

  it("N7: after a call with no answer, a refusal is unconfirmed, never 'not started'", async () => {
    for (const first of ["throw", ok(null), refusal()] as Answer[]) {
      for (const code of ["57014", "55P03", "PGRST003", "XX000"]) assert.deepEqual(await ask([first, refusal(code)]), { result: "unconfirmed", calls: 2 }, code);
      assert.deepEqual(await ask([first, "throw"]), { result: "unconfirmed", calls: 2 });
      assert.deepEqual(await ask([first, ok(true)]), { result: true, calls: 2 }, "an unknown result permits one retry");
      assert.deepEqual(await ask([first, ok(false)]), { result: false, calls: 2 });
    }
  });

  it("errors that do not prove a rollback are 'no answer': the connection, or the server going down", async () => {
    for (const code of ["08006", "08P01", "40003", "57P01", "57P02", "57P03", "PGRST000", "PGRST003"]) {
      assert.deepEqual(await ask([refusal(code), ok(true)]), { result: true, calls: 2 }, code);
      assert.deepEqual(await ask([refusal(code), refusal("57014")]), { result: "unconfirmed", calls: 2 }, code);
    }
  });
});
