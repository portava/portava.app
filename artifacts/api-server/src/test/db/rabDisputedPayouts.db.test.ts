/**
 * rabDisputedPayouts.db.test.ts — what a dispute holds back from a Buddy, what a lost one costs them, and what a payout
 * does when either arrives before, during or after it (4393).
 *
 *   Every charge is USD 44.00 = 40.00 service + 4.00 tax. Portava's fee is 8.00 (4.00 commission, 4.00 tax), so a charge
 *   earns the Buddy 36.00. A dispute lost for all of it costs the Buddy those 36.00 and Portava its 8.00.
 *
 * Every step is taken by a separate worker process (paidChangeWorld.ts) against the migrated schema. The processor lives
 * in the parent. It reports a lost dispute and moves no money for it, so what the cardholder's bank took is counted here,
 * and a payout the Buddy's balance could not cover after that is declined, as a processor would. Amounts are asserted
 * from what the processor paid and returned, and from the journal, never from a worker's answer.
 *
 *   H1 an open dispute for a part, for the whole, two on one charge and two on two: that much is held, the rest is paid,
 *      and what is won is paid in the next plan, once
 *   H2 a dispute opened in a month already paid is held from later earnings, and given back once when it is won; lost, it
 *      costs the Buddy their share and no more
 *   H3 reports that contradict each other hold the larger amount, of their own charge only, this month and the next
 *   H4 another Buddy, and the same Buddy's other currency, are paid in full through a dispute, a debt and a win
 *   L1 a dispute after planning and before sending: the planned amount never leaves; the right one does, once
 *   L2 a loss while the payout is not yet answered, on its way, or paid: the payout stands, the Buddy owes 36.00 and not
 *      44.00, and later earnings pay that back once
 *   L3 the payout comes back, before or after the loss: nothing is owed for it, and later earnings are paid in full
 *   L4 a payout that had paid a debt back comes back: the debt is taken once more, from the next one, and not twice
 *   R1 a refund after planning and before sending: the plan is taken back, and planned again it pays what is left, once
 *   F1 the fee goes back once for a loss heard twice, again under a new event, by two workers at once, and when one
 *      worker's request arrives after the other's was answered
 *   F2 the worker dies around the fee's return: the next delivery finishes it, and the fee goes back once
 *   F3 the processor refused to return the fee: it is asked again before the Buddy's next payout
 *   F4 a refund of part and losses of the rest, heard in either order or together: never more than the fee that was
 *      collected
 *   T1 two workers send one plan while a loss arrives: one payout, for what was left
 *   T2 two workers plan one month while a loss arrives, before and after the charge is tied: the same
 *   T3 two months sent at the same moment over one debt, and one while the other is unanswered: one of them pays it
 *   O1 capture, refund, dispute opened, dispute lost and payout paid, heard in any order, twice, and all at once: the same
 *      journal, the same rows and the same money at the processor
 *   O2 the same for a dispute over the very charge that is being paid out
 *
 * Synthetic people and integer minor units. No provider, target or shared database is touched. Skips without
 * LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createFakePaymentProvider } from "../../services/payments/FakePaymentProvider.ts";
import type { PaymentRefusal, WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type World } from "./paidChangeWorld.ts";
import { UNRESOLVED, pause } from "../helpers/disputeFixture.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
/** `month` is the next month to plan for this Buddy, counted from this one. */
type Maya = Awaited<ReturnType<World["buddyBooking"]>> & { party: string; month: number };
type Charge = { id: string; intent: string; booking: string };
type Json = Record<string, any>;

const CHARGE = 4400, FEE = 800, NET = 3600, PART = 1100, PART_NET = 900, PART_FEE = 200; // a quarter of the charge, of what it earned, and of the fee
const POLICY = { minimumByCurrency: { USD: 100, EUR: 100 } };

describe("what a dispute holds and what a payout does, over real restarts", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, other: Worker, third: Worker;

  // ── the processor, with what disputes took: all of it when one opens, and back when it is won ──
  const simulator = createFakePaymentProvider(), { control } = simulator;
  const taken: Record<string, number> = {}, undecided: Record<string, number> = {};
  /** Every payout and fee return asked of the processor, in order. */
  const asked: Array<{ what: "payout" | "fee"; of: string; minor: number; status: string; ref: string | null; key: string }> = [];
  let refuseFee: PaymentRefusal | null = null, beforeAnswer: (() => Promise<void>) | null = null;
  const left = (b: Pick<Maya, "recipient">) => (control.balances().recipients[b.recipient]?.["USD"] ?? 0) - (taken[b.recipient] ?? 0);
  const processor: typeof simulator = {
    ...simulator,
    async requestPayout(req) {
      const r = left({ recipient: req.recipientRef }) >= req.amount.amountMinor ? await simulator.requestPayout(req)
        : { status: "declined", provider: "fake", reason: "insufficient_balance", detail: "the balance does not cover this payout", value: null } as const;
      asked.push({ what: "payout", of: req.recipientRef, minor: req.amount.amountMinor, status: r.status, ref: r.status === "ok" ? r.value.payoutRef : null, key: req.idempotencyKey });
      const wait = beforeAnswer;
      beforeAnswer = null;
      await wait?.();
      return r;
    },
    async returnPlatformFee(req) {
      const r = refuseFee ?? await simulator.returnPlatformFee(req);
      asked.push({ what: "fee", of: String(req.intent.recipientRef), minor: req.totalReturnedMinor, status: r.status, ref: null, key: req.idempotencyKey });
      return r;
    },
  };
  /** The next payout leaves, and the worker that asked for it does not hear so before `release`. */
  function holdAnswer(): { arrived: Promise<void>; release: () => void; cancel: () => void } {
    let release!: () => void, gone!: () => void;
    const released = new Promise<void>((r) => { release = r; }), arrived = new Promise<void>((r) => { gone = r; });
    beforeAnswer = () => { gone(); return released; };
    return { arrived, release, cancel: () => { beforeAnswer = null; } };
  }
  /** Wait until a held request is made. A worker that ends without it fails the case, and holds up no later one. */
  async function reached(request: { arrived: Promise<void>; cancel: () => void }, running: Promise<unknown>): Promise<void> {
    try { await Promise.race([request.arrived, running.then((r) => assert.fail(`it ended before it asked: ${JSON.stringify(r)}`))]); } catch (e) { request.cancel(); throw e; }
  }
  /** The payouts the processor made for this Buddy, each once however often it was asked for. */
  const made = (b: Maya) => [...new Map(asked.filter((a) => a.what === "payout" && a.of === b.recipient && a.ref).map((a) => [a.ref, a.minor])).values()];
  /** How many keys this Buddy's fee returns were asked under. This processor takes a total; one that takes steps needs one key per charge to return a step once. */
  const feeKeys = (b: Maya) => new Set(asked.filter((a) => a.what === "fee" && a.of === b.recipient).map((a) => a.key)).size;
  const payoutsAsked = (b: Maya) => asked.filter((a) => a.what === "payout" && a.of === b.recipient).length;
  /** What the processor holds on one charge: refunded, and fee given back. */
  async function atProcessor(b: Maya, c: Charge): Promise<{ refunded: number; feeBack: number }> {
    const r = await simulator.getPaymentIntent({ intentRef: c.intent, chargeModel: "direct", recipientRef: b.recipient });
    assert.equal(r.status, "ok");
    return r.status === "ok" ? { refunded: r.value.amountRefundedMinor, feeBack: r.value.platformFeeRefundedMinor } : assert.fail();
  }

  before(async () => {
    w = await paidChangeWorld({ processor });
    [worker, other, third] = await Promise.all([w.worker(), w.worker(), w.worker()]) as [Worker, Worker, Worker];
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  });
  after(async () => { await w?.close(); });

  // ── a Buddy, their charges and their disputes ──────────────────────────────
  async function buddy(name: string): Promise<Maya> {
    const b = await w.buddyBooking(worker, name, "ana", { service: 4000 });
    return Object.assign(b, { month: 0, party: await w.one<string>("SELECT party_id FROM public.rent_buddy_payment_recipients WHERE recipient_ref=$1", [b.recipient]) });
  }
  /** One more booking of this Buddy, paid, completed and past its dispute window. `heard` false leaves the capture unreported. */
  async function charged(b: Maya, heard = true): Promise<Charge> {
    const booking = Number(await w.one("SELECT count(*) FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [b.booking])) === 0 ? b.booking
      : await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
        SELECT buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,'confirmed',payment_mode
        FROM public.rent_buddy_bookings WHERE id=$1 RETURNING id`, [b.booking]);
    const who = { ...b.as, bookingId: booking };
    const checkout = await worker.call("buddy", "checkout", [{ ...who, expectedTotalMinor: CHARGE }]);
    assert.equal(checkout.httpStatus, 201, JSON.stringify(checkout));
    assert.equal((await worker.call("buddy", "confirm", [{ ...who, paymentMethodRef: "fake_pm_card", returnUrl: null }])).httpStatus, 200);
    if (heard) await w.deliver(worker);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed',completed_at=now(),dispute_window_expires_at=now() WHERE id=$1", [booking]);
    const [c] = await w.all<Charge>("SELECT id, intent_ref AS intent, booking_id AS booking FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [booking]);
    return c!;
  }
  const take = () => control.webhooks.deliver() as WebhookDelivery[];
  /** Do something at the processor and keep the events it makes instead of delivering them. */
  function events(act: () => unknown): WebhookDelivery[] {
    assert.equal(control.webhooks.pending().length, 0, "nothing else is waiting");
    act();
    return take();
  }
  const open = (c: Charge, minor = CHARGE) => {
    let ref = "";
    const [event] = events(() => {
      const d = control.openDispute(c.intent, "fraudulent", minor), of = d.recipientRef!;
      ref = d.disputeRef;
      taken[of] = (taken[of] ?? 0) + minor;
      undecided[of] = (undecided[of] ?? 0) + minor;
    });
    return { ref, event: event! };
  };
  const close = (ref: string, how: "won" | "lost"): WebhookDelivery => events(() => {
    const d = control.resolveDispute(ref, how), of = d.recipientRef!;
    undecided[of]! -= d.amount.amountMinor;
    if (how === "won") taken[of]! -= d.amount.amountMinor;
  })[0]!;
  /** A dispute opened and lost; only the loss is handed out. */
  const lose = (c: Charge, minor = CHARGE) => close(open(c, minor).ref, "lost");
  const hear = async (d: WebhookDelivery, by = worker): Promise<[number, string | null]> => { const r = await by.call("webhook", d); return [r.httpStatus, r.body.outcome ?? r.body.detail ?? null]; };
  const heard = async (d: WebhookDelivery, by = worker) => assert.deepEqual(await hear(d, by), [200, "applied"]);
  const eventId = (d: WebhookDelivery) => JSON.parse(d.rawBody).id as string;
  /** The same report under a new event id, saying `patch` instead where it is given. */
  function restated(d: WebhookDelivery, patch: Json = {}): WebhookDelivery {
    const e = JSON.parse(d.rawBody);
    e.id = `evt_${randomUUID().replaceAll("-", "")}`;
    Object.assign(e.data[e.data.kind === "payment_intent" ? "intent" : e.data.kind], patch);
    return control.webhooks.signRawBody(JSON.stringify(e), "connect");
  }

  // ── a month's payout ───────────────────────────────────────────────────────
  const at = (n: number) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 15)).toISOString(); };
  const plan = (b: Maya, by = worker) => by.call("buddy", "plan", [POLICY, at(b.month).slice(0, 7)], at(b.month + 1));
  const plannedRow = async (b: Maya, currency = "USD") => (await w.all<{ id: string; minor: number }>(
    "SELECT id, amount_minor::int AS minor FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND period=$2 AND currency=$3 AND state='planned'", [b.recipient, at(b.month).slice(0, 7), currency]))[0] ?? null;
  /** Plan this Buddy's next month and answer the payout planned for it, if there is one. */
  async function planned(b: Maya): Promise<{ id: string; minor: number } | null> {
    const r = await plan(b);
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    const row = await plannedRow(b);
    b.month++;
    return row;
  }
  const run = async (b: Maya, id: string, by = worker): Promise<string> => (await by.call("buddy", "execute", [[id]], at(b.month))).body.results[0].result;
  const payout = async (id: string) => (await w.all("SELECT state, amount_minor::int AS minor, payout_ref AS ref FROM public.rent_buddy_monthly_payouts WHERE id=$1", [id]))[0]! as { state: string; minor: number; ref: string };
  const advance = async (id: string) => { const { ref } = await payout(id); return events(() => control.advancePayout(ref))[0]!; };
  /** Every report of this payout until the bank has it. */
  async function arrive(id: string): Promise<void> {
    await w.deliver(worker);
    while ((await payout(id)).state !== "paid") await heard(await advance(id));
  }
  /** Plan, send and land the next month's payout. Answers what left, 0 when there was nothing to pay. */
  async function pay(b: Maya): Promise<number> {
    const p = await planned(b), before_ = made(b).length;
    if (!p) return 0;
    assert.equal(await run(b, p.id), "requested");
    await arrive(p.id);
    assert.equal(made(b).length, before_ + 1, "one payout leaves");
    return made(b).at(-1)!;
  }

  // ── what is true of one Buddy ──────────────────────────────────────────────
  const row = async (c: Charge) => (await w.all(`SELECT state, amount_captured_minor::int AS captured, amount_refunded_minor::int AS refunded, platform_fee_collected_minor::int AS fee,
    platform_fee_refunded_minor::int AS "feeBack", loss_adjustment_minor::int AS adjustment,
    (SELECT jsonb_agg(jsonb_build_array(v#>>'{accepted,state}',v#>'{accepted,amountMinor}',v->'reconcile') ORDER BY v->>'accepted') FROM jsonb_each(disputes) x(k,v)) AS disputes
    FROM public.rent_buddy_booking_payments WHERE id=$1`, [c.id]))[0]! as Json;
  /** This Buddy's part of the journal, net per account (+ is owed to the account's owner). */
  const books = async (b: Maya) => Object.fromEntries((await w.all<{ account: string; minor: number }>(`
    SELECT a.account_type AS account, sum(e.amount_minor)::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id
     WHERE t.scope='rab_payments' AND split_part(t.idempotency_key,':',2) IN (SELECT id::text FROM public.rent_buddy_booking_payments WHERE recipient_ref=$1 UNION SELECT id::text FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1)
     GROUP BY 1 ORDER BY 1`, [b.recipient])).map((r) => [r.account, r.minor]));
  const owes = async (b: Maya) => (await w.one<Json>("SELECT public.rab_buddy_debt($1,'USD')", [b.party]))["debtMinor"] as number;
  /**
   * Three accounts of the same money: the payment rows, the journal and the processor. They agree here, `payable` is what
   * the journal still owes the Buddy (below zero: what they owe), and the owner's report names only `unresolved`.
   */
  async function agree(b: Maya, payable: number, unresolved: string[] = []): Promise<void> {
    const net = await books(b);
    assert.equal(Object.values(net).reduce((n, v) => n + v, 0), 0, "the journal balances");
    assert.equal(net["user_payable"] ?? 0, payable, "payable to the Buddy");
    for (const x of await w.all("SELECT x.payable_minor, x.payable_booked, x.clearing_minor, x.clearing_booked FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_payment_books(p.id) x WHERE p.recipient_ref=$1 AND p.currency='USD'", [b.recipient])) {
      assert.deepEqual([x["payable_booked"], x["clearing_booked"]], [x["payable_minor"], x["clearing_minor"]], "the journal says what the payment says");
    }
    const [own] = await w.all<{ fee: number; moving: number }>(`SELECT (SELECT coalesce(sum(platform_fee_collected_minor-platform_fee_refunded_minor),0)::int FROM public.rent_buddy_booking_payments WHERE recipient_ref=$1 AND currency='USD') AS fee,
      (SELECT coalesce(sum(amount_minor),0)::int FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state IN ('requested','pending','in_transit')) AS moving`, [b.recipient]);
    assert.equal(0 - (net["processor_clearing"] ?? 0), left(b) + (undecided[b.recipient] ?? 0) + own!.fee + own!.moving, "the journal holds what the processor holds, and what it took for an open dispute");
    assert.deepEqual((await w.all<{ finding: string }>(`SELECT DISTINCT finding FROM (${UNRESOLVED}) r WHERE record=$1 OR record IN (SELECT id::text FROM public.rent_buddy_booking_payments WHERE recipient_ref=$2
      UNION SELECT id::text FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$2) ORDER BY 1`, [b.party, b.recipient])).map((x) => x.finding), unresolved);
  }

  // ── H. what an open dispute holds ──────────────────────────────────────────
  /** Which charge each dispute is on, and for how much. `held` is what they hold of the Buddy's earnings on two charges: all
   *  that the processor took, also where Portava's fee is in it and this charge earned less. */
  const HOLDS: Array<[string, Array<[0 | 1, number]>, number]> = [
    ["a quarter of one charge", [[0, PART]], PART],
    ["the whole of one charge", [[0, CHARGE]], CHARGE],
    ["two parts of one charge", [[0, PART], [0, 500]], PART + 500],
    ["a part of each charge", [[0, PART], [1, 2000]], PART + 2000],
  ];
  for (const [what, disputes, held] of HOLDS) {
    it(`H1 disputes open for ${what}: ${held} is held, the rest is paid, and what is won is paid once`, async () => {
      const b = await buddy("holds"), charges = [await charged(b), await charged(b)], opened = disputes.map(([c, minor]) => open(charges[c]!, minor));
      for (const d of opened) await heard(d.event);
      assert.equal(await pay(b), 2 * NET - held);
      await agree(b, held);
      assert.equal(await pay(b), 0, "what is held stays held");
      let paid = 2 * NET - held;
      for (const [i, d] of opened.entries()) {
        const won = close(d.ref, "won");
        assert.deepEqual([await hear(won), await hear(won), await hear(restated(won))], [[200, "applied"], [200, "duplicate"], [200, "stale"]]);
        const released = disputes[i]![1];
        assert.equal(await pay(b), released, "what this one held");
        paid += released;
        await agree(b, 2 * NET - paid);
      }
      assert.deepEqual([await pay(b), paid, left(b)], [0, 2 * NET, 0]);
    });
  }

  it("H2 a dispute opened in a month already paid is held from later earnings, and paid once when it is won", async () => {
    const b = await buddy("paidmonth"), c = await charged(b);
    assert.equal(await pay(b), NET);
    const part = open(c, PART);
    await heard(part.event);
    assert.equal(await pay(b), 0, "the payout that left stays out, and there is nothing to take it from yet");
    await charged(b);
    assert.equal(await pay(b), NET - PART);
    await charged(b);
    assert.equal(await pay(b), NET, "held once, not again every month");
    await agree(b, PART);
    await heard(close(part.ref, "won"));
    assert.deepEqual([await pay(b), await pay(b)], [PART, 0]);
    await agree(b, 0);
  });

  for (const when of ["before", "after"] as const) {
    it(`H2 opened ${when} its month was paid and then lost, the Buddy bears a quarter of what that charge earned and the rest of what was held is paid`, async () => {
      const b = await buddy("heldlost"), c = await charged(b);
      if (when === "after") assert.equal(await pay(b), NET);
      const part = open(c, PART);
      await heard(part.event);
      if (when === "after") await charged(b);
      assert.equal(await pay(b), NET - PART);
      await heard(close(part.ref, "lost"));
      await w.deliver(worker);
      assert.deepEqual([await pay(b), await pay(b), made(b).reduce((n, v) => n + v, 0)], [PART - PART_NET, 0, (when === "after" ? 2 : 1) * NET - PART_NET]);
      await agree(b, 0);
      assert.equal(left(b), 0);
    });
  }

  /** What was accepted on a charge, what is reported after it, what the charge still pays, and the report's own finding. */
  const CONTRADICTIONS: Array<[string, "won" | "lost", number, Json, number, string]> = [
    ["won for 1100, then open again for 2000", "won", PART, { state: "under_review", minor: 2000 }, NET - 2000, "reopened_after_close"],
    ["won for 2000, then open again for 1100", "won", 2000, { state: "under_review", minor: PART }, NET - 2000, "reopened_after_close"],
    ["lost for 1100, then lost for 2000", "lost", PART, { state: "lost", minor: 2000 }, NET - PART_NET - (2000 - PART), "amount_changed"],
    ["won for 1100, then lost for 2000", "won", PART, { state: "lost", minor: 2000 }, NET - 2000, "outcome_changed"],
    ["lost for 1100, then won", "lost", PART, { state: "won", minor: PART }, NET - PART_NET, "outcome_changed"],
    ["won for 1100, then lost for another currency", "won", PART, { state: "lost", minor: PART, currency: "EUR" }, 0, "outcome_changed"],
  ];
  for (const [what, outcome, minor, next, pays, finding] of CONTRADICTIONS) {
    it(`H3 a charge ${what}: it pays ${pays}, and the Buddy's other charge all of its own`, async () => {
      const b = await buddy("contradicted"), c = await charged(b), d = open(c, minor);
      await charged(b);
      await heard(d.event);
      const closed = close(d.ref, outcome);
      await heard(closed);
      control.advanceClock(60_000);
      const said = restated(closed, { state: next["state"], amount: { amountMinor: next["minor"], currency: next["currency"] ?? "USD" }, updatedAt: new Date(control.nowMs()).toISOString() });
      for (const id of [said, restated(said)]) assert.equal((await hear(id))[0], 200);
      await w.deliver(worker);
      assert.equal(await pay(b), pays + NET);
      await charged(b);
      assert.equal(await pay(b), NET, "what is earned later is not held");
      await agree(b, (outcome === "lost" ? NET - PART_NET : NET) - pays, [finding]);
    });
  }

  it("H4 another Buddy, and the same Buddy's other currency, are planned in full through a dispute, a debt and a win", async () => {
    const b = await buddy("several"), neighbour = await buddy("neighbour");
    /** A charge of this Buddy in EUR, for a booking of its own. No market sells one in two currencies, so both rows are seeded from the USD ones. */
    const euro = async (c: Charge) => {
      const booking = randomUUID(), like = (await charged(b)).booking;
      await w.db.query("BEGIN; SET LOCAL session_replication_role=replica");
      await w.db.query("INSERT INTO public.rent_buddy_bookings SELECT (jsonb_populate_record(o, jsonb_build_object('id',$1::text))).* FROM public.rent_buddy_bookings o WHERE id=$2", [booking, like]);
      await w.db.query(`INSERT INTO public.rent_buddy_booking_payments SELECT (jsonb_populate_record(p, jsonb_build_object('id',gen_random_uuid(),'booking_id',$2::text,'attempt_no',2,'currency','EUR','settlement',NULL,
        'last_snapshot',NULL,'payout_id',NULL,'state','succeeded','disputes','{}'::jsonb,'loss_adjustment_minor',0,'platform_fee_refunded_minor',0,'idempotency_key',gen_random_uuid(),'intent_ref','fake_pi_eur_'||$2::text))).*
        FROM public.rent_buddy_booking_payments p WHERE id=$1`, [c.id, booking]);
      await w.db.query("COMMIT");
    };
    const months = async () => {
      neighbour.month = b.month;
      const usd = await planned(b), [eur, theirs] = [await (async () => { b.month--; const r = await plannedRow(b, "EUR"); b.month++; return r; })(), await plannedRow(neighbour)];
      neighbour.month++;
      for (const [who, p] of [[b, usd], [neighbour, theirs]] as const) if (p) { assert.equal(await run(who, p.id), "requested"); await arrive(p.id); }
      return [usd?.minor ?? 0, eur?.minor ?? 0, theirs?.minor ?? 0];
    };
    const c = await charged(b), part = open(c, PART);
    await heard(part.event);
    await charged(neighbour);
    await euro(c); // one more USD charge, and one in EUR
    assert.deepEqual(await months(), [2 * NET - PART, NET, NET], "a dispute");
    const second = (await w.all<Charge>("SELECT id, intent_ref AS intent, booking_id AS booking FROM public.rent_buddy_booking_payments WHERE recipient_ref=$1 AND currency='USD' AND id<>$2", [b.recipient, c.id]))[0]!;
    await heard(lose(second));
    await w.deliver(worker);
    await charged(neighbour);
    await euro(c);
    assert.deepEqual(await months(), [0, NET, NET], "a loss of what was already paid out: this month's USD pays it back, and the EUR does not");
    await heard(close(part.ref, "won"));
    assert.deepEqual(await months(), [PART, 0, 0], "a win");
    assert.deepEqual([(await books(b))["user_payable"], left(b), left(neighbour), await owes(b), await owes(neighbour)], [0, 0, 0, 0, 0]);
    await agree(neighbour, 0);
  });

  // ── L. a loss and one payout ───────────────────────────────────────────────
  /** Charges planned, what happens to the first of them, and what leaves instead of the planned amount. */
  const STALE: Array<[string, number, number, "open" | "lost", number]> = [
    ["two charges, one of them lost", 2, CHARGE, "lost", NET],
    ["one charge, a quarter of it lost", 1, PART, "lost", NET - PART_NET],
    ["one charge, a quarter of it disputed", 1, PART, "open", NET - PART],
    ["one charge, all of it lost", 1, CHARGE, "lost", 0],
  ];
  for (const [what, count, minor, how, sends] of STALE) {
    it(`L1 ${what}, after planning and before sending: ${sends} leaves instead of ${count * NET}, once`, async () => {
      const b = await buddy("stale"), c = await charged(b);
      for (let n = 1; n < count; n++) await charged(b);
      const p = (await planned(b))!;
      assert.equal(p.minor, count * NET);
      await heard(how === "lost" ? lose(c, minor) : open(c, minor).event);
      await w.deliver(worker);
      assert.equal(await run(b, p.id), sends ? "requested" : "carried_forward");
      assert.notEqual(await run(b, p.id), "requested", "run again, it is not sent again");
      assert.deepEqual([made(b), payoutsAsked(b)], [sends ? [sends] : [], sends ? 1 : 0], "the processor was never asked for the planned amount");
      if (sends) await arrive(p.id);
      await agree(b, how === "open" ? PART : 0);
      await charged(b);
      assert.equal(await pay(b), NET, "the next charge is paid in full");
    });
  }

  it("L1 the loss reaches the processor while it is being asked for the payout: it refuses, and nothing is paid for that charge later", async () => {
    const b = await buddy("toolate"), c = await charged(b), p = (await planned(b))!, request = w.stall("requestPayout"), running = run(b, p.id, other);
    await reached(request, running);
    await heard(lose(c));
    request.release();
    assert.equal(await running, "failed:insufficient_balance");
    await w.deliver(worker);
    assert.deepEqual([await pay(b), made(b), await owes(b), left(b)], [0, [], 0, 0]);
    await agree(b, 0);
  });

  for (const when of ["not yet answered", "on its way", "paid"] as const) {
    it(`L2 a loss while the payout is ${when}: it stands, the Buddy owes 36.00, and later earnings pay that back once`, async () => {
      const b = await buddy("owes"), c = await charged(b), p = (await planned(b))!;
      if (when === "not yet answered") {
        const answer = holdAnswer(), running = run(b, p.id, other);
        await reached(answer, running);
        take(); // its first report is lost; the later ones arrive
        await heard(lose(c));
        answer.release();
        assert.equal(await running, "requested");
      } else {
        assert.equal(await run(b, p.id), "requested");
        if (when === "paid") await arrive(p.id); else { await w.deliver(worker); await heard(await advance(p.id)); }
        const sent = await payout(p.id);
        await heard(lose(c));
        assert.deepEqual(await payout(p.id), sent, "the payout is as it was");
      }
      await w.deliver(worker);
      await arrive(p.id);
      assert.deepEqual([made(b), await owes(b), (await row(c))["state"]], [[NET], NET, "reversed"]);
      await agree(b, -NET, ["payee_owes_platform"]);
      await charged(b); await charged(b);
      assert.deepEqual([await pay(b), await owes(b)], [NET, 0], "two more charges: one pays the debt, one is paid out");
      await charged(b);
      assert.equal(await pay(b), NET, "and the debt is not taken again");
      await agree(b, 0);
      assert.equal(left(b), 0);
    });
  }

  for (const first of ["the loss", "the return"] as const) {
    it(`L3 the bank sends the payout back and its charge is lost, ${first} heard first: nothing is owed, and later earnings are paid in full`, async () => {
      const b = await buddy("returned"), c = await charged(b), p = (await planned(b))!;
      control.script.returnNextPayout();
      assert.equal(await run(b, p.id), "requested");
      await arrive(p.id);
      const back = await advance(p.id), lost = lose(c);
      for (const d of first === "the loss" ? [lost, back, restated(lost)] : [back, lost, restated(back)]) assert.equal((await hear(d))[0], 200);
      await w.deliver(worker);
      assert.deepEqual([(await payout(p.id)).state, await owes(b), left(b)], ["returned", 0, 0]);
      await agree(b, 0);
      assert.equal(await pay(b), 0, "a lost charge is not paid out again");
      await charged(b);
      assert.deepEqual([await pay(b), left(b)], [NET, 0]);
      await agree(b, 0);
    });
  }

  it("L4 a payout that had paid a debt back is returned: the debt comes off the next one, once", async () => {
    const b = await buddy("debtback"), c = await charged(b);
    assert.equal(await pay(b), NET);
    await heard(lose(c));
    await w.deliver(worker);
    await charged(b); await charged(b);
    const p = (await planned(b))!;
    control.script.returnNextPayout();
    assert.equal(await run(b, p.id), "requested");
    await arrive(p.id);
    await heard(await advance(p.id));
    await agree(b, NET);
    assert.equal(await pay(b), NET, "the same 36.00 again: two charges less the debt");
    await charged(b);
    assert.equal(await pay(b), NET);
    await agree(b, 0);
    assert.deepEqual([await owes(b), left(b)], [0, 0]);
  });

  // ── R. a refund and one payout ─────────────────────────────────────────────
  /** Charges planned, what is refunded of the first of them, and what they then pay together: Portava gives its part of the fee back. */
  const REFUNDED: Array<[string, number, number, number]> = [
    ["5.00 of one of two charges", 2, 500, 2 * NET - 410],
    ["all of one of two charges", 2, CHARGE, NET],
    ["a quarter of the only charge", 1, PART, NET - PART_NET],
  ];
  for (const [what, count, minor, pays] of REFUNDED) {
    it(`R1 a refund of ${what}, after planning and before sending: that plan is taken back, and the same month planned again pays ${pays}, once`, async () => {
      const b = await buddy("refunded"), c = await charged(b);
      for (let n = 1; n < count; n++) await charged(b);
      const p = (await planned(b))!;
      assert.equal(p.minor, count * NET);
      const refund = await worker.call("buddy", "refund", [{ bookingId: c.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: minor, requestKey: "case" }]);
      assert.equal(refund.httpStatus, 202, JSON.stringify(refund.body));
      await w.deliver(worker);
      assert.deepEqual([await run(b, p.id), await payout(p.id)], ["payments_changed", { state: "carried_forward", minor: p.minor, ref: null }]);
      assert.deepEqual([await run(b, p.id), payoutsAsked(b)], ["skipped_carried_forward", 0], "nobody can send it after this");
      b.month--; // the same month again
      assert.equal(await pay(b), pays);
      assert.deepEqual([await atProcessor(b, c), made(b), await pay(b), left(b)], [{ refunded: minor, feeBack: Math.floor((FEE * minor) / CHARGE) }, [pays], 0, 0]);
      await agree(b, 0);
      await charged(b);
      assert.equal(await pay(b), NET, "the next charge is paid in full");
    });
  }

  // ── F. Portava's fee goes back for a loss ──────────────────────────────────
  it("F1 the fee goes back once: the loss heard twice, again under a new event, and beside the processor's own report of the fee", async () => {
    const b = await buddy("feeonce"), c = await charged(b), portava = control.balances().platform["USD"]!, lost = lose(c, PART);
    assert.deepEqual([await hear(lost), await hear(lost), await hear(restated(lost))], [[200, "applied"], [200, "duplicate"], [200, "stale"]]);
    await w.deliver(worker, { duplicates: 1 });
    assert.deepEqual([(await atProcessor(b, c)).feeBack, portava - control.balances().platform["USD"]!, left(b)], [PART_FEE, PART_FEE, NET - PART_NET]);
    assert.deepEqual(await row(c), { state: "reversed", captured: CHARGE, refunded: 0, fee: FEE, feeBack: PART_FEE, adjustment: 0, disputes: [["lost", PART, null]] });
    await agree(b, NET - PART_NET);
  });

  it("F1 two workers hear the same loss at the same moment: one chargeback and one fee", async () => {
    const b = await buddy("feetwice"), c = await charged(b), lost = lose(c, PART);
    const lock = await pause(w.db, "rent_buddy_booking_payments", c.id);
    const both = Promise.all([hear(lost), hear(restated(lost), other)]);
    try { await lock.waiting(2); } finally { await lock.resume(); }
    assert.deepEqual((await both).map(([status]) => status), [200, 200]);
    await w.deliver(worker);
    assert.deepEqual([(await atProcessor(b, c)).feeBack, left(b), (await row(c))["adjustment"]], [PART_FEE, NET - PART_NET, 0]);
    await agree(b, NET - PART_NET);
  });

  /** Two workers want the fee of one loss. The first request reaches the processor only after the second was answered. */
  async function askedLate(b: Maya, lost: WebhookDelivery): Promise<void> {
    const request = w.stall("returnPlatformFee"), late = hear(lost, other);
    await reached(request, late);
    await hear(restated(lost));
    request.release();
    assert.equal((await late)[0], 200);
    assert.deepEqual(asked.filter((a) => a.of === b.recipient).map((a) => [a.what, a.status]), [["fee", "ok"], ["fee", "ok"]], "both asked");
    assert.equal(feeKeys(b), 1);
  }

  it("F1 a worker's request for the fee arrives after another worker's was answered: nothing more goes back", async () => {
    const b = await buddy("feelate"), c = await charged(b);
    await askedLate(b, lose(c, PART));
    await w.deliver(worker);
    assert.deepEqual([(await atProcessor(b, c)).feeBack, left(b), (await row(c))["adjustment"]], [PART_FEE, NET - PART_NET, 0]);
    await agree(b, NET - PART_NET);
  });

  for (const [when, first] of [["before", "the loss"], ["after", "the loss"], ["after", "the fee's own report"]] as const) {
    it(`F2 the worker dies ${when} the processor returns the fee, and ${first} is heard next: it goes back once`, async () => {
      const b = await buddy("feelost"), c = await charged(b), lost = lose(c, PART), doomed = await w.worker();
      w.loseReply("returnPlatformFee", when);
      await assert.rejects(hear(lost, doomed), WorkerGone);
      assert.deepEqual([(await atProcessor(b, c)).feeBack, (await row(c))["adjustment"]], [when === "after" ? PART_FEE : 0, PART_FEE], "Portava's share is booked before its fee is back");
      assert.equal(await w.one("SELECT processed_at IS NULL FROM public.payment_webhook_events WHERE provider_event_id=$1", [eventId(lost)]), true, "the loss is not settled, so it is delivered again");
      const next = await w.worker();
      if (first === "the fee's own report") await w.deliver(next);
      assert.equal((await hear(lost, next))[0], 200);
      await w.deliver(next);
      assert.deepEqual([(await atProcessor(b, c)).feeBack, left(b), (await row(c))["adjustment"], feeKeys(b)], [PART_FEE, NET - PART_NET, 0, 1]);
      await agree(b, NET - PART_NET);
      assert.deepEqual([await pay(b), left(b)], [NET - PART_NET, 0]);
    });
  }

  const DOWN: PaymentRefusal = { status: "failed", provider: "fake", reason: "provider_error", retriable: false, detail: "the fee could not be returned" } as PaymentRefusal;
  for (const how of ["for now", "outright"] as const) {
    it(`F3 the processor refused the fee ${how} and no event comes again: it goes back before the Buddy's next payout`, async () => {
      const b = await buddy("feerefused"), c = await charged(b), lost = lose(c);
      await charged(b);
      if (how === "for now") control.script.failNextOperation("returnPlatformFee", "rate_limited"); else refuseFee = DOWN;
      try { assert.equal((await hear(lost))[0], how === "for now" ? 503 : 200); } finally { refuseFee = null; }
      assert.deepEqual([(await atProcessor(b, c)).feeBack, left(b)], [0, NET - FEE], "the processor holds less than the Buddy is owed");
      await agree(b, NET, ["loss_fee_not_returned"]);
      assert.equal(await pay(b), NET);
      assert.deepEqual(asked.filter((a) => a.of === b.recipient).map((a) => [a.what, a.minor, a.status]), [["fee", FEE, how === "for now" ? "unavailable" : "failed"], ["fee", FEE, "ok"], ["payout", NET, "ok"]]);
      await agree(b, 0);
      assert.equal(left(b), 0);
    });
  }

  it("F3 refused again before the payout: the Buddy is not paid short, and is paid in full once the fee is back", async () => {
    const b = await buddy("feeagain"), c = await charged(b);
    await charged(b);
    const p = (await planned(b))!;
    refuseFee = DOWN;
    try {
      assert.deepEqual(await hear(lose(c)), [200, "applied"]);
      assert.equal(await run(b, p.id), "failed:insufficient_balance");
    } finally { refuseFee = null; }
    assert.deepEqual([made(b), (await atProcessor(b, c)).feeBack], [[], 0]);
    await agree(b, NET, ["loss_fee_not_returned"]);
    assert.deepEqual([await pay(b), await pay(b), left(b)], [NET, 0, 0]);
    await agree(b, 0);
  });

  /**
   * A refund, the losses after it, what that leaves the Buddy, and the orders they are heard in. "together" is by a worker
   * each, with at least two of them holding a decision made on the same reading of the charge.
   */
  const MIXED: Array<[number, number[], number, Array<"refund first" | "loss first" | "together">]> = [
    [1100, [3300], 0, ["refund first", "loss first", "together"]], [1000, [3400], 0, ["refund first", "loss first", "together"]], [1, [4399], 0, ["refund first", "loss first"]],
    [4399, [1], 0, ["refund first", "loss first"]], [1100, [1100], 1800, ["refund first", "loss first"]], [0, [1100, 3300], 0, ["loss first", "together"]]];
  for (const [refunded, losses, keeps, orders] of MIXED) {
    for (const order of orders) {
      it(`F4 ${refunded} refunded and ${losses.join(" and ")} lost, heard ${order}: no more fee goes back than was collected`, async () => {
        const b = await buddy("mixed"), c = await charged(b);
        let refund: WebhookDelivery[] = [];
        if (refunded) {
          const r = await worker.call("buddy", "refund", [{ bookingId: c.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: refunded, requestKey: "case" }]);
          assert.equal(r.httpStatus, 202, JSON.stringify(r));
          refund = take();
        }
        const lost = losses.map((minor) => lose(c, minor));
        if (order === "together") await deliverTogether(c, [...refund, ...lost], 2);
        else await deliverAll(order === "refund first" ? [...refund, ...lost] : [...lost, ...refund], [worker]);
        const { feeBack } = await atProcessor(b, c), total = losses.reduce((n, v) => n + v, 0);
        assert.deepEqual([await atProcessor(b, c), left(b)], [{ refunded, feeBack: keeps ? 400 : FEE }, keeps]);
        assert.deepEqual([(await row(c))["feeBack"], (await row(c))["adjustment"]], [feeBack, 0]);
        assert.equal(NET - keeps + feeBack, refunded + total, "the Buddy and Portava bear it between them");
        await agree(b, keeps);
        assert.equal(await pay(b), keeps);
      });
    }
  }

  it("F4 1100 refunded and 3300 lost, the fee of the loss asked late by one of two workers and the refund heard last: all of the fee goes back", async () => {
    const b = await buddy("mixedlate"), c = await charged(b);
    assert.equal((await worker.call("buddy", "refund", [{ bookingId: c.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: PART, requestKey: "case" }])).httpStatus, 202);
    const refund = take();
    await askedLate(b, lose(c, CHARGE - PART));
    await deliverAll(refund, [worker]);
    assert.deepEqual([await atProcessor(b, c), (await row(c))["adjustment"], left(b)], [{ refunded: PART, feeBack: FEE }, 0, 0]);
    await agree(b, 0);
  });

  // ── T. two workers, one loss ───────────────────────────────────────────────
  /** Both workers run these payouts, and neither gets past its claim before `meanwhile` is done. */
  async function sendTogether(b: Maya, ids: [string, string], meanwhile: () => Promise<unknown> = async () => {}): Promise<string[]> {
    const lock = await pause(w.db, "rent_buddy_monthly_payouts"), both = Promise.all([run(b, ids[0]), run(b, ids[1], other)]);
    both.catch(() => {});
    try { await lock.waiting(2); await meanwhile(); } finally { await lock.resume(); }
    return both;
  }

  it("T1 two workers send one plan while a loss arrives: nothing leaves for the old amount, then one payout for what is left", async () => {
    const b = await buddy("sendrace"), c = await charged(b);
    await charged(b);
    const p = (await planned(b))!, lost = lose(c);
    const old = await sendTogether(b, [p.id, p.id], () => heard(lost, third));
    assert.deepEqual([old.includes("requested"), payoutsAsked(b)], [false, 0], old.join());
    const next = await sendTogether(b, [p.id, p.id]);
    assert.deepEqual([next.filter((r) => r === "requested").length, made(b), payoutsAsked(b)], [1, [NET], 1], next.join());
    await arrive(p.id);
    await agree(b, 0);
    assert.equal(left(b), 0);
  });

  /** A worker's statement like this one waits for a row that pause() holds. */
  async function waitsToWrite(statement: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
      await w.db.query("SELECT pg_stat_clear_snapshot()");
      if (Number(await w.one("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid() AND query ILIKE $1", [statement])) > 0) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    assert.fail(`nothing like ${statement} reached the charge`);
  }

  for (const first of ["the loss", "the plan"] as const) {
    it(`T2 two workers plan and send one month while a loss arrives, ${first} reaching the charge first: one payout for what is left`, async () => {
      const b = await buddy("planrace"), c = await charged(b);
      await charged(b);
      const lost = lose(c), lock = await pause(w.db, "rent_buddy_booking_payments", c.id);
      /** What is done, and the statement that waits for the charge when it gets there. */
      const steps: Array<[() => Promise<unknown>, string]> = [[() => heard(lost, third), "%rab_commit_payment%"], [() => Promise.all([plan(b), plan(b, other)]), "%UPDATE%payout_id%"]];
      if (first === "the plan") steps.reverse();
      const running: Array<Promise<unknown>> = [];
      try {
        for (const [step, statement] of steps) { const doing = step(); doing.catch(() => {}); running.push(doing); await waitsToWrite(statement); }
      } finally { await lock.resume(); }
      await Promise.all(running);
      // Whatever the race left, both workers now plan the month again and send what is planned.
      await Promise.all([plan(b), plan(b, other)]);
      const p = (await plannedRow(b))!;
      b.month++;
      const sent = await sendTogether(b, [p.id, p.id]);
      assert.deepEqual([sent.filter((r) => r === "requested").length, made(b), payoutsAsked(b)], [1, [NET], 1], sent.join());
      await arrive(p.id);
      assert.equal(await pay(b), 0);
      await agree(b, 0);
      assert.equal(left(b), 0);
    });
  }

  for (const how of ["both claim their payout at once", "one is still waiting for the processor's answer"] as const) {
    it(`T3 two months sent by two workers after an earlier charge was lost, ${how}: the debt comes off one of them`, async () => {
      const b = await buddy("twomonths"), c = await charged(b);
      assert.equal(await pay(b), NET);
      const ids: string[] = [], lost = lose(c);
      for (let n = 0; n < 2; n++) { await charged(b); await charged(b); ids.push((await planned(b))!.id); }
      if (how.startsWith("both")) {
        const old = await sendTogether(b, ids as [string, string], () => heard(lost, third));
        assert.deepEqual([old.includes("requested"), payoutsAsked(b)], [false, 1], old.join());
        const next = await sendTogether(b, ids as [string, string]);
        assert.equal(next.filter((r) => r === "requested").length, 1, `one claims the balance, the other finds it changed: ${next.join()}`);
        for (const id of ids) if ((await payout(id)).state === "planned") assert.equal(await run(b, id), "requested");
      } else {
        await heard(lost);
        const request = w.stall("requestPayout"), running = run(b, ids[0]!, other);
        await reached(request, running);
        assert.equal(await run(b, ids[1]!), "requested");
        request.release();
        assert.equal(await running, "requested");
      }
      for (const id of ids) await arrive(id);
      assert.deepEqual([made(b).slice(1).sort((x, y) => x - y), left(b), await owes(b)], [[NET, 2 * NET], 0, 0]);
      await agree(b, 0);
    });
  }

  // ── O. events in any order ─────────────────────────────────────────────────
  /** Every event until the processor has been thanked for all of them, then whatever that made it report. */
  async function deliverAll(order: WebhookDelivery[], by: Worker[]): Promise<void> {
    let due = order, refused: Array<string | null> = [];
    for (let round = 0; due.length > 0; round++) {
      assert.ok(round < 5, `the processor is thanked in the end, not told ${refused.join()}`);
      const answers: Array<[number, string | null]> = [];
      if (by.length === 1) for (const d of due) answers.push(await hear(d));
      else answers.push(...await Promise.all(due.map((d, i) => hear(d, by[i % by.length]))));
      due = due.filter((_, i) => answers[i]![0] !== 200);
      refused = answers.filter(([status]) => status !== 200).map(([, why]) => why);
    }
    await w.deliver(worker);
  }
  /** The same by three workers at once. At least `n` of their writes to this charge rest on the same reading of it. */
  async function deliverTogether(c: Charge, events_: WebhookDelivery[], n: number): Promise<void> {
    const lock = await pause(w.db, "rent_buddy_booking_payments", c.id), all = deliverAll(events_, [worker, other, third]);
    all.catch(() => {});
    try { await lock.waiting(n); } finally { await lock.resume(); }
    await all;
  }
  type Name = "captured" | "refunded" | "opened" | "lost" | "paid";
  const ORDERS: Array<[string, Name[]]> = [
    ["as they happened", ["captured", "refunded", "opened", "lost", "paid"]],
    ["backwards", ["paid", "lost", "opened", "refunded", "captured"]],
    ["the loss first", ["lost", "captured", "opened", "paid", "refunded"]],
    ["the dispute first", ["opened", "refunded", "lost", "captured", "paid"]],
    ["the refund last", ["captured", "opened", "lost", "paid", "refunded"]],
    ["the capture last", ["refunded", "opened", "paid", "lost", "captured"]],
  ];
  const MODES: Array<[string, Name[], "once" | "twice" | "at once"]> = [...ORDERS.map(([n, o]): [string, Name[], "once"] => [n, o, "once"]),
    ["backwards, each twice", ORDERS[1]![1], "twice"], ["all at once, each twice", ORDERS[0]![1], "at once"]];
  for (const [name, order, mode] of MODES) {
    it(`O1 one charge paid out, another captured, refunded in part, disputed and lost, heard ${name}: one ending`, async () => {
      const b = await buddy("orders"), first = await charged(b), p = (await planned(b))!;
      assert.equal(await run(b, p.id), "requested");
      const due: Record<Name, WebhookDelivery[]> = { captured: [], refunded: [], opened: [], lost: [], paid: take() };
      for (let n = 0; n < 2; n++) due.paid.push(await advance(p.id));
      const c = await charged(b, false);
      due.captured = take();
      // Made in the processor's dashboard: Portava hears of it only from the events.
      assert.equal((await simulator.refundPayment({ idempotencyKey: `dashboard-${c.id}`, intent: { intentRef: c.intent, chargeModel: "direct", recipientRef: b.recipient }, amountMinor: PART, reason: "support_decision", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
      due.refunded = take();
      const d = open(c, CHARGE - PART);
      due.opened = [d.event];
      due.lost = [close(d.ref, "lost")];
      const list = order.flatMap((n) => (name.startsWith("backwards") ? [...due[n]].reverse() : due[n]));
      const twice = list.flatMap((e) => [e, restated(e)]);
      if (mode === "at once") await deliverTogether(c, twice, 3);
      else await deliverAll(mode === "once" ? list : twice, [worker]);

      assert.deepEqual(await books(b), { platform_revenue: 100, processor_clearing: -800, tax_withheld: 700, user_payable: 0 });
      assert.deepEqual([await row(first), await row(c)], [
        { state: "succeeded", captured: CHARGE, refunded: 0, fee: FEE, feeBack: 0, adjustment: 0, disputes: null },
        { state: "reversed", captured: CHARGE, refunded: PART, fee: FEE, feeBack: FEE, adjustment: 0, disputes: [["lost", CHARGE - PART, null]] }]);
      assert.deepEqual([(await payout(p.id)).state, made(b), await atProcessor(b, c), left(b)], ["paid", [NET], { refunded: PART, feeBack: FEE }, 0]);
      await agree(b, 0);
      assert.equal(await pay(b), 0);
    });
  }

  const SAME: Array<[string, Name[]]> = [["as they happened", ["opened", "lost", "paid"]], ["backwards", ["paid", "lost", "opened"]], ["the loss between", ["paid", "lost", "opened", "captured"]], ["the loss first", ["lost", "paid", "refunded", "opened", "captured"]]];
  for (const [name, order] of SAME) {
    it(`O2 a charge refunded in part, paid out, then disputed and lost, heard ${name}: the Buddy owes the 27.00 it earned`, async () => {
      const b = await buddy("sameorder"), c = await charged(b, false), due = { captured: take() } as Record<Name, WebhookDelivery[]>;
      for (const d of due.captured) await hear(d);
      assert.equal((await worker.call("buddy", "refund", [{ bookingId: c.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: PART, requestKey: "case" }])).httpStatus, 202);
      due.refunded = take();
      for (const d of due.refunded) await hear(d);
      const p = (await planned(b))!;
      assert.deepEqual([p.minor, await run(b, p.id)], [NET - PART_NET, "requested"]);
      due.paid = take();
      for (let n = 0; n < 2; n++) due.paid.push(await advance(p.id));
      const d = open(c, CHARGE - PART);
      due.opened = [d.event];
      due.lost = [close(d.ref, "lost")];
      // The capture and the refund were heard once already. Where they are listed, they come again late, under new event ids.
      await deliverAll(order.flatMap((n) => (n === "captured" || n === "refunded" ? due[n].map((e) => restated(e)) : name === "backwards" ? [...due[n]].reverse() : due[n])), [worker]);

      assert.deepEqual(await books(b), { platform_revenue: -300, processor_clearing: 2700, tax_withheld: 300, user_payable: -2700 });
      assert.deepEqual(await row(c), { state: "reversed", captured: CHARGE, refunded: PART, fee: FEE, feeBack: FEE, adjustment: 0, disputes: [["lost", CHARGE - PART, null]] });
      assert.deepEqual([await payout(p.id).then((x) => x.state), made(b), await owes(b), left(b)], ["paid", [2700], 2700, -2700]);
      await agree(b, -2700, ["payee_owes_platform"]);
      await charged(b);
      assert.deepEqual([await pay(b), left(b)], [NET - 2700, 0], "and the next charge pays it back, once");
      await agree(b, 0);
    });
  }
});
