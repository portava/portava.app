/**
 * The Stripe Connect TEST-MODE adapter (services/payments/StripeConnectProvider.ts)
 * over a STUBBED transport (test/helpers/stripeSimulator.ts). Nothing here
 * reaches Stripe or any socket: the adapter has never spoken to Stripe.
 *
 *   SC0  the same contract suite the fake passes (K1-K11)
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
  createStripeConnectProvider,
  type StripeTransport,
} from "../services/payments/StripeConnectProvider.js";
import { intentHandle, payoutHandle, type PaymentProvider } from "../services/payments/PaymentProvider.js";
import { resolvePaymentProvider } from "../services/payments/providerRegistry.js";
import { createStripeSimulator, type StripeSimulator } from "./helpers/stripeSimulator.js";
import { buildCharge, okValue } from "./helpers/paymentFixtures.js";
import { runPaymentProviderContract, type ContractHarness } from "./helpers/paymentProviderContractSuite.js";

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
    const captured = okValue(await provider.capturePaymentIntent({ idempotencyKey: "c2-capture", intent: intentHandle(pi), amountMinor: "full", partial: null }), "capture");
    assert.deepEqual(captured.settlement?.providerFee, { amount: { amountMinor: 62, currency: "USD" }, paidBy: "recipient" });
    assert.equal(captured.settlement?.settled.amountMinor, captured.amountCapturedMinor - captured.platformFeeCollectedMinor - 62);
    const capture = sim.requests.find((x) => x.path.endsWith("/capture"))!;
    assert.equal(capture.formMap["amount_to_capture"], String(pi.amount.amountMinor));
    assert.equal(capture.formMap["application_fee_amount"], String(pi.platformFee.commissionMinor + pi.platformFee.payerFeeMinor + pi.platformFee.taxMinor));
    const reads = sim.requests.filter((x) => x.method === "GET" && x.path.startsWith("/v1/payment_intents/"));
    assert.ok(reads.length > 0 && reads.every((x) => x.headers["Stripe-Account"] === rec && x.query.some(([k, v]) => k === "expand[]" && v === "latest_charge.balance_transaction")));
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

  it("keeps signed capture and refund deliveries retryable when Stripe cannot confirm their accounting", async () => {
    const env = TEST_ENV();
    const { sim, provider } = world(env);
    const account = await onboard(provider, sim, "delivery-recovery");
    sim.control.verifyAccount(account);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "recovery-charge", recipientRef: account })), "create");
    const intent = intentHandle(pi);
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "recovery-confirm", intent, paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    okValue(await provider.refundPayment({ idempotencyKey: "recovery-refund", intent, amountMinor: "full", reason: "duplicate", refundPlatformFee: true, reverseTransfer: false }), "refund");
    const deliveries = sim.control.deliveries();
    const withRead = (transport: StripeTransport) => createStripeConnectProvider({ env, nowMs: () => T0, transport });
    for (const type of ["payment_intent.succeeded", "refund.created", "charge.refunded"]) {
      const delivery = deliveries.find(item => JSON.parse(item.rawBody).type === type);
      assert.ok(delivery);
      for (const status of [401, 403, 503]) {
        sim.control.failNext(status);
        const failed = await provider.verifyAndParseWebhook(delivery);
        assert.ok(failed.status === "failed" || failed.status === "unavailable", type + " after HTTP " + status);
      }
      const missingFee = withRead(req => req.path.startsWith("/v1/application_fees/")
        ? Promise.resolve({ status: 404, body: {} }) : sim.transport(req));
      assert.equal((await missingFee.verifyAndParseWebhook(delivery)).status, "unavailable");
      const incompleteFee = withRead(async req => {
        const response = await sim.transport(req);
        return req.path.startsWith("/v1/application_fees/")
          ? { ...response, body: { ...response.body as object, amount_refunded: null } } : response;
      });
      assert.equal((await incompleteFee.verifyAndParseWebhook(delivery)).status, "failed");
      const unrelated = withRead(async req => {
        const response = await sim.transport(req);
        return req.path.startsWith("/v1/payment_intents/")
          ? { ...response, body: { ...response.body as object, metadata: { other_application: "yes" } } } : response;
      });
      const foreign = okValue(await unrelated.verifyAndParseWebhook(delivery), "foreign intent").body;
      assert.equal(foreign.kind, type === "refund.created" ? "refund" : "ignored");
      const recovered = okValue(await provider.verifyAndParseWebhook(delivery), "recovered").body;
      if (type === "refund.created") {
        assert.equal(recovered.kind, "refund");
        if (recovered.kind === "refund") assert.equal(recovered.refund.fullyRefunded, true);
      } else {
        assert.equal(recovered.kind, "payment_intent");
        if (recovered.kind === "payment_intent") assert.equal(recovered.intent.amountRefundedMinor, pi.amount.amountMinor);
      }
    }
  });


  it("requests redelivery when a captured charge has no balance transaction yet", async () => {
    const env = TEST_ENV();
    const { sim, provider } = world(env);
    const rec = await onboard(provider, sim, "async-balance");
    sim.control.verifyAccount(rec);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "async-pi", recipientRef: rec })), "create");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "async-confirm", intent: intentHandle(pi), paymentMethodRef: "pm_card_visa", returnUrl: null }), "confirm");
    const delivery = sim.control.deliveries().find(d => JSON.parse(d.rawBody).type === "payment_intent.succeeded")!;
    assert.ok(delivery);
    const waiting = createStripeConnectProvider({ env, nowMs: () => T0, transport: async req => {
      const response = await sim.transport(req);
      if (req.method === "GET" && req.path.startsWith("/v1/payment_intents/")) {
        const body = response.body as { latest_charge: Record<string, unknown> };
        return { ...response, body: { ...body, latest_charge: { ...body.latest_charge, balance_transaction: null } } };
      }
      return response;
    } });
    const pending = await waiting.verifyAndParseWebhook(delivery);
    assert.equal(pending.status, "unavailable");
    if (pending.status === "unavailable") assert.equal(pending.retriable, true);
    const ready = okValue(await provider.verifyAndParseWebhook(delivery), "settled redelivery");
    assert.equal(ready.body.kind, "payment_intent");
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

describe("Stripe sandbox contact email", () => {
  const request = { idempotencyKey: "stable-per-party", profileId: "party-1", country: "US", entityType: "individual" as const, settlementCurrency: "USD", returnUrl: "https://example.test", refreshUrl: "https://example.test" };
  it("refuses a missing contact on beta and a shared email outside beta before contacting Stripe", async () => {
    const beta = world(TEST_ENV({ PORTAVA_DEPLOYMENT_ENV: "beta" }));
    assert.equal((await beta.provider.createRecipient(request)).status, "failed");
    assert.equal(beta.sim.requests.length, 0);
    const production = world(TEST_ENV({ PORTAVA_DEPLOYMENT_ENV: "production" }));
    assert.equal((await production.provider.createRecipient({ ...request, stripeContactEmail: "buddy@example.test" })).status, "failed");
    assert.equal(production.sim.requests.length, 0);
  });

  it("sends the consented email to Accounts v2, then reads the account state without email", async () => {
    const paths: string[] = [];
    const provider = createStripeConnectProvider({
      env: TEST_ENV({ PORTAVA_DEPLOYMENT_ENV: "beta" }),
      transport: async outgoing => {
        paths.push(outgoing.path);
        if (outgoing.method === "POST") {
          assert.equal(outgoing.json?.contact_email, "buddy@example.test");
          assert.deepEqual(outgoing.json?.metadata, { portava_ref: "party-1" });
          assert.equal(outgoing.headers["Idempotency-Key"], request.idempotencyKey);
          assert.equal(outgoing.headers["Content-Type"], "application/json");
          return { status: 200, body: { id: "acct_test", livemode: false } };
        }
        assert.equal(outgoing.json, undefined);
        return { status: 200, body: { id: "acct_test", country: "US", default_currency: "usd" } };
      },
    });
    const result = await provider.createRecipient({ ...request, stripeContactEmail: "buddy@example.test" });
    assert.deepEqual(paths, ["/v2/core/accounts", "/v1/accounts/acct_test"]);
    assert.equal(result.status, "requires_action");
    assert.ok(!JSON.stringify(result).includes("buddy@example.test"));
  });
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

describe("direct-charge capability proof", () => {
  it("re-reads the full account on a signed relevant update, even for a late activation or same-second events", async () => {
    const { provider, sim } = world();
    const ref = await onboard(provider, sim, "capability-proof");
    sim.control.verifyAccount(ref);
    const eventsBeforeRevocation = sim.control.deliveries();
    for (const capability of ["transfers", "card_payments"] as const) {
      for (const status of ["pending", "inactive", null]) {
        sim.control.setCapability(ref, capability, status);
        const result = await provider.validateRecipient(ref);
        assert.equal(result.status, "requires_action");
        if (result.status !== "requires_action") throw new Error("expected restricted account");
        assert.equal(result.value[capability === "transfers" ? "transfersActive" : "cardPaymentsActive"], false);
        for (const delivery of [...sim.control.deliveries(), ...eventsBeforeRevocation]) {
          const event = okValue(await provider.verifyAndParseWebhook(delivery), "verify");
          assert.equal(event.body.kind, "recipient");
          if (event.body.kind === "recipient") assert.equal(event.body.recipient.onboarding, "restricted");
        }
      }
      sim.control.setCapability(ref, capability, "active");
      assert.equal((await provider.validateRecipient(ref)).status, "ok");
    }
  });
  it("does not fetch another account named by a capability, and retries a processor read outage", async () => {
    const { provider, sim } = world();
    const ref = await onboard(provider, sim, "event-binding");
    sim.control.verifyAccount(ref);
    sim.control.deliveries();
    sim.control.setCapability(ref, "transfers", "inactive");
    const [delivery] = sim.control.deliveries();
    assert.ok(delivery);
    const event = JSON.parse(delivery.rawBody);
    const count = sim.requests.length;
    event.data.object.account = "acct_someone_else";
    assert.equal(okValue(await provider.verifyAndParseWebhook(sim.control.sign(JSON.stringify(event), "connect")), "bound").body.kind, "ignored");
    assert.equal(sim.requests.length, count);
    sim.control.failNext(503);
    assert.equal((await provider.verifyAndParseWebhook(delivery)).status, "unavailable");
    assert.equal(okValue(await provider.verifyAndParseWebhook(delivery), "retry").body.kind, "recipient");
  });
});

import { emptyPaymentEventState, applyPaymentEvent } from "../services/payments/paymentEventFold.js";

it("disconnection closes a connected recipient even when earlier confirmations are replayed; a fresh account read restores eligibility", async () => {
  const { provider, sim, tick } = world();
  const ref = await onboard(provider, sim, "disconnect");
  sim.control.verifyAccount(ref);
  const [snapshot] = sim.control.deliveries();
  assert.ok(snapshot);
  const verified = okValue(await provider.verifyAndParseWebhook(snapshot), "confirmed");
  const signed = sim.control.sign(JSON.stringify({
    id: "evt_deauthorized", type: "account.application.deauthorized", created: 1,
    livemode: false, account: ref, data: { object: { id: "ca_platform", object: "application" } },
  }), "connect");
  sim.control.failNext(403);
  const disconnected = okValue(await provider.verifyAndParseWebhook(signed), "deauthorized");
  assert.equal(disconnected.body.kind, "recipient_disconnected");
  for (const events of [[verified, disconnected], [disconnected, verified]]) {
    let state = emptyPaymentEventState();
    for (const e of events) state = applyPaymentEvent(state, e).state;
    assert.equal(state.recipients.has(ref), false);
    tick();
    const restored = okValue(await provider.verifyAndParseWebhook(sim.control.sign(JSON.stringify({
      ...JSON.parse(snapshot.rawBody), id: "evt_reconnected",
    }), "connect")), "reconnected");
    assert.equal(applyPaymentEvent(state, restored).state.recipients.get(ref)?.transfersActive, true);
  }
  assert.equal(okValue(await provider.verifyAndParseWebhook(signed), "late deauthorization").body.kind, "recipient");
});

it("a signed charge.refund.updated retains its individual refund ID even when it names a payment intent", async () => {
  const { sim, provider } = world();
  const signed = sim.control.sign(JSON.stringify({
    id:"evt_refund_specific",type:"charge.refund.updated",created:1,livemode:false,account:"acct_specific",
    data:{object:{object:"refund",id:"re_specific_1234",payment_intent:"pi_specific_1234",amount:2701,currency:"usd",status:"succeeded",livemode:false}},
  }),"connect");
  const event = okValue(await provider.verifyAndParseWebhook(signed),"specific refund");
  assert.equal(event.body.kind,"refund");
  if (event.body.kind !== "refund") return;
  assert.equal(event.body.refund.refundRef,"re_specific_1234");
  assert.equal(event.body.refund.intentRef,"pi_specific_1234");
  assert.equal(event.body.refund.amount.amountMinor,2701);
  assert.equal(event.confirmsCapture,undefined);
});

describe("connected-account dispute clearance", () => {
  const intent = { intentRef: "pi_owned", recipientRef: "acct_owned", chargeModel: "direct" } as const;
  const payment = { object: "payment_intent", id: intent.intentRef, livemode: false };
  const row = (id: string, status: string) => ({ object: "dispute", id, status, payment_intent: intent.intentRef, livemode: false });
  const page = (data: unknown[], has_more = false) => ({ object: "list", data, has_more });

  function listing(pages: unknown[], intentBody: unknown = payment, env = TEST_ENV()) {
    const calls: Parameters<StripeTransport>[0][] = [];
    const provider = createStripeConnectProvider({ env, transport: async (req) => {
      calls.push(req);
      const body = req.path === "/v1/disputes" ? pages[calls.length - 2] : intentBody;
      if (body instanceof Error) throw body;
      return typeof body === "number" ? { status: body, body: { error: { message: "private evidence" } } }
        : { status: 200, body };
    } });
    return { calls, read: (requiredWonDisputeRef?: string) => provider.getIntentDisputeClearance({ intent, requiredWonDisputeRef }) };
  }

  it("verifies the exact test intent and reads every page on its account before granting clearance", async () => {
    const { calls, read } = listing([page([row("dp_1", "warning_closed"), row("dp_2", "prevented")], true), page([row("dp_3", "won")])]);
    assert.equal(okValue(await read("dp_3"), "specific closed dispute"), "clear");
    assert.ok(calls[0]?.signal instanceof AbortSignal);
    assert.ok(calls.every((r) => r.signal === calls[0]!.signal), "the intent and every page share one deadline");
    assert.deepEqual(calls.map(r => [r.method, r.path, r.headers["Stripe-Account"], r.query]), [
      ["GET", "/v1/payment_intents/pi_owned", "acct_owned", []],
      ["GET", "/v1/disputes", "acct_owned", [["payment_intent", "pi_owned"], ["limit", "100"]]],
      ["GET", "/v1/disputes", "acct_owned", [["payment_intent", "pi_owned"], ["limit", "100"], ["starting_after", "dp_2"]]],
    ]);
  });

  it("distinguishes empty history, named closed inquiries, and chargebacks or inquiries that still hold the intent", async () => {
    assert.equal(okValue(await listing([page([])]).read(), "no disputes"), "clear");
    assert.equal(okValue(await listing([page([])]).read("dp_absent"), "missing win"), "held");
    assert.equal(okValue(await listing([page([row("dp_a", "won")])]).read("dp_absent"), "different win"), "held");
    assert.equal(okValue(await listing([page([row("dp_a", "warning_closed")])]).read("dp_a"), "closed inquiry"), "clear");
    assert.equal(okValue(await listing([page([row("dp_a", "prevented")])]).read("dp_a"), "no matching win"), "held");
    for (const status of ["needs_response", "under_review", "appeal_needs_response", "appeal_under_review", "lost",
      "warning_needs_response", "warning_under_review"]) {
      const { read } = listing([page([row("dp_win", "warning_closed")], true), page([row("dp_other", status)])]);
      assert.equal(okValue(await read("dp_win"), status), "held");
    }
  });

  it("cannot clear an unsupported charge, missing or mismatched intent, malformed history or incomplete pagination", async () => {
    for (const intentBody of [404, { ...payment, id: "pi_other" }, { ...payment, object: "charge" },
      { ...payment, livemode: true }, { ...payment, livemode: undefined }]) {
      const { read, calls } = listing([page([])], intentBody);
      assert.notEqual((await read()).status, "ok");
      assert.equal(calls.length, 1);
    }
    for (const pages of [
      [page([{ ...row("dp_1", "won"), livemode: true }])],
      [page([{ ...row("dp_1", "won"), livemode: undefined }])],
      [page([{ ...row("dp_1", "won"), payment_intent: "pi_other" }])],
      [page([{ ...row("dp_1", "won"), object: "charge" }])],
      [page([row("", "won")])], [page([row("dp_1", "unrecognized")])], [page([], true)],
      [{ object: "list", data: [] }], [{ object: "list", has_more: false, data: {} }], [{ object: "charge", data: [], has_more: false }],
      [page([row("dp_repeat", "won")], true), page([row("dp_repeat", "won")])],
      [page([row("dp_1", "won")], true), page([])],
      [page(Array.from({ length: 101 }, (_, i) => row(`dp_${i}`, "won")))],
      Array.from({ length: 10 }, (_, i) => page([row(`dp_${i}`, "won")], true)),
      [page([row("dp_1", "won")], true), 429], [503], [new Error("private evidence")],
    ]) {
      const result = await listing(pages).read();
      assert.notEqual(result.status, "ok");
      assert.doesNotMatch(JSON.stringify(result), /private evidence/);
    }
    const refused = listing([page([])], payment, TEST_ENV({ STRIPE_SECRET_KEY: "sk_live_example", PAYMENTS_ALLOW_LIVE: "true" }));
    assert.notEqual((await refused.read()).status, "ok");
    assert.equal(refused.calls.length, 0);
    const provider = createStripeConnectProvider({ env: TEST_ENV(), transport: async () => { assert.fail("no request may be sent"); } });
    assert.equal((await provider.getIntentDisputeClearance({ intent: { ...intent, chargeModel: "platform" } })).status, "failed");
    assert.equal((await provider.getIntentDisputeClearance({ intent, requiredWonDisputeRef: "" })).status, "failed");
  });

  it("delivers a signed connected test loss as a nonmonetary hold when its money cannot be verified", async () => {
    const { provider, sim } = world();
    const event = (details: object) => ({ id: "evt_test", type: "charge.dispute.closed", created: T0 / 1000,
      livemode: false, account: intent.recipientRef, data: { object: { ...row("dp_loss", "lost"), ...details } } });
    for (const details of [{}, { amount: -1, currency: "usd" }, { amount: 0, currency: "usd" }, { amount: 12.5, currency: "usd" },
      { amount: 500, currency: "not a currency" }, { amount: 500 }]) {
      const signed = sim.control.sign(JSON.stringify(event(details)), "connect");
      const answer = okValue(await provider.verifyAndParseWebhook(signed), "identified loss");
      assert.equal(answer.body.kind, "dispute");
      if (answer.body.kind === "dispute") {
        assert.equal(answer.body.dispute.amount, null);
        assert.deepEqual([answer.body.dispute.state, answer.body.dispute.intentRef, answer.body.dispute.recipientRef], ["lost", intent.intentRef, intent.recipientRef]);
      }
    }
    for (const bad of [{ ...event({}), account: undefined }, event({ livemode: true }), { ...event({}), livemode: undefined }]) {
      const answer = await provider.verifyAndParseWebhook(sim.control.sign(JSON.stringify(bad), "connect"));
      assert.notEqual(answer.status, "ok");
    }
    const wrongEndpoint = await provider.verifyAndParseWebhook(sim.control.sign(JSON.stringify(event({})), "platform"));
    assert.notEqual(wrongEndpoint.status, "ok");
  });
});

describe("Stripe payout acknowledgments", () => {
  const request = { kind: "payout", recipientRef: "acct_owned", idempotencyKey: "monthly-test", amount: { amountMinor: 100, currency: "USD" },
    reference: { kind: "rab_monthly_payout", id: "reserved" } } as const;
  const payout = { object: "payout", id: "po_owned", amount: 100, currency: "usd", status: "pending", automatic: false,
    metadata: { portava_ref_kind: request.reference.kind, portava_ref_id: request.reference.id }, livemode: false };
  function adapter(body: unknown) {
    const calls: Parameters<StripeTransport>[0][] = [];
    const provider = createStripeConnectProvider({ env: TEST_ENV(), transport: async (r) => {
      calls.push(r);
      return { status: 200, body };
    } });
    return { provider, calls };
  }

  it("binds a returned manual payout to the requested amount, currency and reference before accepting its ID", async () => {
    const { provider, calls } = adapter(payout);
    const acknowledged = okValue(await provider.requestPayout(request), "exact payout");
    assert.equal(acknowledged.payoutRef, payout.id);
    assert.equal(acknowledged.recipientRef, request.recipientRef);
    assert.equal(calls[0]?.headers["Stripe-Account"], request.recipientRef);
    assert.equal(calls[0]?.headers["Idempotency-Key"], request.idempotencyKey);
    for (const change of [{ amount: 101 }, { currency: "eur" }, { metadata: {} },
      { metadata: { ...payout.metadata, portava_ref_id: "another" } },
      { metadata: { ...payout.metadata, portava_ref_kind: "other" } }, { livemode: true },
      { livemode: undefined }, { object: "charge" }, { automatic: true }, { automatic: undefined }]) {
      const result = await adapter({ ...payout, ...change }).provider.requestPayout(request);
      assert.equal(result.status, "failed");
      if (result.status === "failed") assert.equal(result.retriable, true, "a suspicious acknowledgement cannot release a reservation");
    }
  });

  it("recovers a lost POST response using its original key and rejects the same payout under another account", async () => {
    const env = TEST_ENV();
    const sim = createStripeSimulator({ env, nowMs: () => T0 });
    let interrupt = true;
    const provider = createStripeConnectProvider({ env, nowMs: () => T0, transport: async (req) => {
      const response = await sim.transport(req);
      if (interrupt && req.method === "POST" && req.path === "/v1/payouts") {
        interrupt = false;
        throw new Error("connection lost after the test provider accepted the payout");
      }
      return response;
    } });
    const owner = await onboard(provider, sim, "replay-owner");
    const other = await onboard(provider, sim, "replay-other");
    sim.control.verifyAccount(owner);
    const pi = okValue(await provider.createPaymentIntent(await buildCharge({ key: "replay-charge", recipientRef: owner })), "charge");
    okValue(await provider.confirmPaymentIntent({ idempotencyKey: "replay-confirm", intent: intentHandle(pi), paymentMethodRef: "pm_test", returnUrl: null }), "capture");
    sim.control.deliveries();
    const owned = { ...request, recipientRef: owner };
    assert.equal((await provider.requestPayout(owned)).status, "unavailable");
    const acknowledged = okValue(await provider.requestPayout(owned), "same-key recovery");
    const events = sim.control.deliveries();
    assert.equal(events.length, 1);
    assert.equal(JSON.parse(events[0]!.rawBody).data.object.id, acknowledged.payoutRef);
    const handle = payoutHandle(acknowledged);
    assert.equal(okValue(await provider.getPayoutStatus(handle), "verified reference").payoutRef, handle.payoutRef);
    const mismatch = await provider.getPayoutStatus({ ...handle, recipientRef: other });
    assert.equal(mismatch.status, "failed");
    if (mismatch.status === "failed") assert.equal(mismatch.reason, "not_found");
  });

  it("checks the account-scoped payout identifier and test mode on recovery reads", async () => {
    const handle = { kind: "payout", recipientRef: request.recipientRef, payoutRef: payout.id } as const;
    const { provider, calls } = adapter(payout);
    assert.equal(okValue(await provider.getPayoutStatus(handle), "known payout").payoutRef, payout.id);
    assert.deepEqual([calls[0]?.method, calls[0]?.headers["Stripe-Account"], calls[0]?.path], ["GET", request.recipientRef, "/v1/payouts/po_owned"]);
    for (const change of [{ id: "po_other" }, { livemode: true }, { livemode: undefined }, { object: "refund" }]) {
      assert.equal((await adapter({ ...payout, ...change }).provider.getPayoutStatus(handle)).status, "failed");
    }
  });
});
