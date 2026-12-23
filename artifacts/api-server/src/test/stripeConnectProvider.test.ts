/**
 * The Stripe Connect TEST-MODE adapter (services/payments/StripeConnectProvider.ts)
 * over a STUBBED transport (test/helpers/stripeSimulator.ts). Nothing here
 * reaches Stripe: the adapter has never spoken to it. One test sends the real
 * fetch to a server on this computer, to see what it does with a redirect.
 *
 *   SC0  the same contract suites the fake passes (K1-K20)
 *   SC1  the requests: method, path, form fields, Idempotency-Key, and
 *        Stripe-Account on every direct-charge, refund and payout call (and
 *        NOT on accounts, account links or application fees); no payer profile
 *        id is ever sent; refund_application_fee is stated both ways
 *   SC2  a LIVE key is refused before any request, even with
 *        PAYMENTS_ALLOW_LIVE="true"; an unknown prefix likewise
 *   SC3  inert without a key; without a webhook secret nothing verifies
 *   SC4  the Connect account configuration is required, with NO default:
 *        onboarding refuses while it is unset or unknown, and each choice sends
 *        its own controller fields
 *   SC5  markets: US/JP/TH documented, PH and VN not; destination charges and
 *        transfers are refused; an unmodelled event is ignored
 *   SC6  no network primitive is reached; the DEFAULT transport targets
 *        https://api.stripe.com through fetch (trapped here)
 *   SC7  the registry: `stripe` is registered UNCERTIFIED — every operation is
 *        provider_not_certified unless a certification run with a test key
 *   SC8  looking a refund up for Finance: found by its key or a named reference,
 *        every page read, what is not proven is said, and nothing is ever sent
 *   SC9  reading a dispute for Finance: every status this adapter knows and no
 *        other, the requests and their ids, whose record it is, nothing personal,
 *        and no guess where a field is missing or an answer is cut short or late
 *   SC10 the fee given back for a lost dispute: what is sent, and one step for
 *        two workers or a lost reply
 *   SC11 a Buddy payout looked up for Finance: the account first, then its payouts in
 *        every state, matched by the reference release put on them
 *   SC12 every reading is timed by Stripe's clock, so that this server's cannot make
 *        the next event look old
 *
 * Run: node --import tsx/esm --test src/test/stripeConnectProvider.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";

import {
  STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS,
  STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV,
  STRIPE_API_ORIGIN,
  createStripeConnectProvider,
  fetchStripeTransport,
  type StripeResponse,
  type StripeTransport,
} from "../services/payments/StripeConnectProvider.js";
import { intentHandle, payoutHandle, type PaymentProvider, type PaymentWebhookEvent, type RefundSnapshot } from "../services/payments/PaymentProvider.js";
import { applyPaymentEvent, emptyPaymentEventState } from "../services/payments/paymentEventFold.js";
import { resolvePaymentProvider } from "../services/payments/providerRegistry.js";
import { createStripeSimulator, type StripeSimulator } from "./helpers/stripeSimulator.js";
import { buildCharge, okValue } from "./helpers/paymentFixtures.js";
import { runDisputeContract, runPaymentProviderContract, type ContractHarness, type DisputeHarness } from "./helpers/paymentProviderContractSuite.js";

const T0 = Date.UTC(2026, 9, 5, 12, 0, 0);
const TEST_ENV = (over: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  STRIPE_SECRET_KEY: "sk_test_contract_only",
  STRIPE_WEBHOOK_SECRET: "whsec_platform_stub",
  STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub",
  [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: "express_platform_liable",
  ...over,
}) as unknown as NodeJS.ProcessEnv;

function world(env: NodeJS.ProcessEnv = TEST_ENV()) {
  let clock = T0;
  const sim = createStripeSimulator({ env, nowMs: () => clock });
  const provider = createStripeConnectProvider({ env, transport: sim.transport, nowMs: () => clock });
  return { sim, provider, tick: (ms = 1000) => { clock += ms; } };
}

async function onboard(provider: PaymentProvider, sim: StripeSimulator, key: string, country = "US", currency = "USD"): Promise<string> {
  const r = await provider.createRecipient({ idempotencyKey: key, profileId: `party-${key}`, country, entityType: "individual", settlementCurrency: currency, returnUrl: "app://ok", refreshUrl: "app://again" });
  assert.equal(r.status, "requires_action", JSON.stringify(r));
  if (r.status !== "requires_action") throw new Error("unreachable");
  return r.value.recipientRef;
}

// ── SC0 ──────────────────────────────────────────────────────────────────────
runPaymentProviderContract("stripe (stubbed transport)", (): ContractHarness => {
  const { sim, provider } = world();
  return {
    provider,
    market: { country: "US", currency: "USD" },
    newRecipient: (key, country = "US") => onboard(provider, sim, key, country),
    verify: (ref) => sim.control.verifyAccount(ref),
    pending: (ref) => sim.control.pendingAccount(ref),
    reject: (ref) => sim.control.rejectAccount(ref),
    declineNextConfirm: () => sim.control.declineNextConfirm("insufficient_funds"),
    requireActionNextConfirm: () => sim.control.requireActionNextConfirm(),
    failNext: () => sim.control.failNext(503),
    deliveries: (o) => sim.control.deliveries(o),
    sign: (raw, endpoint) => sim.control.sign(raw, endpoint),
  };
});

/** `body` with the field at `path` changed, or taken out when there is no value for it. */
function withField(body: unknown, path: readonly string[], value?: unknown): Record<string, unknown> {
  const [key, ...rest] = path as [string, ...string[]], out = { ...(body as Record<string, unknown>) };
  if (rest.length > 0) out[key] = withField(out[key], rest, value);
  else if (value === undefined) delete out[key];
  else out[key] = value;
  return out;
}

/** The three answers a dispute is read from. */
const DISPUTE = "/v1/disputes/", INTENT = "/v1/payment_intents/", FEE = "/v1/application_fees/";

runDisputeContract("stripe (stubbed transport)", (): DisputeHarness => {
  const { sim, provider } = world();
  const on = (path: string, what: string, reason: string, change: (answer: StripeResponse) => StripeResponse): DisputeHarness["faults"][number] =>
    [`${path} ${what}`, reason, () => { sim.control.changeReads(path, change); return () => sim.control.changeReads(path, null); }];
  return {
    provider,
    market: { country: "US", currency: "USD" },
    newRecipient: (key) => onboard(provider, sim, key),
    verify: (ref) => sim.control.verifyAccount(ref),
    openDispute: (intentRef, amountMinor) => sim.control.openDispute(intentRef, { amountMinor }),
    closeDispute: (ref, status) => sim.control.changeDispute(ref, { status }),
    faults: [
      ...[DISPUTE, INTENT, FEE].flatMap((path) => [
        on(path, "no answer", "provider_unreachable", () => { throw new Error("the operation timed out"); }),
        on(path, "429", "rate_limited", () => ({ status: 429, body: { error: { type: "invalid_request_error", code: "rate_limit" } } })),
        on(path, "500", "provider_unreachable", () => ({ status: 500, body: { error: { type: "api_error" } } })),
        on(path, "cut short", "provider_unreachable", () => ({ status: 200, body: null })), // what the transport makes of JSON it cannot parse
        on(path, "a list", "provider_unreachable", (a) => ({ ...a, body: [a.body] })),
      ]),
      ...[DISPUTE, INTENT].flatMap((path) => ["id", "amount", "currency", "status"].map((f) => on(path, `no ${f}`, "provider_error", (a) => ({ ...a, body: withField(a.body, [f]) })))),
      on(DISPUTE, "no payment and no charge", "provider_error", (a) => ({ ...a, body: withField(withField(a.body, ["payment_intent"]), ["charge"]) })),
      on(DISPUTE, "an amount that is text", "provider_error", (a) => ({ ...a, body: withField(a.body, ["amount"], "3000") })),
    ],
    changes: () => sim.requests.filter((r) => r.method !== "GET").length,
  };
});

// ── SC1 ──────────────────────────────────────────────────────────────────────
describe("SC1 — what is sent to Stripe", () => {
  it("a direct charge: POST /v1/payment_intents AS THE CONNECTED ACCOUNT, the caller's key, the fee and the components; no payer id", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r1");
    sim.control.verifyAccount(rec);
    const req = await buildCharge({ key: "bk-1:1", recipientRef: rec, tipMinor: 1500 });
    okValue(await provider.createPaymentIntent(req), "create");
    const r = sim.requests.at(-1)!;
    assert.equal(r.method, "POST");
    assert.equal(r.path, "/v1/payment_intents");
    assert.equal(r.headers["Stripe-Account"], rec);
    assert.equal(r.headers["Idempotency-Key"], "bk-1:1", "the caller's key, never a minted one");
    assert.equal(r.headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.match(r.headers["Authorization"] ?? "", /^Bearer sk_test_/);
    assert.equal(r.formMap["amount"], String(req.amount.amountMinor));
    assert.equal(r.formMap["currency"], "usd");
    assert.equal(r.formMap["capture_method"], "automatic");
    assert.equal(r.formMap["application_fee_amount"], String(req.platformFee.commissionMinor + req.platformFee.payerFeeMinor + req.platformFee.taxMinor));
    assert.equal(r.formMap["metadata[portava_service_minor]"], String(req.components.serviceMinor));
    assert.equal(r.formMap["metadata[portava_tip_minor]"], "1500");
    assert.equal(r.formMap["metadata[portava_commission_minor]"], String(req.platformFee.commissionMinor));
    assert.equal(r.formMap["metadata[portava_ref_id]"], req.reference.id);
    assert.ok(!JSON.stringify(sim.requests).includes(req.payerProfileId), "the payer's profile id is never sent");
    assert.deepEqual(sim.violations, []);
  });

  it("confirm, capture, cancel, read: each on the connected account; the application fee is read on the PLATFORM", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r2");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c2", recipientRef: rec, capture: "manual" })), "create");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c2-confirm", intent: intentHandle(pi), paymentMethodRef: "pm_card_visa", returnUrl: "app://back" }), "confirm");
    const confirm = sim.requests.find((x) => x.path.endsWith("/confirm"))!;
    assert.equal(confirm.path, `/v1/payment_intents/${pi.intentRef}/confirm`);
    assert.equal(confirm.formMap["payment_method"], "pm_card_visa");
    assert.equal(confirm.formMap["return_url"], "app://back");
    assert.equal(confirm.headers["Idempotency-Key"], "c2-confirm");
    okValue(await provider.capturePaymentIntent({ idempotencyKey: "c2-capture", intent: intentHandle(pi), amountMinor: "full", partial: null }), "capture");
    const capture = sim.requests.find((x) => x.path.endsWith("/capture"))!;
    assert.equal(capture.formMap["amount_to_capture"], String(pi.amount.amountMinor));
    assert.equal(capture.formMap["application_fee_amount"], String(pi.platformFee.commissionMinor + pi.platformFee.payerFeeMinor + pi.platformFee.taxMinor));
    const reads = sim.requests.filter((x) => x.method === "GET" && x.path.startsWith("/v1/payment_intents/"));
    assert.ok(reads.length > 0 && reads.every((x) => x.headers["Stripe-Account"] === rec && x.query.some(([k, v]) => k === "expand[]" && v === "latest_charge")));
    const fee = sim.requests.filter((x) => x.path.startsWith("/v1/application_fees/"));
    assert.ok(fee.length > 0 && fee.every((x) => x.headers["Stripe-Account"] === undefined), "application fees live on the platform account");
    const open = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c2b", recipientRef: rec })), "create b");
    okValue(await provider.cancelPaymentIntent({ idempotencyKey: "c2b-cancel", intent: intentHandle(open), reason: "abandoned" }), "cancel");
    const cancel = sim.requests.at(-1)!;
    assert.equal(cancel.path, `/v1/payment_intents/${open.intentRef}/cancel`);
    assert.equal(cancel.formMap["cancellation_reason"], "abandoned");
    okValue(await provider.cancelPaymentIntent({ idempotencyKey: "c2c-cancel", intent: intentHandle(okValue(await provider.createPaymentIntent(await buildCharge({ key: "c2c", recipientRef: rec })), "c")), reason: "safety" }), "cancel c");
    assert.equal(sim.requests.at(-1)!.formMap["cancellation_reason"], undefined, "a reason with no honest Stripe match is not sent");
    assert.deepEqual(sim.violations, []);
  });

  it("a refund STATES refund_application_fee, true or false, as the caller chose", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r3");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c3", recipientRef: rec })), "create");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c3-confirm", intent: intentHandle(pi), paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const kept = okValue(await provider.refundPayment({ idempotencyKey: "c3-r1", intent: intentHandle(pi), amountMinor: 1000, reason: "support_decision", refundPlatformFee: false, reverseTransfer: false }), "refund kept fee");
    assert.equal(sim.requests.filter((x) => x.path === "/v1/refunds").at(-1)!.formMap["refund_application_fee"], "false");
    assert.equal(kept.platformFeeRefundedMinor, 0);
    okValue(await provider.refundPayment({ idempotencyKey: "c3-r2", intent: intentHandle(pi), amountMinor: "full", reason: "duplicate", refundPlatformFee: true, reverseTransfer: false }), "refund with fee");
    const r = sim.requests.filter((x) => x.path === "/v1/refunds").at(-1)!;
    assert.equal(r.formMap["refund_application_fee"], "true");
    assert.equal(r.formMap["reason"], "duplicate");
    assert.equal(r.formMap["metadata[portava_refund_reason]"], "duplicate");
    assert.equal(r.formMap["amount"], undefined, "a full refund sends no amount");
    assert.equal(r.headers["Stripe-Account"], rec);
    assert.deepEqual(sim.violations, []);
  });

  it("an exact fee: refunded without its proportion, then the stated amount on the PLATFORM's application fee, and the event finds the intent", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r5");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c5", recipientRef: rec })), "create"), intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c5-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    okValue(await provider.refundPayment({ idempotencyKey: "c5-r1", intent, amountMinor: 1000, reason: "support_decision", refundPlatformFee: false, reverseTransfer: false }), "refund");
    sim.control.deliveries();
    okValue(await provider.returnPlatformFee({ idempotencyKey: "c5-r1:fee", intent, totalReturnedMinor: 137 }), "fee");
    const r = sim.requests.filter((x) => x.method === "POST").at(-1)!;
    assert.match(r.path, /^\/v1\/application_fees\/fee_[^/]+\/refunds$/);
    assert.deepEqual([r.formMap["amount"], r.headers["Stripe-Account"], r.headers["Idempotency-Key"], r.formMap["metadata[portava_refund_request]"]], ["137", undefined, "c5-r1:fee:0", "c5-r1:fee"]);
    const [event] = sim.control.deliveries();
    assert.equal(event!.endpoint, "platform", "the fee is the platform's, so the event is too");
    const e = okValue(await provider.verifyAndParseWebhook(event!), "event");
    assert.equal(e.providerEventType, "application_fee.refunded");
    assert.ok(e.body.kind === "payment_intent");
    if (e.body.kind === "payment_intent") assert.deepEqual([e.body.intent.intentRef, e.body.intent.recipientRef, e.body.intent.platformFeeRefundedMinor, e.body.intent.amountRefundedMinor], [pi.intentRef, rec, 137, 1000]);
    assert.deepEqual(sim.violations, []);
  });

  it("a lost reply is recovered once, even after Stripe has forgotten the key", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r6");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c6", recipientRef: rec })), "create"), intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c6-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const refund = { idempotencyKey: "c6-r1", intent, amountMinor: 1000, reason: "support_decision" as const, refundPlatformFee: false, reverseTransfer: false };
    const fee = { idempotencyKey: "c6-r1:fee", intent, totalReturnedMinor: 137 };
    for (const [path, ask] of [["/v1/refunds", () => provider.refundPayment(refund)], ["/refunds", () => provider.returnPlatformFee(fee)]] as const) {
      sim.control.loseReplyTo(path);
      const lost = await ask();
      assert.deepEqual([lost.status, lost.status === "unavailable" && lost.retriable], ["unavailable", true]);
      sim.control.forgetKeys();
      okValue<unknown>(await ask() as never, "asked again");
    }
    const after = okValue(await provider.getPaymentIntent(intent), "read");
    assert.deepEqual([after.amountRefundedMinor, after.platformFeeRefundedMinor], [1000, 137]);
    const other = await provider.refundPayment({ ...refund, amountMinor: 900 });
    assert.deepEqual([other.status, other.status === "failed" && other.reason], ["failed", "idempotency_conflict"], "the same request cannot become another amount");
    assert.deepEqual(sim.violations, []);
  });

  it("the time of a charge is the time its money was taken only where Stripe takes it at once: a card that was captured by itself", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "taken");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "taken", recipientRef: rec })), "create"), intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "taken-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const TAKEN = 1_780_000_000;
    const read = async (charge: object, over: object = {}) => {
      sim.control.changeReads("/v1/payment_intents/", (a) => { const body = a.body as Record<string, any>; return { ...a, body: { ...body, ...over, latest_charge: { ...body["latest_charge"], created: TAKEN, ...charge } } }; });
      return okValue(await provider.getPaymentIntent(intent), "read").capturedAt;
    };
    assert.equal(await read({}), new Date(TAKEN * 1000).toISOString());
    // A bank debit is charged when it is asked for and paid days later; a manual capture is only authorised by its charge.
    for (const type of ["us_bank_account", "a_method_of_later", null]) assert.equal(await read({ payment_method_details: { type } }), undefined, String(type));
    assert.equal(await read({ payment_method_details: null }), undefined);
    assert.equal(await read({}, { capture_method: "manual" }), undefined);
    assert.equal(await read({}, { amount_received: 0 }), undefined, "nothing was taken");
    assert.equal(await read({ created: null }), undefined);
  });

  it("what a charge was paid with: the kind, and the brand of a card, and none of the digits that Stripe says beside it", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "method");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "method", recipientRef: rec })), "create"), intent = intentHandle(pi);
    assert.equal(okValue(await provider.getPaymentIntent(intent), "before").paymentMethod, undefined);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "method-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const read = async (details: unknown, over: object = {}) => {
      sim.control.changeReads("/v1/payment_intents/", (a) => { const body = a.body as Record<string, any>; return { ...a, body: { ...body, ...over, latest_charge: { ...body["latest_charge"], payment_method_details: details } } }; });
      return okValue(await provider.getPaymentIntent(intent), "read");
    };
    const card = await read({ type: "card", card: { brand: "visa", last4: "4242", fingerprint: "synthetic" } });
    assert.deepEqual(card.paymentMethod, { kind: "card", brand: "visa" });
    assert.doesNotMatch(JSON.stringify(card), /4242|synthetic/);
    assert.deepEqual((await read({ type: "us_bank_account", us_bank_account: { last4: "6789" } })).paymentMethod, { kind: "us_bank_account", brand: null });
    for (const none of [null, { type: null }, { type: "Not A Code" }]) assert.equal((await read(none)).paymentMethod, undefined);
    assert.equal((await read({ type: "card", card: { brand: "visa" } }, { amount_received: 0 })).paymentMethod, undefined, "nothing was taken");
  });

  it("a request Stripe is still working on is not a refusal of it", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r7");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c7", recipientRef: rec })), "create"), intent = intentHandle(pi);
    sim.control.failNext(409);
    const busy = await provider.confirmPaymentIntent({ idempotencyKey: "c7-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null });
    assert.deepEqual([busy.status, busy.status === "unavailable" && busy.retriable], ["unavailable", true]);
  });

  it("an answer nobody can read is not Stripe's refusal: a 2xx with no object, a redirect and a 408 may have been carried out", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r8");
    sim.control.verifyAccount(rec);
    for (const status of [200, 204, 302, 307, 408, 500]) {
      sim.control.failNext(status);
      const r = await provider.requestPayout({ idempotencyKey: `po-${status}`, kind: "payout", recipientRef: rec, amount: { amountMinor: 700, currency: "USD" }, reference: { kind: "rab_monthly_payout", id: "p" } });
      assert.deepEqual([status, r.status, r.status === "unavailable" && [r.reason, r.retriable]], [status, "unavailable", ["provider_unreachable", true]]);
    }
    for (const [status, reason] of [[400, "invalid_request"], [403, "provider_error"]] as const) {
      sim.control.failNext(status);
      const r = await provider.requestPayout({ idempotencyKey: `po-${status}`, kind: "payout", recipientRef: rec, amount: { amountMinor: 700, currency: "USD" }, reference: { kind: "rab_monthly_payout", id: "p" } });
      assert.deepEqual([r.status, r.status === "failed" && [r.reason, r.retriable]], ["failed", [reason, false]], `a ${status} is still a refusal`);
    }
  });

  it("a redirect is not followed: what it leads to is no answer, and the request is not sent there", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === "/elsewhere") { res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { type: "invalid_request_error" } })); return; }
      res.writeHead(Number(new URL(req.url!, "http://stub").searchParams.get("status")), { location: "/elsewhere" }); res.end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const real = globalThis.fetch, origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    // The transport's own call and options, to a server on this computer.
    globalThis.fetch = (url, init) => real(String(url).replace(STRIPE_API_ORIGIN, origin), init);
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        const provider = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0, transport: (r) => fetchStripeTransport({ ...r, query: [["status", String(status)]] }) });
        const r = await provider.requestPayout({ idempotencyKey: `po-${status}`, kind: "payout", recipientRef: "acct_1", amount: { amountMinor: 700, currency: "USD" }, reference: { kind: "rab_monthly_payout", id: "p" } });
        assert.deepEqual([status, r.status, r.status === "unavailable" && r.reason, seen.splice(0)], [status, "unavailable", "provider_unreachable", [`POST /v1/payouts?status=${status}`]]);
      }
    } finally {
      globalThis.fetch = real;
      await new Promise((done) => server.close(done));
    }
  });

  it("a refund carries the time Stripe said so: an event sent while its charge was read again is news, one from before it was looked up is not", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r10");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c10", recipientRef: rec })), "create"), intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c10-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
    const ask = async (now: number) => {
      const p = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => now, transport: async (r) => {
        const answer = { ...await sim.transport(r), date: new Date(now).toUTCString() };
        return r.method === "POST" && r.path === "/v1/refunds" ? { ...answer, body: { ...(answer.body as object), created: T0 / 1000 + 5, status: "pending" } } : answer;
      } });
      return okValue(await p.refundPayment({ idempotencyKey: "c10-r1", intent, amountMinor: 1000, reason: "support_decision", refundPlatformFee: false, reverseTransfer: false }), "refund");
    };
    /** Whether an event Stripe sent at `when`, saying `state`, replaces what is held. */
    const replaces = (held: RefundSnapshot, state: RefundSnapshot["state"], when: string) => {
      const event = (refund: RefundSnapshot): PaymentWebhookEvent => ({ provider: "stripe", providerEventId: refund.state + refund.updatedAt, endpoint: "connect", providerEventType: "refund.updated", livemode: false, occurredAt: refund.updatedAt, accountRef: rec, body: { kind: "refund", refund } });
      return applyPaymentEvent(applyPaymentEvent(emptyPaymentEventState(), event(held)).state, event({ ...held, state, updatedAt: when })).outcome === "applied";
    };
    const made = await ask(T0 + 60_000);
    assert.deepEqual([made.state, made.updatedAt, replaces(made, "succeeded", at(5)), replaces(made, "failed", at(6))], ["pending", at(5), true, true]);
    const found = await ask(T0 + 10_800_250); // three hours later: found by its key, and Stripe says it succeeded
    assert.deepEqual([found.refundRef === made.refundRef, found.state, found.updatedAt], [true, "succeeded", at(10_800)]);
    assert.deepEqual([replaces(found, "pending", at(65)), replaces(found, "failed", at(10_801))], [false, true], "an event from before the look-up, delivered late, is old");
  });

  it("a refund lookup that crosses the send cutoff cannot start another refund", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "cutoff");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "cutoff-charge", recipientRef: rec })), "create");
    const intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "cutoff-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const original = { intent, amountMinor: 100, reason: "support_decision" as const, refundPlatformFee: false, reverseTransfer: false };
    okValue(await provider.refundPayment({ ...original, idempotencyKey: "other" }), "existing refund");
    for (const created of [new Date(T0).toISOString(), "invalid"]) {
      let now = T0 + 23 * 3_600_000 - 1;
      const p = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => now, transport: async r => {
        if (r.method === "GET" && r.path === "/v1/refunds" && created !== "invalid") now++;
        return sim.transport(r);
      } });
      const result = await p.refundPayment({ ...original, idempotencyKey: "unanswered", firstSentAt: created });
      assert.equal(result.status, "unavailable");
    }
    assert.equal(sim.requests.filter(r => r.method === "POST" && r.path === "/v1/refunds").length, 1);
  });

  it("once a refund was made, nothing read afterwards can call it refused", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r9");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c9", recipientRef: rec })), "create"), intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c9-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const request = { idempotencyKey: "c9-r1", intent, amountMinor: 1000, reason: "support_decision" as const, refundPlatformFee: false, reverseTransfer: false };
    // The second time the refund is found by its request, not made again: the same holds.
    for (const how of ["made", "found"]) {
      let reads = 0;
      const p = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0, transport: async (r) => {
        if (r.method === "GET" && r.path.startsWith("/v1/payment_intents/") && ++reads === 2) return { status: 403, body: { error: { type: "invalid_request_error" } } };
        return sim.transport(r);
      } });
      const r = await p.refundPayment(request);
      assert.deepEqual([how, r.status, r.status === "unavailable" && [r.reason, r.retriable]], [how, "unavailable", ["provider_unreachable", true]]);
    }
    assert.equal(sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/refunds").length, 1);
    assert.equal(okValue(await provider.refundPayment(request), "asked again").amount.amountMinor, 1000);
  });

  it("a payout: POST /v1/payouts as the connected account, with the caller's key and the platform's reference", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "r4");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "c4", recipientRef: rec })), "create");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "c4-confirm", intent: intentHandle(pi), paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const po = okValue(await provider.requestPayout({ idempotencyKey: "rab-payout:p1", kind: "payout", recipientRef: rec, amount: { amountMinor: 700, currency: "USD" }, reference: { kind: "rab_monthly_payout", id: "p1" } }), "payout");
    const r = sim.requests.at(-1)!;
    assert.equal(r.path, "/v1/payouts");
    assert.equal(r.headers["Stripe-Account"], rec);
    assert.equal(r.headers["Idempotency-Key"], "rab-payout:p1");
    assert.deepEqual([r.formMap["amount"], r.formMap["currency"], r.formMap["metadata[portava_ref_id]"]], ["700", "usd", "p1"]);
    okValue(await provider.reverseOrHoldPayout({ idempotencyKey: "rab-payout:p1:cancel", payout: payoutHandle(po), action: "reverse", amountMinor: "full" }), "cancel");
    assert.equal(sim.requests.at(-1)!.path, `/v1/payouts/${po.payoutRef}/cancel`);
    assert.deepEqual(sim.violations, []);
  });
});

// ── SC2 / SC3 ────────────────────────────────────────────────────────────────
describe("SC2/SC3 — test keys only, and nothing without a key", () => {
  const sentNothing = () => {
    let calls = 0;
    const transport: StripeTransport = async () => { calls += 1; return { status: 500, body: null }; };
    return { transport, calls: () => calls };
  };

  for (const [label, over] of [
    ["a live key", { STRIPE_SECRET_KEY: "sk_live_x" }],
    ["a live key with PAYMENTS_ALLOW_LIVE=\"true\"", { STRIPE_SECRET_KEY: "sk_live_x", PAYMENTS_ALLOW_LIVE: "true" }],
    ["a live restricted key", { STRIPE_SECRET_KEY: "rk_live_x", PAYMENTS_ALLOW_LIVE: "true" }],
  ] as const) {
    it(`${label} is refused before any request (live_key_not_allowed)`, async () => {
      const t = sentNothing();
      const p = createStripeConnectProvider({ env: TEST_ENV(over), transport: t.transport });
      const r = await p.validateRecipient("acct_x");
      assert.equal(r.status, "unavailable");
      if (r.status === "unavailable") assert.equal(r.reason, "live_key_not_allowed");
      assert.equal(t.calls(), 0);
    });
  }

  it("an unrecognised key prefix is refused before any request", async () => {
    const t = sentNothing();
    const r = await createStripeConnectProvider({ env: TEST_ENV({ STRIPE_SECRET_KEY: "pk_test_publishable" }), transport: t.transport }).validateRecipient("acct_x");
    assert.equal(r.status, "unavailable");
    if (r.status === "unavailable") assert.equal(r.reason, "unknown_key_prefix");
    assert.equal(t.calls(), 0);
  });

  it("without a key every operation answers key_absent and sends nothing", async () => {
    const t = sentNothing();
    const env = TEST_ENV();
    delete (env as Record<string, unknown>)["STRIPE_SECRET_KEY"];
    const p = createStripeConnectProvider({ env, transport: t.transport });
    const results = [
      await p.createPaymentIntent(await buildCharge({ key: "x", recipientRef: "acct_x" })),
      await p.getPaymentIntent({ intentRef: "pi_x", chargeModel: "direct", recipientRef: "acct_x" }),
      await p.createRecipient({ idempotencyKey: "x", profileId: "p", country: "US", entityType: "individual", settlementCurrency: "USD", returnUrl: "a://b", refreshUrl: "a://c" }),
      await p.validateRecipient("acct_x"),
      await p.requestPayout({ idempotencyKey: "x", kind: "payout", recipientRef: "acct_x", amount: { amountMinor: 1, currency: "USD" }, reference: { kind: "k", id: "i" } }),
    ];
    for (const r of results) {
      assert.equal(r.status, "unavailable", JSON.stringify(r));
      if (r.status === "unavailable") assert.equal(r.reason, "key_absent");
    }
    assert.equal(t.calls(), 0);
  });

  it("without the endpoint's webhook secret nothing verifies (webhook_secret_not_configured)", async () => {
    const env = TEST_ENV();
    delete (env as Record<string, unknown>)["STRIPE_CONNECT_WEBHOOK_SECRET"];
    const { sim, provider } = world(env);
    const d = sim.control.sign(JSON.stringify({ id: "evt_1", type: "account.updated", created: 1, livemode: false, account: "acct_1", data: { object: {} } }), "connect");
    const r = await provider.verifyAndParseWebhook(d);
    assert.equal(r.status, "unavailable");
    if (r.status === "unavailable") assert.equal(r.reason, "webhook_secret_not_configured");
  });
});

// ── SC4 ──────────────────────────────────────────────────────────────────────
describe("SC4 — the Connect account configuration is required and has no default", () => {
  for (const value of ["", "standard", "express", "EXPRESS_PLATFORM_LIABLE"]) {
    it(`unset or unknown (${JSON.stringify(value)}): onboarding refuses, naming the setting, and sends nothing`, async () => {
      const env = TEST_ENV({ [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: value });
      const { sim, provider } = world(env);
      const r = await provider.createRecipient({ idempotencyKey: "k", profileId: "p", country: "US", entityType: "individual", settlementCurrency: "USD", returnUrl: "a://b", refreshUrl: "a://c" });
      assert.equal(r.status, "unavailable", JSON.stringify(r));
      if (r.status === "unavailable") {
        assert.equal(r.reason, "capability_not_supported");
        assert.match(r.detail, new RegExp(STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV));
        assert.match(r.detail, /no default/);
      }
      const l = await provider.createRecipientOnboardingLink({ idempotencyKey: "k2", recipientRef: "acct_1", returnUrl: "a://b", refreshUrl: "a://c" });
      assert.equal(l.status, "unavailable");
      assert.equal(sim.requests.length, 0);
    });
  }

  for (const [name, c] of Object.entries(STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS)) {
    it(`${name}: POST /v1/accounts sends exactly its controller fields, on the platform, with no name or email`, async () => {
      const { sim, provider } = world(TEST_ENV({ [STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV]: name }));
      await onboard(provider, sim, `cfg-${name}`);
      const r = sim.requests.find((x) => x.path === "/v1/accounts")!;
      assert.equal(r.headers["Stripe-Account"], undefined);
      assert.equal(r.formMap["controller[fees][payer]"], c.feesPayer);
      assert.equal(r.formMap["controller[losses][payments]"], c.lossesPayments);
      assert.equal(r.formMap["controller[stripe_dashboard][type]"], c.dashboard);
      assert.equal(r.formMap["capabilities[card_payments][requested]"], "true");
      assert.equal(r.formMap["metadata[portava_ref]"], `party-cfg-${name}`);
      assert.ok(!Object.keys(r.formMap).some((k) => /email|name|phone|dob|address/.test(k)), Object.keys(r.formMap).join(","));
      assert.deepEqual(sim.violations, []);
    });
  }
});

// ── SC5 ──────────────────────────────────────────────────────────────────────
describe("SC5 — markets, models and events this adapter does not serve", () => {
  it("US, JP and TH are documented (stripe.com/global, 2026-10-05); PH and VN are not — Manila and Da Nang cannot be served by direct charges", () => {
    const { provider } = world();
    for (const [c, cur] of [["US", "USD"], ["JP", "JPY"], ["TH", "THB"]] as const) {
      assert.equal(provider.marketSupport({ recipientCountry: c, presentmentCurrency: cur }).supported, true, c);
      assert.equal(provider.marketSupport({ recipientCountry: c, presentmentCurrency: "EUR" }).supported, false, `${c}: no conversion is modelled`);
    }
    for (const c of ["PH", "VN", "BR"]) assert.equal(provider.marketSupport({ recipientCountry: c }).supported, false, c);
  });

  it("a destination charge and a transfer are refused; a payout hold is not a Stripe operation", async () => {
    const { provider } = world();
    const d = await provider.createPaymentIntent(await buildCharge({ key: "d", recipientRef: "acct_1", chargeModel: "destination" }));
    assert.equal(d.status, "unavailable");
    if (d.status === "unavailable") assert.equal(d.reason, "charge_model_not_supported");
    const t = await provider.requestPayout({ idempotencyKey: "t", kind: "transfer", recipientRef: "acct_1", amount: { amountMinor: 1, currency: "USD" }, reference: { kind: "k", id: "i" } });
    assert.equal(t.status, "unavailable");
    assert.equal(provider.capabilities().transfers, false);
    assert.equal(provider.capabilities().payoutHold, false);
    assert.deepEqual(provider.capabilities().chargeModels, ["direct"]);
  });

  it("a verified event this contract does not model is acknowledged as ignored", async () => {
    const { sim, provider } = world();
    const d = sim.control.sign(JSON.stringify({ id: "evt_x", object: "event", type: "customer.created", created: 1_700_000_000, livemode: false, data: { object: { id: "cus_1" } } }), "platform");
    const e = okValue(await provider.verifyAndParseWebhook(d), "ignored");
    assert.equal(e.body.kind, "ignored");
  });

  it("charge.refund.updated is about the refund, not its charge: a refund that failed is heard as failed", async () => {
    const { sim, provider, recipient, intent } = await chargedFor("cru");
    const { refundRef } = okValue(await provider.refundPayment({ idempotencyKey: "cru-r", intent, amountMinor: 1100, reason: "support_decision", refundPlatformFee: false, reverseTransfer: false }), "refund");
    sim.control.deliveries();
    sim.control.settleRefund(refundRef, "failed");
    sim.control.refundByHand(intent.intentRef, 200);
    const [failed, , charge] = sim.control.deliveries();
    const hear = async (d: typeof failed) => okValue(await provider.verifyAndParseWebhook(d!), "event").body;
    const e = await hear(sim.control.sign(JSON.stringify({ ...JSON.parse(failed!.rawBody), type: "charge.refund.updated" }), "connect"));
    assert.deepEqual(e.kind === "refund" && [e.refund.refundRef, e.refund.state, e.refund.amount.amountMinor, e.refund.recipientRef], [refundRef, "failed", 1100, recipient], e.kind);
    const c = await hear(charge);
    assert.deepEqual(c.kind === "payment_intent" && [c.intent.intentRef, c.intent.amountRefundedMinor], [intent.intentRef, 200], "charge.refunded still is about the charge");
  });

  it("a dispute on the connected account is reported", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "rd");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "cd", recipientRef: rec })), "create");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "cd-c", intent: intentHandle(pi), paymentMethodRef: "pm", returnUrl: null }), "confirm");
    sim.control.deliveries();
    sim.control.openDispute(pi.intentRef);
    const [d] = sim.control.deliveries();
    const e = okValue(await provider.verifyAndParseWebhook(d!), "dispute");
    assert.equal(e.body.kind, "dispute");
    if (e.body.kind === "dispute") {
      assert.equal(e.body.dispute.intentRef, pi.intentRef);
      assert.equal(e.body.dispute.state, "needs_response");
      assert.equal(e.body.dispute.recipientRef, rec);
    }
  });

  /** A dispute event of a charge of this platform's, its object changed and signed again. */
  async function disputeEvent(key: string) {
    const c = await chargedFor(key);
    c.sim.control.deliveries();
    const disputeRef = c.sim.control.openDispute(c.intent.intentRef, { amountMinor: 1200 }), [d] = c.sim.control.deliveries();
    const hear = async (change: Record<string, unknown>, event: Record<string, unknown> = {}) => {
      const e = JSON.parse(d!.rawBody);
      return c.provider.verifyAndParseWebhook(c.sim.control.sign(JSON.stringify({ ...e, ...event, data: { object: { ...e.data.object, ...change } } }), event["account"] === null ? "platform" : "connect"));
    };
    return { ...c, disputeRef, hear, said: async (change: Record<string, unknown>) => okValue(await hear(change), JSON.stringify(change)).body };
  }

  it("a dispute that cannot be read in full is reported with what it does say, under every event name, and is never ignored", async () => {
    const { intent, recipient, disputeRef, hear, said } = await disputeEvent("unread");
    const known = { unreadable: true, disputeRef, intentRef: intent.intentRef, recipientRef: recipient, state: "needs_response", amountMinor: 1200, currency: "USD", livemode: false };
    for (const [change, unknown] of [
      ...["prevented", "charge_refunded", "LOST", "", null, 4].map((status) => [{ status }, { state: null }]),
      ...[null, "1200", -1, 12.5].map((amount) => [{ amount }, { amountMinor: null }]),
      ...[null, "", "us", "dollars", 840].map((currency) => [{ currency }, { currency: null }]),
      [{ status: "prevented", amount: null, currency: null }, { state: null, amountMinor: null, currency: null }],
      [{ status: "lost", amount: undefined }, { state: "lost", amountMinor: null }],
    ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
      const body = await said(change);
      const { updatedAt, ...dispute } = body.kind === "dispute_unreadable" ? body.dispute : assert.fail(`${JSON.stringify(change)}: ${JSON.stringify(body)}`);
      assert.deepEqual([dispute, Number.isFinite(Date.parse(updatedAt))], [{ ...known, ...unknown }, true], JSON.stringify(change));
    }
    for (const type of ["created", "updated", "closed", "funds_withdrawn", "funds_reinstated"])
      assert.equal(okValue(await hear({ status: "prevented" }, { type: `charge.dispute.${type}` }), type).body.kind, "dispute_unreadable", type);
  });

  it("a dispute that leaves its intent out is found by its charge. One that names neither, or a charge that cannot be read, is asked for again", async () => {
    const { sim, provider, intent, recipient, disputeRef, hear, said } = await disputeEvent("by_charge"), from = sim.requests.length;
    const whole = await said({ payment_intent: null });
    assert.deepEqual([whole.kind, whole.kind === "dispute" && [whole.dispute.intentRef, whole.dispute.state, whole.dispute.amount]], ["dispute", [intent.intentRef, "needs_response", { amountMinor: 1200, currency: "USD" }]]);
    assert.deepEqual(sim.requests.slice(from).map((r) => [r.method, r.path.replace(/ch_.*/, "ch"), r.headers["Stripe-Account"]]), [["GET", "/v1/charges/ch", recipient]]);
    assert.equal((await said({ payment_intent: null, status: "prevented" })).kind, "dispute_unreadable");
    sim.control.changeDispute(disputeRef, { payment_intent: null });
    assert.equal(okValue(await provider.findDispute!({ intent, disputeRef }), "reading").dispute.intentRef, intent.intentRef, "Finance can read it as well");

    // The webhook worker answers `provider_error` with 503, so Stripe sends the event again.
    const again = async (change: Record<string, unknown>) => { const r = await hear(change); return [r.status, r.status === "failed" && r.reason]; };
    for (const change of [{ payment_intent: null, charge: null }, { id: null }, { payment_intent: null, charge: "ch_unknown" }]) assert.deepEqual(await again(change), ["failed", "provider_error"], JSON.stringify(change));
    sim.control.failNext(503);
    assert.deepEqual(await again({ payment_intent: null }), ["failed", "provider_error"]);
    for (const patch of [{ id: "ch_other" }, { payment_intent: undefined }, { payment_intent: "" }]) {
      sim.control.changeReads("/v1/charges/", (a) => ({ ...a, body: { ...(a.body as object), ...patch } }));
      assert.deepEqual(await again({ payment_intent: null }), ["failed", "provider_error"]);
    }
    // Only what this platform cannot have made is left alone: a charge without an intent, or one on no Buddy's account.
    sim.control.changeReads("/v1/charges/", (a) => ({ ...a, body: { ...(a.body as object), payment_intent: null } }));
    assert.equal((await said({ payment_intent: null })).kind, "ignored");
    assert.deepEqual(await provider.findDispute!({ intent, disputeRef }).then((r) => [r.status, r.status === "failed" && r.reason]), ["failed", "not_found"]);
    assert.equal(okValue(await hear({ payment_intent: null }, { account: null }), "platform").body.kind, "ignored");
    assert.deepEqual(sim.violations, []);
  });
});

// ── SC6 ──────────────────────────────────────────────────────────────────────
describe("SC6 — no socket is opened; the default transport is fetch to api.stripe.com", () => {
  const reached: string[] = [];
  const fetchCalls: Array<{ url: string; method: string; hasAuth: boolean }> = [];
  const saved: Array<[any, string, any]> = [];
  function trap(obj: any, key: string, label: string) {
    saved.push([obj, key, obj[key]]);
    obj[key] = (..._a: unknown[]) => { reached.push(label); throw new Error(`network primitive reached: ${label}`); };
  }
  before(() => {
    saved.push([globalThis, "fetch", globalThis.fetch]);
    (globalThis as any).fetch = async (url: string, init: { method: string; headers: Record<string, string> }) => {
      fetchCalls.push({ url: String(url), method: init.method, hasAuth: /^Bearer sk_test_/.test(init.headers["Authorization"] ?? "") });
      throw new Error("trapped fetch");
    };
    trap(http, "request", "http.request"); trap(https, "request", "https.request");
    trap(net, "connect", "net.connect"); trap(tls, "connect", "tls.connect"); trap(dns, "lookup", "dns.lookup");
  });
  after(() => { for (const [o, k, v] of saved.reverse()) o[k] = v; });

  it("a whole flow over the stub reaches no network primitive", async () => {
    const { sim, provider } = world();
    const rec = await onboard(provider, sim, "n1");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "n1", recipientRef: rec })), "create");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "n1-c", intent: intentHandle(pi), paymentMethodRef: "pm", returnUrl: null }), "confirm");
    for (const d of sim.control.deliveries()) okValue(await provider.verifyAndParseWebhook(d), "event");
    assert.deepEqual(reached, []);
    assert.deepEqual(fetchCalls, []);
  });

  it("with no transport injected, the adapter calls fetch on https://api.stripe.com with the test key, and an unreachable Stripe is a retriable unavailable", async () => {
    const p = createStripeConnectProvider({ env: TEST_ENV() });
    const r = await p.validateRecipient("acct_123");
    assert.equal(r.status, "unavailable");
    if (r.status === "unavailable") { assert.equal(r.reason, "provider_unreachable"); assert.equal(r.retriable, true); }
    assert.deepEqual(fetchCalls, [{ url: "https://api.stripe.com/v1/accounts/acct_123", method: "GET", hasAuth: true }]);
  });
});

// ── SC7 ──────────────────────────────────────────────────────────────────────
describe("SC7 — registered, UNCERTIFIED: no route can reach it", () => {
  const env = (over: Record<string, string> = {}) => ({ ...TEST_ENV(), PAYMENT_PROVIDER: "stripe", ...over }) as unknown as NodeJS.ProcessEnv;

  it("PAYMENT_PROVIDER=stripe with a test key resolves to provider_not_certified", () => {
    const r = resolvePaymentProvider(env());
    assert.equal(r.ok, false);
    if (!r.ok) { assert.equal(r.kind, "adapter"); assert.equal(r.reason, "provider_not_certified"); }
  });

  it("a certification run with a TEST key gets the guarded adapter; with a live key it is refused", () => {
    const run = resolvePaymentProvider(env(), undefined, { certificationRun: true });
    assert.equal(run.ok, true);
    if (run.ok) { assert.equal(run.kind, "adapter"); assert.equal(run.certified, false); assert.equal(run.provider.id, "stripe"); }
    const live = resolvePaymentProvider(env({ STRIPE_SECRET_KEY: "sk_live_x", PAYMENTS_ALLOW_LIVE: "true" }), undefined, { certificationRun: true });
    assert.equal(live.ok, false);
  });
});

// ── SC8 ──────────────────────────────────────────────────────────────
describe("SC8 — looking a refund up", () => {
  async function charged(key: string) {
    const w = world(), recipient = await onboard(w.provider, w.sim, key);
    w.sim.control.verifyAccount(recipient);
    const pi = okValue(await w.provider.createPaymentIntent(await buildCharge({ key, recipientRef: recipient })), "create");
    const intent = intentHandle(pi);
    okValue(await w.provider.confirmPaymentIntent({ idempotencyKey: `${key}-c`, intent, paymentMethodRef: "pm", returnUrl: null }), "confirm");
    const refund = (requestKey: string, amountMinor: number) => w.provider.refundPayment({
      idempotencyKey: requestKey, intent, amountMinor, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false });
    const find = async (requestKey: string, refundRef: string | null = null) => okValue(await w.provider.findRefund!({ intent, requestKey, refundRef }), "find");
    return { ...w, recipient, intent, refund, find };
  }

  it("finds the refund by the key it was asked under, with what the charge says and Stripe's own request ids", async () => {
    const c = await charged("f1");
    const made = okValue(await c.refund("key-a", 100), "refund") as RefundSnapshot;
    okValue(await c.refund("key-b", 200), "refund");
    const from = c.sim.requests.length;
    const found = await c.find("key-a");
    assert.equal(found.refund?.refundRef, made.refundRef);
    assert.deepEqual([found.seen.map((r) => [r.requestKey, r.amount.amountMinor]), found.complete, found.intent.amountRefundedMinor], [[["key-b", 200], ["key-a", 100]], true, 300]);
    assert.ok(found.requestIds.length >= 2);
    const sent = c.sim.requests.slice(from);
    assert.ok(sent.every((r) => r.method === "GET"), "a look-up sends nothing");
    assert.ok(sent.filter((r) => r.path.startsWith("/v1/refunds")).every((r) => r.headers["Stripe-Account"] === c.recipient), "on the Buddy's account");
  });

  it("a refund made by hand is found only by the reference a person names, and one that is not there is not found", async () => {
    const c = await charged("f2");
    const byHand = c.sim.control.refundByHand(c.intent.intentRef, 150);
    assert.equal((await c.find("key-a")).refund, null);
    const named = await c.find("key-a", byHand);
    assert.deepEqual([named.refund?.refundRef, named.seen.map((r) => r.requestKey)], [byHand, [null]]);
    assert.equal((await c.find("key-a", "re_unknown")).refund, null);
  });

  it("reads every page, and says so when it could not read them all", async () => {
    const c = await charged("f3");
    const first = okValue(await c.refund("key-first", 1), "refund") as RefundSnapshot;
    for (let i = 0; i < 230; i++) c.sim.control.refundByHand(c.intent.intentRef, 1);
    const all = await c.find("key-first");
    assert.deepEqual([all.refund?.refundRef, all.seen.length, all.complete], [first.refundRef, 231, true]);
    for (let i = 0; i < 800; i++) c.sim.control.refundByHand(c.intent.intentRef, 1);
    const cut = await c.find("key-first");
    assert.deepEqual([cut.refund, cut.complete], [null, false], "missing from an unfinished list proves nothing");
  });

  it("an answer that is not a refund list, or a Stripe that cannot be reached, settles nothing", async () => {
    const c = await charged("f4");
    c.sim.control.failNext(503);
    assert.equal((await c.provider.findRefund!({ intent: c.intent, requestKey: "key-a", refundRef: null })).status, "unavailable");
    for (const body of [{ data: [] }, { has_more: false }, { data: [], has_more: true }, { data: [{ id: "re_1", object: "refund" }], has_more: false }]) {
      const odd = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0, transport: async (r) => r.path.startsWith("/v1/refunds") ? { status: 200, body } : c.sim.transport(r) });
      assert.notEqual((await odd.findRefund!({ intent: c.intent, requestKey: "key-a", refundRef: null })).status, "ok", JSON.stringify(body));
    }
  });
});

// ── SC9 / SC10 ───────────────────────────────────────────────────────────────
/** A captured charge of 11,000 with a fee of 2,000 on a Buddy's own account. */
async function chargedFor(key: string) {
  const w = world(), recipient = await onboard(w.provider, w.sim, key);
  w.sim.control.verifyAccount(recipient);
  const intent = intentHandle(okValue(await w.provider.createPaymentIntent(await buildCharge({ key, recipientRef: recipient })), "create"));
  okValue(await w.provider.confirmPaymentIntent({ idempotencyKey: `${key}-c`, intent, paymentMethodRef: "pm", returnUrl: null }), "confirm");
  return { ...w, recipient, intent };
}

describe("SC9 — reading a dispute", () => {
  it("every status this adapter knows has its state, and any other is refused, not guessed", async () => {
    const { sim, provider, intent } = await chargedFor("d1");
    const read = async (status: unknown) => {
      const disputeRef = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 });
      sim.control.changeDispute(disputeRef, { status });
      const r = await provider.findDispute!({ intent, disputeRef });
      return r.status === "ok" ? r.value.dispute.state : `${r.status}/${r.reason}`;
    };
    const states = { appeal_needs_response: "needs_response", appeal_under_review: "under_review", needs_response: "needs_response", under_review: "under_review", won: "won", lost: "lost", warning_needs_response: "needs_response", warning_under_review: "under_review", warning_closed: "won" };
    for (const [status, state] of Object.entries(states)) assert.deepEqual([status, await read(status)], [status, state]);
    for (const status of ["prevented", "charge_refunded", "closed", "LOST", "", null, 4]) assert.deepEqual([status, await read(status)], [status, "failed/provider_error"]);
  });

  it("appeal notices keep the dispute open and unreadable losses require matching account evidence", async () => {
    const { sim, provider, intent, recipient } = await chargedFor("dispute_missing_facts");
    sim.control.deliveries();
    const ref = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 });
    const event = JSON.parse(sim.control.deliveries()[0]!.rawBody);
    const hear = (fields: Record<string, unknown>) => provider.verifyAndParseWebhook(sim.control.sign(
      JSON.stringify({ ...event, data: { object: { ...event.data.object, ...fields } } }), "connect"));
    for (const [status, state] of [["appeal_needs_response", "needs_response"], ["appeal_under_review", "under_review"]]) {
      const { body } = okValue(await hear({ status }), "appeal");
      assert.equal(body.kind === "dispute" && body.dispute.state, state);
    }
    sim.control.changeDispute(ref, { status: "lost" });
    for (const amount of [undefined, null, -1, 0, 1.5, "1200", 1e15]) {
      const { body } = okValue(await hear({ status: "lost", amount }), "recovered loss");
      assert.deepEqual(body.kind === "dispute" && [body.dispute.disputeRef, body.dispute.amount.amountMinor, body.dispute.state], [ref, 1200, "lost"]);
      assert.equal(sim.requests.at(-1)?.headers["Stripe-Account"], recipient);
    }
    for (const patch of [{ amount: null }, { currency: "?" }, { status: "won" }, { livemode: true }, { id: "dp_elsewhere" }, { payment_intent: "pi_elsewhere" }]) {
      sim.control.changeReads(DISPUTE, (a) => ({ ...a, body: { ...(a.body as Record<string, unknown>), ...patch } }));
      const r = await hear({ status: "lost", amount: null });
      const held = okValue(r, "unresolved loss").body;
      assert.equal(held.kind, "dispute_unreadable");
      if (held.kind === "dispute_unreadable") assert.equal(held.dispute.amountMinor, null);
    }
    sim.control.changeReads(DISPUTE, null);
    assert.equal(okValue(await hear({ status: "unrecognised" }), "unknown state").body.kind, "dispute_unreadable");
  });

  it("three reads: the dispute and its charge on the Buddy's account, the fee on the platform's, and the ids Stripe gave them", async () => {
    const { sim, recipient, intent } = await chargedFor("d2");
    const disputeRef = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 }), from = sim.requests.length, given: string[] = [];
    const provider = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0 + 250, transport: async (r) => { const a = await sim.transport(r); given.push(a.requestId!); return a; } });
    const reading = okValue(await provider.findDispute!({ intent, disputeRef }), "reading");
    const sent = sim.requests.slice(from);
    assert.deepEqual(sent.map((r) => [r.method, r.path.replace(/fee_.*/, "fee"), r.headers["Stripe-Account"]]), [
      ["GET", `/v1/disputes/${disputeRef}`, recipient], ["GET", `/v1/payment_intents/${intent.intentRef}`, recipient], ["GET", "/v1/application_fees/fee", undefined],
    ]);
    assert.ok(sent.every((r) => r.form.length === 0 && r.headers["Idempotency-Key"] === undefined));
    assert.deepEqual([reading.requestIds, reading.checkedAt], [given, new Date(T0).toISOString()], "timed in whole seconds, as Stripe times its events");
    assert.deepEqual(sim.violations, []);
    for (const requestId of [null, undefined, "", "req 1\nX-Other: 1"]) {
      sim.control.changeReads(DISPUTE, (a) => ({ ...a, requestId }));
      const r = okValue(await createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0, transport: sim.transport }).findDispute!({ intent, disputeRef }), "reading");
      assert.equal(r.requestIds.length, 2, "an id that did not come, or is not one, is left out");
    }
  });

  it("it is asked for by one reference on one account, and said to be what Stripe answered: its own reference, and live when it is", async () => {
    const { sim, provider, intent } = await chargedFor("d6");
    const disputeRef = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 }), from = sim.requests.length;
    for (const over of [{ recipientRef: null }, { chargeModel: "platform" as const }]) {
      const r = await provider.findDispute!({ intent: { ...intent, ...over }, disputeRef });
      assert.deepEqual([r.status, r.status === "unavailable" && r.reason], ["unavailable", "charge_model_not_supported"]);
    }
    assert.equal(sim.requests.length, from, "nothing is asked without a Buddy's account");
    const path = await provider.findDispute!({ intent, disputeRef: "../refunds?limit=1" });
    assert.deepEqual([path.status, sim.requests.slice(from).map((r) => r.path)], ["failed", [`${DISPUTE}..%2Frefunds%3Flimit%3D1`]], "a reference cannot name another page");
    sim.control.changeReads(DISPUTE, (a) => ({ ...a, body: withField(a.body, ["livemode"], true) }));
    assert.equal(okValue(await provider.findDispute!({ intent, disputeRef }), "live").dispute.livemode, true);
    sim.control.changeReads(DISPUTE, (a) => ({ ...a, body: withField(a.body, ["id"], "dp_other") }));
    const other = await provider.findDispute!({ intent, disputeRef });
    assert.notEqual(other.status === "ok" && other.value.dispute.disputeRef, disputeRef, "another dispute's record is not passed off as this one's");
  });

  it("nothing personal is read: not from the evidence, the card, the charge, a reason in words or Stripe's own message", async () => {
    const { sim, provider, intent } = await chargedFor("d3");
    const disputeRef = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 });
    sim.control.changeDispute(disputeRef, { reason: "Sim Cardholder says it was not them", metadata: { note: "Sim Cardholder" } });
    const personal = { name: "Sim Cardholder", email: "cardholder@example.invalid" };
    sim.control.changeReads(INTENT, (a) => ({ ...a, body: withField(withField(withField(a.body, ["receipt_email"], personal.email), ["shipping"], personal), ["latest_charge", "billing_details"], personal) }));
    const held = JSON.stringify((await sim.transport({ method: "GET", path: `${DISPUTE}${disputeRef}`, query: [], form: [], headers: { Authorization: "Bearer sk_test_x", "Stripe-Account": intent.recipientRef! } })).body);
    const words = ["Sim Cardholder", "cardholder@example.invalid", "192.0.2.7", "1 Simulated Street", "visa", "10.4"];
    assert.ok(words.every((x) => held.includes(x)), "Stripe's record has them all");
    const clean = (v: unknown) => assert.deepEqual(words.filter((x) => JSON.stringify(v).includes(x)), []);
    const reading = okValue(await provider.findDispute!({ intent, disputeRef }), "reading");
    clean(reading);
    assert.deepEqual(Object.keys(reading.dispute).sort(), ["amount", "disputeRef", "intentRef", "livemode", "reasonCode", "recipientRef", "state", "updatedAt"]);
    assert.equal(reading.dispute.reasonCode, "unknown");
    sim.control.changeDispute(disputeRef, { status: "Sim Cardholder" });
    clean(await provider.findDispute!({ intent, disputeRef }));
    sim.control.changeReads(DISPUTE, () => ({ status: 400, body: { error: { type: "invalid_request_error", code: "Sim Cardholder", message: "cardholder@example.invalid" } } }));
    clean(await provider.findDispute!({ intent, disputeRef }));
  });

  it("a charge read without one of its figures is refused: a missing figure is not zero", async () => {
    const { sim, provider, intent } = await chargedFor("d4");
    okValue(await provider.refundPayment({ idempotencyKey: "d4-r", intent, amountMinor: 1000, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false }), "refund");
    const disputeRef = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 }), guessed: string[] = [];
    for (const [path, field, value] of [
      [INTENT, ["amount_received"]], [INTENT, ["latest_charge"], "ch_not_expanded"], [INTENT, ["latest_charge", "amount_refunded"]], [INTENT, ["latest_charge", "application_fee"]], [FEE, ["amount"]], [FEE, ["amount_refunded"]],
    ] as Array<[string, string[], string?]>) {
      sim.control.changeReads(path, (a) => ({ ...a, body: withField(a.body, field, value) }));
      const r = await provider.findDispute!({ intent, disputeRef });
      sim.control.changeReads(path, null);
      if (r.status === "ok") guessed.push(`${path}${field.join(".")}: captured ${r.value.intent.amountCapturedMinor}, refunded ${r.value.intent.amountRefundedMinor}, fee ${r.value.intent.platformFeeCollectedMinor}, fee back ${r.value.intent.platformFeeRefundedMinor}`);
    }
    assert.deepEqual(guessed, []);
  });

  it("over a real connection: the ids come from Stripe's header, and an answer cut short or late settles nothing", async () => {
    const { sim, intent } = await chargedFor("d5");
    const disputeRef = sim.control.openDispute(intent.intentRef, { amountMinor: 1200 });
    let cut: "whole" | "half the JSON" | "half the bytes" | "late" = "whole", n = 0;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url!, "http://stub"), account = req.headers["stripe-account"] as string | undefined;
      void sim.transport({ method: "GET", path: url.pathname, query: [...url.searchParams], form: [], headers: { Authorization: String(req.headers.authorization), ...(account ? { "Stripe-Account": account } : {}) } }).then((a) => {
        const text = JSON.stringify(a.body), half = text.slice(0, text.length / 2);
        res.writeHead(a.status, { "request-id": `req_wire${++n}`, "content-length": String(cut === "half the JSON" ? half.length : text.length) });
        if (cut === "half the bytes") res.write(half, () => res.destroy());
        else if (cut === "late") setTimeout(() => res.end(text), 2000).unref();
        else res.end(cut === "whole" ? text : half);
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const real = globalThis.fetch, limit = AbortSignal.timeout, origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    globalThis.fetch = (url, init) => real(String(url).replace(STRIPE_API_ORIGIN, origin), init);
    AbortSignal.timeout = (ms) => limit.call(AbortSignal, cut === "late" ? 50 : ms); // the adapter's own limit, made short
    try {
      const provider = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0 });
      const reading = okValue(await provider.findDispute!({ intent, disputeRef }), "reading");
      assert.deepEqual([reading.dispute.amount.amountMinor, reading.requestIds], [1200, ["req_wire1", "req_wire2", "req_wire3"]]);
      for (cut of ["half the JSON", "half the bytes", "late"] as const) {
        const r = await provider.findDispute!({ intent, disputeRef });
        assert.deepEqual([cut, r.status, r.status === "unavailable" && [r.reason, r.retriable]], [cut, "unavailable", ["provider_unreachable", true]]);
      }
    } finally {
      globalThis.fetch = real;
      AbortSignal.timeout = limit;
      await new Promise((done) => server.close(done));
    }
  });
});

describe("SC10 — the fee given back for a lost dispute", () => {
  const steps = (sim: StripeSimulator) => sim.requests.filter((r) => r.method === "POST" && r.path.startsWith(FEE)).map((r) => [r.formMap["amount"], r.headers["Idempotency-Key"], r.headers["Stripe-Account"]]);

  it("only what is missing from the total is asked for, on the platform's account, under a key that names the step", async () => {
    const { sim, provider, intent } = await chargedFor("l1");
    const give = (totalReturnedMinor: number, lostDispute?: true) => provider.returnPlatformFee({ idempotencyKey: "rab-fee:1", intent, totalReturnedMinor, ...(lostDispute && { lostDispute }) });
    const no = await give(600);
    assert.deepEqual([no.status, no.status === "failed" && no.reason, steps(sim)], ["failed", "illegal_state", []], "without a lost dispute or a refund it stays refused");
    for (const total of [600, 600, 2000, 2000]) assert.equal(okValue(await give(total, true), `${total}`).platformFeeRefundedMinor, total);
    const over = await give(2001, true);
    assert.deepEqual([over.status, over.status === "failed" && over.reason], ["failed", "amount_exceeds_refundable"]);
    assert.deepEqual(steps(sim), [["600", "rab-fee:1:0", undefined], ["1400", "rab-fee:1:600", undefined]]);
    assert.ok(sim.requests.every((r) => r.path !== "/v1/refunds"), "nothing is refunded to the payer");
    assert.deepEqual(sim.violations, []);
  });

  for (const [how, totals, answers, back] of [
    ["for one total: both are answered with the one step", [600, 600], [["ok", null], ["ok", null]], 600],
    ["for different totals: the second is refused, not added", [600, 700], [["ok", null], ["failed", "idempotency_conflict"]], 600],
  ] as const) {
    it(`two workers at once ${how}`, async () => {
      const { sim, provider, intent } = await chargedFor("l2"), waiting: Array<() => void> = [];
      // Neither request reaches Stripe before both workers have read the same fee.
      const worker = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0, transport: async (r) => {
        if (r.method === "POST") await new Promise<void>((go) => { if (waiting.push(go) === 2) for (const w of waiting) w(); });
        return sim.transport(r);
      } });
      const r = await Promise.all(totals.map((totalReturnedMinor) => worker.returnPlatformFee({ idempotencyKey: "rab-fee:2", intent, totalReturnedMinor, lostDispute: true })));
      assert.deepEqual(r.map((x) => [x.status, x.status === "ok" ? null : x.reason]), answers);
      assert.equal(steps(sim).length, 2, "both asked");
      assert.equal(okValue(await provider.getPaymentIntent(intent), "read").platformFeeRefundedMinor, back);
    });
  }

  it("a reply that was lost is not a refusal, and asking again returns nothing more, even after Stripe forgot the key", async () => {
    const { sim, provider, intent } = await chargedFor("l3");
    const give = () => provider.returnPlatformFee({ idempotencyKey: "rab-fee:3", intent, totalReturnedMinor: 600, lostDispute: true });
    sim.control.loseReplyTo("/refunds");
    const lost = await give();
    assert.deepEqual([lost.status, lost.status === "unavailable" && lost.retriable], ["unavailable", true]);
    sim.control.forgetKeys();
    assert.equal(okValue(await give(), "asked again").platformFeeRefundedMinor, 600);
    assert.equal(steps(sim).length, 1);
  });
});

// ── SC11 ─────────────────────────────────────────────────────────────────────
describe("SC11 — looking a payout up for Finance", () => {
  const OURS = { kind: "rab_monthly_payout", id: "0ea7f5d4-62bc-4a51-948a-52237592fbd6" };
  const label = (id: string, kind = OURS.kind) => ({ metadata: { portava_ref_kind: kind, portava_ref_id: id } });
  async function buddy(key: string) {
    const w = world();
    const recipient = await onboard(w.provider, w.sim, `po-${key}`);
    const find = async (over: object = {}) => okValue(await w.provider.findPayout!({ recipientRef: recipient, reference: OURS, since: null, ...over }), "find");
    return { ...w, recipient, find };
  }

  it("finds the payout by the platform's reference, and lists every other one as it is", async () => {
    const b = await buddy("p1"), byHand = (amount: number, o?: object) => b.sim.control.payoutByHand(b.recipient, amount, o);
    const ours = byHand(3600, label(OURS.id)), own = byHand(3600), other = byHand(500, label("another-payout")), debit = byHand(-700, { automatic: true }), half = byHand(40, { metadata: { portava_ref_kind: OURS.kind } });
    b.sim.control.payPayout(ours);
    b.sim.control.settlePayout(other, "failed");
    const from = b.sim.requests.length, found = await b.find();
    assert.deepEqual([found.recipientRef, found.complete, found.livemode, found.matches.map((p) => [p.payoutRef, p.state, p.amount, p.recipientRef, p.reference])],
      [b.recipient, true, false, [[ours, "paid", { amountMinor: 3600, currency: "USD" }, b.recipient, OURS]]]);
    assert.deepEqual(found.seen.map((p) => [p.payoutRef, p.state, p.amountMinor, p.reference?.id ?? null]),
      [[half, "pending", 40, null], [debit, "pending", -700, null], [other, "failed", 500, "another-payout"], [own, "pending", 3600, null], [ours, "paid", 3600, OURS.id]]);
    const sent = b.sim.requests.slice(from);
    assert.deepEqual(sent.map((r) => [r.method, r.path, r.headers["Stripe-Account"] ?? null]), [["GET", `/v1/accounts/${b.recipient}`, null], ["GET", "/v1/payouts", b.recipient]]);
    assert.deepEqual([found.requestIds.length, found.requestIds.every((id) => id.startsWith("req_"))], [2, true], "Stripe's own request ids");
    assert.deepEqual((await b.find({ reference: null })).matches, [], "a comparison names no payout");
    assert.deepEqual((await b.find({ reference: { ...OURS, kind: "trail_fare" } })).matches, []);
    assert.deepEqual(b.sim.violations, []);
  });

  it("asks from the time it was given, and for every state", async () => {
    const b = await buddy("p2");
    b.sim.control.payoutByHand(b.recipient, 100);
    b.tick(60_000);
    const late = b.sim.control.payoutByHand(b.recipient, 200, label(OURS.id));
    const found = await b.find({ since: new Date(T0 + 30_000).toISOString() });
    assert.deepEqual([found.seen.length, found.matches.map((p) => p.payoutRef)], [1, [late]]);
    assert.deepEqual(b.sim.requests.at(-1)!.query, [["created[gte]", String(T0 / 1000 + 30)], ["limit", "100"]]);
  });

  it("reads every page, and says so when it could not read them all", async () => {
    const b = await buddy("p3");
    const first = b.sim.control.payoutByHand(b.recipient, 100, label(OURS.id));
    for (let i = 0; i < 230; i++) b.sim.control.payoutByHand(b.recipient, 1);
    const all = await b.find();
    assert.deepEqual([all.matches.map((p) => p.payoutRef), all.seen.length, all.complete], [[first], 231, true]);
    for (let i = 0; i < 800; i++) b.sim.control.payoutByHand(b.recipient, 1);
    const cut = await b.find();
    assert.deepEqual([cut.matches, cut.complete], [[], false], "missing from an unfinished list proves nothing");
  });

  it("two payouts with one reference are both returned", async () => {
    const b = await buddy("p4"), one = b.sim.control.payoutByHand(b.recipient, 100, label(OURS.id)), two = b.sim.control.payoutByHand(b.recipient, 100, label(OURS.id));
    assert.deepEqual((await b.find()).matches.map((p) => p.payoutRef), [two, one]);
  });

  it("an account Stripe does not know, an answer that is not a list, or a Stripe that cannot be reached, settles nothing", async () => {
    const b = await buddy("p5"), ask = (provider: PaymentProvider, recipientRef = b.recipient) => provider.findPayout!({ recipientRef, reference: OURS, since: null });
    assert.notEqual((await ask(b.provider, "acct_nobody")).status, "ok");
    b.sim.control.failNext(503);
    assert.equal((await ask(b.provider)).status, "unavailable");
    const one = { id: "po_1", object: "payout", amount: 100, currency: "usd", status: "paid", metadata: {} };
    const through = (path: string, body: object) => createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0, transport: async (r) => (r.path.startsWith(path) ? { status: 200, body } : b.sim.transport(r)) });
    assert.equal((await ask(through("/v1/payouts", { data: [one], has_more: false }))).status, "ok", "premise");
    for (const body of [{ data: [] }, { has_more: false }, { data: [], has_more: true }, ...[{ status: "done" }, { amount: "100" }, { currency: null }, { id: null }].map((x) => ({ data: [{ ...one, ...x }], has_more: false }))]) {
      assert.notEqual((await ask(through("/v1/payouts", body))).status, "ok", JSON.stringify(body));
    }
    assert.notEqual((await ask(through("/v1/accounts/", { id: "acct_other", object: "account" }))).status, "ok", "the answer is about another account");
  });

  it("is timed by Stripe's clock, so that this server's cannot make the next event look old. Without Stripe's time it is the server's, in whole seconds", async () => {
    const b = await buddy("p7");
    b.sim.control.payoutByHand(b.recipient, 100, label(OURS.id));
    const ahead = T0 + 3_600_400, asked = { recipientRef: b.recipient, reference: OURS, since: null };
    for (const [date, at] of [[undefined, T0], [null, T0 + 3_600_000], ["not a date", T0 + 3_600_000]] as const) {
      const provider = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => ahead, transport: async (r) => ({ ...await b.sim.transport(r), ...(date === undefined ? {} : { date }) }) });
      const found = okValue(await provider.findPayout!(asked), "find"), iso = new Date(at).toISOString();
      assert.deepEqual([found.checkedAt, found.matches[0]!.updatedAt], [iso, iso], String(date));
    }
  });

  it("the production transport hands on Stripe's time and request id", async () => {
    const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "application/json", date: "Mon, 05 Oct 2026 12:00:00 GMT", "request-id": "req_1" }); res.end("{}"); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const real = globalThis.fetch, origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    globalThis.fetch = (url, init) => real(String(url).replace(STRIPE_API_ORIGIN, origin), init);
    try {
      assert.deepEqual(await fetchStripeTransport({ method: "GET", path: "/v1/payouts", query: [], form: [], headers: {} }), { status: 200, body: {}, requestId: "req_1", date: "Mon, 05 Oct 2026 12:00:00 GMT" });
    } finally {
      globalThis.fetch = real;
      await new Promise((done) => server.close(done));
    }
  });

  it("an account that Stripe does not let the key read is not found, and a key that Stripe refuses is not that", async () => {
    const b = await buddy("p8");
    for (const [status, reason] of [[403, "not_found"], [404, "not_found"], [401, "provider_error"]] as const) {
      b.sim.control.failNext(status);
      const r = await b.provider.findPayout!({ recipientRef: b.recipient, reference: OURS, since: null });
      assert.deepEqual([r.status, r.status === "failed" && r.reason], ["failed", reason], String(status));
    }
  });

  it("a live key looks nothing up", async () => {
    const b = await buddy("p6");
    let asked = 0;
    const live = createStripeConnectProvider({ env: TEST_ENV({ STRIPE_SECRET_KEY: "sk_live_not_a_key" }), transport: async (r) => { asked++; return b.sim.transport(r); } });
    assert.notEqual((await live.findPayout!({ recipientRef: b.recipient, reference: OURS, since: null })).status, "ok");
    assert.equal(asked, 0);
  });
});

// ── SC12 ─────────────────────────────────────────────────────────────────────
describe("SC12 — a reading is timed by Stripe's clock", () => {
  type Read = (p: PaymentProvider, c: Awaited<ReturnType<typeof chargedFor>>, disputeRef: string) => Promise<string[]>;
  const refund = (intent: ReturnType<typeof intentHandle>) => ({ idempotencyKey: "ours", intent, amountMinor: 100, reason: "support_decision" as const, refundPlatformFee: false, reverseTransfer: false });
  const fee = async (p: PaymentProvider, intent: ReturnType<typeof intentHandle>, totalReturnedMinor: number) =>
    [okValue(await p.returnPlatformFee({ idempotencyKey: "fee", intent, totalReturnedMinor, lostDispute: true }), "fee").updatedAt];
  const READINGS: Record<string, Read> = {
    "a charge": async (p, { intent }) => [okValue(await p.getPaymentIntent(intent), "charge").updatedAt],
    "a refund asked for once more, and found": async (p, { intent }) => [okValue(await p.refundPayment(refund(intent)), "refund").updatedAt],
    "a refund looked up for Finance": async (p, { intent }) => { const r = okValue(await p.findRefund!({ intent, requestKey: "ours", refundRef: null }), "look-up"); return [r.checkedAt, r.refund!.updatedAt, r.intent.updatedAt]; },
    "a dispute": async (p, { intent }, disputeRef) => { const r = okValue(await p.findDispute!({ intent, disputeRef }), "dispute"); return [r.checkedAt, r.dispute.updatedAt, r.intent.updatedAt]; },
    "a charge whose fee is given back": async (p, { intent }) => fee(p, intent, 600),
    "a charge whose fee was given back before": async (p, { intent }) => fee(p, intent, 0),
  };
  for (const [what, read] of Object.entries(READINGS)) it(`${what}: by Stripe's, with this server's five seconds ahead, and by this server's when Stripe gives none`, async () => {
    const c = await chargedFor("t1");
    okValue(await c.provider.refundPayment(refund(c.intent)), "refund");
    const disputeRef = c.sim.control.openDispute(c.intent.intentRef, { amountMinor: 1200 });
    for (const [date, at] of [[undefined, T0], [null, T0 + 5000], ["not a date", T0 + 5000]] as const) {
      const p = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0 + 5000, transport: async (r) => ({ ...await c.sim.transport(r), ...(date === undefined ? {} : { date }) }) });
      const times = await read(p, c, disputeRef);
      assert.deepEqual(times, times.map(() => new Date(at).toISOString()), String(date));
    }
  });

  it("so money that goes back two seconds after a reading is news, not old", async () => {
    const { sim, provider, intent, recipient, tick } = await chargedFor("t2");
    const ahead = createStripeConnectProvider({ env: TEST_ENV(), nowMs: () => T0 + 5000, transport: sim.transport });
    const held = okValue(await ahead.getPaymentIntent(intent), "reading");
    sim.control.deliveries();
    tick(2000);
    sim.control.refundByHand(intent.intentRef, 1100);
    const event = okValue(await provider.verifyAndParseWebhook(sim.control.deliveries()[1]!), "charge.refunded");
    const before = applyPaymentEvent(emptyPaymentEventState(), { provider: "stripe", providerEventId: "reading", endpoint: "connect", providerEventType: "payment_intent.succeeded", livemode: false, occurredAt: held.updatedAt, accountRef: recipient, body: { kind: "payment_intent", intent: held } });
    const now = applyPaymentEvent(before.state, event);
    assert.deepEqual([now.outcome, now.state.intents.get(intent.intentRef)?.amountRefundedMinor], ["applied", 1100]);
  });
});
