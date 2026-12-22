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
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";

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
    const [home, dashboard, breakdown, summary, rows, accounts, entries] = await Promise.all(["/rent-a-buddy/dashboard", "/rent-a-buddy/dashboard/earnings", "/rent-a-buddy/dashboard/earnings/summary",
      "/rent-a-buddy/me/earnings/summary", "/rent-a-buddy/me/earnings/ledger", "/payments/me/accounts", `/payments/me/entries?causeKind=booking&causeId=${b.booking}`].map((p) => get(b.user, p, by)));
    for (const r of [home, dashboard, breakdown, summary, rows, accounts, entries]) assert.equal(r.status, 200, JSON.stringify(r.body));
    const cents = (usd: number) => Math.round(usd * 100);
    return {
      earnings: { home: cents(home.body.totalEarningsUsd), dashboard: cents(dashboard.body.totalUsd), booking: cents(dashboard.body.bookings.find((x: { bookingId: string }) => x.bookingId === b.booking)?.netUsd), breakdown: cents(breakdown.body.totalNetUsd), summary: cents(summary.body.estimatedBuddyEarningsUsd) },
      collected: { breakdown: cents(breakdown.body.totalInAppUsd), summary: cents(summary.body.completed.inAppAmountCollected) },
      nothingCollected: [breakdown.body.warning, summary.body.warning].map((t: string) => /No payment has been collected/.test(t)),
      journal: entries.body.entries.reduce((n: number, e: { amountMinor: string }) => n + Number(e.amountMinor), 0),
      balance: Number(accounts.body.accounts.find((a: { accountType: string }) => a.accountType === "user_payable")?.balanceMinor ?? 0),
    };
  }
  const agreed = (minor: number, balance = minor) => ({ earnings: { home: minor, dashboard: minor, booking: minor, breakdown: minor, summary: minor }, collected: { breakdown: minor, summary: minor }, nothingCollected: [false, false], journal: minor, balance });

  const receipt = async (who: string) => (await get(who, `/rent-a-buddy/bookings/${maya.booking}/segment-settlement`)).body.statement;
  const intent = async (b: Buddy) => (await w.all<{ intent_ref: string }>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [b.booking]))[0]!.intent_ref;
  const back = (b: Buddy, amountMinor: number, requestKey = "refund") => b.refund(worker, { trigger: "support_decision", amountMinor, requestKey, actorUserId: w.id.ben, actorIsAdmin: true });

  async function paid(b: Buddy, total: number) { assert.equal((await b.checkout(worker, total)).httpStatus, 201); await b.confirm(worker); await w.deliver(worker); await complete(b); }

  it("E1 nothing is collected until the processor confirms, and then every reader says the same", async () => {
    await complete(maya);
    assert.deepEqual(await shown(maya), { earnings: { home: 3600, dashboard: 3600, booking: 3600, breakdown: 3600, summary: 3600 }, collected: { breakdown: 0, summary: 0 }, nothingCollected: [true, true], journal: 0, balance: 0 });
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='confirmed', completed_at=NULL WHERE id=$1", [maya.booking]);
    await paid(maya, 4400);
    assert.deepEqual(await shown(maya), agreed(3600));
    assert.deepEqual(await shown(maya, await w.worker()), agreed(3600), "a new worker reads the same");
  });

  it("E2 a partial service, corrected by Finance: the receipt, the journal and the Buddy agree on what was delivered", async () => {
    await paid(maya, 4400);
    const finance = await maya.handedOver(2400);
    const [payment] = await w.all<{ id: string }>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [maya.booking]);
    const decide = () => worker.call("rpc", "rab_review_segment_correction", { p_admin: finance, p_booking: maya.booking, p_payment: payment!.id, p_delivered: [], p_tax_credit: 160, p_tax_reference: "credit-1", p_reference: "partial", p_due: 2400 });
    const due = await decide();
    assert.deepEqual([due.state, due.refundDueMinor], ["refund_due", 1760], "16.00 of service and its 1.60 tax");
    // The route's next step (settleReviewedSegment): the review asks under its own key. Asked twice; the processor is
    // asked once. The review's key is not for anyone else: a plain support request under it is refused, nothing sent.
    const reviewed = () => maya.refund(worker, { trigger: "support_decision", amountMinor: 1760, requestKey: `segment/${maya.booking}`, actorUserId: w.id.ben, actorIsAdmin: true, reviewed: true });
    const plain = await back(maya, 1760, `segment/${maya.booking}`);
    assert.deepEqual([plain.httpStatus, plain.body.error, plain.body.changed, w.operations.filter((o) => o.method === "refundPayment").length], [409, "refund_terms_changed", ["review"], 0]);
    for (const n of [1, 2]) assert.equal((await reviewed()).httpStatus, 202, `request ${n}`);
    assert.equal(w.operations.filter((o) => o.method === "refundPayment").length, 1);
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

  it("E4 once the Buddy has been paid, a refund asked for here waits for Finance, and one made at the processor itself is owed by the Buddy", async () => {
    await paid(maya, 4400);
    await w.db.query("UPDATE public.rent_buddy_bookings SET dispute_window_expires_at=now() WHERE id=$1", [maya.booking]);
    const period = new Date().toISOString().slice(0, 7), later = new Date(Date.now() + 40 * 86_400_000).toISOString();
    const plan = await worker.call("buddy", "plan", [{ minimumByCurrency: { USD: 100 } }, period], later);
    const [line] = plan.body.report;
    assert.deepEqual([line.result, line.amountMinor], ["planned", 3600]);
    // A replay can contain older payouts. Follow the exact plan and check that
    // executing it and refusing a refund leave every other payout unchanged.
    const others = () => w.all("SELECT to_jsonb(p) FROM public.rent_buddy_monthly_payouts p WHERE id<>$1 ORDER BY id", [line.payoutId]);
    const before = await others();
    await worker.call("buddy", "execute", [[line.payoutId]], later);
    const payout = () => w.all("SELECT state, amount_minor::int AS minor, payout_ref FROM public.rent_buddy_monthly_payouts WHERE id=$1", [line.payoutId]);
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

    // Somebody refunds it at the processor itself, with Portava's fee. It comes off what Maya earns next, like a lost dispute
    // (owner, 2026-12-18), and is taken once, however often the processor reports it.
    const outside = await w.processor.refundPayment({ idempotencyKey: "outside", intent: { intentRef: await intent(maya), chargeModel: "direct", recipientRef: maya.recipient }, amountMinor: "full", reason: "support_decision", refundPlatformFee: true, reverseTransfer: false });
    assert.equal(outside.status, "ok");
    const events = w.processor.control.webhooks.pending().map((e) => e.providerEventId);
    const answers = (await w.deliver(worker)).map((r: { httpStatus: number }) => r.httpStatus);
    assert.ok(answers.every((status: number) => status === 200), JSON.stringify(answers));
    assert.equal((await worker.call("webhook", w.processor.control.webhooks.redeliver(events.at(-1)!))).httpStatus, 200, "and again");
    assert.deepEqual([await payout(), await w.buddyBooks()], [sent.payout, { "processor_clearing fake USD": 0, "user_payable maya USD": 0, "platform_revenue portava USD": 0, "tax_withheld portava USD": 0 }], "the charge itself, without the payout");
    assert.deepEqual(await shown(maya), agreed(0, -3600), "nothing earned here any more, and 36.00 owed");
    assert.deepEqual(await others(), before);
  });

  it("E5 a lost dispute takes back what the Buddy earned from the charge, and Portava bears the rest", async () => {
    await paid(maya, 4400);
    await maya.handedOver(4000);
    const d = w.processor.control.openDispute(await intent(maya), "fraudulent"); await w.deliver(worker);
    assert.deepEqual(await shown(maya), agreed(3600), "an open dispute decides nothing");
    assert.equal((await receipt(w.id.ana)).currentPaymentState, "issuer_dispute");
    w.processor.control.resolveDispute(d.disputeRef, "lost"); await w.deliver(worker); await w.deliver(await w.worker());
    // 44.00 taken back: the 36.00 the Buddy earned, and 8.00 from Portava, which had 4.00 of it and still owes the 4.00 of tax.
    assert.deepEqual(await w.buddyBooks(), { "processor_clearing fake USD": 0, "user_payable maya USD": 0, "platform_revenue portava USD": -400, "tax_withheld portava USD": 400 });
    assert.deepEqual(await shown(maya), agreed(0));

    // The receipt still calls the returned 44.00 a card balance. The repair is SQL, so it is a proposal (proposals/).
    const says = async () => { const r = await receipt(w.id.ana); return [r.currentCardNetMinor, r.currentPaymentState, r.state]; };
    const was = [4400, "issuer_dispute", "decision_required"];
    const body = () => w.one<string>("SELECT md5(pg_get_functiondef('public.rab_party_segment_balances(uuid)'::regprocedure))");
    const original = await body();
    assert.deepEqual(await says(), was);
    const apply = (file: string) => w.db.query(readFileSync(new URL(`./proposals/${file}`, import.meta.url), "utf8"));
    await apply("rab_lost_dispute_receipt.sql"); await apply("rab_lost_dispute_receipt.sql");
    assert.deepEqual(await says(), [0, "returned_by_issuer", "decision_required"], "Finance still has to decide the service");
    // It says so only while that is settled. Each of these is undone before the next.
    const unsettled = async (sql: string) => {
      await w.db.query("BEGIN; SET LOCAL session_replication_role=replica");
      try { await w.db.query(sql); return await w.one<Record<string, unknown>>("SELECT public.rab_party_segment_balances($1)", [maya.booking]); } finally { await w.db.query("ROLLBACK"); }
    };
    const payment = `booking_id='${maya.booking}'`, entry = `ARRAY['${d.disputeRef}']`;
    const shows = async (sql: string) => { const r = await unsettled(sql); return [r["currentCardNetMinor"], r["currentPaymentState"]]; };
    assert.deepEqual({
      notBooked: await shows("UPDATE public.payment_transactions SET scope='elsewhere' WHERE kind='chargeback'"),
      otherAmount: await shows(`UPDATE public.rent_buddy_booking_payments SET disputes=jsonb_set(disputes, ${entry}||ARRAY['accepted','amountMinor'], '4000') WHERE ${payment}`),
      contradicted: await shows(`UPDATE public.rent_buddy_booking_payments SET disputes=jsonb_set(disputes, ${entry}||ARRAY['reconcile'], '{"state":"won","amountMinor":4400,"currency":"USD","updatedAt":"2026-12-16T09:00:00Z","reason":"outcome_changed"}') WHERE ${payment}`),
      anotherOpen: await shows(`UPDATE public.rent_buddy_booking_payments SET disputes=disputes||'{"dp_other":{"accepted":{"state":"needs_response","amountMinor":1,"currency":"USD","updatedAt":"2026-12-16T09:00:00Z"},"reconcile":null}}' WHERE ${payment}`),
      noEvidence: await shows(`ALTER TABLE public.rent_buddy_booking_payments DROP CONSTRAINT rbbp_dispute_state; UPDATE public.rent_buddy_booking_payments SET disputes='{}' WHERE ${payment}`),
      reversed: await shows(`INSERT INTO public.payment_transactions SELECT (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid(), 'kind', 'reversal', 'idempotency_key', 'fixture', 'reverses_transaction_id', t.id))).*
        FROM public.payment_transactions t WHERE t.kind='chargeback' AND t.cause_id='${maya.booking}'`),
    }, { reversed: [4400, "issuer_dispute"], notBooked: [4400, "issuer_dispute"], otherAmount: [0, "issuer_dispute"], contradicted: [0, "issuer_dispute"], anotherOpen: [0, "issuer_dispute"], noEvidence: [0, "issuer_dispute"] });
    assert.deepEqual(await says(), [0, "returned_by_issuer", "decision_required"]);

    await apply("rab_lost_dispute_receipt.rollback.sql");
    assert.deepEqual([await body(), await says()], [original, was]);
    // Neither file replaces a definition it does not know.
    const later = "DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.rab_party_segment_balances(uuid)'::regprocedure), E'\\nBEGIN\\n', E'\\nBEGIN\\n -- a later change\\n'); END $x$";
    await w.db.query(later);
    for (const [file, why] of [["rab_lost_dispute_receipt.sql", /is not the definition this replaces/], ["rab_lost_dispute_receipt.rollback.sql", /ROLLBACK REFUSED/]] as const) {
      await assert.rejects(apply(file), why);
      await w.db.query("ROLLBACK");
    }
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

  /** The month is over, the dispute window is closed, and Finance has planned what is owed. */
  async function plannedPayout() {
    await w.db.query("UPDATE public.rent_buddy_bookings SET dispute_window_expires_at=now() WHERE id=$1", [maya.booking]);
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString();
    const plan = await worker.call("buddy", "plan", [{ minimumByCurrency: { USD: 100 } }, new Date().toISOString().slice(0, 7)], later);
    const id = String(plan.body.report[0].payoutId);
    return { id, minor: plan.body.report[0].amountMinor as number, send: async (by: Worker) => (await by.call("buddy", "execute", [[id]], later)).body.results[0].result as string,
      row: async () => (await w.all("SELECT state, amount_minor::int AS minor, payout_ref, failure_code FROM public.rent_buddy_monthly_payouts WHERE id=$1", [id]))[0]! };
  }

  it("E8 a payout planned before a refund is not sent at its old amount", async () => {
    await paid(maya, 4400);
    const payout = await plannedPayout(), planned = await payout.row();
    assert.deepEqual([payout.minor, planned.state], [3600, "planned"]);
    assert.equal((await back(maya, 1100)).httpStatus, 202);
    assert.equal(await payout.send(worker), "refund_pending", "before the processor confirms it");
    await w.deliver(worker);
    assert.equal(await payout.send(await w.worker()), "payments_changed", "and after");
    assert.deepEqual(await payout.row(), { ...planned, state: "carried_forward" }, "the plan is taken back, and nothing left");
    const b = w.processor.control.balances();
    // 11.00 back, of which the platform returned floor(800 x 1100 / 4400) = 2.00: Maya is owed 36.00 - 9.00.
    assert.deepEqual([b.recipients[maya.recipient], b.paidOut, await w.buddyBooks()], [{ USD: 2700 }, {}, { "processor_clearing fake USD": -3300, "user_payable maya USD": 2700, "platform_revenue portava USD": 300, "tax_withheld portava USD": 300 }]);
    assert.deepEqual(await shown(maya), agreed(2700));
    w.evidence("V-stale-payout", { planned, refundMinor: 1100, after: { payout: await payout.row(), processor: b, journal: await w.buddyBooks(), buddySees: await shown(maya) } });
    const next = await plannedPayout();
    assert.deepEqual([next.minor, await next.send(worker)], [2700, "requested"], "the next plan pays what is left, once");
  });

  it("E9 the payout leaves and the worker dies before it hears so: a refund waits, and the next worker pays nothing twice", async () => {
    await paid(maya, 4400);
    const payout = await plannedPayout();
    w.loseReply("requestPayout", "after");
    await assert.rejects(payout.send(worker), WorkerGone);
    const next = await w.worker();
    assert.deepEqual([(await payout.row()).state, (await payout.row()).payout_ref], ["planned", null], "all the database knows");
    const refused = await maya.refund(next, { trigger: "support_decision", amountMinor: 1100, requestKey: "refund", actorUserId: w.id.ben, actorIsAdmin: true });
    assert.deepEqual([refused.httpStatus, refused.body.error], [409, "prior_payout_review"]);
    let retries = 0;
    w.distort((method, real) => { if (method === "requestPayout") retries++; return real; });
    assert.equal(await payout.send(next), "outcome_unknown");
    assert.equal(retries, 0, "the replacement worker must not resend an uncertain payout");
    assert.equal((await payout.row()).failure_code, "no_answer_recorded");
    await w.deliver(next);
    assert.ok((await payout.row()).payout_ref, "the provider event identifies the original payout");
    for (let n = 0; n < 5 && (await payout.row()).state !== "paid"; n++) { w.processor.control.advancePayout(String((await payout.row()).payout_ref)); await w.deliver(next); }
    const b = w.processor.control.balances();
    assert.deepEqual([(await payout.row()).state, (await payout.row()).failure_code, b.paidOut, b.recipients[maya.recipient]], ["paid", null, { USD: 3600 }, { USD: 0 }]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rent_buddy_payment_refunds"), 0);
    assert.deepEqual(await shown(maya, next), agreed(3600, 0));
    // The booking's own entries are unchanged; the payout is booked once, on its own key. Maya's 36.00 leaves clearing.
    const paidOut = await w.all<{ key: string; entries: Array<{ account: string; owner: string; minor: number }> }>(`SELECT t.idempotency_key AS key,
      json_agg(json_build_object('account',a.account_type,'owner',coalesce(pr.name,pp.label),'minor',e.amount_minor::int) ORDER BY a.account_type) AS entries
      FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id
      LEFT JOIN public.payment_parties pp ON pp.id=a.owner_id LEFT JOIN public.profiles pr ON pr.id=pp.profile_id
      WHERE t.scope='rab_payments' AND t.cause_kind='adjustment' AND t.cause_id='rab_payout:'||$1 GROUP BY t.id`, [payout.id]);
    assert.deepEqual(paidOut.map((t) => t.entries), [[{ account: "processor_clearing", owner: "fake", minor: 3600 }, { account: "user_payable", owner: "maya", minor: -3600 }]], JSON.stringify(paidOut));
    assert.deepEqual(await w.buddyBooks(), { "processor_clearing fake USD": -4400, "user_payable maya USD": 3600, "platform_revenue portava USD": 400, "tax_withheld portava USD": 400 });
    w.evidence("V-lost-payout-answer", { payout: await payout.row(), refund: refused, processor: b, journal: await w.buddyBooks(), payoutJournal: paidOut, buddySees: await shown(maya, next) });
  });

  it("E10 one of two milestones was delivered: it alone is paid for, and its processor, journal, receipt and earnings agree", async () => {
    // 37.00 of service + 3.70 tax + a 2.25 tip named for Noa. The briefing (11.07) happened; the walk (25.93) did not.
    const noa = await w.buddyBooking(worker, "noa", "ana", { service: 3700 });
    assert.equal((await noa.checkout(worker, 4295, 225)).httpStatus, 201);
    await noa.confirm(worker); await w.deliver(worker); await complete(noa);
    const milestones = [{ id: "arrival", label: "Arrival briefing", amountMinor: 1107 }, { id: "walk", label: "Guided walk", amountMinor: 2593 }];
    const finance = await noa.handedOver(1107, 225, milestones);
    const payment = await w.one<string>("SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [noa.booking]);
    const before = { stored: await noa.stored(), journal: await w.buddyBooks(), processor: w.processor.control.balances() };
    assert.deepEqual(before.journal, { "processor_clearing fake USD": -4295, "user_payable noa USD": 3555, "platform_revenue portava USD": 370, "tax_withheld portava USD": 370 });
    const settle = (delivered: string[]) => worker.call("settle", { p_admin: finance, p_booking: noa.booking, p_payment: payment, p_delivered: delivered, p_tax_credit: 259, p_tax_reference: "credit-1", p_reference: "partial", p_due: 1107 });
    await assert.rejects(settle(["walk"]), /segment_terms_changed/, "the milestone that was not delivered");
    assert.equal((await settle(["arrival"])).state, "refund_pending");
    await w.deliver(worker);
    const settled = await settle(["arrival"]);
    assert.equal(settled.state, "reconciled");
    // Back: 25.93 + 2.59 tax = 28.52. Commission floor(11.07 x 10%) = 1.10, tax 1.11. Noa: 11.07 - 1.10 + 2.25 = 12.22.
    const after = { stored: await noa.stored(), journal: await w.buddyBooks(), processor: w.processor.control.balances() };
    assert.deepEqual(after.journal, { "processor_clearing fake USD": -1443, "user_payable noa USD": 1222, "platform_revenue portava USD": 110, "tax_withheld portava USD": 111 });
    assert.deepEqual([after.processor.platform, after.processor.recipients[noa.recipient]], [{ USD: 221 }, { USD: 1222 }]);
    assert.deepEqual(after.stored.payments, [{ attempt_no: 1, state: "partially_refunded", currency: "USD", captured: 4295, refunded: 2852, fee: 740, fee_refunded: 519 }]);
    const receipts: Record<string, unknown> = {};
    for (const [name, who] of [["traveler", w.id.ana], ["buddy", noa.user]] as const) {
      const { statement } = (await get(who, `/rent-a-buddy/bookings/${noa.booking}/segment-settlement`)).body;
      assert.deepEqual([statement.state, statement.dueMinor, statement.currentCardNetMinor], ["reconciled", 1107, 1443], name);
      receipts[name] = statement;
    }
    assert.deepEqual(await shown(noa), agreed(1222));
    w.evidence("V-milestones", { milestones, delivered: ["arrival"], before, after, decision: settled, receipts, buddySees: await shown(noa) });
  });

  it("E11 a member who is removed keeps their own payment history and can read nobody else's", async () => {
    const tour = await (await w.day("Tour", { currency: "USD", hour: 6, budget: 5000, crew: ["ana", "ben", "cam"] })).offer({ shares: { ana: 1000, ben: 700 } });
    await tour.share(); await tour.agree(); tour.confirm("tour");
    const [hers, his] = await w.buyShared(worker, tour, ["ana", "ben"]) as [string, string];
    const review = `/trips/${w.trip}/plan/whole-trails`;
    const sees = async (who: string) => {
      const [mine, herEntries, request, payments, list] = await Promise.all(["/payments/me/entries", `/payments/me/entries?causeKind=trail_fare&causeId=${hers}`, `${review}/${tour.request}`, `${review}/${tour.request}/fare-payments`, review].map((p) => get(who, p)));
      return { entries: mine!.body.entries.map((e: { causeId: string; amountMinor: string }) => [e.causeId, e.amountMinor]), hers: herEntries!.body.entries?.length ?? herEntries!.body, request: request!.status, payments: payments!.status,
        listed: Array.isArray(list!.body) ? list!.body.length : list!.body, says: JSON.stringify([request!.body, payments!.body, list!.body]) };
    };
    const before = { ben: await sees(w.id.ben), cam: await sees(w.id.cam) }, stored = [await w.receipts(hers), await w.receipts(his)], net = await w.balances();
    assert.deepEqual([before.ben.entries, before.ben.hers, before.ben.request, before.ben.payments], [[[his, "700"]], 0, 200, 200], JSON.stringify(before.ben));
    assert.deepEqual([before.cam.entries, before.cam.hers, before.cam.request], [[], 0, 200]);

    for (const who of ["ben", "cam"] as const) await w.kernel("ana", "REMOVE_PARTICIPANT", { user_id: w.id[who] });
    const after = { ben: await sees(w.id.ben), cam: await sees(w.id.cam) };
    for (const [name, r] of Object.entries(after)) {
      // The fare payments are Payments' own read, and refuse. The review itself is Trips': it answers 409 "The reviewed
      // itinerary changed" to a removed member, not 403 (reported to Codex). Either way it is a refusal with no amounts.
      assert.deepEqual([r.payments, r.request >= 400], [403, true], `${name}: ${r.says}`);
      assert.ok(!/1000|1700/.test(r.says) && !r.says.includes(hers), `${name} reads nothing of Ana's: ${r.says}`);
    }
    assert.deepEqual([after.ben.entries, after.ben.hers, after.cam.entries, after.cam.hers], [[[his, "700"]], 0, [], 0], "what Ben paid is still his to read");
    assert.deepEqual([[await w.receipts(hers), await w.receipts(his)], await w.balances()], [stored, net], "and no payment moved");
    w.evidence("V-removed-member", { shares: { ana: 1000, ben: 700 }, instructions: { ana: hers, ben: his }, before, after, journal: await w.journal(), net });
  });

  it("E7 a journal that cannot be read is a refusal, never a smaller number", async () => {
    await paid(maya, 4400);
    await w.db.query("CREATE OR REPLACE FUNCTION public.payment_party_ledger(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic outage'; END$$");
    for (const p of ["/rent-a-buddy/dashboard/earnings", "/rent-a-buddy/dashboard/earnings/summary", "/rent-a-buddy/me/earnings/summary", "/rent-a-buddy/me/earnings/ledger", "/payments/me/accounts"]) {
      const r = await get(maya.user, p);
      assert.ok(r.status >= 500, `${p} ${r.status} ${JSON.stringify(r.body)}`);
    }
    // The home screen still opens for the rest of the Buddy's work. It only leaves the figure out.
    const home = await get(maya.user, "/rent-a-buddy/dashboard");
    assert.deepEqual([home.status, home.body.totalEarningsUsd], [200, null]);
  });
});
