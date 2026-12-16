/**
 * One Buddy booking's money, as everybody who may look at it sees it.
 *
 *   Ana pays Maya USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is Maya's.
 *
 * After each event the same amount is read from the processor, the journal,
 * the booking, the payment history, every earnings reader and the service
 * receipt. Amounts are hand-written. The routes are the real ones, on loopback.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;

describe("what each person reads about one Buddy payment", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, maya: Buddy;
  const get = (who: string, path: string, by = worker) => by.call("http", who, "GET", path);
  const complete = (b: Buddy) => w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now() WHERE id=$1", [b.booking]);

  beforeEach(async () => {
    w = await paidChangeWorld();
    worker = await w.worker();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    maya = await w.buddyBooking(worker, "maya", "ana", { service: 4000 });
  });
  afterEach(async () => { await w?.close(); });

  /** Every figure a Buddy is shown about their own money, in cents. */
  async function shown(b: Buddy, by = worker) {
    const [dashboard, breakdown, summary, rows, accounts, entries] = await Promise.all(["/rent-a-buddy/dashboard/earnings", "/rent-a-buddy/dashboard/earnings/summary",
      "/rent-a-buddy/me/earnings/summary", "/rent-a-buddy/me/earnings/ledger", "/payments/me/accounts", `/payments/me/entries?causeKind=booking&causeId=${b.booking}`].map((p) => get(b.user, p, by)));
    for (const r of [dashboard, breakdown, summary, rows, accounts, entries]) assert.equal(r.status, 200, JSON.stringify(r.body));
    const cents = (usd: number) => Math.round(usd * 100);
    return {
      earnings: { dashboard: cents(dashboard.body.totalUsd), breakdown: cents(breakdown.body.totalNetUsd), summary: cents(summary.body.estimatedBuddyEarningsUsd) },
      collected: { breakdown: cents(breakdown.body.totalInAppUsd), summary: cents(summary.body.completed.inAppAmountCollected) },
      nothingCollected: [breakdown.body.warning, summary.body.warning].map((t: string) => /No payment has been collected/.test(t)),
      journal: entries.body.entries.reduce((n: number, e: { amountMinor: string }) => n + Number(e.amountMinor), 0),
      balance: Number(accounts.body.accounts.find((a: { accountType: string }) => a.accountType === "user_payable")?.balanceMinor ?? 0),
    };
  }
  const agreed = (minor: number, balance = minor) => ({ earnings: { dashboard: minor, breakdown: minor, summary: minor }, collected: { breakdown: minor, summary: minor }, nothingCollected: [false, false], journal: minor, balance });

  /** Seeded: the Buddy handed over after `agreedMinor` of the 40.00 and Finance holds the booking. Returns the Finance person. */
  async function handedOver(b: Buddy, agreedMinor: number) {
    await w.db.query("UPDATE public.rent_buddy_profiles SET hourly_rate_usd=20 WHERE user_id=$1", [b.user]);
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000, rab_settlement_hold=true WHERE id=$1", [b.booking]);
    await w.db.query(`INSERT INTO public.rab_accepted_segment_terms SELECT b.id,b.buddy_id,1,'timed',7200,4000,'USD',now()-interval '1 day',jsonb_build_object('currency','USD','buddyId',b.buddy_id,'serviceMinor',4000,'tipMinor',0,'milestones','[]'::jsonb) FROM public.rent_buddy_bookings b WHERE b.id=$1`, [b.booking]);
    await w.db.query("INSERT INTO public.rab_rescue_meetups(offer_id,generation,case_revision,seconds,total_minor,code_hash,expires_at,verified_at) VALUES($1,0,1,7200,4000,'\\x00',now(),date_trunc('hour',now())-interval '2 hours')", [b.booking]);
    await w.db.query("INSERT INTO public.rab_served_segments SELECT b.id,b.buddy_id,date_trunc('hour',now())-interval '2 hours',date_trunc('hour',now()),$2,'USD','handoff' FROM public.rent_buddy_bookings b WHERE b.id=$1", [b.booking, agreedMinor]);
    const finance = randomUUID();
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,'finance@local.test')", [finance]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,'finance_local','Finance','admin')", [finance]);
    return finance;
  }
  const receipt = async (who: string) => (await get(who, `/rent-a-buddy/bookings/${maya.booking}/segment-settlement`)).body.statement;
  const intent = async (b: Buddy) => (await w.all<{ intent_ref: string }>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [b.booking]))[0]!.intent_ref;
  const back = (b: Buddy, amountMinor: number, requestKey = "refund") => b.refund(worker, { trigger: "support_decision", amountMinor, requestKey, actorUserId: w.id.ben, actorIsAdmin: true });

  async function paid(b: Buddy, total: number) { assert.equal((await b.checkout(worker, total)).httpStatus, 201); await b.confirm(worker); await w.deliver(worker); await complete(b); }

  it("E1 nothing is collected until the processor confirms, and then every reader says the same", async () => {
    await complete(maya);
    assert.deepEqual(await shown(maya), { earnings: { dashboard: 3600, breakdown: 3600, summary: 3600 }, collected: { breakdown: 0, summary: 0 }, nothingCollected: [true, true], journal: 0, balance: 0 });
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='confirmed', completed_at=NULL WHERE id=$1", [maya.booking]);
    await paid(maya, 4400);
    assert.deepEqual(await shown(maya), agreed(3600));
    assert.deepEqual(await shown(maya, await w.worker()), agreed(3600), "a new worker reads the same");
  });

  it("E2 a partial service, corrected by Finance: the receipt, the journal and the Buddy agree on what was delivered", async () => {
    await paid(maya, 4400);
    const finance = await handedOver(maya, 2400);
    const [payment] = await w.all<{ id: string }>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [maya.booking]);
    const decide = () => worker.call("rpc", "rab_review_segment_correction", { p_admin: finance, p_booking: maya.booking, p_payment: payment!.id, p_delivered: [], p_tax_credit: 160, p_tax_reference: "credit-1", p_reference: "partial", p_due: 2400 });
    const due = await decide();
    assert.deepEqual([due.state, due.refundDueMinor], ["refund_due", 1760], "16.00 of service and its 1.60 tax");
    // The route's next step. Support asks twice; the processor is asked once.
    for (const n of [1, 2]) assert.equal((await back(maya, 1760, `segment/${maya.booking}`)).httpStatus, 202, `request ${n}`);
    const before = await receipt(w.id.ana);
    assert.deepEqual([before.currentCardNetMinor, before.state], [4400, "refund_pending"], "pending until the processor confirms");
    await w.deliver(worker);
    assert.equal((await decide()).state, "reconciled");
    for (const who of [w.id.ana, maya.user]) {
      const r = await receipt(who);
      assert.deepEqual([r.state, r.dueMinor, r.currentCardNetMinor, r.currentPaymentState, r.reference], ["reconciled", 2400, 2640, "current", undefined]);
    }
    assert.deepEqual(await w.buddyBooks(), { "processor_clearing fake USD": -2640, "user_payable maya USD": 2160, "platform_revenue portava USD": 240, "tax_withheld portava USD": 240 });
    assert.deepEqual(w.processor.control.balances(), { platform: { USD: 480 }, recipients: { [maya.recipient]: { USD: 2160 } }, paidOut: {}, providerFees: {} });
    assert.deepEqual(await maya.stored(), { booking: { status: "completed", payment_status: "partial" }, payments: [{ attempt_no: 1, state: "partially_refunded", currency: "USD", captured: 4400, refunded: 1760, fee: 800, fee_refunded: 320 }] });
    assert.deepEqual(await shown(maya), agreed(2160));
    w.evidence("V-partial-service", { receipt: await receipt(w.id.ana), journal: await w.buddyBooks(), processor: w.processor.control.balances(), buddySees: await shown(maya) });
  });

  it("E3 a full refund leaves nothing for anybody", async () => {
    await paid(maya, 4400);
    assert.equal((await back(maya, 4400)).httpStatus, 202);
    assert.deepEqual(await shown(maya), agreed(3600), "not before it is confirmed");
    await w.deliver(worker);
    assert.deepEqual(await shown(maya), agreed(0));
  });

  it("E4 once the Buddy has been paid, a refund waits for Finance and nothing is taken back", async () => {
    await paid(maya, 4400);
    await w.db.query("UPDATE public.rent_buddy_bookings SET dispute_window_expires_at=now() WHERE id=$1", [maya.booking]);
    const period = new Date().toISOString().slice(0, 7), later = new Date(Date.now() + 40 * 86_400_000).toISOString();
    const plan = await worker.call("buddy", "plan", [{ minimumByCurrency: { USD: 100 } }, period], later);
    const [line] = plan.body.report;
    assert.deepEqual([line.result, line.amountMinor], ["planned", 3600]);
    await worker.call("buddy", "execute", [[line.payoutId]], later);
    const payout = async () => (await w.all("SELECT state, amount_minor::int AS minor, payout_ref FROM public.rent_buddy_monthly_payouts"));
    const ref = String((await payout())[0]!.payout_ref);
    for (let n = 0; n < 5 && (await payout())[0]!.state !== "paid"; n++) { w.processor.control.advancePayout(ref); await w.deliver(worker); }
    const sent = { payout: await payout(), processor: w.processor.control.balances(), books: await w.buddyBooks() };
    assert.deepEqual([sent.payout[0]!.state, sent.processor.paidOut], ["paid", { USD: 3600 }]);
    assert.deepEqual(await shown(maya), agreed(3600, 0), "credited, and nothing left to pay out");

    const refused = await back(maya, 4400);
    assert.deepEqual([refused.httpStatus, refused.body.error], [409, "prior_payout_review"]);
    await w.deliver(worker);
    assert.deepEqual({ payout: await payout(), processor: w.processor.control.balances(), books: await w.buddyBooks() }, sent);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rent_buddy_payment_refunds"), 0);

    // Somebody refunds it at the processor itself. The journal has no approved entry for that (3822), so it is never
    // acknowledged: the processor keeps asking, and no screen here claims a balance nobody decided.
    const outside = await w.processor.refundPayment({ idempotencyKey: "outside", intent: { intentRef: await intent(maya), chargeModel: "direct", recipientRef: maya.recipient }, amountMinor: "full", reason: "support_decision", refundPlatformFee: true, reverseTransfer: false });
    assert.equal(outside.status, "ok");
    const events = w.processor.control.webhooks.pending().map((e) => e.providerEventId);
    const answers = (await w.deliver(worker)).map((r: { httpStatus: number }) => r.httpStatus);
    assert.ok(answers.includes(503), JSON.stringify(answers));
    assert.equal((await worker.call("webhook", w.processor.control.webhooks.redeliver(events.at(-1)!))).httpStatus, 503, "and again");
    assert.deepEqual({ payout: await payout(), books: await w.buddyBooks() }, { payout: sent.payout, books: sent.books });
    assert.deepEqual(await shown(maya), agreed(3600, 0));
  });

  it("E5 a lost dispute takes back the whole charge, and the Buddy sees the shortfall", async () => {
    await paid(maya, 4400);
    await handedOver(maya, 4000);
    const d = w.processor.control.openDispute(await intent(maya), "fraudulent"); await w.deliver(worker);
    assert.deepEqual(await shown(maya), agreed(3600), "an open dispute decides nothing");
    assert.equal((await receipt(w.id.ana)).currentPaymentState, "issuer_dispute");
    w.processor.control.resolveDispute(d.disputeRef, "lost"); await w.deliver(worker); await w.deliver(await w.worker());
    // 36.00 credited, 44.00 taken back: the platform still holds its 4.00 and the 4.00 of tax.
    assert.deepEqual(await w.buddyBooks(), { "processor_clearing fake USD": 0, "user_payable maya USD": -800, "platform_revenue portava USD": 400, "tax_withheld portava USD": 400 });
    assert.deepEqual(await shown(maya), agreed(-800));

    // The receipt still calls the returned 44.00 a card balance. The repair is SQL, so it is a proposal (proposals/).
    const says = async () => { const r = await receipt(w.id.ana); return [r.currentCardNetMinor, r.currentPaymentState, r.state]; };
    const was = [4400, "issuer_dispute", "decision_required"];
    const body = () => w.one<string>("SELECT md5(pg_get_functiondef('public.rab_party_segment_balances(uuid)'::regprocedure))");
    const original = await body();
    assert.deepEqual(await says(), was);
    const apply = (file: string) => w.db.query(readFileSync(new URL(`./proposals/${file}`, import.meta.url), "utf8"));
    await apply("rab_lost_dispute_receipt.sql"); await apply("rab_lost_dispute_receipt.sql");
    assert.deepEqual(await says(), [0, "returned_by_issuer", "decision_required"], "Finance still has to decide the service");
    await apply("rab_lost_dispute_receipt.rollback.sql");
    assert.deepEqual([await body(), await says()], [original, was]);
  });

  it("E6 after a replacement each Buddy reads their own booking, and nobody else reads either", async () => {
    await paid(maya, 4400);
    const noa = await w.buddyBooking(worker, "noa", "ana", { service: 2000 });
    await paid(noa, 2200);
    assert.deepEqual([await shown(maya), await shown(noa)], [agreed(3600), agreed(1800)]);

    const ids = async (who: string, query = "") => (await get(who, `/payments/me/entries${query}`)).body.entries.map((e: { causeId: string }) => e.causeId);
    assert.deepEqual([await ids(maya.user), await ids(noa.user)], [[maya.booking], [noa.booking]]);
    const strangers = { "another account": w.id.ben, "the other Buddy": noa.user };
    for (const [name, who] of Object.entries(strangers)) {
      assert.deepEqual(await ids(who, `?causeKind=booking&causeId=${maya.booking}`), [], name);
      for (const [path, method, status] of [["segment-settlement", "GET", 403], ["payment/quote", "GET", 404], ["payment/checkout", "POST", 404], ["payment/refund", "POST", 404]] as const) {
        const r = await worker.call("http", who, method, `/rent-a-buddy/bookings/${maya.booking}/${path}`, method === "POST" ? { trigger: "cancelled_before_service", expectedTotalMinor: 4400, paymentMethodRef: "fake_pm_card" } : undefined);
        assert.equal(r.status, status, `${name}: ${path} ${JSON.stringify(r.body)}`);
        assert.ok(!/4400|3600|2640/.test(JSON.stringify(r.body)), `${name}: ${path} says no amount`);
      }
    }
    assert.deepEqual([await shown(maya), await shown(noa)], [agreed(3600), agreed(1800)]);
  });

  it("E7 a journal that cannot be read is a refusal, never a smaller number", async () => {
    await paid(maya, 4400);
    await w.db.query("CREATE OR REPLACE FUNCTION public.payment_party_ledger(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic outage'; END$$");
    for (const p of ["/rent-a-buddy/dashboard/earnings", "/rent-a-buddy/dashboard/earnings/summary", "/rent-a-buddy/me/earnings/summary", "/rent-a-buddy/me/earnings/ledger", "/payments/me/accounts"]) {
      const r = await get(maya.user, p);
      assert.ok(r.status >= 500, `${p} ${r.status} ${JSON.stringify(r.body)}`);
    }
  });
});
