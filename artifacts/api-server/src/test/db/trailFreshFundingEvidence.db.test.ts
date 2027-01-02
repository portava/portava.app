/**
 * Checking a payer's funds reads the booking desk and the processor, and stores
 * what they say. A claim then compares the stored rows. So the check that learns
 * something new must judge the payer on the rows it just stored: refusing that
 * one attempt turns away a payer whose funds are fine, for no stated reason.
 *
 * Both cases are the ordinary ones after a paid change: the desk has released
 * the replaced reservation, or a capture settled while no worker was listening.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

describe("a hold judged on evidence its own check stored", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => { w = await paidChangeWorld(); });
  after(async () => { await w?.close(); });

  async function authorized(worker: Awaited<ReturnType<World["worker"]>>, b: Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>, who: "ana" | "ben", ref: string, limit: number) {
    // Ana's limit is her session's budget: she organizes, so the day states it.
    await b.share({ [who]: limit }); await b.agree(); b.confirm(ref);
    const scope = b.scope(who), [offer] = (await worker.call("review", scope)).offers;
    return { scope, instruction: (await worker.call("decide", scope, { action: "authorize", line: offer.line, token: offer.token })).instruction as string };
  }

  it("E1 a reservation the desk released no longer holds the limit, on the first attempt", async () => {
    const worker = await w.worker();
    const day = await w.day("Released", { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"] });
    const old = await day.offer({ shares: { ben: 1000 } });
    await authorized(worker, old, "ben", "old", 1000);
    const next = await day.offer({ shares: { ben: 1000 } });
    const { scope, instruction } = await authorized(worker, next, "ben", "next", 1000);
    old.cancel("old-released");
    assert.deepEqual(await worker.call("decide", scope, { action: "place_hold", instruction }), { state: "held" });
    assert.deepEqual(w.operations.map((o) => o.key), [`trail-fare:${instruction}`, `trail-fare-hold:${instruction}`]);
  });

  it("E2 a capture that settled unseen is counted, and does not refuse the next booking", async () => {
    let worker = await w.worker();
    const paid = await w.day("Settled", { currency: "USD", hour: 6, budget: 1600, crew: ["ana", "ben"] });
    const one = await authorized(worker, await paid.offer({ shares: { ana: 1000 } }), "ana", "one", 1600);
    assert.deepEqual(await worker.call("decide", one.scope, { action: "place_hold", instruction: one.instruction }), { state: "held" });
    const later = await w.day("Next", { currency: "USD", hour: 11, budget: 1600, crew: ["ana", "ben"] });
    const two = await authorized(worker, await later.offer({ shares: { ana: 600 } }), "ana", "two", 1600);
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(worker.call("decide", one.scope, { action: "capture", instruction: one.instruction }), WorkerGone);
    worker = await w.worker();
    assert.deepEqual(await worker.call("decide", two.scope, { action: "place_hold", instruction: two.instruction }), { state: "held" });
  });

  it("E3 new evidence that does not fit the limit still refuses, uncharged", async () => {
    const worker = await w.worker();
    const day = await w.day("Short", { currency: "USD", hour: 16, budget: 5000, crew: ["ana", "ben"] });
    const before = w.operations.length;
    // Ben holds USD 1000 from E1, and has now seen a second desk release he never needed.
    const old = await day.offer({ shares: { ben: 300 } });
    await authorized(worker, old, "ben", "short-old", 2000);
    const next = await day.offer({ shares: { ben: 300 } });
    const { scope, instruction } = await authorized(worker, next, "ben", "short-next", 1299);
    old.cancel("short-old-released");
    for (let attempt = 0; attempt < 3; attempt++) assert.equal(await worker.call("decide", scope, { action: "place_hold", instruction }), null);
    assert.equal(w.operations.length, before);
  });
});
