/**
 * ONE contract suite for every PaymentProvider adapter: the behaviour a caller
 * (services/payments/bookingPayments/) relies on, stated without reference to
 * any provider's internals. The fake runs it (test/fakePaymentProviderContract.test.ts)
 * and so does the Stripe Connect adapter over its stubbed transport
 * (test/stripeConnectProvider.test.ts): the same cases, the same assertions.
 *
 *   K1  markets: a documented market is offered with direct charges; an
 *       undocumented one is not
 *   K2  a direct charge: the original amount, components and platform fee
 *       survive; the charge is on the recipient; nothing is captured yet
 *   K3  confirm: ok and captured; declined WITH the snapshot; requires_action
 *       with a client secret
 *   K4  manual capture: authorised, then captured in full
 *   K5  cancel an open intent; cancelling a captured one is illegal_state
 *   K6  refunds: a partial refund returns part of the platform fee when asked;
 *       a full refund returns the rest; the counters agree
 *   K7  idempotency: the same key and request replays; the same key with a
 *       different request is idempotency_conflict
 *   K8  recipients: outstanding -> requires_action with requirement CODES;
 *       pending verification; verified -> ok; rejected -> declined; a link
 *   K9  payouts: requested against the recipient's balance, read back,
 *       cancelled while pending; hold is honoured or refused as the
 *       capabilities say
 *   K10 webhooks: every delivery verifies and parses; the captured intent is
 *       reported; a tampered body, the other endpoint's secret, a live event
 *       and a verified-but-unreadable body are each refused by name
 *   K11 an outage is a retriable `unavailable`, never a throw
 *
 * runDisputeContract is the part about a lost dispute (owner, 2026-12-18), run by
 * test/fakePaymentProvider.test.ts and test/stripeConnectProvider.test.ts:
 *
 *   K12 a dispute is read with its amount, state, payment and account, its
 *       charge as it is now, and the provider's ids for the requests
 *   K13 an unknown dispute, or one asked for through another account, is not found
 *   K14 a dispute on another account is never read as this one's
 *   K15 nor is a dispute of another payment on the same account
 *   K16 no answer, a busy provider, a broken answer or a missing field is a
 *       refusal by name, never a throw and never a reading
 *   K17 a reading changes nothing, whatever it answers
 *   K18 the fee goes back for a lost dispute without a refund, once, and only
 *       when the request says it is for a lost dispute
 *   K19 beside a refund, only what is left of the fee goes back
 *   K20 one key serves a charge: a larger total asked for later is another step
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  DECLINE_REASONS,
  guardPaymentProvider,
  intentHandle,
  isDisputeReading,
  payoutHandle,
  type PaymentIntentSnapshot,
  type PaymentProvider,
  type PaymentProviderOperation,
  type ReturnPlatformFeeRequest,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "../../services/payments/PaymentProvider.js";
import { buildCharge, okValue, tag } from "./paymentFixtures.js";

export interface ContractHarness {
  readonly provider: PaymentProvider;
  /** A recipient in `country`, whose onboarding is outstanding. */
  newRecipient(key: string, country?: string): Promise<string>;
  verify(recipientRef: string): void;
  pending(recipientRef: string): void;
  reject(recipientRef: string): void;
  declineNextConfirm(): void;
  requireActionNextConfirm(): void;
  /** The next call of `operation` meets an outage. */
  failNext(operation: PaymentProviderOperation): void;
  /** Signed deliveries of every event not yet handed out. */
  deliveries(opts?: { livemode?: boolean }): WebhookDelivery[];
  sign(rawBody: string, endpoint: WebhookEndpoint): WebhookDelivery;
  /** A market this provider documents, with its currency. */
  readonly market: { country: string; currency: string };
}

/** What it takes to charge for a recipient. */
type Charging = Pick<ContractHarness, "provider" | "newRecipient" | "verify" | "market">;

const verified = async (h: Charging, key: string) => {
  const ref = await h.newRecipient(key, h.market.country);
  h.verify(ref);
  return ref;
};
const charge = async (h: Charging, key: string, recipientRef: string, over: { capture?: "automatic" | "manual"; tipMinor?: number } = {}) =>
  okValue(await h.provider.createPaymentIntent(await buildCharge({ key, recipientRef, sellerMarket: h.market.country, buyerMarket: h.market.country, currency: h.market.currency, ...over })), `create ${key}`);
const captured = async (h: Charging, key: string, on?: string) => {
  const rec = on ?? await verified(h, `r-${key}`);
  const created = await charge(h, key, rec, { tipMinor: 1500 });
  const conf = okValue(await h.provider.confirmPaymentIntent({ idempotencyKey: `${key}-confirm`, intent: intentHandle(created), paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
  return { rec, created, conf };
};

export function runPaymentProviderContract(label: string, make: () => ContractHarness): void {
  describe(`${label} — the PaymentProvider contract (K1-K11)`, () => {
    it("K1 a documented market is offered with direct charges; an undocumented one is not", () => {
      const h = make();
      const m = h.provider.marketSupport({ recipientCountry: h.market.country, presentmentCurrency: h.market.currency });
      assert.equal(m.supported, true, JSON.stringify(m));
      assert.ok(m.chargeModels.includes("direct"));
      assert.equal(h.provider.marketSupport({ recipientCountry: "AQ" }).supported, false);
    });

    it("K2 a direct charge keeps the original amount, components and fee, on the recipient, nothing captured", async () => {
      const h = make();
      const rec = await verified(h, "r-k2");
      const req = await buildCharge({ key: "k2", recipientRef: rec, sellerMarket: h.market.country, buyerMarket: h.market.country, currency: h.market.currency, tipMinor: 1500 });
      const snap = okValue(await h.provider.createPaymentIntent(req), "create");
      assert.equal(snap.chargeModel, "direct");
      assert.equal(snap.recipientRef, rec);
      assert.deepEqual(snap.amount, req.amount);
      assert.deepEqual(snap.components, req.components);
      assert.deepEqual(snap.platformFee, req.platformFee);
      assert.deepEqual(snap.reference, req.reference);
      assert.ok(snap.state === "requires_payment_method" || snap.state === "requires_confirmation", snap.state);
      assert.equal(snap.amountCapturedMinor, 0);
      assert.equal(snap.livemode, false);
    });

    it("K3 confirm: ok and captured; a decline carries the snapshot; an authentication step carries a client secret", async () => {
      const h = make();
      const { created, conf } = await captured(h, "k3");
      assert.equal(conf.intentRef, created.intentRef);
      assert.equal(conf.state, "succeeded");
      assert.equal(conf.amountCapturedMinor, created.amount.amountMinor);
      assert.equal(conf.platformFeeCollectedMinor, created.platformFee.commissionMinor + created.platformFee.payerFeeMinor + created.platformFee.taxMinor);

      const rec = await verified(h, "r-k3b");
      const second = await charge(h, "k3b", rec);
      h.declineNextConfirm();
      const d = await h.provider.confirmPaymentIntent({ idempotencyKey: "k3b-confirm", intent: intentHandle(second), paymentMethodRef: "pm_card_declined", returnUrl: null });
      assert.equal(d.status, "declined", JSON.stringify(d));
      if (d.status === "declined") {
        assert.ok((DECLINE_REASONS as readonly string[]).includes(d.reason));
        assert.equal(d.value?.state, "requires_payment_method");
      }

      const third = await charge(h, "k3c", rec);
      h.requireActionNextConfirm();
      const a = await h.provider.confirmPaymentIntent({ idempotencyKey: "k3c-confirm", intent: intentHandle(third), paymentMethodRef: "pm_card_3ds", returnUrl: null });
      assert.equal(a.status, "requires_action", JSON.stringify(a));
      if (a.status === "requires_action") {
        assert.equal(a.action.kind, "payer_authentication");
        if (a.action.kind === "payer_authentication") assert.ok(a.action.clientSecret.length > 0);
      }
    });

    it("K4 manual capture: authorised, then captured in full with the fee", async () => {
      const h = make();
      const rec = await verified(h, "r-k4");
      const created = await charge(h, "k4", rec, { capture: "manual" });
      const auth = okValue(await h.provider.confirmPaymentIntent({ idempotencyKey: "k4-confirm", intent: intentHandle(created), paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
      assert.equal(auth.state, "requires_capture");
      assert.equal(auth.amountCapturableMinor, created.amount.amountMinor);
      const cap = okValue(await h.provider.capturePaymentIntent({ idempotencyKey: "k4-capture", intent: intentHandle(created), amountMinor: "full", partial: null }), "capture");
      assert.equal(cap.state, "succeeded");
      assert.equal(cap.amountCapturedMinor, created.amount.amountMinor);
      assert.ok(cap.platformFeeCollectedMinor > 0);
    });

    it("K4b a payment says when its money was taken, the same in every later reading; one that was not taken, or was captured by hand, says nothing", async () => {
      const h = make();
      const read = async (i: PaymentIntentSnapshot) => okValue(await h.provider.getPaymentIntent(intentHandle(i)), "read");
      const { created } = await captured(h, "k4b");
      assert.equal(created.capturedAt, undefined);
      const first = await read(created);
      assert.ok(first.capturedAt && Date.parse(first.capturedAt) <= Date.parse(first.updatedAt), JSON.stringify(first));
      okValue(await h.provider.refundPayment({ idempotencyKey: "k4b-refund", intent: intentHandle(created), amountMinor: 100, reason: "support_decision", refundPlatformFee: false, reverseTransfer: false }), "refund");
      const later = await read(created);
      assert.deepEqual([later.amountRefundedMinor, later.capturedAt], [100, first.capturedAt]);

      const byHand = await charge(h, "k4b-manual", await verified(h, "r-k4b-manual"), { capture: "manual" });
      okValue(await h.provider.confirmPaymentIntent({ idempotencyKey: "k4b-manual-confirm", intent: intentHandle(byHand), paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
      assert.equal((await read(byHand)).capturedAt, undefined);
      okValue(await h.provider.capturePaymentIntent({ idempotencyKey: "k4b-manual-capture", intent: intentHandle(byHand), amountMinor: "full", partial: null }), "capture");
      const done = await read(byHand);
      assert.deepEqual([done.state, done.capturedAt], ["succeeded", undefined]);
    });

    it("K5 an open intent is cancelled; a captured one cannot be (illegal_state)", async () => {
      const h = make();
      const rec = await verified(h, "r-k5");
      const open = await charge(h, "k5", rec);
      const c = okValue(await h.provider.cancelPaymentIntent({ idempotencyKey: "k5-cancel", intent: intentHandle(open), reason: "abandoned" }), "cancel");
      assert.equal(c.state, "canceled");
      const { created } = await captured(h, "k5b");
      const late = await h.provider.cancelPaymentIntent({ idempotencyKey: "k5b-cancel", intent: intentHandle(created), reason: "abandoned" });
      assert.equal(late.status, "failed", JSON.stringify(late));
      if (late.status === "failed") assert.equal(late.reason, "illegal_state");
    });

    it("K6 a partial refund returns part of the platform fee when asked; a full refund returns the rest", async () => {
      const h = make();
      const { created, conf } = await captured(h, "k6");
      const part = okValue(await h.provider.refundPayment({ idempotencyKey: "k6-r1", intent: intentHandle(created), amountMinor: 2000, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false }), "partial refund");
      assert.equal(part.amount.amountMinor, 2000);
      assert.equal(part.fullyRefunded, false);
      assert.ok(part.platformFeeRefundedMinor > 0 && part.platformFeeRefundedMinor < conf.platformFeeCollectedMinor, JSON.stringify(part));
      const rest = okValue(await h.provider.refundPayment({ idempotencyKey: "k6-r2", intent: intentHandle(created), amountMinor: "full", reason: "cancelled_before_service", refundPlatformFee: true, reverseTransfer: false }), "full refund");
      assert.equal(rest.fullyRefunded, true);
      const after = okValue(await h.provider.getPaymentIntent(intentHandle(created)), "read");
      assert.equal(after.amountRefundedMinor, after.amountCapturedMinor);
      assert.equal(after.platformFeeRefundedMinor, after.platformFeeCollectedMinor);
      assert.equal(part.platformFeeRefundedMinor + rest.platformFeeRefundedMinor, after.platformFeeRefundedMinor);
    });

    it("K6b a STATED fee goes back beside a refund: a total, reached once, never above what was collected and never taken again", async () => {
      const h = make();
      const { created, conf } = await captured(h, "k6b");
      assert.equal(h.provider.capabilities().exactPlatformFeeReturn, true);
      const intent = intentHandle(created), collected = conf.platformFeeCollectedMinor;
      const give = (totalReturnedMinor: number, key = "k6b-fee") => h.provider.returnPlatformFee({ idempotencyKey: key, intent, totalReturnedMinor });
      const early = await give(10);
      assert.deepEqual([early.status, early.status === "failed" && early.reason], ["failed", "illegal_state"], "no fee goes back without a refund");
      const part = okValue(await h.provider.refundPayment({ idempotencyKey: "k6b-r1", intent, amountMinor: 2000, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false }), "partial refund");
      const total = part.platformFeeRefundedMinor + 7;
      assert.equal(okValue(await give(total, "k6b-fee-1"), "top up").platformFeeRefundedMinor, total);
      assert.equal(okValue(await give(total, "k6b-fee-1"), "asked again").platformFeeRefundedMinor, total);
      assert.equal(okValue(await give(total, "k6b-fee-2"), "asked under another key").platformFeeRefundedMinor, total);
      assert.equal(okValue(await give(1, "k6b-fee-3"), "a smaller total").platformFeeRefundedMinor, total, "a fee that went back stays back");
      const over = await give(collected + 1, "k6b-fee-4");
      assert.deepEqual([over.status, over.status === "failed" && over.reason], ["failed", "amount_exceeds_refundable"]);
      const after = okValue(await h.provider.getPaymentIntent(intent), "read");
      assert.deepEqual([after.amountRefundedMinor, after.platformFeeRefundedMinor], [2000, total]);
    });

    it("K6c a refund repeated after its reply was lost answers with the first one, however little is left; a second one is refused", async () => {
      const h = make(), guarded = guardPaymentProvider(h.provider, () => null);
      const { created } = await captured(h, "k6c");
      const intent = intentHandle(created), most = created.amount.amountMinor - 100;
      const req = { idempotencyKey: "k6c-r1", intent, amountMinor: most, reason: "support_decision" as const, refundPlatformFee: false, reverseTransfer: false };
      const first = okValue(await guarded.refundPayment(req), "refund");
      assert.equal(okValue(await guarded.refundPayment(req), "repeat").refundRef, first.refundRef);
      assert.equal(first.requestKey, "k6c-r1", "the refund names the request it answers");
      const second = await guarded.refundPayment({ ...req, idempotencyKey: "k6c-r2" });
      assert.deepEqual([second.status, second.status === "failed" && second.reason], ["failed", "amount_exceeds_refundable"]);
      assert.equal(okValue(await h.provider.getPaymentIntent(intent), "read").amountRefundedMinor, most);
    });

    it("K7 the same key and request replays; the same key with a different request is idempotency_conflict", async () => {
      const h = make();
      const rec = await verified(h, "r-k7");
      const req = await buildCharge({ key: "k7", recipientRef: rec, sellerMarket: h.market.country, buyerMarket: h.market.country, currency: h.market.currency });
      const a = okValue(await h.provider.createPaymentIntent(req), "first");
      const b = okValue(await h.provider.createPaymentIntent(req), "replay");
      assert.equal(b.intentRef, a.intentRef);
      const other = await buildCharge({ key: "k7", recipientRef: rec, sellerMarket: h.market.country, buyerMarket: h.market.country, currency: h.market.currency, serviceMinor: 20_000 });
      const c = await h.provider.createPaymentIntent(other);
      assert.equal(c.status, "failed", JSON.stringify(c));
      if (c.status === "failed") assert.equal(c.reason, "idempotency_conflict");
    });

    it("K8 recipients: outstanding, pending verification, verified, rejected; and an onboarding link", async () => {
      const h = make();
      const ref = await h.newRecipient("r-k8", h.market.country);
      const out = await h.provider.validateRecipient(ref);
      assert.equal(out.status, "requires_action", JSON.stringify(out));
      if (out.status === "requires_action") {
        assert.equal(out.reason, "recipient_onboarding_required");
        assert.ok(out.value.requirementsDue.length > 0);
        assert.ok(out.value.requirementsDue.every((c) => /^[a-z0-9_.]+$/.test(c)), "requirement CODES only");
      }
      const link = okValue(await h.provider.createRecipientOnboardingLink({ idempotencyKey: "r-k8-link", recipientRef: ref, returnUrl: "app://ok", refreshUrl: "app://again" }), "link");
      assert.ok(link.url.startsWith("https://"));
      assert.ok(Number.isFinite(Date.parse(link.expiresAt)));
      h.pending(ref);
      const pend = await h.provider.validateRecipient(ref);
      assert.equal(pend.status, "requires_action");
      if (pend.status === "requires_action") assert.equal(pend.reason, "recipient_verification_pending");
      h.verify(ref);
      const ok = okValue(await h.provider.validateRecipient(ref), "verified");
      assert.equal(ok.onboarding, "verified");
      assert.equal(ok.chargesEnabled && ok.payoutsEnabled, true);
      const other = await h.newRecipient("r-k8b", h.market.country);
      h.reject(other);
      const rej = await h.provider.validateRecipient(other);
      assert.equal(rej.status, "declined", JSON.stringify(rej));
      if (rej.status === "declined") assert.equal(rej.reason, "recipient_rejected");
    });

    it("K9 payouts: requested against the balance, read back, cancelled while pending; hold as the capabilities say", async () => {
      const h = make();
      const { rec } = await captured(h, "k9");
      const ask = (key: string, amountMinor: number) =>
        h.provider.requestPayout({ idempotencyKey: key, kind: "payout", recipientRef: rec, amount: { amountMinor, currency: h.market.currency }, reference: { kind: "rab_monthly_payout", id: key } });
      const too = await ask("k9-too-much", 10_000_000);
      assert.equal(too.status, "declined", JSON.stringify(too));
      if (too.status === "declined") assert.equal(too.reason, "insufficient_balance");
      const po = okValue(await ask("k9-po", 1000), "payout");
      assert.ok(po.state === "pending" || po.state === "in_transit", po.state);
      assert.deepEqual(po.reference, { kind: "rab_monthly_payout", id: "k9-po" });
      const read = okValue(await h.provider.getPayoutStatus(payoutHandle(po)), "read");
      assert.equal(read.payoutRef, po.payoutRef);
      const hold = await h.provider.reverseOrHoldPayout({ idempotencyKey: "k9-hold", payout: payoutHandle(po), action: "hold", amountMinor: "full" });
      if (h.provider.capabilities().payoutHold) assert.equal(hold.status, "ok", JSON.stringify(hold));
      else {
        assert.equal(hold.status, "unavailable", JSON.stringify(hold));
        if (hold.status === "unavailable") assert.equal(hold.reason, "capability_not_supported");
        const po2 = okValue(await ask("k9-po2", 500), "second payout");
        const cancel = okValue(await h.provider.reverseOrHoldPayout({ idempotencyKey: "k9-cancel", payout: payoutHandle(po2), action: "reverse", amountMinor: "full" }), "cancel");
        assert.equal(cancel.state, "canceled");
      }
    });

    it("K10 webhooks: every delivery verifies and parses; the captured intent is reported; forgeries, the wrong endpoint, live events and unreadable bodies are refused by name", async () => {
      const h = make();
      const { created } = await captured(h, "k10");
      const deliveries = h.deliveries();
      assert.ok(deliveries.length > 0);
      let reported: PaymentIntentSnapshot | null = null;
      for (const d of deliveries) {
        const e = okValue(await h.provider.verifyAndParseWebhook(d), `delivery on ${d.endpoint}`);
        assert.equal(e.endpoint, d.endpoint);
        assert.equal(e.livemode, false);
        if (e.body.kind === "payment_intent" && e.body.intent.intentRef === created.intentRef && e.body.intent.state === "succeeded") reported = e.body.intent;
      }
      assert.ok(reported, "the captured intent was reported by a webhook");
      assert.equal(reported!.amountCapturedMinor, created.amount.amountMinor);

      const one = deliveries.find((d) => d.endpoint === "connect") ?? deliveries[0]!;
      const tampered = { ...one, rawBody: one.rawBody.replace(/"livemode":false/, '"livemode":false ') };
      const t = await h.provider.verifyAndParseWebhook(tampered);
      assert.equal(t.status, "failed");
      if (t.status === "failed") assert.equal(t.reason, "signature_invalid");
      const wrongEndpoint = { ...one, endpoint: (one.endpoint === "connect" ? "platform" : "connect") as WebhookEndpoint };
      const w = await h.provider.verifyAndParseWebhook(wrongEndpoint);
      assert.equal(w.status, "failed", "a delivery verified with the other endpoint's secret is refused");

      const rec2 = await verified(h, "r-k10b");
      await charge(h, "k10b", rec2);
      const live = h.deliveries({ livemode: true });
      assert.ok(live.length > 0);
      const l = await h.provider.verifyAndParseWebhook(live[live.length - 1]!);
      assert.equal(l.status, "unavailable", JSON.stringify(l));
      if (l.status === "unavailable") assert.equal(l.reason, "livemode_not_allowed");

      const junk = await h.provider.verifyAndParseWebhook(h.sign("not json", "platform"));
      assert.equal(junk.status, "failed");
      if (junk.status === "failed") assert.equal(junk.reason, "webhook_malformed");
    });

    it("K11 an outage is a retriable unavailable, never a throw", async () => {
      const h = make();
      const rec = await verified(h, "r-k11");
      h.failNext("createPaymentIntent");
      const r = await h.provider.createPaymentIntent(await buildCharge({ key: "k11", recipientRef: rec, sellerMarket: h.market.country, buyerMarket: h.market.country, currency: h.market.currency }));
      assert.equal(r.status, "unavailable", JSON.stringify(r));
      if (r.status === "unavailable") {
        assert.equal(r.reason, "provider_unreachable");
        assert.equal(r.retriable, true);
      }
    });
  });
}

export interface DisputeHarness extends Charging {
  /** The cardholder disputes this much of a captured payment. Returns the provider's reference. */
  openDispute(intentRef: string, amountMinor: number): string;
  closeDispute(disputeRef: string, outcome: "won" | "lost"): void;
  /** Ways a reading can go wrong: the reason it must be refused with, and how to start it. Starting it returns how to stop it. */
  readonly faults: ReadonlyArray<readonly [name: string, reason: string, start: () => () => void]>;
  /** Everything a request can have changed at the provider, to compare before and after. */
  changes(): unknown;
}

export function runDisputeContract(label: string, make: () => DisputeHarness): void {
  describe(`${label} — a lost dispute, as the PaymentProvider contract has it (K12-K20)`, () => {
    it("K12 a dispute of part of a charge is read as it is now, with its charge and the provider's request ids", async () => {
      const h = make();
      const { rec, created } = await captured(h, "k12"), intent = intentHandle(created);
      okValue(await h.provider.refundPayment({ idempotencyKey: "k12-r1", intent, amountMinor: 2000, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false }), "refund");
      const disputeRef = h.openDispute(created.intentRef, 3001);
      const read = async () => okValue(await h.provider.findDispute!({ intent, disputeRef }), "reading");
      const open = await read();
      assert.ok(isDisputeReading(open), JSON.stringify(open));
      const { dispute } = open;
      assert.deepEqual(
        [dispute.disputeRef, dispute.intentRef, dispute.recipientRef, dispute.state, dispute.amount, dispute.livemode],
        [disputeRef, created.intentRef, rec, "needs_response", { amountMinor: 3001, currency: h.market.currency }, false],
      );
      const charge = okValue(await h.provider.getPaymentIntent(intent), "charge");
      assert.deepEqual({ ...open.intent, updatedAt: "" }, { ...charge, updatedAt: "" }, "the charge is read with it");
      assert.equal(open.intent.amountRefundedMinor, 2000);
      assert.deepEqual([dispute.updatedAt, open.intent.updatedAt], [open.checkedAt, open.checkedAt], "both are as old as the reading");
      h.closeDispute(disputeRef, "lost");
      const lost = await read();
      assert.deepEqual([lost.dispute.state, lost.dispute.amount], ["lost", dispute.amount]);
      const ids = [...open.requestIds, ...lost.requestIds];
      assert.ok(open.requestIds.length > 0 && lost.requestIds.length > 0 && new Set(ids).size === ids.length, `each reading has its own ids: ${ids.join(",")}`);
      const second = h.openDispute(created.intentRef, 400);
      h.closeDispute(second, "won");
      assert.deepEqual([okValue(await h.provider.findDispute!({ intent, disputeRef: second }), "second").dispute.state, (await read()).dispute.state], ["won", "lost"], "two disputes of one charge are kept apart");
    });

    it("K13 an unknown dispute, or one asked for through another account or charge, is not found", async () => {
      const h = make();
      const { created } = await captured(h, "k13"), intent = intentHandle(created);
      const disputeRef = h.openDispute(created.intentRef, 3000), other = await verified(h, "r-k13b");
      for (const [what, req] of [
        ["unknown dispute", { intent, disputeRef: "dp_unknown" }],
        ["the payment's own reference", { intent, disputeRef: created.intentRef }],
        ["another account", { intent: { ...intent, recipientRef: other }, disputeRef }],
        ["unknown charge", { intent: { ...intent, intentRef: "pi_unknown" }, disputeRef }],
      ] as const) assert.deepEqual([what, ...tag(await h.provider.findDispute!(req))], [what, "failed", "not_found"]);
    });

    it("K14 a dispute on another account is never read as this one's", async () => {
      const h = make();
      const mine = await captured(h, "k14"), theirs = await captured(h, "k14b");
      const r = await h.provider.findDispute!({ intent: intentHandle(mine.created), disputeRef: h.openDispute(theirs.created.intentRef, 3000) });
      assert.notEqual(r.status, "ok", "read beside a charge on another account");
    });

    it("K15 a dispute of another payment on the same account is never read as this one's", async () => {
      const h = make();
      const first = await captured(h, "k15"), second = await captured(h, "k15b", first.rec);
      const r = await h.provider.findDispute!({ intent: intentHandle(first.created), disputeRef: h.openDispute(second.created.intentRef, 3000) });
      assert.notEqual(r.status, "ok", "read beside a charge it is not about");
    });

    it("K16 what cannot be read, or read whole, is refused by name: never thrown, never a reading", async () => {
      const h = make();
      const { created } = await captured(h, "k16"), req = { intent: intentHandle(created), disputeRef: h.openDispute(created.intentRef, 3000) };
      assert.ok(h.faults.length > 0);
      for (const [name, reason, start] of h.faults) {
        const stop = start();
        const r = await h.provider.findDispute!(req);
        stop();
        assert.ok(r.status === "failed" || r.status === "unavailable", `${name}: ${JSON.stringify(r)}`);
        assert.deepEqual([name, tag(r)[1], "value" in r], [name, reason, false]);
      }
      assert.equal(okValue(await h.provider.findDispute!(req), "afterwards").dispute.amount.amountMinor, 3000);
    });

    it("K17 a reading changes nothing at the provider, whatever it answers", async () => {
      const h = make();
      const { created } = await captured(h, "k17"), intent = intentHandle(created), disputeRef = h.openDispute(created.intentRef, 3000);
      const before = h.changes();
      okValue(await h.provider.findDispute!({ intent, disputeRef }), "reading");
      okValue(await h.provider.findDispute!({ intent, disputeRef }), "again");
      await h.provider.findDispute!({ intent, disputeRef: "dp_unknown" });
      for (const [, , start] of h.faults) { const stop = start(); await h.provider.findDispute!({ intent, disputeRef }); stop(); }
      assert.deepEqual(h.changes(), before);
    });

    it("K18 the fee goes back for a lost dispute with nothing refunded, once, and only when the request says what it is for", async () => {
      const h = make();
      const { created, conf } = await captured(h, "k18"), intent = intentHandle(created), collected = conf.platformFeeCollectedMinor;
      const give = (totalReturnedMinor: number, key = "k18-fee", said: object = { lostDispute: true }) =>
        h.provider.returnPlatformFee({ idempotencyKey: key, intent, totalReturnedMinor, ...said } as ReturnPlatformFeeRequest);
      const untouched = h.changes();
      for (const [i, said] of [{}, { lostDispute: false }, { lostDispute: "true" }, { lostDispute: 1 }].entries()) {
        assert.deepEqual([said, ...tag(await give(700, `k18-no-${i}`, said))], [said, "failed", "illegal_state"]);
      }
      assert.deepEqual(tag(await give(collected + 1, "k18-over")), ["failed", "amount_exceeds_refundable"]);
      assert.deepEqual(h.changes(), untouched, "what is refused moves nothing");

      const first = okValue(await give(700), "fee");
      assert.deepEqual([first.platformFeeRefundedMinor, first.amountRefundedMinor, first.amountCapturedMinor], [700, 0, created.amount.amountMinor]);
      const once = h.changes();
      assert.equal(okValue(await give(700), "the same request").platformFeeRefundedMinor, 700);
      assert.equal(okValue(await give(700, "k18-fee-2"), "under another key").platformFeeRefundedMinor, 700);
      assert.equal(okValue(await give(1, "k18-fee-3"), "a smaller total").platformFeeRefundedMinor, 700);
      assert.deepEqual(h.changes(), once, "700 went back once");
      assert.equal(okValue(await h.provider.getPaymentIntent(intent), "read").platformFeeRefundedMinor, 700);
    });

    it("K19 beside a refund, only what is left of the fee goes back for the loss", async () => {
      const h = make();
      const { created, conf } = await captured(h, "k19"), intent = intentHandle(created), collected = conf.platformFeeCollectedMinor;
      const { platformFeeRefundedMinor: part } = okValue(await h.provider.refundPayment({ idempotencyKey: "k19-r1", intent, amountMinor: 2000, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false }), "refund");
      assert.ok(part > 0 && part < collected);
      const give = (totalReturnedMinor: number, key = "k19-fee") => h.provider.returnPlatformFee({ idempotencyKey: key, intent, totalReturnedMinor, lostDispute: true });
      const before = h.changes();
      assert.equal(okValue(await give(part, "k19-same"), "what is already back").platformFeeRefundedMinor, part);
      assert.deepEqual(tag(await give(collected + 1, "k19-over")), ["failed", "amount_exceeds_refundable"]);
      assert.deepEqual(h.changes(), before);
      const rest = okValue(await give(collected), "the rest");
      assert.deepEqual([rest.platformFeeRefundedMinor, rest.amountRefundedMinor], [collected, 2000]);
    });

    it("K20 one key serves a charge: asked twice for one total, it still takes a larger one later", async () => {
      const h = make();
      const { created, conf } = await captured(h, "k20"), collected = conf.platformFeeCollectedMinor;
      const give = async (totalReturnedMinor: number) => okValue(await h.provider.returnPlatformFee({ idempotencyKey: "k20-fee", intent: intentHandle(created), totalReturnedMinor, lostDispute: true }), `${totalReturnedMinor}`).platformFeeRefundedMinor;
      const back = [await give(700), await give(700), await give(900), await give(collected), await give(collected)];
      assert.deepEqual(back, [700, 700, 900, collected, collected]);
    });
  });
}
