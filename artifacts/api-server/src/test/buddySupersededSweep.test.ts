/** endSupersededAttempts: one booking that fails does not stop the others, and a sweep goes on where the last one stopped. */
import { it } from "node:test";
import assert from "node:assert/strict";

import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.ts";
import { endSupersededAttempts, type SupplementPort } from "../services/payments/bookingPayments/supplementaryCheckout.ts";

const ids = ["1", "2", "3", "4"];
/** Every attempt is to be ended. One a page, in the order of their ids. */
const port = { toEnd: async (after: string | null) => ({ ok: true, value: ids.filter((id) => after === null || id > after).slice(0, 1).map((id) => ({ paymentId: id, bookingId: `b${id}`, owed: true })) }) } as unknown as SupplementPort;
const world = (read: (booking: string) => Promise<unknown>) => {
  const asked: string[] = [];
  return { asked, deps: { store: { listPaymentsForBooking: async (b: string) => { asked.push(b); return read(b); } } } as unknown as PaymentSliceDeps };
};
const none = { ok: true, value: [] };

it("a booking that throws and one that cannot be read are passed over", async () => {
  const w = world(async (b) => { if (b === "b1") throw new Error("broken"); return b === "b2" ? { ok: false, detail: "no" } : none; });
  assert.equal(await endSupersededAttempts(w.deps, port), 2);
  assert.deepEqual([...w.asked].sort(), ["b1", "b2", "b3", "b4"], "each one once");
});

it("out of time, the next sweep goes on behind the last one, and comes round to the first", async () => {
  const slow = world(async () => { await new Promise((done) => setTimeout(done, 80)); return none; });
  assert.equal(await endSupersededAttempts(slow.deps, port, Date.now() + 40), 1);
  const next = world(async () => none);
  assert.equal(await endSupersededAttempts(next.deps, port), 4);
  assert.deepEqual([slow.asked, next.asked], [["b1"], ["b2", "b3", "b4", "b1"]]);
});

it("a page that cannot be read ends the sweep", async () => {
  const w = world(async () => none);
  assert.equal(await endSupersededAttempts(w.deps, { toEnd: async () => ({ ok: false, detail: "no" }) } as unknown as SupplementPort), 0);
});

it("a sweep with no budget does not request even a page of pending checks", async () => {
  let reads = 0;
  const idle = { toEnd: async () => { reads++; return { ok: true, value: [] }; } } as unknown as SupplementPort;
  assert.equal(await endSupersededAttempts(world(async () => none).deps, idle, Date.now() - 1), 0);
  assert.equal(reads, 0);
});
