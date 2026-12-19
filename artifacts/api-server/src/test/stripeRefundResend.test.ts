/**
 * When the Stripe adapter may send a refund again, and what it says about refunds somebody made by hand
 * (services/payments/StripeConnectProvider.ts refundPayment and findRefund), beside the fake provider's same two calls.
 *
 *   USD 44.00 was charged, 8.00 of it Portava's fee. Our refund is for 11.00, and 2.00 of the fee goes back with it.
 *
 * Stripe is the local simulator (helpers/stripeSimulator.ts), which is not Stripe. Every case counts the refunds it was
 * asked for and what the charge says went back. `firstSentAt` is how the caller says that this request was sent before:
 * without it the request is new, and a refund made by hand earlier is none of its business.
 *
 * Run: node --import tsx/esm --test src/test/stripeRefundResend.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createFakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { intentHandle, type PaymentProvider, type RefundPaymentRequest } from "../services/payments/PaymentProvider.js";
import { STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV, createStripeConnectProvider, type StripeResponse } from "../services/payments/StripeConnectProvider.js";
import { LOCAL_ENV, buildCharge, okValue, verifiedRecipient } from "./helpers/paymentFixtures.js";
import { createStripeSimulator } from "./helpers/stripeSimulator.js";

/** When our refund was first sent. */
const SENT = Date.UTC(2026, 11, 18, 9, 0, 0);
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();
const ENV = { STRIPE_SECRET_KEY: "sk_test_contract_only", STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable" } as unknown as NodeJS.ProcessEnv;

/** A paid charge at Stripe, a day before our refund. `clock.now` is the time for the adapter and for Stripe. */
async function charged() {
  const clock = { now: SENT - 24 * HOUR }, sim = createStripeSimulator({ env: ENV, nowMs: () => clock.now });
  const provider = createStripeConnectProvider({ env: ENV, transport: sim.transport, nowMs: () => clock.now });
  const made = await provider.createRecipient({ idempotencyKey: "r", profileId: "party-r", country: "US", entityType: "individual", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  if (made.status !== "requires_action") throw new Error(JSON.stringify(made));
  sim.control.verifyAccount(made.value.recipientRef);
  const intent = intentHandle(okValue(await provider.createPaymentIntent(await buildCharge({ key: "c", recipientRef: made.value.recipientRef, serviceMinor: 4000 })), "create"));
  okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
  const ours = (over: Partial<RefundPaymentRequest> = {}): RefundPaymentRequest => ({ idempotencyKey: "ours", intent, amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false, ...over });
  return {
    clock, sim, provider, intent,
    /** Ask for our refund at `now`; `sentAt` says when it went out before. */
    ask: (now: number, over: Partial<RefundPaymentRequest> = { firstSentAt: iso(SENT) }) => { clock.now = now; return provider.refundPayment(ours(over)); },
    byHand: (at: number, amountMinor = 1100) => { clock.now = at; return sim.control.refundByHand(intent.intentRef, amountMinor); },
    /** Refunds Stripe was asked for, and what the charge says went back. */
    async stripe() {
      const { amountRefundedMinor, platformFeeRefundedMinor } = okValue(await provider.getPaymentIntent(intent), "read");
      assert.deepEqual(sim.violations, []);
      return { asked: sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds").length, back: amountRefundedMinor, fee: platformFeeRefundedMinor };
    },
  };
}
type Charged = Awaited<ReturnType<typeof charged>>;
/** Not sent, and it may be asked again. */
const held = (r: Awaited<ReturnType<PaymentProvider["refundPayment"]>>, what = "") => assert.deepEqual([r.status, "retriable" in r && r.retriable], ["unavailable", true], `${what} ${JSON.stringify(r)}`);

describe("a refund that was sent before and never answered", () => {
  for (const [when, seconds, sends] of [["an hour after it", 3600, false], ["in the same second", 0, false], ["exactly five minutes before it", -300, false], ["five minutes and a second before it", -301, true], ["a day before it", -86_400 + 1, true]] as const) {
    it(`refunded by hand ${when}: ours is ${sends ? "sent" : "not sent"}`, async () => {
      const c = await charged();
      c.byHand(SENT + seconds * 1000);
      const r = await c.ask(SENT + 2 * HOUR);
      if (sends) assert.equal(okValue(r, "ours").amount.amountMinor, 1100); else held(r);
      assert.deepEqual(await c.stripe(), sends ? { asked: 1, back: 2200, fee: 200 } : { asked: 0, back: 1100, fee: 0 });
    });
  }

  it("a refund by hand of another amount holds it too: only Finance can say what it was for", async () => {
    const c = await charged();
    c.byHand(SENT + HOUR, 500);
    held(await c.ask(SENT + 2 * HOUR));
    assert.deepEqual(await c.stripe(), { asked: 0, back: 500, fee: 0 });
  });

  it("one by hand that failed or was cancelled gave nothing back and holds nothing; one that is not finished does", async () => {
    for (const [state, sends] of [["failed", true], ["canceled", true], ["pending", false]] as const) {
      const c = await charged(), hand = c.byHand(SENT + HOUR);
      c.sim.control.settleRefund(hand, state as "failed", { lowersCharge: sends });
      const r = await c.ask(SENT + 2 * HOUR);
      if (sends) okValue(r, state); else held(r, state);
      assert.deepEqual(await c.stripe(), { asked: sends ? 1 : 0, back: 1100, fee: sends ? 200 : 0 }, state);
    }
  });

  it("nothing by hand: it is sent once, and what the platform knows of the first sending stays here", async () => {
    const c = await charged();
    okValue(await c.ask(SENT + HOUR), "ours");
    assert.deepEqual(Object.keys(c.sim.requests.find((r) => r.method === "POST" && r.path === "/v1/refunds")!.formMap).sort(),
      ["amount", "metadata[portava_refund_reason]", "metadata[portava_refund_request]", "payment_intent", "refund_application_fee"]);
    assert.deepEqual(await c.stripe(), { asked: 1, back: 1100, fee: 200 });
  });

  it("ours is there after all: it is found by its request, beside one by hand, a day later, when it may only be looked up, and when the caller forgot that it was sent", async () => {
    const c = await charged();
    c.clock.now = SENT;
    c.sim.control.loseReplyTo("/v1/refunds");
    assert.equal((await c.ask(SENT, {})).status, "unavailable", "premise: the answer was lost");
    c.byHand(SENT + HOUR);
    c.sim.control.forgetKeys();
    const found = [await c.ask(SENT + 2 * HOUR), await c.ask(SENT + 25 * HOUR), await c.ask(SENT + 25 * HOUR, { firstSentAt: iso(SENT), lookupOnly: true }), await c.ask(SENT + 25 * HOUR, {})].map((r) => okValue(r, "ours"));
    assert.deepEqual([new Set(found.map((r) => r.refundRef)).size, found[0]!.requestKey, found[0]!.amount.amountMinor], [1, "ours", 1100]);
    assert.deepEqual(await c.stripe(), { asked: 1, back: 2200, fee: 200 });
  });

  it("not there, and the day since it was first sent is nearly over, or its time cannot be right, or it may only be looked up: not sent", async () => {
    for (const over of [{ firstSentAt: iso(SENT - 23 * HOUR) }, { firstSentAt: iso(SENT + MINUTE) }, { firstSentAt: "this morning" }, { firstSentAt: iso(SENT - HOUR), lookupOnly: true as const }, { lookupOnly: true as const }]) {
      const c = await charged();
      held(await c.ask(SENT, over), JSON.stringify(over));
      assert.deepEqual(await c.stripe(), { asked: 0, back: 0, fee: 0 }, JSON.stringify(over));
    }
  });
});

it("a refund that was never sent before goes out, whatever was refunded by hand", async () => {
  const c = await charged();
  c.byHand(SENT - MINUTE);
  okValue(await c.ask(SENT, {}), "ours");
  assert.deepEqual(await c.stripe(), { asked: 1, back: 2200, fee: 200 });
});

describe("a list of refunds that cannot be relied on", () => {
  /** Stripe's list of the charge's refunds, one of them by hand since ours was sent, changed on its way here. */
  const listed = async (change: (body: Record<string, unknown>) => unknown): Promise<Charged> => {
    const c = await charged();
    c.byHand(SENT + HOUR);
    c.sim.control.changeReads("/v1/refunds", (a) => ({ ...a, body: change(a.body as Record<string, unknown>) }) as StripeResponse);
    return c;
  };
  const refusedUnsent = async (c: Charged, what: string) => {
    const r = await c.ask(SENT + 2 * HOUR);
    assert.deepEqual([r.status === "ok", await c.stripe()], [false, { asked: 0, back: 1100, fee: 0 }], `${what} ${JSON.stringify(r)}`);
  };

  it("cut off before our refund was found: nothing is sent", async () => {
    await refusedUnsent(await listed((body) => ({ ...body, data: [], has_more: true })), "empty page");
    await refusedUnsent(await listed((body) => ({ ...body, has_more: true })), "more to come");
  });

  it("a refund by hand without its time: nothing is sent", async () => {
    await refusedUnsent(await listed((body) => ({ ...body, data: (body["data"] as object[]).map((r) => ({ ...r, created: undefined })) })), "no time");
  });

  for (const [what, change] of [
    ["no list at all", () => ({})],
    ["a list that is not one", (body) => ({ ...body, data: {} })],
    ["entries that are not refunds", (body) => ({ ...body, data: ["re_1"] })],
    ["no word on whether it ended", () => ({ object: "list", data: [] })],
  ] as Array<[string, (body: Record<string, unknown>) => unknown]>) {
    it(`${what}: nothing is sent`, async () => refusedUnsent(await listed(change), what));
    it(`${what}: looking a refund up has no answer`, async () => {
      const c = await listed(change), r = await c.provider.findRefund!({ intent: c.intent, requestKey: "ours", refundRef: null });
      assert.deepEqual([r.status, "retriable" in r && r.retriable], ["failed", true], JSON.stringify(r));
    });
  }
});

describe("what the caller knows of the charge, held against what Stripe says of it", () => {
  it("no more goes back in all than the caller allows: not for an amount, not for everything, and what was made is still found", async () => {
    const c = await charged(), whole = okValue(await c.provider.getPaymentIntent(c.intent), "read").amountCapturedMinor;
    c.byHand(SENT - 12 * HOUR, 500);
    for (const over of [{ chargeRefundedAtMostMinor: 1599 }, { amountMinor: "full" as const, chargeRefundedAtMostMinor: whole - 1 }]) {
      const r = await c.ask(SENT, over);
      held(r, JSON.stringify(over));
      assert.equal("notSent" in r && r.notSent, true, "a first request, so the caller may say that nothing was sent");
    }
    const again = await c.ask(SENT + HOUR, { firstSentAt: iso(SENT), chargeRefundedAtMostMinor: 1599 });
    held(again);
    assert.equal("notSent" in again, false, "one that went out before may have been made");
    assert.deepEqual(await c.stripe(), { asked: 0, back: 500, fee: 0 });
    okValue(await c.ask(SENT + HOUR, { chargeRefundedAtMostMinor: 1600 }), "exactly that much");
    okValue(await c.ask(SENT + HOUR, { firstSentAt: iso(SENT + HOUR), chargeRefundedAtMostMinor: 0 }), "it is there already");
    assert.deepEqual((await c.stripe()).back, 1600);
    assert.ok(c.sim.requests.every((r) => !JSON.stringify(r.formMap).includes("AtMost")), "never part of the request");
  });

  it("a fee waits while Stripe shows less refunded than the caller has on record", async () => {
    const c = await charged();
    okValue(await c.ask(SENT, { refundPlatformFee: false }), "ours");
    const give = (refundedAtLeastMinor?: number) => c.provider.returnPlatformFee({ idempotencyKey: "fee", intent: c.intent, totalReturnedMinor: 200, ...(refundedAtLeastMinor !== undefined && { refundedAtLeastMinor }) });
    const early = await give(1101);
    assert.deepEqual([early.status, "retriable" in early && early.retriable, (await c.stripe()).fee], ["unavailable", true, 0]);
    assert.equal(okValue(await give(1100), "fee").platformFeeRefundedMinor, 200);
  });

  it("a refund that is found failed says that it was looked up, and one that is found made does not", async () => {
    const c = await charged(), first = okValue(await c.ask(SENT, {}), "ours");
    assert.equal(first.lookedUp, undefined);
    assert.equal(okValue(await c.ask(SENT + HOUR), "found").lookedUp, undefined);
    c.sim.control.settleRefund(first.refundRef, "failed");
    const found = okValue(await c.ask(SENT + 2 * HOUR), "found failed");
    assert.deepEqual([found.state, found.lookedUp, found.updatedAt], ["failed", true, iso(SENT + 2 * HOUR)]);
  });
});

describe("looking a refund up says when the provider made it", () => {
  it("Stripe: each refund's own time, by hand or ours, and no answer when one has none", async () => {
    const c = await charged();
    okValue(await c.ask(SENT, {}), "ours");
    const hand = c.byHand(SENT + 90 * MINUTE);
    c.clock.now = SENT + 5 * HOUR;
    const find = () => c.provider.findRefund!({ intent: c.intent, requestKey: "ours", refundRef: null });
    assert.deepEqual(okValue(await find(), "find").seen.map((r) => [r.requestKey, r.createdAt]), [[null, "2026-12-18T10:30:00.000Z"], ["ours", "2026-12-18T09:00:00.000Z"]]);
    for (const created of [undefined, null, "2026-12-18"]) {
      c.sim.control.changeReads("/v1/refunds", (a) => ({ ...a, body: { ...(a.body as object), data: ((a.body as Record<string, any>)["data"] as Array<Record<string, unknown>>).map((r) => (r["id"] === hand ? { ...r, created } : r)) } }) as StripeResponse);
      const r = await find();
      assert.deepEqual([r.status, "retriable" in r && r.retriable], ["failed", true], String(created));
    }
  });

  it("Stripe: the answer to our refund and a later look at it state all that the charge has given back by then, by hand or not", async () => {
    const c = await charged();
    c.byHand(SENT - HOUR, 500);
    assert.equal(okValue(await c.ask(SENT, {}), "ours").chargeRefundedMinor, 1600);
    c.byHand(SENT + HOUR, 700);
    assert.equal(okValue(await c.provider.findRefund!({ intent: c.intent, requestKey: "ours", refundRef: null }), "find").refund?.chargeRefundedMinor, 2300);
  });

  it("the fake provider: the time it was made, also when it fails later, and asking again or only looking sends nothing new", async () => {
    const fake = createFakePaymentProvider({ env: LOCAL_ENV }), recipient = await verifiedRecipient(fake);
    const intent = intentHandle(okValue(await fake.createPaymentIntent(await buildCharge({ key: "c", recipientRef: recipient, serviceMinor: 4000 })), "create"));
    okValue(await fake.confirmPaymentIntent({ idempotencyKey: "c-confirm", intent, paymentMethodRef: "pm", returnUrl: null }), "confirm");
    const ask = (idempotencyKey: string, over: Partial<RefundPaymentRequest> = {}) => fake.refundPayment({ idempotencyKey, intent, amountMinor: 1100, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false, ...over });
    const back = async () => okValue(await fake.getPaymentIntent(intent), "read").amountRefundedMinor;
    held(await ask("first", { lookupOnly: true }));
    assert.equal(await back(), 0, "only looked up");
    const times: string[] = [], refs: string[] = [];
    for (const key of ["first", "second"]) {
      fake.control.advanceClock(HOUR);
      const from = fake.control.nowMs();
      refs.push(okValue(await ask(key), key).refundRef);
      times.push(iso(from + 1000)); // the fake's clock moves one second with each change
    }
    fake.control.advanceClock(HOUR);
    for (const over of [{ firstSentAt: times[0]! }, { firstSentAt: times[0]!, lookupOnly: true as const }]) assert.equal(okValue(await ask("first", over), "again").refundRef, refs[0]);
    assert.equal(await back(), 2200);
    fake.control.failRefund(refs[0]!);
    const { seen } = okValue(await fake.findRefund!({ intent, requestKey: "first", refundRef: null }), "find");
    assert.deepEqual(seen.map((r) => [r.refundRef, r.state, r.createdAt]), [[refs[1], "succeeded", times[1]], [refs[0], "failed", times[0]]]);
  });
});
