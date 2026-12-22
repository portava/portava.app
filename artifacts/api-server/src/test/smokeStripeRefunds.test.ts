/**
 * smokeStripeRefunds.test.ts: the check that a person runs against Stripe test mode (smoke-stripe-refunds.ts) starts only
 * with a test key, runs to its end and fails when Stripe would differ. Here the simulator answers, with Stripe's test
 * cards played by this file, so this says nothing about Stripe.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runStripeSmoke } from "./smoke-stripe-refunds.ts";
import { createStripeSimulator, type StripeSimulator } from "./helpers/stripeSimulator.ts";
import { createStripeConnectProvider, type StripeRequest, type StripeResponse } from "../services/payments/StripeConnectProvider.ts";

type Json = Record<string, any>;
const KEY = "sk_test_" + "fixture0000";

function cards(change: (req: StripeRequest, res: StripeResponse) => StripeResponse = (_, res) => res) {
  const env = { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: "whsec_platform_stub", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_stub", STRIPE_CONNECT_ACCOUNT_CONFIGURATION: "express_platform_liable" } as unknown as NodeJS.ProcessEnv, sim = createStripeSimulator({ env, nowMs: () => Date.now() });
  const disputes = new Map<string, string>(), failing = new Set<string>(), pending = new Set<string>();
  let looks = 0;
  const reply = (body: unknown): StripeResponse => ({ status: 200, body, requestId: "req_card" });
  const transport = async (req: StripeRequest): Promise<StripeResponse> => {
    const form = Object.fromEntries(req.form), intent = /^\/v1\/payment_intents\/([^/]+)\/confirm$/.exec(req.path)?.[1], dispute = /^\/v1\/disputes\/([^/]+)$/.exec(req.path)?.[1];
    if (req.path === "/v1/disputes") {
      const ref = disputes.get(String(Object.fromEntries(req.query)["payment_intent"]));
      return reply({ data: ref ? [{ id: ref }] : [], has_more: false });
    }
    if (req.method === "POST" && dispute) {
      sim.control.changeDispute(dispute, { status: form["evidence[uncategorized_text]"] === "losing_evidence" ? "lost" : "won" });
      return reply({});
    }
    if (req.path === "/v1/payouts" && Number(form["amount"]) > 1_000_000) return { status: 400, body: { error: { type: "invalid_request_error", code: "balance_insufficient" } }, requestId: "req_card" };
    if (req.method === "POST" && req.path === "/v1/refunds") {
      const of = form["payment_intent"]!;
      if (disputes.has(of)) return { status: 400, body: { error: { type: "invalid_request_error", code: "charge_disputed" } }, requestId: "req_card" };
      if (pending.delete(of)) sim.control.nextRefundIs("pending");
    }
    const res = await sim.transport(req);
    if (intent && form["payment_method"]?.startsWith("pm_card_createDispute")) disputes.set(intent, sim.control.openDispute(intent));
    if (intent && form["payment_method"] === "pm_card_refundFail") failing.add(intent);
    if (intent && form["payment_method"] === "pm_card_pendingRefund") pending.add(intent);
    const listed = req.path === "/v1/refunds" && req.method === "GET" && Object.fromEntries(req.query)["payment_intent"];
    if (listed && failing.has(listed) && ++looks === 2) { failing.delete(listed); sim.control.settleRefund((res.body as Json)["data"][0].id, "failed"); }
    return change(req, res);
  };
  return { env: { ...env, STRIPE_TEST_ACCOUNT: "" } as NodeJS.ProcessEnv, sim, transport };
}

/** A connected account that may be charged for. */
async function connected(env: NodeJS.ProcessEnv, sim: StripeSimulator): Promise<string> {
  const r = await createStripeConnectProvider({ env, transport: sim.transport }).createRecipient({ idempotencyKey: "smoke", profileId: "smoke", country: "US", entityType: "individual", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
  if (r.status !== "requires_action") throw new Error(JSON.stringify(r));
  const { recipientRef } = r.value;
  sim.control.verifyAccount(recipientRef);
  return recipientRef;
}

async function smoke(change?: Parameters<typeof cards>[0]) {
  const { env, sim, transport } = cards(change), lines: string[] = [];
  const account = await connected(env, sim);
  const failed = await runStripeSmoke({ env: { ...env, STRIPE_TEST_ACCOUNT: account }, transport, say: (l) => { lines.push(l); }, pause: async () => {} });
  return { failed, lines, failures: lines.filter((l) => l.startsWith("FAIL")) };
}

describe("the Stripe test-mode check", () => {
  it("asks nothing without a test key and a connected account", async () => {
    for (const env of [{}, { STRIPE_SECRET_KEY: KEY }, { STRIPE_SECRET_KEY: "sk_" + "live_x", STRIPE_TEST_ACCOUNT: "acct_1" }, { STRIPE_SECRET_KEY: "x", STRIPE_TEST_ACCOUNT: "acct_1" }, { STRIPE_SECRET_KEY: KEY, STRIPE_TEST_ACCOUNT: "someone" }]) {
      let asked = 0;
      const r = await runStripeSmoke({ env: env as unknown as NodeJS.ProcessEnv, transport: async () => { asked++; throw new Error("asked"); }, say: () => {} });
      assert.deepEqual([r, asked], [null, 0]);
    }
  });

  it("runs every step to its end and prints no key", async () => {
    const r = await smoke();
    assert.deepEqual([r.failed, r.failures], [0, []]);
    assert.equal(r.lines.filter((l) => l.startsWith("ok")).length, 20);
    assert.ok(!r.lines.join("\n").includes(KEY));
  });

  it("fails when Stripe takes a repeated refund for a new one", async () => {
    let n = 0;
    const { env, sim, transport } = cards(), lines: string[] = [];
    const forgetful = (req: StripeRequest) => transport(req.path === "/v1/refunds" && req.method === "POST"
      ? { ...req, headers: { ...req.headers, "Idempotency-Key": `new-${n++}` }, form: req.form.filter(([k]) => !k.startsWith("metadata")) } : req);
    const account = await connected(env, sim);
    assert.ok(await runStripeSmoke({ env: { ...env, STRIPE_TEST_ACCOUNT: account }, transport: forgetful, say: (l) => { lines.push(l); }, pause: async () => {} }));
    assert.ok(lines.some((l) => l.startsWith("FAIL two presses at once")), lines.join("\n"));
  });

  it("fails when a payout does not say which of ours it is", async () => {
    const bare = await smoke((req, res) => req.method === "GET" && req.path === "/v1/payouts" ? { ...res, body: { ...(res.body as Json), data: (res.body as Json)["data"].map((p: Json) => ({ ...p, metadata: {} })) } } : res);
    assert.deepEqual(bare.failures.map((l) => l.slice(5, 33)), ["two presses at once and a th", "it is found by our reference"], bare.lines.join("\n"));
  });

  it("fails when Stripe does not say a dispute is lost", async () => {
    const open = await smoke((req, res) => req.method === "GET" && req.path.startsWith("/v1/disputes/") ? { ...res, body: { ...(res.body as Json), status: "under_review" } } : res);
    assert.ok(open.failures.some((l) => l.startsWith("FAIL it is read as lost")), open.lines.join("\n"));
  });
});
