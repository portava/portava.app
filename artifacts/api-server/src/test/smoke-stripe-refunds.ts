/**
 * What Stripe itself does with the refunds, lost disputes and payouts that the simulator (helpers/stripeSimulator.ts)
 * only imitates. Run by hand against Stripe TEST MODE, through the real adapter. It is not part of any test run.
 *
 *   STRIPE_SECRET_KEY    a TEST key of the platform. The adapter refuses a live one, and so does this file.
 *   STRIPE_TEST_ACCOUNT  a connected account in test mode that can take card payments and does direct charges
 *
 *   node --env-file=<your file> --import tsx/esm src/test/smoke-stripe-refunds.ts
 *
 * It makes test charges on that account with Stripe's own test cards. No real money, no database, no personal data. It
 * prints what was compared and never a key. `fact` lines are things Stripe does not document: read them, they cannot fail.
 */
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { intentHandle, type PaymentIntentSnapshot, type PaymentResult } from "../services/payments/PaymentProvider.js";
import { createStripeConnectProvider, fetchStripeTransport, type StripeTransport } from "../services/payments/StripeConnectProvider.js";
import { lossShare, refundFeeMinor } from "../services/payments/bookingPayments/lossShare.js";
import { buildCharge } from "./helpers/paymentFixtures.js";

type Json = Record<string, any>;
export interface SmokeOptions { env: NodeJS.ProcessEnv; transport?: StripeTransport; say?: (line: string) => void; pause?: (ms: number) => Promise<void> }

/** The number of checks that failed, or null when it could not start. */
export async function runStripeSmoke({ env, transport = fetchStripeTransport, say = console.log, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }: SmokeOptions): Promise<number | null> {
  const key = env["STRIPE_SECRET_KEY"] ?? "", account = env["STRIPE_TEST_ACCOUNT"] ?? "";
  if (!/^(sk|rk)_test_/.test(key) || !/^acct_\w+$/.test(account)) {
    say("Not run. It needs STRIPE_SECRET_KEY (a test key) and STRIPE_TEST_ACCOUNT (a connected test account).");
    return null;
  }
  const stripe = createStripeConnectProvider({ env, transport }), run = randomUUID().slice(0, 8);
  let failed = 0;
  const check = (name: string, good: boolean, seen: unknown) => { if (!good) failed++; say(`${good ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(seen)}`); };
  const fact = (name: string, seen: unknown) => say(`fact ${name}: ${JSON.stringify(seen)}`);
  const ok = <T>(r: PaymentResult<T>, what: string): T => { if (r.status !== "ok") throw new Error(`${what}: ${r.status} ${r.reason}`); return r.value; };
  /** A request the adapter has no operation for: sets the scene, as the card's bank or the Buddy would. */
  const raw = async (method: "GET" | "POST", path: string, pairs: Array<[string, string]> = []): Promise<Json> => {
    const r = await transport({ method, path, query: method === "GET" ? pairs : [], form: method === "POST" ? pairs : [],
      headers: { Authorization: `Bearer ${key}`, "Stripe-Account": account, ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) } });
    if (r.status >= 300) throw new Error(`${method} ${path}: HTTP ${r.status} ${(r.body as Json)?.["error"]?.code ?? ""}`);
    return r.body as Json;
  };
  const until = async <T>(read: () => Promise<T>, done: (v: T) => boolean, seconds: number): Promise<T> => {
    for (let waited = 0; ; waited += 5) { const v = await read(); if (done(v) || waited >= seconds) return v; await pause(5_000); }
  };
  const paid = async (name: string, card: string, commissionMinor?: number): Promise<PaymentIntentSnapshot> => {
    const request = await buildCharge({ key: `smoke-${run}-${name}`, recipientRef: account, serviceMinor: 4000, ...(commissionMinor === undefined ? {} : { commissionMinor }) });
    const made = ok(await stripe.createPaymentIntent(request), `create ${name}`);
    return ok(await stripe.confirmPaymentIntent({ idempotencyKey: `smoke-${run}-${name}-confirm`, intent: intentHandle(made), paymentMethodRef: card, returnUrl: "https://example.com/return" }), `confirm ${name}`);
  };
  const read = async (p: PaymentIntentSnapshot) => ok(await stripe.getPaymentIntent(intentHandle(p)), "read");
  const refund = (p: PaymentIntentSnapshot, name: string, amountMinor: number | "full") => stripe.refundPayment({ idempotencyKey: `smoke-${run}-${name}`, intent: intentHandle(p), amountMinor, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false });
  const figures = (p: PaymentIntentSnapshot, lostMinor: number) => ({ capturedMinor: p.amountCapturedMinor, refundedMinor: p.amountRefundedMinor, feeCollectedMinor: p.platformFeeCollectedMinor,
    feeRefundedMinor: p.platformFeeRefundedMinor, providerFeeMinor: 0, approvedFeeMinor: null, lostMinor });

  const steps: Array<[string, () => Promise<void>]> = [
    ["a refund pressed twice", async () => {
      const p = await paid("twice", "pm_card_visa");
      const [a, b] = await Promise.all([refund(p, "r1", 1100), refund(p, "r1", 1100)]);
      const again = ok(await refund(p, "r1", 1100), "repeat"), now = await read(p);
      check("two presses at once and a third later make one refund", now.amountRefundedMinor === 1100 && [a, b].every((r) => r.status !== "ok" || r.value.refundRef === again.refundRef), { refunded: now.amountRefundedMinor, answers: [a, b].map((r) => r.status === "ok" ? "ok" : r.reason) });
      const other = await refund(p, "r1", 1200);
      check("the same request for another amount is refused", other.status !== "ok" && (await read(p)).amountRefundedMinor === 1100, other.status === "ok" ? "ok" : other.reason);
      const found = ok(await stripe.findRefund!({ intent: intentHandle(p), requestKey: `smoke-${run}-r1`, refundRef: null }), "findRefund");
      check("Finance finds it by its request, with Stripe's request ids", found.refund?.refundRef === again.refundRef && found.complete && found.requestIds.length >= 2 && found.refund.amount.amountMinor === 1100, { state: found.refund?.state, requestIds: found.requestIds.length });
      const none = ok(await stripe.findRefund!({ intent: intentHandle(p), requestKey: `smoke-${run}-never-sent`, refundRef: null }), "findRefund");
      check("a refund never asked for is not found", none.refund === null && none.complete, none.seen.length);
    }],
    ["how Stripe rounds the fee of a part refund", async () => {
      for (const [commission, amount] of [[399, 1100], [401, 1333], [1, 2000]] as const) {
        const p = await paid(`round-${commission}`, "pm_card_visa", commission);
        ok(await refund(p, `round-${commission}-r`, amount), "refund");
        const now = await read(p), rule = refundFeeMinor({ ...figures(now, 0) });
        check(`fee ${now.platformFeeCollectedMinor}, refund ${amount} of ${now.amountCapturedMinor}`, now.platformFeeRefundedMinor === rule, { stripe: now.platformFeeRefundedMinor, rule });
      }
    }],
    ["a refund that is pending, and one that fails later", async () => {
      const waiting = await paid("pending", "pm_card_pendingRefund");
      const asked = await refund(waiting, "pending-r", 1100);
      fact("a refund Stripe has not finished", { state: asked.status === "ok" ? asked.value.state : asked.reason, refunded: (await read(waiting)).amountRefundedMinor });
      const p = await paid("fails", "pm_card_refundFail");
      ok(await refund(p, "fails-r", "full"), "refund");
      const before = await read(p);
      const look = async () => ok(await stripe.findRefund!({ intent: intentHandle(p), requestKey: `smoke-${run}-fails-r`, refundRef: null }), "findRefund");
      const after = await until(look, (f) => f.refund?.state === "failed", 420);
      check("a refund that arrived nowhere is read as failed", after.refund?.state === "failed", after.refund?.state);
      fact("the counters before and after it failed", { refunded: [before.amountRefundedMinor, after.intent.amountRefundedMinor], fee: [before.platformFeeRefundedMinor, after.intent.platformFeeRefundedMinor] });
      const replay = await refund(p, "fails-r", "full");
      fact("asking again for the refund that failed", replay.status === "ok" ? replay.value.state : replay.reason);
    }],
    ["a lost dispute", async () => {
      const p = await paid("lost", "pm_card_createDispute");
      const list = await until(() => raw("GET", "/v1/disputes", [["payment_intent", p.intentRef]]), (l) => l["data"]?.length > 0, 120);
      const ref = String(list["data"]?.[0]?.id);
      const find = async () => ok(await stripe.findDispute!({ intent: intentHandle(p), disputeRef: ref }), "findDispute");
      const open = await find();
      check("an open dispute is read with its amount, payment and account", open.dispute.state === "needs_response" && open.dispute.amount.amountMinor === p.amountCapturedMinor && open.dispute.intentRef === p.intentRef && open.dispute.recipientRef === account && !open.dispute.livemode, open.dispute.state);
      const blocked = await refund(p, "lost-r", 100);
      check("a disputed charge is not refunded", blocked.status !== "ok", blocked.status === "ok" ? "ok" : blocked.reason);
      await raw("POST", `/v1/disputes/${ref}`, [["evidence[uncategorized_text]", "losing_evidence"], ["submit", "true"]]);
      const lost = await until(find, (d) => d.dispute.state === "lost", 120);
      check("it is read as lost", lost.dispute.state === "lost", lost.dispute.state);
      check("Stripe gives no fee back by itself", lost.intent.platformFeeRefundedMinor === 0, lost.intent.platformFeeRefundedMinor);
      const rule = lossShare(figures(lost.intent, lost.dispute.amount.amountMinor));
      const give = (lostDispute: boolean) => stripe.returnPlatformFee({ idempotencyKey: `smoke-${run}-fee`, intent: intentHandle(p), totalReturnedMinor: rule.feeTargetMinor, ...(lostDispute ? { lostDispute: true as const } : {}) });
      check("the fee is not returned unless the request is for a lost dispute", (await give(false)).status !== "ok", null);
      const both = await Promise.all([give(true), give(true)]), now = await read(p);
      check("Portava's fee goes back once, also when asked twice at once", now.platformFeeRefundedMinor === rule.feeTargetMinor, { rule: rule.feeTargetMinor, stripe: now.platformFeeRefundedMinor, answers: both.map((r) => r.status === "ok" ? "ok" : r.reason) });
      check("nothing is left for the books to adjust", lossShare(figures(now, lost.dispute.amount.amountMinor)).adjustmentMinor === 0, null);
    }],
    ["a won dispute", async () => {
      const p = await paid("won", "pm_card_createDispute");
      const list = await until(() => raw("GET", "/v1/disputes", [["payment_intent", p.intentRef]]), (l) => l["data"]?.length > 0, 120);
      const ref = String(list["data"]?.[0]?.id);
      await raw("POST", `/v1/disputes/${ref}`, [["evidence[uncategorized_text]", "winning_evidence"], ["submit", "true"]]);
      const won = await until(async () => ok(await stripe.findDispute!({ intent: intentHandle(p), disputeRef: ref }), "findDispute"), (d) => d.dispute.state === "won", 120);
      check("it is read as won", won.dispute.state === "won", won.dispute.state);
    }],
    ["a payout asked for twice, and the proof of it", async () => {
      await paid("funds", "pm_card_bypassPending"); // its money can be paid out at once
      const reference = { kind: "rab_monthly_payout", id: randomUUID() } as const, since = new Date(Date.now() - 3_600_000).toISOString();
      const ask = () => stripe.requestPayout({ idempotencyKey: `smoke-${run}-paid-out`, kind: "payout", recipientRef: account, amount: { amountMinor: 1000, currency: "USD" }, reference });
      const both = await Promise.all([ask(), ask()]), again = ok(await ask(), "payout");
      const look = async (id: string) => ok(await stripe.findPayout!({ recipientRef: account, reference: { kind: "rab_monthly_payout", id }, since }), "findPayout");
      const found = await look(reference.id), [match] = found.matches;
      check("two presses at once and a third later make one payout", found.matches.length === 1 && both.every((r) => r.status !== "ok" || r.value.payoutRef === again.payoutRef), { matches: found.matches.length, answers: both.map((r) => r.status === "ok" ? "ok" : r.reason) });
      check("it is found by our reference, with its amount, account and Stripe's request ids", match?.payoutRef === again.payoutRef && match.amount.amountMinor === 1000 && match.amount.currency === "USD" && found.recipientRef === account && found.complete && found.requestIds.length >= 2, { state: match?.state, requestIds: found.requestIds.length });
      const none = await look(randomUUID());
      check("a payout never asked for is not found", none.matches.length === 0 && none.complete, none.seen.length);
      fact("the state of a payout just made", match?.state);
    }],
    ["a payout larger than the balance", async () => {
      const r = await stripe.requestPayout({ idempotencyKey: `smoke-${run}-payout`, kind: "payout", recipientRef: account, amount: { amountMinor: 99_999_900, currency: "USD" }, reference: { kind: "rab_payout", id: `smoke-${run}` } });
      check("Stripe refuses it and the adapter says why", r.status === "declined" && r.reason === "insufficient_balance", r.status === "ok" ? "ok" : r.reason);
    }],
  ];
  for (const [name, step] of steps) {
    say(`\n${name}`);
    try { await step(); } catch (e) { check("could not be finished", false, (e as Error).message); }
  }
  say(`\n${failed === 0 ? "Everything agreed with Stripe test mode." : `${failed} check(s) did not agree.`}`);
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const failed = await runStripeSmoke({ env: process.env });
  process.exitCode = failed === null ? 2 : failed ? 1 : 0;
}
