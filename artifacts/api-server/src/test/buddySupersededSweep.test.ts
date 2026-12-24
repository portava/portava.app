/** endSupersededAttempts: one booking that fails does not stop the others, and a sweep goes on where the last one stopped. */
import { it } from "node:test";
import assert from "node:assert/strict";

import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.ts";
import { supabaseSupplements } from "../services/payments/bookingPayments/supplementStore.ts";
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

it("a page that cannot be read ends the sweep, and the next one starts somewhere else", async () => {
  const w = world(async () => none), from: (string | null)[] = [];
  const broken = { toEnd: async (after: string | null) => { from.push(after); return { ok: false, detail: "no" }; } } as unknown as SupplementPort;
  for (let n = 0; n < 3; n++) assert.equal(await endSupersededAttempts(w.deps, broken), 0);
  assert.equal(new Set(from).size, 3);
});

it("a page that fails because of one booking: those in front of it are ended first", async () => {
  await endSupersededAttempts(world(async () => none).deps, { toEnd: async () => ({ ok: false, detail: "no" }) } as unknown as SupplementPort);
  // Ids that sort behind every uuid, wherever the sweep starts.
  const w = world(async () => none), all = ["g1", "g2", "g3-broken", "g4"];
  const part = { toEnd: async (after: string | null, limit = 20) => {
    const page = all.filter((id) => after === null || id > after).slice(0, limit);
    return page.includes("g3-broken") ? { ok: false, detail: "timeout" } : { ok: true, value: page.map((id) => ({ paymentId: id, bookingId: id, owed: true })) };
  } } as unknown as SupplementPort;
  await endSupersededAttempts({ ...w.deps }, part);
  assert.deepEqual(w.asked.slice(0, 2), ["g1", "g2"]);
});

it("a sweep goes round once, also when nothing is to be done", async () => {
  // The place to start from is a random uuid: "0" sorts before it, and "g" behind it.
  await endSupersededAttempts(world(async () => none).deps, { toEnd: async () => ({ ok: false, detail: "no" }) } as unknown as SupplementPort);
  const from: (string | null)[] = [];
  const quiet = { toEnd: async (after: string | null) => { from.push(after); return { ok: true, value: ["0", "g"].filter((id) => after === null || id > after).slice(0, 1).map((id) => ({ paymentId: id, bookingId: id, owed: false })) }; } } as unknown as SupplementPort;
  assert.equal(await endSupersededAttempts(world(async () => none).deps, quiet), 0);
  assert.deepEqual(from.slice(1), ["g", null, "0"]);
});

it("a sweep without time asks for nothing", async () => {
  let reads = 0;
  const idle = { toEnd: async () => { reads++; return { ok: true, value: [] }; } } as unknown as SupplementPort;
  assert.equal(await endSupersededAttempts(world(async () => none).deps, idle, Date.now() - 1), 0);
  assert.equal(reads, 0);
});

it("the number of rows that is asked for reaches the database", async () => {
  const sent: unknown[] = [];
  const port = supabaseSupplements({ rpc: async (_: string, args: unknown) => { sent.push(args); return { data: [], error: null }; } } as never);
  await port.toEnd("x", 1);
  await port.toEnd(null);
  assert.deepEqual(sent, [{ p_after: "x", p_limit: 1 }, { p_after: null }]);
});
