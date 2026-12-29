/**
 * bookingSupplementaryCapture.db.test.ts: additional payments for accepted price increases, and second captures of one
 * booking, over the real tables, the real checkout and webhook code and real restarts.
 *
 * Everything depends on three PROPOSED files, loaded into a throwaway clone: fixtures/bookingMaterialChangeProposal.sql
 * (price revisions), bookingCaptureOutcomeProposal.sql (the open-attempt rule) and bookingSupplementaryCaptureProposal.sql.
 * Finance is NOT under test: bookingFinanceStandIn.sql holds what a test says Finance answered. The amounts in these tests
 * are the owner's own examples, and never a calculation of ours.
 * The processor is the local fake, held by this process, so what it says it took is its own record.
 *
 *   Ana pays a Buddy USD 40.00 for the service; the fake tax is 10%, so a service price of 4000 is charged as 4400.
 */
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;
type Json = Record<string, any>;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");
const PAYMENTS = "public.rent_buddy_booking_payments";
const withTax = (service: number) => service * 11 / 10;

function calls(w: World) {
  const raised = async (sql: string, args: unknown[] = []) => { try { await w.db.query(sql, args); return "accepted"; } catch (e) { return (e as Error).message; } };
  /** As the API's own database role. */
  const asService = async (sql: string, args: unknown[] = []) => {
    await w.db.query("SET ROLE service_role");
    try { return await raised(sql, args); } finally { await w.db.query("RESET ROLE"); }
  };
  async function booked(worker: Worker, name: string, paid = true): Promise<Buddy> {
    const b = await w.buddyBooking(worker, name, "ana", { service: 4000 });
    await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
    if (paid) {
      assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
      assert.equal((await b.confirm(worker)).httpStatus, 200);
      await w.deliver(worker);
    }
    return b;
  }
  /** Chat 05's functions: a revision is opened, and answered. */
  const reviewed = new Map<string, [string, number]>();
  function revision(b: Buddy): [string, number] {
    const pair = reviewed.get(b.booking);
    assert.ok(pair, "an answer needs the terms returned to this traveller");
    return pair;
  }
  const propose = async (b: Buddy, minor: number, otherTerms = true): Promise<string> => {
    const r = await w.one<Json>("SELECT public.rab_material_change_open($1,'platform',$2,$3,600,'synthetic change',$4,$5)", [b.booking, minor, otherTerms, randomUUID(), b.user]);
    assert.ok(r["change"], JSON.stringify(r));
    assert.ok(Number.isInteger(r["steps"]) && r["steps"] > 0);
    reviewed.set(b.booking, [r["change"], r["steps"]]);
    return r["change"];
  };
  const answer = (b: Buddy, what: "accept" | "decline") => w.one<Json>("SELECT public.rab_material_change_answer($1,$2,$3,$4,$5)", [b.booking, b.as.actorUserId, what, ...revision(b)]);
  const accepted = async (b: Buddy, minor: number) => { const c = await propose(b, minor); assert.equal((await answer(b, "accept"))["state"], "accepted"); return c; };
  /** What Finance answers from now on: this much of the service price is still to pay for this change, or goes back. */
  const finance = (b: Buddy, change: string, service: number, refund = 0, over: Json = {}) => w.one<string>("INSERT INTO public.test_finance_obligations SELECT (jsonb_populate_record(NULL::public.test_finance_obligations, jsonb_build_object('id',gen_random_uuid(),'booking_id',$1::uuid,'change_id',$2::uuid,'service_minor',$3::int,'refund_minor',$4::int,'currency','USD','as_of',clock_timestamp(),'counted',(SELECT coalesce(array_agg(id),'{}') FROM public.rent_buddy_booking_payments WHERE booking_id=$1::uuid AND amount_captured_minor>0))||$5::jsonb)).* RETURNING id",
    [b.booking, change, service, refund, JSON.stringify(over)]);
  const obligation = async (b: Buddy) => (await w.all<Json>("SELECT id FROM public.test_finance_obligations WHERE booking_id=$1 ORDER BY as_of DESC LIMIT 1", [b.booking]))[0]?.["id"] ?? randomUUID();
  /** Finance's decision on a second capture. */
  const decide = (payment: string, outcome: "returned" | "replacement", replaces: string | null = null) => w.db.query("INSERT INTO public.test_finance_decisions(payment_id,outcome,replaces_id) VALUES($1,$2,$3)", [payment, outcome, replaces]);
  const start = async (by: Worker, b: Buddy, changeId: string, extra: number, over: Json = {}): Promise<Json> => by.call("buddy", "supplement", [{ ...b.as, changeId, obligationId: await obligation(b), expectedTotalMinor: withTax(extra), ...over }]);
  const confirm = (by: Worker, b: Buddy, changeId: string): Promise<Json> => by.call("buddy", "confirmSupplement", [{ ...b.as, changeId, paymentMethodRef: "fake_pm_card", returnUrl: null }]);
  async function pay(by: Worker, b: Buddy, changeId: string, extra: number) {
    await finance(b, changeId, extra);
    const s = await start(by, b, changeId, extra);
    assert.equal(s["httpStatus"], 201, JSON.stringify(s));
    const c = await confirm(by, b, changeId);
    assert.equal(c["httpStatus"], 200, JSON.stringify(c));
    await w.deliver(by);
  }
  const classes = (b: Buddy) => w.all<Json>(`SELECT capture_class AS class, amount_captured_minor::int AS captured FROM ${PAYMENTS} WHERE booking_id=$1 AND amount_captured_minor>0 ORDER BY attempt_no`, [b.booking]);
  const attempts = (b: Buddy) => w.all<Json>(`SELECT id, attempt_no AS no, state, intent_ref AS intent, charge_model AS model, recipient_ref AS recipient, provider_cancel_owed AS owed, updated_at::text AS at FROM ${PAYMENTS} WHERE booking_id=$1 ORDER BY attempt_no`, [b.booking]);
  /** What the processor itself took for this booking, on every attempt that has an intent. */
  async function taken(b: Buddy) {
    const out: number[] = [];
    for (const p of (await attempts(b)).filter((x) => x["intent"])) {
      const r = await w.processor.getPaymentIntent({ intentRef: p["intent"], chargeModel: p["model"], recipientRef: p["recipient"] }) as Json;
      assert.equal(r["status"], "ok");
      out.push(r["value"].amountCapturedMinor);
    }
    return out;
  }
  /** The payer's own card form completes an intent with the processor, without asking the API. */
  async function cardForm(b: Buddy, no: number) {
    const p = (await attempts(b)).find((x) => x["no"] === no)!;
    return (await w.processor.confirmPaymentIntent({ idempotencyKey: randomUUID(), intent: { intentRef: p["intent"], chargeModel: p["model"], recipientRef: p["recipient"] }, paymentMethodRef: "fake_pm_card", returnUrl: null } as never) as Json)["status"];
  }
  /** A second ordinary attempt beside the first, as an older server could leave it: the guards on new rows are passed by. */
  async function second(b: Buddy, by: Worker, no = 2) {
    const id = randomUUID(), first = (await w.all<Json>(`SELECT to_jsonb(p) AS p FROM ${PAYMENTS} p WHERE booking_id=$1 ORDER BY attempt_no LIMIT 1`, [b.booking]))[0]!["p"];
    const { value } = await w.processor.createPaymentIntent({ idempotencyKey: `second:${id}`, reference: { kind: "rent_buddy_booking", id: b.booking }, payerProfileId: b.as.actorUserId, payerCountry: first.buyer_market,
      amount: { amountMinor: Number(first.amount_minor), currency: "USD" }, components: { serviceMinor: Number(first.service_minor), payerFeeMinor: 0, tipMinor: 0, taxMinor: Number(first.tax_minor) }, chargeModel: first.charge_model,
      recipientRef: first.recipient_ref, recipientCountry: first.seller_market, platformFee: { commissionMinor: Number(first.commission_minor), payerFeeMinor: 0, taxMinor: Number(first.platform_tax_minor) }, capture: "automatic", tax: await attested(Number(first.service_minor)) } as never) as Json;
    assert.ok(value, "the processor made the second intent");
    const row = { ...first, id, attempt_no: no, idempotency_key: `second:${id}`, intent_ref: value.intentRef, state: "awaiting_payment", intent_state: value.state, amount_captured_minor: 0, amount_refunded_minor: 0,
      platform_fee_collected_minor: 0, settlement: null, last_snapshot: null, payout_id: null, capture_class: null, capture_recorded_at: null, capture_cleared_at: null };
    await w.db.query("BEGIN");
    await w.db.query("SET LOCAL session_replication_role=replica");
    await w.db.query(`INSERT INTO ${PAYMENTS} SELECT (jsonb_populate_record(NULL::${PAYMENTS},$1)).*`, [JSON.stringify(row)]);
    await w.db.query("COMMIT");
    void by;
    return id;
  }
  return { raised, asService, booked, propose, revision, answer, accepted, finance, decide, start, confirm, pay, classes, attempts, taken, cardForm, second };
}
/** The fake tax provider's own computation, which the fake processor asks for. */
async function attested(serviceMinor: number) {
  const { buildCharge } = await import("../helpers/paymentFixtures.ts");
  return (await buildCharge({ key: "unused", recipientRef: null, serviceMinor, currency: "USD", chargeModel: "platform" })).tax;
}

describe("supplementary payments and second captures", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, other: Worker, c: ReturnType<typeof calls>;
  before(async () => {
    w = await paidChangeWorld();
    for (const f of ["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "bookingFinanceStandIn", "bookingMaterialChangeFinanceLinkProposal", "bookingSupplementaryCaptureProposal"]) await w.db.query(fixture(f));
    [worker, other] = [await w.worker(), await w.worker()];
    c = calls(w);
  });
  after(async () => { await w?.close(); });

  it("P1 an accepted increase is paid once, by its own payment linked to the booking, the first payment and the revision", async () => {
    const b = await c.booked(worker, "p1"), change = await c.accepted(b, 5000);
    assert.equal((await c.start(worker, b, change, 1000))["body"].error, "finance_obligation_required", "accepting a price is not enough");
    const obligation = await c.finance(b, change, 1000), shown = await worker.call("buddy", "quoteSupplement", [{ ...b.as, changeId: change }]);
    assert.deepEqual([shown.httpStatus, shown.body.obligationId, shown.body.quote.total], [200, obligation, { amountMinor: 1100, currency: "USD" }]);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_supplementary_charges WHERE booking_id=$1", [b.booking]), 0, "looking authorizes nothing");
    assert.equal((await c.start(worker, b, change, 1000))["httpStatus"], 201);
    assert.equal((await c.confirm(worker, b, change))["httpStatus"], 200);
    await w.deliver(worker);
    assert.deepEqual(await c.classes(b), [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1100 }]);
    const [first] = await c.attempts(b);
    assert.deepEqual(await w.all("SELECT change_id, obligation_id, original_payment_id, payer_id, service_minor::int AS service, total_minor::int AS total, currency FROM public.rab_supplementary_charges WHERE booking_id=$1", [b.booking]),
      [{ change_id: change, obligation_id: obligation, original_payment_id: first!["id"], payer_id: b.as.actorUserId, service: 1000, total: 1100, currency: "USD" }]);
    assert.equal((await b.stored()).booking!["payment_status"], "captured");
    const again = await c.start(other, b, change, 1000);
    assert.deepEqual([again["httpStatus"], again["body"].error], [409, "supplementary_charge_paid"]);
    assert.equal((await b.checkout(worker, 4400)).httpStatus, 409, "nor is the booking itself charged again");
    assert.deepEqual(await c.taken(b), [4400, 1100]);
  });

  it("P2 the same increase from two servers at once, opened and confirmed: one attempt and one capture", async () => {
    const b = await c.booked(worker, "p2"), change = await c.accepted(b, 5000);
    await c.finance(b, change, 1000);
    const opened = await Promise.all([worker, other, worker, other].map((by) => c.start(by, b, change, 1000)));
    assert.ok(opened.some((o) => o["httpStatus"] === 201), JSON.stringify(opened));
    assert.ok(opened.every((o) => [201, 409, 503].includes(o["httpStatus"])), JSON.stringify(opened));
    assert.equal((await c.attempts(b)).length, 2);
    await Promise.all([worker, other, worker, other].map((by) => c.confirm(by, b, change)));
    await w.deliver(worker);
    assert.deepEqual(await c.taken(b), [4400, 1100]);
    assert.deepEqual(await c.classes(b), [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1100 }]);
  });

  it("P3 the first charge of a booking from two servers at once: one attempt and one capture", async () => {
    const b = await c.booked(worker, "p3", false);
    const opened = await Promise.all([worker, other, worker, other].map((by) => b.checkout(by, 4400)));
    assert.ok(opened.some((o: Json) => o["httpStatus"] === 201), JSON.stringify(opened));
    await Promise.all([worker, other].map((by) => b.confirm(by)));
    await w.deliver(worker);
    assert.deepEqual([(await c.attempts(b)).length, await c.taken(b)], [1, [4400]]);
  });

  it("P3a checkout uses the booking total when the reviewed amount differs before any revision", async () => {
    for (const reviewed of [3000, 5000]) {
      const b = await w.buddyBooking(worker, `p3a${reviewed}`, "ana", { service: 4000 });
      await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=$2 WHERE id=$1", [b.booking, reviewed]);
      assert.equal((await b.checkout(worker, withTax(reviewed))).body.error, "quote_changed");
      assert.deepEqual(await c.attempts(b), []);
      const paid = await b.checkout(worker, 4400);
      assert.equal(paid.httpStatus, 201, JSON.stringify(paid.body));
      assert.deepEqual(await w.all(`SELECT service_minor::int AS service, amount_minor::int AS total FROM ${PAYMENTS} WHERE booking_id=$1`, [b.booking]),
        [{ service: 4000, total: 4400 }]);
    }
    const legacy = await w.buddyBooking(worker, "p3alegacy", "ana", { service: 4000 });
    assert.equal((await legacy.checkout(worker, 4400)).httpStatus, 201);
    assert.equal((await c.attempts(legacy)).length, 1);
  });

  it("P4 the processor's reports twice, late and on two servers at once change nothing", async () => {
    const b = await c.booked(worker, "p4"), change = await c.accepted(b, 5000);
    await c.finance(b, change, 1000);
    assert.equal((await c.start(worker, b, change, 1000))["httpStatus"], 201);
    assert.equal((await c.confirm(worker, b, change))["httpStatus"], 200);
    const ids = w.processor.control.webhooks.pending().map((e) => e.providerEventId);
    await w.deliver(worker);
    const books = await w.buddyBooks(), before = await c.classes(b);
    for (const id of ids) await Promise.all([worker, other].map((by) => by.call("webhook", w.processor.control.webhooks.redeliver(id), true)));
    assert.deepEqual([await c.classes(b), await w.buddyBooks()], [before, books]);
    assert.deepEqual(before, [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1100 }]);
  });

  it("P5 the server dies while the payment is made or confirmed: another goes on with it, and nothing is taken twice", async () => {
    for (const [method, when] of [["createPaymentIntent", "before"], ["createPaymentIntent", "after"], ["confirmPaymentIntent", "before"], ["confirmPaymentIntent", "after"]] as const) {
      const b = await c.booked(worker, `p5${method.slice(0, 2)}${when}`), change = await c.accepted(b, 5000), dying = await w.worker();
      await c.finance(b, change, 1000);
      if (method === "confirmPaymentIntent") assert.equal((await c.start(worker, b, change, 1000))["httpStatus"], 201);
      w.loseReply(method, when);
      await assert.rejects(method === "confirmPaymentIntent" ? c.confirm(dying, b, change) : c.start(dying, b, change, 1000));
      const resumed = await c.start(other, b, change, 1000);
      assert.equal((await c.attempts(b)).length, 2, `${method} ${when}: no attempt beside the one whose outcome is not known`);
      if (method === "confirmPaymentIntent" && when === "after") assert.notEqual(resumed["httpStatus"], 409, JSON.stringify(resumed));
      else { assert.equal(resumed["httpStatus"], 201, JSON.stringify(resumed)); assert.equal((await c.confirm(other, b, change))["httpStatus"], 200); }
      await w.deliver(other);
      assert.deepEqual([await c.taken(b), await c.classes(b)], [[4400, 1100], [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1100 }]], `${method} ${when}`);
    }
  });

  it("P6 a confirmation without an answer is not a failure: nothing else is opened until the processor has said", async () => {
    const b = await c.booked(worker, "p6"), change = await c.accepted(b, 5000);
    await c.finance(b, change, 1000);
    assert.equal((await c.start(worker, b, change, 1000))["httpStatus"], 201);
    w.distort((method, real) => method === "confirmPaymentIntent" ? { status: "unavailable", provider: "fake", reason: "provider_unreachable", retriable: true } : real);
    const lost = await c.confirm(worker, b, change);
    w.distort(null);
    assert.deepEqual([lost["httpStatus"], lost["body"].error], [503, "payment_reconciliation_pending"]);
    await c.start(other, b, change, 1000);
    assert.equal((await c.attempts(b)).length, 2);
    // A new increase meanwhile: the unsettled one is not passed by.
    const next = await c.accepted(b, 5500);
    await c.finance(b, next, 1500);
    const early = await c.start(other, b, next, 1500);
    assert.notEqual(early["httpStatus"], 201, JSON.stringify(early));
    assert.equal((await c.attempts(b)).length, 2);
    await w.deliver(worker);
    assert.deepEqual(await c.classes(b), [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1100 }]);
    assert.equal((await c.start(other, b, next, 1500))["body"].error, "finance_obligation_stale", "Finance answered before this capture was known");
    await c.pay(worker, b, next, 500);
    assert.deepEqual(await c.taken(b), [4400, 1100, 550]);
  });

  it("P7 the owner's four examples: 40 paid, 50 agreed and not paid, then another price", async () => {
    for (const [price, extra, back] of [[5500, 1500, 0], [4500, 500, 0], [4000, 0, 0], [3500, 0, 500]] as const) {
      for (const opened of [false, true]) {
        const b = await c.booked(worker, `p7${price}${opened}`), first = await c.accepted(b, 5000);
        // Also when a payment of the unpaid increase was opened before the price changed again.
        if (opened) { await c.finance(b, first, 1000); assert.equal((await c.start(worker, b, first, 1000))["httpStatus"], 201); }
        const next = price > 5000 ? await c.accepted(b, price) : await c.propose(b, price, false);
        assert.equal((await c.confirm(worker, b, first))["body"].error, "price_revision_superseded");
        assert.equal((await c.start(worker, b, next, extra))["body"].error, opened ? "finance_obligation_stale" : "finance_obligation_required", "a price alone never charges");
        await c.finance(b, next, extra, back);
        if (extra > 0) await c.pay(other, b, next, extra);
        else assert.equal((await c.start(other, b, next, 0))["body"].error, back > 0 ? "refund_with_finance" : "nothing_outstanding");
        assert.deepEqual(await c.taken(b), [4400, ...(opened ? [0] : []), ...(extra > 0 ? [withTax(extra)] : [])], `${price} ${opened}`);
        assert.equal((await c.start(other, b, next, extra))["httpStatus"], 409);
      }
    }
  });

  it("P7b increases paid one by one, and several in a row that nobody paid", async () => {
    const b = await c.booked(worker, "p7b");
    await c.pay(worker, b, await c.accepted(b, 5000), 1000);
    for (const price of [5500, 6000, 5800]) { const x = await c.accepted(b, price); await c.finance(b, x, price - 5000); assert.equal((await c.start(worker, b, x, price - 5000))["httpStatus"], 201); }
    const last = await c.accepted(b, 7000);
    await c.pay(other, b, last, 2000);
    assert.deepEqual(await c.taken(b), [4400, 1100, 0, 0, 0, 2200]);
    assert.deepEqual((await c.classes(b)).map((x) => x["class"]), ["original", "supplementary", "supplementary"]);
  });

  it("P7c a lower price without an increase before it never charges, whatever is answered for it", async () => {
    const b = await c.booked(worker, "p7c"), down = await c.propose(b, 3600, false);
    await c.finance(b, down, 400);
    assert.equal((await c.start(worker, b, down, 400))["body"].error, "price_revision_not_accepted");
    assert.deepEqual(await c.taken(b), [4400]);
  });

  it("P7d other terms accepted later at the same price: the unpaid increase can still be paid, once", async () => {
    const b = await c.booked(worker, "p7d"), up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
    const terms = await c.propose(b, 5000);
    assert.equal((await c.confirm(worker, b, up))["body"].error, "price_revision_under_review", "not while an answer is awaited");
    assert.equal((await c.answer(b, "accept"))["state"], "accepted");
    await c.finance(b, terms, 1000);
    assert.notEqual((await c.start(worker, b, terms, 1000))["httpStatus"], 201, "a change that alters no price asks for nothing");
    await w.db.query("DELETE FROM public.test_finance_obligations WHERE change_id=$1", [terms]);
    assert.equal((await c.confirm(other, b, up))["httpStatus"], 200);
    assert.deepEqual(await c.taken(b), [4400, 1100]);
  });

  it("P7e Finance's answer or the total changes for the same revision: the old attempt is ended, the traveller authorizes again, and only that is taken", async () => {
    const b = await c.booked(worker, "p7e"), up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
    await c.finance(b, up, 700);
    assert.equal((await c.confirm(other, b, up))["httpStatus"], 409, "the authorization was for other figures");
    assert.deepEqual(await c.taken(b), [4400, 0]);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"] === 201, false, "the old total");
    for (let i = 0; i < 3 && (await c.attempts(b)).length < 3; i++) await c.start(worker, b, up, 700);
    assert.equal((await c.confirm(other, b, up))["httpStatus"], 200);
    await w.deliver(worker);
    assert.deepEqual(await c.taken(b), [4400, 0, 770]);
    assert.deepEqual(await w.all("SELECT service_minor::int AS s FROM public.rab_supplementary_charges WHERE change_id=$1 ORDER BY seq", [up]), [{ s: 1000 }, { s: 700 }], "both authorizations stay on record");
    // Another total for the same obligation, while nothing is open.
    const x = await c.booked(worker, "p7ex"), more = await c.accepted(x, 5000), ob = await c.finance(x, more, 1000);
    const say = (total: number) => w.one<Json>("SELECT public.rab_authorize_supplement($1,$2,$3,$4,1000,$5,'USD')", [x.booking, x.as.actorUserId, more, ob, total]);
    const [old, now] = [await say(1200), await say(1100)];
    assert.notEqual(old["charge"], now["charge"]);
    assert.equal((await c.start(worker, x, more, 1000))["httpStatus"], 201);
    assert.deepEqual(await say(1200), { refused: "earlier_payment_outcome_required" });
    assert.equal((await c.confirm(worker, x, more))["httpStatus"] === 200, false, "marked to be ended");
    assert.deepEqual(await c.taken(x), [4400, 0]);
  });

  it("P8 a part went back, then an increase is paid", async () => {
    const b = await c.booked(worker, "p8");
    await c.propose(b, 3200, false);
    const back = await b.refund(worker, { trigger: "support_decision", amountMinor: 880, actorIsAdmin: true, requestKey: randomUUID() });
    assert.equal(back.httpStatus < 300, true, JSON.stringify(back));
    await w.deliver(worker);
    await c.pay(worker, b, await c.accepted(b, 4400), 1200);
    assert.deepEqual(await c.classes(b), [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1320 }]);
    assert.equal((await b.stored()).booking!["payment_status"], "partial", "the addition does not hide that a part went back");
  });

  it("P8b the price is lowered while the confirmation is under way, or after a payment was replaced: what was taken is kept and named", async () => {
    const b = await c.booked(worker, "p8b"), up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
    const held = w.stall("confirmPaymentIntent"), sent = c.confirm(worker, b, up);
    await held.arrived;
    const down = await c.propose(b, 4500, false);
    await c.finance(b, down, 500);
    // The processor says that the first attempt is over before another is opened: its confirmation comes too late to take anything.
    const opened = await c.start(other, b, down, 500);
    assert.equal(opened["httpStatus"], 201, JSON.stringify(opened));
    held.release();
    await sent;
    await w.deliver(other);
    assert.deepEqual(await c.taken(b), [4400, 0, 0]);
    assert.equal((await c.confirm(other, b, down))["httpStatus"], 200);
    assert.deepEqual(await c.taken(b), [4400, 0, 550]);
    const facts = async (x: Buddy, no: number) => (await w.all<Json>("SELECT capture_class AS class, revision_superseded_at_capture AS late, state FROM public.rab_payment_classes WHERE booking_id=$1 AND attempt_no=$2", [x.booking, no]))[0];
    // The processor took it, its answer was lost, and the price went down before anyone heard.
    const y = await c.booked(worker, "p8by"), high = await c.accepted(y, 5000);
    await c.finance(y, high, 1000);
    assert.equal((await c.start(worker, y, high, 1000))["httpStatus"], 201);
    const gone = await w.worker();
    w.loseReply("confirmPaymentIntent", "after");
    await assert.rejects(c.confirm(gone, y, high), /stopped/);
    const low = await c.propose(y, 4500, false);
    await c.finance(y, low, 500);
    assert.deepEqual(await w.one("SELECT public.rab_supplement_due($1,$2,$3)", [y.booking, y.as.actorUserId, low]), { refused: "earlier_payment_outcome_required" }, "the database says so by itself");
    assert.notEqual((await c.start(other, y, low, 500))["httpStatus"], 201, "nothing beside a payment that was taken");
    await w.deliver(other);
    assert.deepEqual([await c.taken(y), await facts(y, 2)], [[4400, 1100], { class: "supplementary", late: true, state: "succeeded" }]);
    assert.notEqual((await c.start(other, y, low, 500))["httpStatus"], 201, "Finance has to look at it first");
    // The payer's card form takes a payment that was replaced, before the end of it was asked for.
    const x = await c.booked(worker, "p8bx"), one = await c.accepted(x, 5000);
    await c.finance(x, one, 1000);
    assert.equal((await c.start(worker, x, one, 1000))["httpStatus"], 201);
    const two = await c.accepted(x, 5500);
    await c.finance(x, two, 1500);
    assert.equal(await c.cardForm(x, 2), "ok");
    assert.notEqual((await c.start(worker, x, two, 1500))["httpStatus"], 201, "the processor has it already, and we have not heard");
    await w.deliver(worker);
    assert.deepEqual(await facts(x, 2), { class: "unauthorized", late: true, state: "succeeded" });
    await c.finance(x, two, 1500);
    assert.equal((await c.start(worker, x, two, 1500))["body"].error, "duplicate_capture_unresolved");
    assert.deepEqual(await c.taken(x), [4400, 1100]);
  });

  it("P9 what was not accepted, is not decided, or is not this traveller's is never charged", async () => {
    const b = await c.booked(worker, "p9"), open = await c.propose(b, 5000);
    const why = async (change: string, actor = b.as.actorUserId, extra = 1000) => (await worker.call("buddy", "supplement", [{ bookingId: b.booking, actorUserId: actor, changeId: change, obligationId: randomUUID(), expectedTotalMinor: withTax(extra) }]))["body"].error;
    assert.equal(await why(open), "price_revision_not_accepted");
    assert.equal(await why(randomUUID()), "price_revision_not_found");
    assert.equal(await why(open, w.id.ben), "forbidden");
    await c.answer(b, "accept");
    const newer = await c.propose(b, 6000);
    assert.equal(await why(open), "price_revision_under_review");
    await c.answer(b, "decline");
    assert.equal((await b.stored()).booking!["status"], "cancelled_by_traveler");
    for (const change of [open, newer]) assert.equal(await why(change), "booking_not_payable");
    const direct = await w.one<Json>("SELECT public.rab_supplement_due($1,$2,$3)", [b.booking, b.as.actorUserId, newer]);
    assert.deepEqual(direct, { refused: "price_revision_not_accepted" }, "and the database says so itself");
    // One that ran out.
    const late = await c.booked(worker, "p9late"), gone = await c.propose(late, 5000);
    await w.db.query("UPDATE public.rab_material_changes SET deadline=clock_timestamp() WHERE id=$1", [gone]);
    await w.db.query("SELECT public.rab_material_change_expire_due()");
    assert.deepEqual(await w.one("SELECT public.rab_supplement_due($1,$2,$3)", [late.booking, late.as.actorUserId, gone]), { refused: "price_revision_not_accepted" });
    assert.deepEqual([await c.taken(b), await c.taken(late)], [[4400], [4400]]);
    // Before the booking itself is paid there is nothing to add to.
    const unpaid = await c.booked(worker, "p9unpaid", false), first = await c.accepted(unpaid, 5000);
    assert.equal((await c.start(worker, unpaid, first, 1000))["body"].error, "original_payment_not_settled");
    assert.equal((await unpaid.checkout(worker, 4400)).body.error, "quote_changed", "nor is it paid at the price that was replaced");
  });

  it("P9b the price changed before the first payment: the booking is paid once, at the agreed price, and only when that total was seen", async () => {
    for (const [name, prices] of [["p9b30", [3000]], ["p9b50", [5000]], ["p9b45", [5000, 4500]]] as const) {
      const b = await c.booked(worker, name, false), last = prices.at(-1)!;
      // A page opened at the old price. Its attempt ends with the price.
      assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
      for (const p of prices) await c.accepted(b, p);
      assert.notEqual((await b.confirm(worker)).httpStatus, 200, name);
      const old = await b.checkout(worker, 4400);
      assert.deepEqual([old.httpStatus, old.body.error, old.body.quote.total.amountMinor], [422, "quote_changed", withTax(last)]);
      assert.equal((await worker.call("buddy", "checkout", [{ ...b.as, tipMinor: 0 }])).body.error, "quote_changed", "nobody is charged a new total unseen");
      assert.equal((await worker.call("buddy", "quote", [{ ...b.as, tipMinor: 0 }])).body.quote.total.amountMinor, withTax(last));
      // A server that does not know agreed prices yet: the database refuses its attempt at the old price.
      assert.equal(await c.raised(`INSERT INTO ${PAYMENTS} SELECT (jsonb_populate_record(NULL::${PAYMENTS}, to_jsonb(p)||jsonb_build_object('id',gen_random_uuid(),'attempt_no',9,'idempotency_key','old:'||p.id,'intent_ref',NULL,'state','creating','intent_state',NULL,'provider_cancel_owed',false))).* FROM ${PAYMENTS} p WHERE booking_id=$1`, [b.booking]), "price_revision_superseded");
      const both = await Promise.all([worker, other].map((by) => b.checkout(by, withTax(last))));
      assert.ok(both.some((r) => r.httpStatus === 201 || r.httpStatus === 200), JSON.stringify(both));
      assert.equal((await b.confirm(worker)).httpStatus, 200);
      await w.deliver(worker);
      assert.deepEqual(await c.classes(b), [{ class: "original", captured: withTax(last) }], name);
      assert.equal((await c.taken(b)).reduce((x, y) => x + y, 0), withTax(last));
      assert.equal((await b.checkout(worker, withTax(last))).httpStatus, 409);
    }
  });

  const lastAttempt = async (b: Buddy) => (await w.all<Json>(`SELECT id, state, intent_ref AS intent, capture_cleared_at IS NOT NULL AS cleared, provider_cancel_owed AS owed FROM ${PAYMENTS} WHERE booking_id=$1 ORDER BY attempt_no DESC LIMIT 1`, [b.booking]))[0]!;
  /** Until some statement of this database waits for a lock that this connection holds. */
  const waitsForLock = async () => {
    for (let n = 0; n < 400; n++) {
      if (await w.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail("nothing waited");
  };
  /** Fixture only: the booking as the quote path leaves it. The rules for the terms check them again on the next write. */
  const quoted = async (b: Buddy, tip: number) => {
    await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica");
    await w.db.query(`UPDATE public.rent_buddy_bookings SET rab_quote_version=1,rab_accepted_version=1,rab_settlement_terms=jsonb_build_object('currency','USD','buddyId',buddy_id,'serviceMinor',4000,'tipMinor',$2::int,'milestones','[]'::jsonb) WHERE id=$1`, [b.booking, tip]);
    await w.db.query(`INSERT INTO public.rab_accepted_segment_terms(booking_id,buddy_id,quote_version,basis,seconds,quoted_minor,currency,accepted_at,settlement_terms)
      SELECT id,buddy_id,1,'timed',7200,4000,'USD',now(),rab_settlement_terms FROM public.rent_buddy_bookings WHERE id=$1`, [b.booking]);
    await w.db.query("COMMIT");
    assert.equal(await c.raised("UPDATE public.rent_buddy_bookings SET rab_settlement_terms=rab_settlement_terms WHERE id=$1", [b.booking]), "accepted");
  };
  /** A copy of the booking's first attempt, stored past the checkout with something else in it. */
  const stores = (b: Buddy, over: Json) => c.asService(`INSERT INTO ${PAYMENTS} SELECT (jsonb_populate_record(NULL::${PAYMENTS}, to_jsonb(p)||jsonb_build_object('id',gen_random_uuid(),'attempt_no',9,'idempotency_key',gen_random_uuid(),'intent_ref',NULL,'state','creating','intent_state',NULL,'provider_cancel_owed',false)||$2::jsonb)).* FROM ${PAYMENTS} p WHERE booking_id=$1 ORDER BY attempt_no LIMIT 1`, [b.booking, JSON.stringify(over)]);

  it("P9e a booking made through a quote: before the first payment the price goes down, or up, and that price is what is paid", async () => {
    for (const [name, price] of [["p9ed", 3000], ["p9eu", 5000]] as const) {
      const b = await c.booked(worker, name, false), total = price + 200 + (withTax(price) - price);
      await quoted(b, 200);
      const before = await worker.call("buddy", "checkout", [{ ...b.as, expectedTotalMinor: 4600 }]);
      assert.equal(before.httpStatus, 201, JSON.stringify(before.body));
      await c.accepted(b, price);
      const shown = await worker.call("buddy", "quote", [{ ...b.as }]);
      assert.equal(shown.body.quote.total.amountMinor, total, JSON.stringify(shown.body));
      assert.equal((await b.checkout(worker, 4600)).body.error, "quote_changed");
      assert.equal(await stores(b, {}), "price_revision_superseded", "the old price, past the checkout");
      const agreed = { service_minor: price, amount_minor: total, tax_minor: total - price - 200 };
      assert.equal(await stores(b, { ...agreed, tip_minor: 100, amount_minor: total - 100 }), "fresh_payer_approval_required", "another tip than the accepted one");
      assert.equal(await stores(b, { ...agreed, amount_minor: total + 50, payer_fee_minor: 50 }), "appointment_payment_review_required", "a fee that nobody agreed to");
      const paid = await b.checkout(worker, total);
      assert.equal(paid.httpStatus, 201, JSON.stringify(paid.body));
      assert.equal((await b.confirm(worker)).httpStatus, 200);
      await w.deliver(worker);
      assert.deepEqual(await c.classes(b), [{ class: "original", captured: total }], name);
    }
    // Without a change the installed rules decide, as before.
    const same = await c.booked(worker, "p9es", false);
    await quoted(same, 200);
    assert.equal((await same.checkout(worker, 4600)).httpStatus, 201);
    assert.notEqual(await stores(same, { service_minor: 3900, amount_minor: 4500 }), "accepted");
  });

  const sweep = () => worker.call("buddy", "endSuperseded", []);
  /** Fixture only: the coordinator's operation and the payer's reservation of 40.00, as 4232 leaves them; on a Trail also its link. */
  const reserveFor = async (b: Buddy, state = "confirmed", onTrail = false) => {
    const op = b.booking;
    await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica");
    await w.db.query("DELETE FROM public.rab_payer_reservations WHERE operation=$1", [op]);
    await w.db.query("DELETE FROM public.rab_owner_operations WHERE id=$1", [op]);
    await w.db.query(`INSERT INTO public.rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state)
      SELECT $1,gen_random_uuid(),traveler_id,id,'e','r',1,1,buddy_id,4000,'res','app',now()+interval '1 day',$3 FROM public.rent_buddy_bookings WHERE id=$2`, [op, b.booking, state]);
    await w.db.query(`INSERT INTO public.rab_payer_reservations(operation,booking_id,issuer,coordinator,payer,effect,review,reservation,approval,amount_minor,currency,valid_until)
      SELECT id,booking_id,gen_random_uuid(),issuer,payer,effect,review,reservation,approval,amount_minor,'USD',valid_until
      FROM public.rab_owner_operations WHERE id=$1`, [op]);
    if (onTrail) await w.db.query(`INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam) SELECT $1,g(),g(),g(),1,g(),g(),g(),$1,g()`.replaceAll("g()", "gen_random_uuid()"), [op]);
    await w.db.query("COMMIT");
  };

  /** A price accepted before the reservation counted: the current reservation rule does not let one above it, or any other on a Trail, be accepted. */
  const acceptedBefore = async (b: Buddy, minor: number) => {
    const op = (state: string) => w.db.query("BEGIN; SET LOCAL session_replication_role=replica; " + `UPDATE public.rab_owner_operations SET state='${state}' WHERE id='${b.booking}'; COMMIT`);
    await op("no_effect");
    const change = await c.accepted(b, minor);
    await op("confirmed");
    return change;
  };

  it("a confirmed reservation covers service, with separately reviewed tax collected exactly once", async () => {
    for (const terms of [true, false]) {
      const b = await c.booked(worker, terms ? "taxterms" : "taxlegacy", false);
      if (terms) await quoted(b, 0);
      else {
        // As in quoted(), seed an already accepted historical appointment.
        await w.db.query("BEGIN; SET LOCAL session_replication_role=replica");
        await w.db.query("UPDATE public.rent_buddy_bookings SET rab_quote_version=1,rab_accepted_version=1 WHERE id=$1", [b.booking]);
        await w.db.query("COMMIT");
      }
      await reserveFor(b);
      const missing = await worker.call("buddy", "checkout", [b.as]);
      assert.equal(missing.body.error, "quote_changed");
      for (const stale of [4000, 4399, 4401]) assert.equal((await b.checkout(worker, stale)).body.error, "quote_changed");
      assert.equal(await w.one(`SELECT count(*)::int FROM ${PAYMENTS} WHERE booking_id=$1`, [b.booking]), 0);
      const paid = await b.checkout(worker, 4400);
      assert.equal(paid.httpStatus, 201, JSON.stringify(paid.body));
      const retry = await b.checkout(other, 4400);
      assert.equal(retry.httpStatus, 201);
      assert.ok(paid.body.paymentId);
      assert.equal(retry.body.paymentId, paid.body.paymentId);
      assert.equal((await b.confirm(worker)).httpStatus, 200);
      await w.deliver(worker);
      assert.deepEqual(await c.taken(b), [4400]);
      assert.equal((await b.checkout(other, 4400)).body.error, "already_paid");
    }
  });

  it("P9f a booking with a payer's reservation: after a change the agreed price is what may be charged, to that payer only", async () => {
    const b = await c.booked(worker, "p9f", false);
    assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
    await c.accepted(b, 3000);
    await worker.call("buddy", "confirm", [{ ...b.as, paymentMethodRef: "fake_pm_card", returnUrl: null }]);
    assert.equal((await lastAttempt(b))["state"], "canceled");
    const reserve = (state: string) => reserveFor(b, state);
    const at = (minor: number, extra = 0) => stores(b, { service_minor: minor, amount_minor: minor + extra, tax_minor: extra, platform_tax_minor: 0 });
    await reserve("held");
    assert.equal(await at(3000), "fresh_payer_approval_required", "not confirmed yet");
    await reserve("confirmed");
    assert.equal(await at(4000), "price_revision_superseded");
    for (const other of [{ tip_minor: 1 }, { payer_fee_minor: 1 }, {}]) {
      assert.equal(await stores(b, { service_minor: 3000, amount_minor: 3301, tax_minor: 300, platform_tax_minor: 0, ...other }), "fresh_payer_approval_required");
    }
    assert.equal((await b.checkout(worker, 3299)).body.error, "quote_changed");
    // Somebody else's reservation is not this traveller's approval.
    const payer = (sql: string) => w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rab_payer_reservations r SET payer=${sql} FROM public.rent_buddy_bookings b WHERE b.id=r.booking_id AND b.id='${b.booking}'; COMMIT`);
    await payer("gen_random_uuid()");
    assert.equal(await at(3000), "fresh_payer_approval_required", "another payer");
    await payer("b.traveler_id");
    // It has to be the operation's own reservation, in every respect.
    const op = async (to: string) => w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rab_owner_operations SET ${to} WHERE id='${b.booking}'; COMMIT`);
    const held = (to: string) => w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rab_payer_reservations SET ${to} WHERE operation='${b.booking}'; COMMIT`);
    for (const [name, off, back] of [["for another booking", () => held("booking_id=gen_random_uuid()"), () => held(`booking_id='${b.booking}'`)],
      ["the operation names another payer", () => op("payer=gen_random_uuid()"), () => op(`payer='${b.as.actorUserId}'`)],
      ["another amount", () => op("amount_minor=5000"), () => op("amount_minor=4000")]] as const) {
      await off();
      assert.equal(await at(3000), "fresh_payer_approval_required", name);
      await back();
    }
    const paid = await b.checkout(worker, 3300);
    assert.equal(paid.httpStatus, 201);
    assert.ok(paid.body.paymentId);
    const retry = await b.checkout(other, 3300);
    assert.equal(retry.httpStatus, 201);
    assert.equal(retry.body.paymentId, paid.body.paymentId);
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    await w.deliver(worker);
    assert.deepEqual(await c.taken(b), [0, 3300], "the superseded attempt captured nothing");
    // More than the payer's reservation says: the traveller accepted it, and nobody attested it.
    const up = await c.booked(worker, "p9fu", false);
    assert.equal((await up.checkout(worker, 4400)).httpStatus, 201);
    await c.accepted(up, 5000);
    await sweep();
    await reserveFor(up);
    assert.equal(await stores(up, { service_minor: 5000, amount_minor: 5000, tax_minor: 0, platform_tax_minor: 0 }), "fresh_payer_approval_required");
    const said = await up.checkout(worker, 5500);
    assert.deepEqual([said.httpStatus, said.body.error], [409, "fresh_payer_approval_required"], JSON.stringify(said.body));
    // On a Trail another price is not taken, a lower one either. At the price of the plan it is.
    const t = await c.booked(worker, "p9ft", false);
    assert.equal((await t.checkout(worker, 4400)).httpStatus, 201);
    const down = await c.accepted(t, 3000);
    await sweep();
    await reserveFor(t, "confirmed", true);
    const trail = await t.checkout(worker, 3300);
    assert.deepEqual([trail.httpStatus, trail.body.error], [409, "trail_booking_price_changed"], JSON.stringify(trail.body));
    assert.equal(await w.one("SELECT public.rab_reserved_price_refusal($1,4000,'USD')", [t.booking]), null);
    assert.ok(down);
  });

  it("P9j a booking without a reviewed total: its price is changed on the booking itself, and the old amount is not taken", async () => {
    const plain = async (name: string) => {
      const b = await c.booked(worker, name, false);
      await w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET reviewed_total_minor=NULL WHERE id='${b.booking}'; COMMIT`);
      return b;
    };
    const write = (b: Buddy, minor: number) => w.db.query("UPDATE public.rent_buddy_bookings SET total_usd=$2::numeric/100 WHERE id=$1", [b.booking, minor]);
    const clear = (b: Buddy, id: string) => worker.call("rpc", "rab_clear_first_capture", { p_payment: id, p_actor: b.as.actorUserId });
    const b = await plain("p9j");
    assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
    await write(b, 3000);
    const said = await b.confirm(worker);
    assert.notEqual(said.httpStatus, 200);
    assert.equal((await lastAttempt(b))["state"], "canceled");
    assert.deepEqual(await c.taken(b), [0]);
    assert.equal((await b.checkout(worker, 3300)).httpStatus, 201);
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    await w.deliver(worker);
    assert.deepEqual(await c.taken(b), [0, 3300]);
    // The last check by itself, for a price that was written before this was installed.
    const old = await plain("p9jo");
    assert.equal((await old.checkout(worker, 4400)).httpStatus, 201);
    await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica"); await write(old, 3000); await w.db.query("COMMIT");
    const refused = await old.confirm(worker);
    assert.deepEqual([refused.httpStatus, refused.body.error], [409, "price_revision_superseded"], JSON.stringify(refused.body));
    assert.equal((await lastAttempt(old))["state"], "canceled");
    assert.equal(await stores(old, { service_minor: 4000, amount_minor: 4400 }), "price_revision_superseded", "nor as a new attempt");
    // The payer is at their bank with it. The sweep ends it, and nobody has to come back.
    const bank = await plain("p9jb");
    await bank.checkout(worker, 4400);
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await bank.confirm(worker)).httpStatus, 202);
    await write(bank, 3000);
    await sweep();
    assert.equal((await lastAttempt(bank))["state"], "canceled");
    // An add-on route turns the booking to cash and leaves the total: the payer would pay in the app and owe the same in cash.
    const cash = (b: Buddy) => w.db.query("UPDATE public.rent_buddy_bookings SET payment_mode='deposit_plus_cash' WHERE id=$1", [b.booking]);
    const turned = await plain("p9jc");
    await turned.checkout(worker, 4400);
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await turned.confirm(worker)).httpStatus, 202);
    await cash(turned);
    await sweep();
    assert.equal((await lastAttempt(turned))["state"], "canceled", "also while the payer is at their bank");
    const before = await plain("p9jd");
    await before.checkout(worker, 4400);
    await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica"); await cash(before); await w.db.query("COMMIT");
    const cashed = await before.confirm(worker);
    assert.deepEqual([cashed.httpStatus, cashed.body.error], [409, "payment_not_in_app"], JSON.stringify(cashed.body));
    assert.deepEqual([(await lastAttempt(before))["state"], await c.taken(before)], ["canceled", [0]]);
    // The same price again changes nothing.
    const same = await plain("p9js");
    await same.checkout(worker, 4400);
    await write(same, 4000);
    assert.equal((await clear(same, (await lastAttempt(same))["id"]))["refused"], undefined);
  });

  it("P9h a reservation of 40, paid at 30, then 35 is agreed: the 5 can be paid, and nothing above the 40 or on a Trail", async () => {
    const b = await c.booked(worker, "p9h", false);
    await c.accepted(b, 3000);
    assert.equal((await b.checkout(worker, 3300)).httpStatus, 201);
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    await w.deliver(worker);
    await reserveFor(b);
    const up = await c.accepted(b, 3500);
    await c.pay(worker, b, up, 500);
    assert.deepEqual(await c.taken(b), [3300, 550]);
    const refusal = await w.one<Json>("SELECT public.rab_material_change_open($1,'platform',4500,true,600,'over reservation',$2,$3)", [b.booking, randomUUID(), b.user]);
    assert.deepEqual(refusal, { error: "fresh_payer_approval_required" });
    // A late reservation must also block collection of a previously accepted increase.
    const late = await c.booked(worker, "p9hlate");
    const high = await c.accepted(late, 5000);
    await reserveFor(late);
    await c.finance(late, high, 1000);
    assert.equal((await c.start(worker, late, high, 1000))["body"].error, "fresh_payer_approval_required");
    await reserveFor(b, "held");
    const low = await c.accepted(b, 4000);
    await c.finance(b, low, 500);
    assert.equal((await c.start(worker, b, low, 500))["body"].error, "fresh_payer_approval_required", "the operation does not stand");
    await reserveFor(b);
    assert.equal((await c.start(worker, b, low, 500))["httpStatus"], 201);
    const t = await c.booked(worker, "p9ht"), less = await c.accepted(t, 3000);
    assert.ok(less);
    const again = await c.accepted(t, 3500);
    await reserveFor(t, "confirmed", true);
    await c.finance(t, again, 500);
    assert.equal((await c.start(worker, t, again, 500))["body"].error, "trail_booking_price_changed");
  });

  it("P9i an accepted price above the reservation cannot be paid, so the service cannot start; back at the reservation it can", async () => {
    const b = await c.booked(worker, "p9i"), begin = () => c.raised("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [b.booking]);
    await reserveFor(b);
    const up = await acceptedBefore(b, 4500);
    await c.finance(b, up, 500);
    const said = (await c.start(worker, b, up, 500))["body"];
    assert.equal(said.error, "fresh_payer_approval_required");
    assert.match(said.message, /not covered by what was approved for this booking/);
    assert.equal(await begin(), "booking_start_blocked");
    const down = await c.propose(b, 4000, false);
    await c.finance(b, down, 0);
    assert.equal(await begin(), "accepted");
  });

  it("a suppressed clearance write stops both first and supplementary confirmations", async () => {
    const original = await c.booked(worker, "suppressed-first", false);
    assert.equal((await original.checkout(worker, 4400)).httpStatus, 201);
    const extra = await c.booked(worker, "suppressed-extra");
    const up = await c.accepted(extra, 5000);
    await c.finance(extra, up, 1000);
    assert.equal((await c.start(worker, extra, up, 1000))["httpStatus"], 201);
    const confirmations = () => w.operations.filter(o => o.method === "confirmPaymentIntent").length;
    const before = confirmations();
    await w.db.query(`CREATE FUNCTION public.test_skip_clearance() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER test_skip_clearance BEFORE UPDATE OF capture_cleared_at ON public.rent_buddy_booking_payments
      FOR EACH ROW EXECUTE FUNCTION public.test_skip_clearance()`);
    try {
      assert.equal((await original.confirm(worker)).httpStatus, 503);
      assert.equal((await c.confirm(worker, extra, up))["httpStatus"], 503);
      assert.equal(confirmations(), before);
      for (const b of [original, extra]) assert.equal((await lastAttempt(b))["cleared"], false);
    } finally {
      await w.db.query("DROP TRIGGER test_skip_clearance ON public.rent_buddy_booking_payments; DROP FUNCTION public.test_skip_clearance()");
    }
  });

  it("P9g the price goes down between opening and taking the first payment: the old amount is not taken, and what was under way is marked", async () => {
    const b = await c.booked(worker, "p9g", false), s = await b.checkout(worker, 4400);
    assert.deepEqual([s.httpStatus, s.body.clientSecret], [201, null], "no secret before the last check");
    // The change is decided after the server read the booking, and before the last check.
    const clear = (x: Buddy, actor = x.as.actorUserId) => lastAttempt(x).then((p) => w.one<Json>("SELECT public.rab_clear_first_capture($1,$2)", [p["id"], actor]));
    assert.deepEqual(await clear(b, randomUUID()), { refused: "no_open_payment" }, "somebody else");
    const asked = () => w.operations.filter((o) => o.method === "confirmPaymentIntent").length, before = asked();
    await w.db.query("BEGIN");
    await w.db.query("SELECT 1 FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [b.booking]);
    const pressed = b.confirm(worker);
    await waitsForLock();
    await c.accepted(b, 3000);
    await w.db.query("COMMIT");
    const said = await pressed;
    assert.deepEqual([said.httpStatus, said.body.error], [409, "price_revision_superseded"], JSON.stringify(said));
    assert.equal(asked(), before, "the processor was not asked");
    assert.equal((await lastAttempt(b))["state"], "canceled");
    assert.equal((await b.checkout(worker, 3300)).httpStatus, 201);
    assert.equal((await b.confirm(worker)).httpStatus, 200);
    await w.deliver(worker);
    assert.deepEqual((await c.taken(b)), [0, 3300]);
    // Cleared, and under way when the price goes down: it is the first payment, and Finance sees that it was late.
    const x = await c.booked(worker, "p9gx", false);
    assert.equal((await x.checkout(worker, 4400)).httpStatus, 201);
    const held = w.stall("confirmPaymentIntent"), answer = x.confirm(worker);
    await held.arrived;
    await c.accepted(x, 3000);
    held.release();
    await answer;
    await w.deliver(worker);
    const late = (y: Buddy) => w.all<Json>("SELECT capture_class AS class, revision_superseded_at_capture AS late, amount_captured_minor::int AS captured FROM public.rab_payment_classes WHERE booking_id=$1", [y.booking]);
    assert.deepEqual(await late(x), [{ class: "original", late: true, captured: 4400 }]);
    assert.deepEqual(await late(b), [{ class: "original", late: false, captured: 3300 }]);
    // Cancelled, held by Finance, or paid meanwhile: nothing is cleared.
    const y = await c.booked(worker, "p9gy", false);
    assert.equal((await y.checkout(worker, 4400)).httpStatus, 201);
    const set = (sql: string) => w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET ${sql} WHERE id='${y.booking}'; COMMIT`);
    await set("rab_settlement_hold=true");
    assert.deepEqual(await clear(y), { refused: "booking_not_payable" });
    await set("rab_settlement_hold=false,status='cancelled_by_traveler'");
    assert.deepEqual(await clear(y), { refused: "booking_not_payable" });
    await set("status='confirmed'");
    await c.second(y, worker);
    assert.deepEqual(await clear(y), { refused: "earlier_payment_outcome_required" });
    assert.equal(await c.cardForm(y, 1), "ok");
    await w.deliver(worker);
    assert.deepEqual(await clear(y), { refused: "booking_already_captured" });
    // A price that changes after the money was taken: the answer still does not say that nothing was charged.
    await c.accepted(x, 3500);
    assert.deepEqual(await clear(x), { refused: "booking_already_captured" });
    // The payer's bank asks: only then is there a secret, and the payment goes on with it.
    const z = await c.booked(worker, "p9gz", false);
    assert.equal((await z.checkout(worker, 4400)).httpStatus, 201);
    w.processor.control.script.requireActionOnNextConfirm();
    const bank = await z.confirm(worker);
    assert.deepEqual([bank.httpStatus, typeof bank.body.clientSecret], [202, "string"]);
    w.processor.control.completePayerAction((await lastAttempt(z))["intent"], "authenticated");
    await w.deliver(worker);
    assert.deepEqual(await c.classes(z), [{ class: "original", captured: 4400 }]);
  });

  it("P9c 40 paid, lowered to 30, raised to 35: the 5 waits until the 10 have gone back", async () => {
    const b = await c.booked(worker, "p9c");
    await c.accepted(b, 3000);
    const up = await c.accepted(b, 3500);
    await c.finance(b, up, 500, 1100);
    const early = await c.start(worker, b, up, 500);
    assert.deepEqual([early["httpStatus"], early["body"].error], [409, "refund_not_settled"]);
    assert.deepEqual(await c.taken(b), [4400]);
    await c.finance(b, up, 500);
    assert.equal((await c.start(worker, b, up, 500))["httpStatus"], 201);
    // A refund is owed again before the confirmation, on the same obligation: the processor is not asked.
    await w.db.query("UPDATE public.test_finance_obligations SET refund_minor=1100 WHERE booking_id=$1", [b.booking]);
    assert.equal((await c.confirm(worker, b, up))["body"].error, "refund_not_settled");
    assert.deepEqual(await c.taken(b), [4400, 0]);
    assert.notEqual(await c.cardForm(b, 2), "ok", "and that attempt is over at the processor");
    await w.db.query("UPDATE public.test_finance_obligations SET refund_minor=0 WHERE booking_id=$1", [b.booking]);
    assert.equal((await c.start(worker, b, up, 500))["httpStatus"], 201);
    assert.equal((await c.confirm(worker, b, up))["httpStatus"], 200);
    await w.deliver(worker);
    assert.deepEqual(await c.taken(b), [4400, 0, 550]);
  });

  it("P10 cancelled after the payment was opened: the confirmation does not reach the processor", async () => {
    const b = await c.booked(worker, "p10"), change = await c.accepted(b, 5000);
    await c.finance(b, change, 1000);
    assert.equal((await c.start(worker, b, change, 1000))["httpStatus"], 201);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=now() WHERE id=$1", [b.booking]);
    const before = w.operations.filter((o) => o.method === "confirmPaymentIntent").length;
    assert.equal((await c.confirm(worker, b, change))["body"].error, "booking_not_payable");
    assert.equal(w.operations.filter((o) => o.method === "confirmPaymentIntent").length, before);
    assert.notEqual(await c.cardForm(b, 2), "ok", "the attempt is over at the processor");
    // Taken past the API before anybody asked: it is kept, and does not count.
    const x = await c.booked(worker, "p10x"), more = await c.accepted(x, 5000);
    await c.finance(x, more, 1000);
    assert.equal((await c.start(worker, x, more, 1000))["httpStatus"], 201);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=now() WHERE id=$1", [x.booking]);
    assert.equal(await c.cardForm(x, 2), "ok");
    await w.deliver(worker);
    assert.deepEqual(await c.classes(x), [{ class: "original", captured: 4400 }, { class: "unauthorized", captured: 1100 }]);
  });

  it("P11 cancelled while the confirmation is under way: the capture was allowed when it was asked for, and is kept as such", async () => {
    const b = await c.booked(worker, "p11"), change = await c.accepted(b, 5000);
    await c.finance(b, change, 1000);
    assert.equal((await c.start(worker, b, change, 1000))["httpStatus"], 201);
    const held = w.stall("confirmPaymentIntent"), answer = c.confirm(worker, b, change);
    await held.arrived;
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=now() WHERE id=$1", [b.booking]);
    held.release();
    await answer;
    await w.deliver(other);
    assert.deepEqual(await c.classes(b), [{ class: "original", captured: 4400 }, { class: "supplementary", captured: 1100 }]);
  });

  it("P12 an acceptance and a clearance at the same moment: one of them is first, and only the first price is charged", async () => {
    for (let n = 0; n < 4; n++) {
      const b = await c.booked(worker, `p12${n}`), one = await c.accepted(b, 5000);
      await c.finance(b, one, 1000);
      assert.equal((await c.start(worker, b, one, 1000))["httpStatus"], 201);
      await c.propose(b, 6000);
      const s = await w.session();
      try { await Promise.all([s.query("SELECT public.rab_material_change_answer($1,$2,'accept',$3,$4)", [b.booking, b.as.actorUserId, ...c.revision(b)]), c.confirm(worker, b, one)]); } finally { await s.end(); }
      await w.deliver(worker);
      const paid = await c.classes(b);
      assert.ok(paid.length === 1 || paid[1]!["class"] === "supplementary", JSON.stringify(paid));
      assert.deepEqual((await c.taken(b)).filter((x) => x > 0), paid.map((x) => x["captured"]), "what the processor took is what is on record");
    }
  });

  it("P13 another amount, currency, tip, booking or revision is refused by the database, and a stale total by the API", async () => {
    const b = await c.booked(worker, "p13"), change = await c.accepted(b, 5000), stranger = await c.booked(worker, "p13b");
    await c.finance(b, change, 1000);
    const right = await w.one<string>("SELECT id FROM public.test_finance_obligations WHERE booking_id=$1", [b.booking]);
    const authorize = (over: Json) => w.one<Json>("SELECT public.rab_authorize_supplement(p_booking=>$1,p_actor=>$2,p_change=>$3,p_obligation=>$4,p_service_minor=>$5,p_total_minor=>$6,p_currency=>$7)",
      Object.values({ booking: b.booking, actor: b.as.actorUserId, change, obligation: right, service: 1000, total: 1100, currency: "USD", ...over }));
    for (const over of [{ obligation: randomUUID() }, { service: 1001 }, { service: 999 }, { total: 999 }, { currency: "EUR" }]) assert.deepEqual(await authorize(over), { refused: "supplementary_charge_changed" }, JSON.stringify(over));
    assert.deepEqual(await authorize({ actor: w.id.ben }), { refused: "price_revision_not_found" });
    // An answer of Finance that does not fit the revision.
    for (const [over, why] of [[{ currency: "EUR" }, "finance_obligation_invalid"], [{ service_minor: 5001 }, "finance_obligation_invalid"], [{ change_id: randomUUID() }, "finance_obligation_stale"], [{ counted: [] }, "finance_obligation_stale"], [{ counted: null }, "finance_obligation_stale"]] as const) {
      const wrong = await c.finance(b, change, 1000, 0, over);
      assert.deepEqual(await authorize({ obligation: wrong }), { refused: why });
      await w.db.query("DELETE FROM public.test_finance_obligations WHERE id=$1", [wrong]);
    }
    const stale = await c.start(worker, b, change, 900);
    assert.deepEqual([stale["httpStatus"], stale["body"].error], [422, "quote_changed"]);
    const charge = (await authorize({}))["charge"];
    assert.deepEqual([(await authorize({}))["charge"], await authorize({ service: 1100 })], [charge, { refused: "supplementary_charge_changed" }]);
    const insert = (over: Json) => c.asService(`INSERT INTO ${PAYMENTS} SELECT (jsonb_populate_record(NULL::${PAYMENTS}, to_jsonb(p)||jsonb_build_object('id',gen_random_uuid(),'attempt_no',2,'idempotency_key',gen_random_uuid(),
      'intent_ref',NULL,'state','creating','intent_state',NULL,'amount_captured_minor',0,'amount_refunded_minor',0,'platform_fee_collected_minor',0,'last_snapshot',NULL,'settlement',NULL,'capture_class',NULL,
      'service_minor',1000,'tax_minor',100,'platform_tax_minor',0,'amount_minor',1100,'commission_minor',100,'supplementary_charge_id',$2::text)||$3::jsonb)).* FROM ${PAYMENTS} p WHERE booking_id=$1 AND attempt_no=1`, [b.booking, charge, JSON.stringify(over)]);
    assert.equal(await insert({ service_minor: 1001, amount_minor: 1101 }), "supplementary_charge_changed");
    assert.equal(await insert({ currency: "EUR" }), "supplementary_charge_changed");
    assert.equal(await insert({ tip_minor: 50, amount_minor: 1150 }), "supplementary_charge_changed");
    assert.equal(await insert({ booking_id: stranger.booking }), "price_revision_not_found");
    assert.equal(await insert({ supplementary_charge_id: null }), "booking_already_captured", "saying nothing about a revision makes it a second charge");
    assert.equal(await insert({ service_minor: 1000, tax_minor: 200, amount_minor: 1200 }), "supplementary_charge_changed", "another total than the traveller authorized");
    // What a caller claims about its own payment is not taken over.
    assert.equal(await insert({ capture_class: "supplementary", capture_cleared_at: new Date().toISOString() }), "accepted");
    assert.deepEqual(await w.all(`SELECT capture_class, capture_cleared_at FROM ${PAYMENTS} WHERE booking_id=$1 AND attempt_no=2`, [b.booking]), [{ capture_class: null, capture_cleared_at: null }]);
    assert.equal(await c.asService(`UPDATE ${PAYMENTS} SET capture_cleared_at=now() WHERE booking_id=$1 AND attempt_no=2`, [b.booking]), "capture_clearance_fixed");
    assert.equal(await c.asService(`UPDATE ${PAYMENTS} SET supplementary_charge_id=NULL WHERE booking_id=$1 AND attempt_no=2`, [b.booking]), "supplementary_charge_fixed");
    assert.match(await c.asService("UPDATE public.rab_supplementary_charges SET service_minor=1 WHERE id=$1", [charge]), /permission denied/);
  });

  it("P14 two ordinary captures of one booking: both are kept, one counts, and the other can be returned but not paid out", async () => {
    const b = await c.booked(worker, "p14", false);
    assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
    await c.second(b, worker);
    assert.deepEqual([await c.cardForm(b, 1), await c.cardForm(b, 2)], ["ok", "ok"]);
    const reports = w.processor.control.webhooks.deliver();
    await Promise.all(reports.map((d, i) => (i % 2 ? worker : other).call("webhook", d, true).catch(() => {})));
    // A report that lost the race is sent again by the processor.
    for (const d of reports) await worker.call("webhook", d, true);
    assert.deepEqual((await c.classes(b)).map((x) => `${x["class"]} ${x["captured"]}`).sort(), ["duplicate 4400", "original 4400"]);
    const row = async (cls: string) => (await w.all<Json>("SELECT * FROM public.rab_payment_classes WHERE booking_id=$1 AND capture_class=$2", [b.booking, cls]))[0]!;
    const extra = (await row("duplicate"))["payment_id"], first = (await row("original"))["payment_id"];
    const payout = (id: string) => c.asService(`UPDATE ${PAYMENTS} SET payout_id=gen_random_uuid() WHERE id=$1`, [id]);
    assert.match(await payout(extra), /duplicate_capture_reconciliation_required/);
    const change = await c.accepted(b, 5000);
    await c.finance(b, change, 1000);
    const blocked = async () => (await c.start(worker, b, change, 1000))["body"].error;
    assert.equal(await blocked(), "duplicate_capture_unresolved", "nothing is added to a booking whose money is not sorted out");
    assert.match(await c.raised(`DELETE FROM ${PAYMENTS} WHERE id=$1`, [extra]), /capture_history_required|violates foreign key|cannot/);
    // All of it goes back at the provider. That alone ends nothing here.
    const intent = (await c.attempts(b)).find((x) => x["id"] === extra)!;
    const back = await w.processor.refundPayment({ idempotencyKey: randomUUID(), intent: { intentRef: intent["intent"], chargeModel: intent["model"], recipientRef: intent["recipient"] }, amountMinor: "full", reason: "duplicate", refundPlatformFee: true, reverseTransfer: false } as never) as Json;
    assert.equal(back["status"], "ok", JSON.stringify(back));
    await w.deliver(worker);
    const after = await row("duplicate");
    assert.deepEqual([after["capture_class"], Number(after["amount_refunded_minor"]), after["intent_ref"]], ["duplicate", 4400, intent["intent"]]);
    assert.equal(await blocked(), "duplicate_capture_unresolved", "a refunded amount is not a decision");
    assert.match(await payout(extra), /duplicate_capture_reconciliation_required/);
    await c.decide(extra, "returned");
    assert.equal(await blocked(), undefined, "Finance decided: the increase can be paid");
    assert.deepEqual(await w.one("SELECT public.rab_record_replacement($1)", [extra]), { refused: "finance_decision_required" }, "and returned is not a replacement");
    assert.equal((await row("original"))["payment_id"], first);
  });

  /** Two captures of one booking, both on record: the first payment's id and the second's. */
  async function twice(name: string) {
    const b = await c.booked(worker, name, false);
    assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
    await c.second(b, worker);
    for (const no of [1, 2]) { assert.equal(await c.cardForm(b, no), "ok"); await w.deliver(worker); }
    const id = async (cls: string) => (await w.one<string>(`SELECT id FROM ${PAYMENTS} WHERE booking_id=$1 AND capture_class=$2`, [b.booking, cls]));
    return { b, first: await id("original"), extra: await id("duplicate") };
  }
  const replace = (id: string) => w.one<Json>("SELECT public.rab_record_replacement($1)", [id]);
  /** Finance returns one payment through the ordinary refund path: the processor has it, and so have our records. */
  async function giveBack(b: Buddy, paymentId: string) {
    const r = await b.refund(worker, { trigger: "support_decision", amountMinor: 4400, actorIsAdmin: true, requestKey: randomUUID(), paymentId });
    assert.equal(r.httpStatus < 300, true, JSON.stringify(r));
    await w.deliver(worker);
  }

  it("P15 a second payment takes the place of the first: only by Finance's decision, only once the first went back, and it stays a duplicate", async () => {
    const { b, first, extra } = await twice("p15"), stranger = await twice("p15b");
    assert.deepEqual(await replace(extra), { refused: "finance_decision_required" });
    await c.decide(extra, "replacement", first);
    assert.deepEqual(await replace(extra), { refused: "replaced_payment_not_returned" });
    const answered = await w.all<Json>("SELECT payment_id, amount_refunded_minor::int AS back FROM public.rab_payment_classes WHERE booking_id=$1 ORDER BY attempt_no", [b.booking]);
    assert.deepEqual(answered.map((x) => x["back"]), [0, 0]);
    await giveBack(b, first);
    assert.deepEqual(await Promise.all([worker, other].map((by) => by.call("rpc", "rab_record_replacement", { p_payment: extra }))), [0, 1].map(() => ({ payment: extra, replaces: first })), "two servers, one record");
    const [one, two] = await w.all<Json>("SELECT payment_id, capture_class, replaces_id, replaced_by_id, state FROM public.rab_payment_classes WHERE booking_id=$1 ORDER BY capture_class DESC", [b.booking]);
    assert.deepEqual([one, two], [{ payment_id: first, capture_class: "original", replaces_id: null, replaced_by_id: extra, state: "refunded" }, { payment_id: extra, capture_class: "duplicate", replaces_id: first, replaced_by_id: null, state: "succeeded" }]);
    assert.doesNotMatch(await c.asService(`UPDATE ${PAYMENTS} SET payout_id=gen_random_uuid() WHERE id=$1`, [extra]), /duplicate_capture_reconciliation_required/);
    assert.match(await c.asService(`UPDATE ${PAYMENTS} SET payout_id=gen_random_uuid() WHERE id=$1`, [first]), /duplicate_capture_reconciliation_required/);
    // It now pays for the booking, so an accepted increase can follow it.
    const up = await c.accepted(b, 5000);
    await c.pay(worker, b, up, 1000);
    assert.equal(await w.one("SELECT original_payment_id FROM public.rab_supplementary_charges WHERE change_id=$1", [up]), extra);
    // A decision that names another booking's payment, or a second replacement of the same one.
    await c.decide(stranger.extra, "replacement", first);
    assert.deepEqual(await replace(stranger.extra), { refused: "replacement_does_not_match" });
  });

  it("P15a the first payment was lost in a dispute at the payer's bank: replaced only when Finance names it, all of it is gone, and it stays gone", async () => {
    const lose = async (b: Buddy, no: number, amount?: number, outcome: "lost" | "won" = "lost") => {
      const at = (await c.attempts(b)).find((x) => Number(x["no"]) === no)!;
      const d = w.processor.control.openDispute(at["intent"], "fraudulent", amount);
      await w.deliver(worker);
      return { while: await replace((await twiceOf.get(b)!).extra), end: async () => { w.processor.control.resolveDispute(d.disputeRef, outcome); await w.deliver(worker); } };
    };
    const twiceOf = new Map<Buddy, { first: string; extra: string }>();
    const pair = async (name: string) => { const t = await twice(name); twiceOf.set(t.b, t); return t; };
    const paidOut = (id: string) => c.asService(`UPDATE ${PAYMENTS} SET payout_id=gen_random_uuid() WHERE id=$1`, [id]);

    const { b, first, extra } = await pair("p15a");
    const lost = await lose(b, 1);
    await lost.end();
    assert.equal(await w.one(`SELECT state FROM ${PAYMENTS} WHERE id=$1`, [first]), "reversed");
    assert.deepEqual(await replace(extra), { refused: "finance_decision_required" }, "the bank's word is not Finance's");
    assert.match(await paidOut(extra), /duplicate_capture_reconciliation_required/);
    await c.decide(extra, "replacement", first);
    assert.deepEqual(await replace(extra), { payment: extra, replaces: first });
    assert.deepEqual(await w.one("SELECT capture_class FROM public.rab_payment_classes WHERE payment_id=$1", [extra]), "duplicate");
    // The bank takes its word back: the first payment may be with us again, so nothing is paid out and nothing more is charged.
    const up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    const evidence = await w.one<Json>(`SELECT disputes FROM ${PAYMENTS} WHERE id=$1`, [first]), [ref] = Object.keys(evidence);
    const reopened = { ...evidence, [ref!]: { ...evidence[ref!], reconcile: { ...evidence[ref!].accepted, reason: "reopened_after_close" } } };
    await w.db.query(`UPDATE ${PAYMENTS} SET disputes=$2 WHERE id=$1`, [first, JSON.stringify(reopened)]);
    assert.match(await paidOut(extra), /duplicate_capture_reconciliation_required/);
    assert.equal((await c.start(worker, b, up, 1000))["body"].error, "duplicate_capture_unresolved");
    assert.deepEqual(await replace(extra), { refused: "replaced_payment_not_returned" });
    // Lost again. Finance's old decision ended with the reopening, and the row here does not stand in for it.
    await w.db.query("DELETE FROM public.test_finance_decisions WHERE payment_id=$1", [extra]);
    await w.db.query(`UPDATE ${PAYMENTS} SET disputes=$2 WHERE id=$1`, [first, JSON.stringify(evidence)]);
    assert.match(await paidOut(extra), /duplicate_capture_reconciliation_required/);
    assert.equal((await c.start(worker, b, up, 1000))["body"].error, "duplicate_capture_unresolved");
    // Decided anew: as returned it is no replacement; as a replacement of the same payment it holds again, on the same record.
    await c.decide(extra, "returned");
    assert.match(await paidOut(extra), /duplicate_capture_reconciliation_required/);
    await w.db.query("DELETE FROM public.test_finance_decisions WHERE payment_id=$1", [extra]);
    await c.decide(extra, "replacement", first);
    assert.deepEqual(await replace(extra), { payment: extra, replaces: first });
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_payment_replacements WHERE payment_id=$1", [extra]), 1);
    await c.finance(b, up, 1000);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
    assert.doesNotMatch(await paidOut(extra), /duplicate_capture_reconciliation_required/);

    // It had been paid out before it was lost: the second one takes its place all the same. The payout that left stays recorded, and
    // the debt from it is Finance's to keep back (rab_write_off_debt refuses to write it off).
    const paid = await pair("p15a4"), gone = randomUUID();
    const [to] = await w.all<Json>(`SELECT recipient_party_id AS party, recipient_ref AS ref, provider FROM ${PAYMENTS} WHERE id=$1`, [paid.first]);
    await w.db.query(`INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,gross_minor,state,idempotency_key,recipient_ref,booking_payment_ids)
      VALUES($1::uuid,$2,$3,'2026-01','USD',3600,3600,'paid','test:'||$1,$4,$5)`, [gone, to!["party"], to!["provider"], to!["ref"], [paid.first]]);
    await w.db.query(`UPDATE ${PAYMENTS} SET payout_id=$2 WHERE id=$1`, [paid.first, gone]);
    await (await lose(paid.b, 1)).end();
    await c.decide(paid.extra, "replacement", paid.first);
    assert.match(await paidOut(paid.extra), /duplicate_capture_reconciliation_required/, "not before it is recorded");
    assert.deepEqual(await replace(paid.extra), { payment: paid.extra, replaces: paid.first });
    assert.equal(await w.one(`SELECT payout_id FROM ${PAYMENTS} WHERE id=$1`, [paid.first]), gone);
    assert.doesNotMatch(await paidOut(paid.extra), /duplicate_capture_reconciliation_required/);

    // The payout is found only after the replacement was recorded: that changes nothing here.
    const found = await pair("p15a5");
    await (await lose(found.b, 1)).end();
    await c.decide(found.extra, "replacement", found.first);
    assert.deepEqual(await replace(found.extra), { payment: found.extra, replaces: found.first });
    await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica");
    await w.db.query(`UPDATE ${PAYMENTS} SET payout_id=gen_random_uuid() WHERE id=$1`, [found.first]); await w.db.query("COMMIT");
    assert.deepEqual(await replace(found.extra), { payment: found.extra, replaces: found.first });
    assert.doesNotMatch(await paidOut(found.extra), /duplicate_capture_reconciliation_required/);

    // Undecided, won, or lost for a part only: Finance's decision alone is not enough.
    for (const [name, amount, outcome] of [["p15a2", undefined, "won"], ["p15a3", 2200, "lost"]] as const) {
      const x = await pair(name);
      await c.decide(x.extra, "replacement", x.first);
      const one = await lose(x.b, 1, amount, outcome);
      assert.deepEqual(one.while, { refused: "replaced_payment_not_returned" }, "the dispute is still open");
      await one.end();
      assert.deepEqual(await replace(x.extra), { refused: "replaced_payment_not_returned" }, name);
      assert.match(await paidOut(x.extra), /duplicate_capture_reconciliation_required/);
    }
  });

  it("P15b nobody but the capture rule and Finance's decision can say what a second payment is", async () => {
    const { first, extra } = await twice("p15c");
    for (const cls of ["original", "supplementary", null]) assert.match(await c.asService(`UPDATE ${PAYMENTS} SET capture_class=$2 WHERE id=$1`, [extra, cls]), /capture_class_fixed/);
    assert.match(await c.raised(`UPDATE ${PAYMENTS} SET capture_class='original' WHERE id=$1`, [extra]), /capture_class_fixed/, "nor the database's owner by a plain write");
    assert.match(await c.asService("INSERT INTO public.rab_payment_replacements(payment_id,replaces_id,decision_id) VALUES($1,$2,gen_random_uuid())", [extra, first]), /permission denied/);
    await c.decide(extra, "replacement", first);
    assert.deepEqual(await replace(first), { refused: "finance_decision_required" }, "a decision is about the payment it names");
  });

  it("P17 with Chat 05's start rule: the service waits for the money of an accepted increase and for Finance's word that it is all", async () => {
    const b = await c.booked(worker, "p17"), begin = () => c.raised("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [b.booking]);
    const state = () => w.one("SELECT payment_status FROM public.rab_material_change_payment_state WHERE change_id=$1", [up]);
    const up = await c.accepted(b, 5000);
    assert.deepEqual([await state(), await begin()], ["unknown", "booking_start_blocked"]);
    await c.finance(b, up, 1000);
    assert.deepEqual([await state(), await begin()], ["pending", "booking_start_blocked"]);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
    assert.equal((await c.confirm(worker, b, up))["httpStatus"], 200);
    await w.deliver(worker);
    assert.deepEqual([await c.taken(b), await begin()], [[4400, 1100], "booking_start_blocked"], "the money is here, Finance has not answered again");
    await c.finance(b, up, 0);
    assert.deepEqual([await state(), await begin()], ["settled", "accepted"]);
  });

  it("P17a a zero balance cannot start service while an extra payment can still be captured", async () => {
    const b = await c.booked(worker, "p17a");
    const up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
    // Opening the supplementary attempt adds a row with no money captured.
    const before = await c.taken(b);
    assert.deepEqual(before, [4400, 0]);
    await c.finance(b, up, 0);
    assert.equal(await w.one("SELECT public.rab_material_change_start_block($1)", [b.booking]), "payment_unresolved");
    assert.equal(await c.raised("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [b.booking]), "booking_start_blocked");
    assert.deepEqual(await c.taken(b), before);
  });

  const payoutOf = (id: string) => c.asService(`UPDATE ${PAYMENTS} SET payout_id=gen_random_uuid() WHERE id=$1`, [id]);
  const HELD = /duplicate_capture_reconciliation_required/;
  const opened = async (name: string) => {
    const b = await c.booked(worker, name), up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    const s = await c.start(worker, b, up, 1000);
    assert.equal(s["httpStatus"], 201, JSON.stringify(s));
    return { b, up, s };
  };

  it("P18 the payer gets no secret before the last check, and a bank check that is finished after the price was replaced does not count", async () => {
    const { b, up, s } = await opened("p18");
    assert.deepEqual([s["body"].clientSecret, s["body"].nextAction], [null, "confirm_payment"]);
    assert.equal((await c.start(other, b, up, 1000))["body"].clientSecret, null, "nor when it is resumed");
    w.processor.control.script.requireActionOnNextConfirm();
    const asked = await c.confirm(worker, b, up);
    assert.equal(asked["httpStatus"], 202, JSON.stringify(asked));
    assert.ok(asked["body"].clientSecret, "after the check the payer's bank needs it");
    // Another change is proposed while the payer is at the bank. They had agreed to this one, and it was cleared.
    await c.propose(b, 5500);
    w.processor.control.completePayerAction((await lastAttempt(b))["intent"], "authenticated");
    await w.deliver(worker);
    assert.deepEqual((await c.classes(b)).at(-1), { class: "supplementary", captured: 1100 });

    const x = await opened("p18x");
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await c.confirm(worker, x.b, x.up))["httpStatus"], 202);
    await w.deliver(worker);
    assert.equal((await lastAttempt(x.b))["cleared"], true);
    await c.propose(x.b, 4000, false);
    assert.deepEqual([(await lastAttempt(x.b))["cleared"], (await lastAttempt(x.b))["owed"]], [false, true]);
    w.processor.control.completePayerAction((await lastAttempt(x.b))["intent"], "authenticated");
    await w.deliver(worker);
    assert.deepEqual((await c.classes(x.b)).at(-1), { class: "unauthorized", captured: 1100 });
    assert.match(await payoutOf((await lastAttempt(x.b))["id"]), HELD);
  });

  it("P18b an attempt that may no longer be paid is ended when anybody asks, and the next amount can be shown and paid", async () => {
    const { b } = await opened("p18b"), next = await c.accepted(b, 5500);
    await c.finance(b, next, 1500);
    const shown = await worker.call("buddy", "quoteSupplement", [{ ...b.as, changeId: next }]);
    assert.deepEqual([shown.httpStatus, shown.body.quote?.total.amountMinor], [200, 1650], JSON.stringify(shown.body));
    assert.equal((await lastAttempt(b))["state"], "canceled");
    assert.equal((await c.start(worker, b, next, 1500))["httpStatus"], 201);
    assert.equal((await c.confirm(worker, b, next))["httpStatus"], 200);
    assert.deepEqual(await c.taken(b), [4400, 0, 1650]);
    // Finance answers for the same price that nothing is owed, or takes its answer back.
    for (const [name, change, why] of [["p18c", (x: Buddy, up: string) => c.finance(x, up, 0), "nothing_outstanding"],
      ["p18d", (x: Buddy) => w.db.query("DELETE FROM public.test_finance_obligations WHERE booking_id=$1", [x.booking]), "finance_obligation_required"]] as const) {
      for (const ask of ["confirm", "quote"]) {
        const x = await opened(name + ask);
        await change(x.b, x.up);
        const said = ask === "confirm" ? await c.confirm(worker, x.b, x.up) : await worker.call("buddy", "quoteSupplement", [{ ...x.b.as, changeId: x.up }]);
        assert.equal(said["body"].error, why);
        assert.equal((await lastAttempt(x.b))["state"], "canceled");
        assert.notEqual(await c.cardForm(x.b, 2), "ok");
        assert.deepEqual(await c.taken(x.b), [4400, 0]);
      }
    }
  });


  it("P18e the payer leaves while the bank is asking and comes back: the same check goes on, for an extra charge and for a first payment", async () => {
    const press = (x: Buddy, up?: string) => worker.call("buddy", up ? "confirmSupplement" : "confirm", [{ ...x.as, changeId: up, paymentMethodRef: "fake_pm_card", returnUrl: null, requestKey: randomUUID() }]);
    const { b, up } = await opened("p18e"), f = await c.booked(worker, "p18ef", false);
    assert.equal((await f.checkout(worker, 4400)).httpStatus, 201);
    for (const [x, change, total] of [[b, up, 1100], [f, undefined, 4400]] as const) {
      w.processor.control.script.requireActionOnNextConfirm();
      const first = await press(x, change);
      assert.equal(first.httpStatus, 202, JSON.stringify(first.body));
      const again = change ? await c.start(worker, x, change, 1000) : await x.checkout(worker, 4400);
      assert.equal(again["body"].clientSecret, null, "not before the last check");
      const back = await press(x, change);
      assert.deepEqual([back.httpStatus, back.body.clientSecret, back.body.nextAction], [202, first.body.clientSecret, "payer_authentication"], JSON.stringify(back.body));
      assert.match(back.body.message, /with the card you used then/);
      w.processor.control.completePayerAction((await lastAttempt(x))["intent"], "authenticated");
      await w.deliver(worker);
      assert.equal((await c.classes(x)).at(-1)!["captured"], total);
    }
    // Refused by the last check, there is no secret for the bank check either.
    const z = await opened("p18ez");
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await press(z.b, z.up)).httpStatus, 202);
    await c.accepted(z.b, 5500);
    const late = await press(z.b, z.up);
    assert.deepEqual([late.httpStatus, late.body.clientSecret], [409, undefined]);
  });

  it("P18g the bank check is done and its event is on its way: pressing again keeps that, so a price decided after it does not undo what was allowed", async () => {
    const { b, up } = await opened("p18g");
    const press = () => worker.call("buddy", "confirmSupplement", [{ ...b.as, changeId: up, paymentMethodRef: "fake_pm_card", returnUrl: null, requestKey: randomUUID() }]);
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await press()).httpStatus, 202);
    w.processor.control.completePayerAction((await lastAttempt(b))["intent"], "authenticated");
    const again = await press();
    assert.doesNotMatch(JSON.stringify(again.body), /No charge was made/);
    assert.deepEqual(await w.one(`SELECT array[state::text, intent_state::text] FROM ${PAYMENTS} WHERE booking_id=$1 ORDER BY attempt_no DESC LIMIT 1`, [b.booking]), ["processing", "succeeded"]);
    await c.accepted(b, 5500);
    await sweep();
    // The bank's question is reported first, although it was answered long ago.
    const seen: string[] = [];
    for (const d of w.processor.control.webhooks.deliver()) {
      assert.equal((await worker.call("webhook", d)).httpStatus, 200);
      seen.push((await lastAttempt(b))["state"]);
    }
    assert.deepEqual([seen.length > 1, [...new Set(seen)]], [true, ["processing", "succeeded"]]);
    assert.deepEqual((await c.classes(b)).at(-1), { class: "supplementary", captured: 1100 });
  });

  it("P18h one booking that cannot be worked out does not stop the sweep, and is reported as such", async () => {
    const bad = await opened("p18hb"), good = await opened("p18hg");
    for (const x of [bad, good]) await w.db.query("UPDATE public.test_finance_obligations SET refund_minor=500 WHERE booking_id=$1", [x.b.booking]);
    try {
      await w.db.query(`ALTER FUNCTION public.rab_finance_obligation(uuid) RENAME TO kept_obligation;
        CREATE FUNCTION public.rab_finance_obligation(p_booking uuid) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN IF p_booking='${bad.b.booking}' THEN RAISE EXCEPTION 'broken'; END IF; RETURN public.kept_obligation(p_booking); END $$`);
      const rows = await w.all<Json>("SELECT booking_id, owed FROM public.rab_attempts_to_end(NULL,100) WHERE booking_id=ANY($1)", [[bad.b.booking, good.b.booking]]);
      assert.deepEqual(Object.fromEntries(rows.map((x) => [x["booking_id"], x["owed"]])), { [bad.b.booking]: null, [good.b.booking]: true });
      await sweep();
      assert.deepEqual([(await lastAttempt(bad.b))["state"], (await lastAttempt(good.b))["state"]], ["awaiting_payment", "canceled"]);
    } finally {
      await w.db.query("DROP FUNCTION public.rab_finance_obligation(uuid)"); await w.db.query("ALTER FUNCTION public.kept_obligation(uuid) RENAME TO rab_finance_obligation");
    }
    await sweep();
    assert.equal((await lastAttempt(bad.b))["state"], "canceled");
  });

  it("P18f nobody comes back: the sweep ends what may no longer be paid, and leaves what may", async () => {
    // Back to what was paid: the service can start without the traveller asking for anything.
    const a = await opened("p18fa"), down = await c.propose(a.b, 4000, false), begin = () => c.raised("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [a.b.booking]);
    await c.finance(a.b, down, 0);
    assert.equal(await begin(), "booking_start_blocked");
    // A refund becomes owed while the payer is at their bank. No price was decided.
    const r = await opened("p18fr");
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await c.confirm(worker, r.b, r.up))["httpStatus"], 202);
    await w.deliver(worker);
    await w.db.query("UPDATE public.test_finance_obligations SET refund_minor=500 WHERE booking_id=$1", [r.b.booking]);
    const good = await opened("p18fg"), waits = await opened("p18fw"), held = await opened("p18fh");
    await c.propose(waits.b, 5500);
    await w.db.query("UPDATE public.test_finance_obligations SET refund_minor=500 WHERE booking_id=$1", [held.b.booking]);
    // Somebody works on this booking: the sweep does not wait for it.
    await w.db.query("BEGIN"); await w.db.query("SELECT 1 FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [held.b.booking]);
    await sweep();
    await w.db.query("COMMIT");
    const states = async () => Promise.all([a, r, good, waits, held].map(async (x) => (await lastAttempt(x.b))["state"]));
    assert.deepEqual(await states(), ["canceled", "canceled", "awaiting_payment", "awaiting_payment", "awaiting_payment"]);
    assert.equal(await begin(), "accepted");
    await sweep();
    assert.deepEqual(await states(), ["canceled", "canceled", "awaiting_payment", "awaiting_payment", "canceled"]);
    assert.deepEqual(await c.taken(r.b), [4400, 0]);
    assert.equal((await c.confirm(worker, good.b, good.up))["httpStatus"], 200, "what may be paid is still payable");
    // Finance can say it at once, in its own transaction. A capture after that is not one we allowed.
    const n = await opened("p18fn");
    w.processor.control.script.requireActionOnNextConfirm();
    await c.confirm(worker, n.b, n.up); await w.deliver(worker);
    await w.db.query("UPDATE public.test_finance_obligations SET refund_minor=500 WHERE booking_id=$1", [n.b.booking]);
    assert.equal(await c.asService("SELECT public.rab_supplement_recheck($1)", [n.b.booking]), "accepted");
    w.processor.control.completePayerAction((await lastAttempt(n.b))["intent"], "authenticated");
    await w.deliver(worker);
    assert.deepEqual((await c.classes(n.b)).at(-1), { class: "unauthorized", captured: 1100 });
    // The first payment of a price that was replaced is ended as well.
    const p = await c.booked(worker, "p18fp", false);
    await p.checkout(worker, 4400); await c.accepted(p, 3000);
    await sweep();
    assert.equal((await lastAttempt(p))["state"], "canceled");
  });

  it("P18c a service does not start while a payment for a price that was replaced can still be taken", async () => {
    const { b } = await opened("p18s"), begin = () => c.raised("UPDATE public.rent_buddy_bookings SET status='in_progress' WHERE id=$1", [b.booking]);
    const down = await c.propose(b, 4000, false);
    await c.finance(b, down, 0);
    assert.equal(await begin(), "booking_start_blocked");
    assert.equal((await worker.call("buddy", "quoteSupplement", [{ ...b.as, changeId: down }])).body.error, "nothing_outstanding");
    assert.equal((await lastAttempt(b))["state"], "canceled");
    assert.equal(await begin(), "accepted");
  });

  /** Written as the bank's word would leave it (4344, 4393). */
  const lostAtBank = (id: string, minor = 4400) => w.db.query(`UPDATE ${PAYMENTS} SET state='reversed',disputes=$2 WHERE id=$1`, [id, JSON.stringify({ [`dp_${id}`]: { accepted: { state: "lost", amountMinor: minor, currency: "USD", updatedAt: new Date().toISOString() }, reconcile: null } })]);
  const wonAfterAll = (id: string) => w.db.query(`UPDATE ${PAYMENTS} SET state='succeeded',disputes=$2 WHERE id=$1`, [id, JSON.stringify({ [`dp_${id}`]: { accepted: { state: "won", amountMinor: 4400, currency: "USD", updatedAt: new Date().toISOString() }, reconcile: null } })]);
  const redecide = async (id: string, outcome: "returned" | "replacement", replaces: string | null = null) => { await w.db.query("DELETE FROM public.test_finance_decisions WHERE payment_id=$1", [id]); await c.decide(id, outcome, replaces); };
  /** As the server asks it, not as the owner of the database. */
  const counted = async (b: Buddy) => {
    await w.db.query("SET ROLE service_role");
    try { return await w.one("SELECT public.rab_counted_payment($1)", [b.booking]); } finally { await w.db.query("RESET ROLE"); }
  };

  it("P15c the first payment's money comes back after all: once the second has gone back by Finance's decision, the first counts again", async () => {
    const { b, first, extra } = await twice("p15u");
    await lostAtBank(first);
    await c.decide(extra, "replacement", first);
    assert.deepEqual(await replace(extra), { payment: extra, replaces: first });
    assert.equal(await counted(b), extra);
    await wonAfterAll(first);
    const up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    const error = async () => (await c.start(worker, b, up, 1000))["body"].error;
    for (const id of [first, extra]) assert.match(await payoutOf(id), HELD, "both are here: neither is paid out");
    assert.equal(await error(), "duplicate_capture_unresolved");
    await redecide(extra, "returned");
    for (const id of [first, extra]) assert.match(await payoutOf(id), HELD, "decided, and not yet gone");
    assert.notEqual(await error(), undefined);
    await giveBack(b, extra);
    await w.db.query("DELETE FROM public.test_finance_decisions WHERE payment_id=$1", [extra]);
    assert.match(await payoutOf(first), HELD, "gone, and Finance has not decided");
    await redecide(extra, "returned");
    await lostAtBank(first);
    assert.match(await payoutOf(first), HELD, "nor when its own money is gone again");
    await wonAfterAll(first);
    assert.equal(await counted(b), first);
    assert.match(await payoutOf(extra), HELD);
    assert.doesNotMatch(await payoutOf(first), HELD);
    await c.finance(b, up, 1000);
    assert.equal(await error(), undefined, "and an increase can be paid on top");
    assert.equal(await w.one("SELECT count(*)::int FROM public.rab_payment_replacements WHERE payment_id=$1", [extra]), 1, "what happened stays on record");
  });

  it("P15d three payments: the last one holds only while every one before it is gone", async () => {
    const { b, first, extra } = await twice("p15t");
    const third = await c.second(b, worker, 3);
    assert.equal(await c.cardForm(b, 3), "ok");
    await w.deliver(worker);
    await lostAtBank(first);
    await c.decide(extra, "replacement", first);
    assert.deepEqual(await replace(extra), { payment: extra, replaces: first });
    await giveBack(b, extra);
    await c.decide(third, "replacement", extra);
    assert.deepEqual(await replace(third), { payment: third, replaces: extra });
    assert.deepEqual([await counted(b), await w.one("SELECT public.rab_payment_payout_refusal($1)", [third])], [third, null]);
    const up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201, "in a chain the last one says it for all");
    await wonAfterAll(first);
    assert.match(await payoutOf(third), HELD);
    assert.equal((await c.confirm(worker, b, up))["body"].error, "duplicate_capture_unresolved");
    await redecide(extra, "returned"); await redecide(third, "returned");
    await giveBack(b, third);
    assert.equal(await counted(b), first);
    assert.doesNotMatch(await payoutOf(first), HELD);
  });

  it("P15e a first payment that went back twice over, or by hand at the processor, is gone; one whose recorded refund failed is not known to be", async () => {
    const both = await twice("p15f");
    await giveBack(both.b, both.first);
    await c.decide(both.extra, "replacement", both.first);
    assert.deepEqual(await replace(both.extra), { payment: both.extra, replaces: both.first });
    await lostAtBank(both.first);
    assert.equal(await w.one("SELECT public.rab_replacement_stands($1)", [both.extra]), true, "refunded, and then lost at the bank as well");
    const hand = await twice("p15h"), at = (await c.attempts(hand.b)).find((x) => x["id"] === hand.first)!;
    const back = await w.processor.refundPayment({ idempotencyKey: randomUUID(), intent: { intentRef: at["intent"], chargeModel: at["model"], recipientRef: at["recipient"] }, amountMinor: "full", reason: "support_decision", refundPlatformFee: true, reverseTransfer: false } as never) as Json;
    assert.equal(back["status"], "ok");
    await w.deliver(worker);
    assert.equal(await w.one("SELECT count(*)::int FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [hand.first]), 0);
    assert.deepEqual(await replace(hand.extra), { refused: "finance_decision_required" }, "the processor's total alone decides nothing");
    await c.decide(hand.extra, "replacement", hand.first);
    assert.deepEqual(await replace(hand.extra), { payment: hand.extra, replaces: hand.first });
    // A refund recorded here fails later: the total may still include it.
    const failed = await twice("p15g");
    await giveBack(failed.b, failed.first);
    await c.decide(failed.extra, "replacement", failed.first);
    await w.db.query("BEGIN"); await w.db.query("SET LOCAL session_replication_role=replica");
    await w.db.query("UPDATE public.rent_buddy_payment_refunds SET state='failed' WHERE booking_payment_id=$1", [failed.first]);
    await w.db.query("COMMIT");
    assert.deepEqual(await replace(failed.extra), { refused: "replaced_payment_not_returned" });
  });

  /** Somebody who may decide for Finance. */
  async function financePerson() {
    const finance = await w.one<string>("SELECT id FROM public.profiles WHERE role='admin' LIMIT 1").catch(() => null) ?? randomUUID();
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1::uuid,$1::text||'@local.test') ON CONFLICT DO NOTHING", [finance]);
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'synthetic test') ON CONFLICT DO NOTHING", [finance]);
    return finance;
  }
  it("P15g the first payment's refund fails at the bank and Finance closes it: gone once a transfer of all of it is confirmed with a reference, and not by the amount that was entered", async () => {
    const finance = await financePerson();
    const failed = async (name: string) => {
      const t = await twice(name);
      await giveBack(t.b, t.first);
      const [r] = await w.all<Json>("SELECT id, refund_ref AS ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [t.first]);
      w.processor.control.failRefund(r!["ref"]);
      await w.deliver(worker);
      await c.decide(t.extra, "replacement", t.first);
      assert.deepEqual(await replace(t.extra), { refused: "replaced_payment_not_returned" }, "failed");
      return { ...t, close: (owed: number, outside: number) => w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,'synthetic: closed by Finance')", [finance, r!["id"], owed, outside]) };
    };
    // By bank transfer, all of it.
    const paid = await failed("p15ga"), said = await paid.close(4400, 4400);
    assert.equal(said["replayed"], false, JSON.stringify(said));
    const transfer = (payment: string, minor: number) => w.db.query("INSERT INTO public.test_confirmed_transfers VALUES($1,$2,'synthetic-reference')", [payment, minor]);
    assert.deepEqual(await replace(paid.extra), { refused: "replaced_payment_not_returned" }, "entered, and not confirmed");
    await transfer(paid.first, 4300);
    assert.deepEqual(await replace(paid.extra), { refused: "replaced_payment_not_returned" }, "confirmed in part");
    await transfer(paid.first, 100);
    assert.deepEqual(await replace(paid.extra), { payment: paid.extra, replaces: paid.first });
    assert.doesNotMatch(await payoutOf(paid.extra), HELD);
    assert.match(await payoutOf(paid.first), HELD);
    // Given up, but the traveller got only a part of it, or nothing: the first payment's money is still here.
    for (const [name, outside] of [["p15gb", 4300], ["p15gc", 0]] as const) {
      const part = await failed(name);
      assert.equal((await part.close(4400, outside))["replayed"], false);
      assert.deepEqual(await replace(part.extra), { refused: "replaced_payment_not_returned" }, name);
    }
    // By hand at the provider: its total alone could still be the failed one, until Finance has closed that.
    const hand = await failed("p15gd"), at = (await c.attempts(hand.b)).find((x) => x["id"] === hand.first)!;
    const back = await w.processor.refundPayment({ idempotencyKey: randomUUID(), intent: { intentRef: at["intent"], chargeModel: at["model"], recipientRef: at["recipient"] }, amountMinor: "full", reason: "support_decision", refundPlatformFee: true, reverseTransfer: false } as never) as Json;
    assert.equal(back["status"], "ok", JSON.stringify(back));
    await w.deliver(worker);
    assert.deepEqual(await replace(hand.extra), { refused: "replaced_payment_not_returned" });
    const closed = await hand.close(0, 0);
    assert.equal(closed["replayed"], false, JSON.stringify(closed));
    assert.deepEqual(await replace(hand.extra), { payment: hand.extra, replaces: hand.first });
  });

  it("P15h the second payment was itself given back, in whole or in part, outside the provider or not yet: it takes nobody's place", async () => {
    const finance = await financePerson(), NOT_WHOLE = { refused: "replacement_not_whole" };
    /** A refund of the second payment is asked for. Then the first payment is lost in a dispute, and Finance names the second one. */
    const refunding = async (name: string, amountMinor: number, fails: boolean) => {
      const t = await twice(name);
      const asked = await t.b.refund(worker, { trigger: "support_decision", amountMinor, actorIsAdmin: true, requestKey: randomUUID(), paymentId: t.extra });
      assert.equal(asked.httpStatus < 300, true, JSON.stringify(asked));
      const [r] = await w.all<Json>("SELECT id, refund_ref AS ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [t.extra]);
      if (fails) { await w.deliver(worker); w.processor.control.failRefund(r!["ref"]); }
      const d = w.processor.control.openDispute((await c.attempts(t.b)).find((x) => x["id"] === t.first)!["intent"], "fraudulent");
      w.processor.control.resolveDispute(d.disputeRef, "lost");
      await w.deliver(worker);
      await c.decide(t.extra, "replacement", t.first);
      const row = async () => (await w.all<Json>(`SELECT state, amount_refunded_minor::int AS back FROM ${PAYMENTS} WHERE id=$1`, [t.extra]))[0];
      return { ...t, refund: r!["id"] as string, row, close: async (outside: number) => assert.equal((await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,'synthetic: closed by Finance')", [finance, r!["id"], amountMinor, outside]))["replayed"], false) };
    };
    for (const [name, amount, outside] of [["p15ha", 4400, 4400], ["p15hb", 4400, 1100], ["p15hc", 1100, 1100]] as const) {
      const x = await refunding(name, amount, true);
      assert.deepEqual(await x.row(), { state: "succeeded", back: 0 }, "the charge alone looks untouched");
      assert.deepEqual(await replace(x.extra), NOT_WHOLE, "the refund failed, and its money is still owed");
      await x.close(outside);
      assert.deepEqual(await x.row(), { state: "succeeded", back: 0 });
      assert.deepEqual(await replace(x.extra), NOT_WHOLE, name);
      assert.match(await payoutOf(x.extra), HELD);
    }
    // Finance gave the refund up and nobody was paid: all of the money is still here.
    const kept = await refunding("p15hd", 4400, true);
    await kept.close(0);
    // The same refund, on its way again as a row that the charge does not show yet.
    for (const state of ["requested", "pending", "succeeded"]) {
      await w.db.query(`BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.rent_buddy_payment_refunds
        SELECT (jsonb_populate_record(f, jsonb_build_object('id',gen_random_uuid(),'idempotency_key','synthetic:other','refund_ref','synthetic:other','state','${state}','not_repeated_by',null,'given_up_minor',null,'paid_outside_minor',null,'given_up_by_hand_minor',null))).*
        FROM public.rent_buddy_payment_refunds f WHERE f.id='${kept.refund}'; COMMIT`);
      assert.deepEqual(await replace(kept.extra), NOT_WHOLE, state);
      await w.db.query("BEGIN; SET LOCAL session_replication_role=replica; DELETE FROM public.rent_buddy_payment_refunds WHERE idempotency_key='synthetic:other'; COMMIT");
    }
    assert.deepEqual(await replace(kept.extra), { payment: kept.extra, replaces: kept.first });
  });
  it("P15f a payout planned before the hold is not sent, and one that has left can still be recorded", async () => {
    const { b, first, extra } = await twice("p15p");
    await giveBack(b, first);
    await c.decide(extra, "replacement", first);
    await replace(extra);
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed',completed_at=now(),dispute_window_expires_at=now() WHERE id=$1", [b.booking]);
    const [p] = await w.all<Json>(`SELECT recipient_party_id AS party, recipient_ref AS ref, provider FROM ${PAYMENTS} WHERE id=$1`, [extra]);
    const payout = async (state: string, ids: string[], period: string) => { const id = randomUUID(); await w.db.query(`INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,gross_minor,state,idempotency_key,recipient_ref,booking_payment_ids)
      VALUES($1,$2,$3,$4,'USD',3600,3600,$5,$6,$7,$8)`, [id, p!["party"], p!["provider"], period, state, `test:${id}`, p!["ref"], ids]); return id; };
    const plan = await payout("planned", [extra], "2026-01"), tie = (id: string, to: string) => c.raised(`UPDATE ${PAYMENTS} SET payout_id=$2 WHERE id=$1`, [id, to]);
    assert.equal(await tie(extra, plan), "accepted");
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString(), run = async () => (await worker.call("buddy", "execute", [[plan]], later)).body.results[0].result;
    // Finance's decision ends before the payout is sent.
    await w.db.query("DELETE FROM public.test_finance_decisions WHERE payment_id=$1", [extra]);
    assert.notEqual(await run(), "requested");
    // It waits as it was planned, or Finance's newer program has taken the plan back and let the payment go: then it is planned anew.
    const state = await w.one<string>("SELECT state FROM public.rent_buddy_monthly_payouts WHERE id=$1", [plan]), kept = state === "planned";
    assert.deepEqual([state, await w.one(`SELECT payout_id FROM ${PAYMENTS} WHERE id=$1`, [extra])], kept ? ["planned", plan] : ["carried_forward", null]);
    await c.decide(extra, "replacement", first);
    // The newer program asks Finance itself, and here a table stands in for Finance. bookingPaymentDraftsTogether.db.test.ts sends it with the real one.
    if (kept) assert.equal(await run(), "requested", "the same payout, once the replacement holds again");
    else assert.equal(await tie(extra, await payout("planned", [extra], "2026-04")), "accepted", "a new plan, once the replacement holds again");
    // The first payment is replaced. It is not planned, but a payout that did leave with it is a fact.
    assert.match(await tie(first, await payout("planned", [first], "2026-02")), HELD);
    assert.equal(await tie(first, await payout("paid", [first], "2026-03")), "accepted");
  });

  it("P9d everything went back after a lower price: a later accepted increase can still be paid, once Finance says what is owed", async () => {
    const b = await c.booked(worker, "p9d"), first = (await c.attempts(b))[0]!["id"];
    await c.propose(b, 0, false);
    await giveBack(b, first);
    const up = await c.accepted(b, 2000);
    assert.equal((await c.start(worker, b, up, 2000))["body"].error, "finance_obligation_required");
    await c.pay(worker, b, up, 2000);
    assert.deepEqual(await c.taken(b), [4400, 2200]);
  });

  it("P14b a second payment that is to be returned has to be gone before anything more is charged", async () => {
    const { b, extra } = await twice("p14b"), up = await c.accepted(b, 5000);
    await c.finance(b, up, 1000);
    await c.decide(extra, "returned");
    assert.equal((await c.start(worker, b, up, 1000))["body"].error, "refund_not_settled");
    await giveBack(b, extra);
    assert.equal((await c.start(worker, b, up, 1000))["httpStatus"], 201);
  });

  it("P16 the rollback refuses while an additional charge is on record", async () => {
    const b = await c.booked(worker, "p16");
    await c.pay(worker, b, await c.accepted(b, 5000), 1000);
    assert.equal(await c.raised(fixture("bookingSupplementaryCaptureRollbackProposal")), "capture_records_in_use");
    await w.db.query("ROLLBACK");
    assert.ok(await w.one("SELECT to_regclass('public.rab_supplementary_charges') IS NOT NULL"));
  });
});

describe("the installation meets payments from before, and can be taken back", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, c: ReturnType<typeof calls>;
  before(async () => {
    w = await paidChangeWorld();
    for (const f of ["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "bookingFinanceStandIn"]) await w.db.query(fixture(f));
    worker = await w.worker();
    c = calls(w);
  });
  after(async () => { await w?.close(); });
  /** Every column, constraint, index, trigger and function of the schema, by its definition. */
  const shape = () => w.one<string>(`SELECT md5(string_agg(x, E'\\n' ORDER BY x COLLATE "C")) FROM (
    SELECT 'c '||attrelid::regclass||' '||attname||' '||format_type(atttypid,atttypmod)||attnotnull FROM pg_attribute JOIN pg_class k ON k.oid=attrelid WHERE k.relnamespace='public'::regnamespace AND attnum>0 AND NOT attisdropped
    UNION ALL SELECT 'k '||conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace AND conrelid<>0
    UNION ALL SELECT 'i '||pg_get_indexdef(indexrelid) FROM pg_index JOIN pg_class k ON k.oid=indexrelid WHERE k.relnamespace='public'::regnamespace
    UNION ALL SELECT 't '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'f '||pg_get_functiondef(oid)||coalesce((SELECT string_agg(a::text,',' ORDER BY a::text) FROM unnest(proacl) a),'') FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f') s(x)`);

  it("H1 old second captures are named, not refused; the round trip leaves the schema and the payments as they were", async () => {
    const twice = await c.booked(worker, "h1", false), once = await c.booked(worker, "h1once"), unpaid = await c.booked(worker, "h1open", false);
    assert.equal((await twice.checkout(worker, 4400)).httpStatus, 201);
    await c.second(twice, worker);
    await c.cardForm(twice, 1); await c.cardForm(twice, 2);
    await w.deliver(worker);
    assert.equal((await unpaid.checkout(worker, 4400)).httpStatus, 201);
    const rows = () => w.all(`SELECT id, state, amount_captured_minor, amount_refunded_minor, intent_ref, updated_at FROM ${PAYMENTS} ORDER BY id`);
    // The Finance link still uses the capture predicate even without supplements.
    await w.db.query(fixture("bookingMaterialChangeFinanceLinkProposal"));
    assert.equal(await c.raised(fixture("bookingCaptureOutcomeRollbackProposal")), "material_change_finance_link_present");
    await w.db.query("ROLLBACK");
    assert.equal(await w.one("SELECT to_regprocedure('public.rab_attempt_may_still_be_taken(public.rent_buddy_booking_payments)') IS NOT NULL"), true);
    await w.db.query(fixture("bookingMaterialChangeFinanceLinkRollbackProposal"));
    const before = await shape(), money = await rows();
    // Not without Finance's four rules about a payment that was replaced: neither the rule nor the function that asks it.
    const WRITE_OFF = "public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)", POSITION = "public.rab_charge_position(public.rent_buddy_booking_payments)", WITH = "public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint)",
      SAME = "public.rab_paid_for_the_same(public.rent_buddy_booking_payments)", WAS = "public.rab_payment_was_for(public.rent_buddy_booking_payments)";
    const body = (of: string, from: string, to: string) => `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${of}'::regprocedure),'${from}','${to}'); END $x$`;
    for (const [name, without] of [["the debt", "ALTER FUNCTION public.rab_debt_is_repaid(uuid) RENAME TO not_there"], ["its refusal", body(WRITE_OFF, "payment_replaced", "other")],
      ["the credit", "ALTER FUNCTION public.rab_credit_waits(public.rent_buddy_booking_payments) RENAME TO not_there"], ["its hold", body(POSITION, " OR public.rab_credit_waits(p)", "")],
      ["the other payment", "ALTER FUNCTION public.rab_paid_by_another(public.rent_buddy_booking_payments) RENAME TO not_there"], ["its use", body(WITH, "public.rab_paid_by_another(p)+", "")],
      ["what it was for", `ALTER FUNCTION ${WAS} RENAME TO not_there`], ["asked of the others", body(SAME, "public.rab_payment_was_for(o)=public.rab_payment_was_for(p)", "true")],
      ["what it was made for", "ALTER FUNCTION public.rab_payment_made_for(public.rent_buddy_booking_payments) RENAME TO not_there"], ["and its use", body(WAS, "public.rab_payment_made_for(p)", "NULL::text")],
      ["what came back outside the provider", "ALTER FUNCTION public.rab_all_outside(uuid) RENAME TO not_there"]] as const) {
      await w.db.query(`BEGIN; ${without}`);
      assert.equal(await c.raised(fixture("bookingSupplementaryCaptureProposal").replace("BEGIN;\nSET LOCAL", "SET LOCAL")), "supplementary_capture_prerequisite_missing", name);
      await w.db.query("ROLLBACK");
    }
    assert.equal(await shape(), before);
    await w.db.query(fixture("bookingSupplementaryCaptureProposal"));
    const found = async () => [await c.classes(twice), await c.classes(once), await c.classes(unpaid)];
    const named = [[{ class: "original", captured: 4400 }, { class: "duplicate", captured: 4400 }], [{ class: "original", captured: 4400 }], []];
    assert.deepEqual(await found(), named);
    assert.deepEqual(await rows(), money);
    // The rule underneath cannot be taken away first: that would remove the one-open-attempt check with this part still there.
    const with_ = await shape();
    assert.equal(await c.raised(fixture("bookingCaptureOutcomeRollbackProposal")), "supplementary_capture_present");
    await w.db.query("ROLLBACK");
    assert.equal(await shape(), with_);
    await w.db.query(fixture("bookingSupplementaryCaptureRollbackProposal"));
    assert.equal(await shape(), before);
    assert.deepEqual(await rows(), money);
    await w.db.query(fixture("bookingSupplementaryCaptureProposal"));
    assert.deepEqual(await found(), named);
    // What only this part knows is not thrown away: an attempt that was cleared and may land, and a first payment that was late.
    const goes = async () => { const said = await c.raised(fixture("bookingSupplementaryCaptureRollbackProposal")); await w.db.query("ROLLBACK"); return said; };
    // A price that was written before the installation, on a booking without a reviewed total: the attempt is marked, and the sweep ends it.
    await w.db.query(fixture("bookingSupplementaryCaptureRollbackProposal"));
    const written = await w.buddyBooking(worker, "h1written", "ana", { service: 4000 }), cash = await w.buddyBooking(worker, "h1cash", "ana", { service: 4000 });
    for (const b of [written, cash]) assert.equal((await b.checkout(worker, 4400)).httpStatus, 201);
    await w.db.query("UPDATE public.rent_buddy_bookings SET total_usd=30 WHERE id=$1", [written.booking]);
    await w.db.query("UPDATE public.rent_buddy_bookings SET payment_mode='deposit_plus_cash' WHERE id=$1", [cash.booking]);
    await w.db.query(fixture("bookingSupplementaryCaptureProposal"));
    const marked = () => w.all(`SELECT provider_cancel_owed AS owed, state FROM ${PAYMENTS} WHERE booking_id=ANY($1)`, [[written.booking, cash.booking]]);
    assert.deepEqual((await marked()).map((x: Json) => x["owed"]), [true, true]);
    assert.equal(await w.one(`SELECT provider_cancel_owed FROM ${PAYMENTS} WHERE booking_id=$1`, [unpaid.booking]), false);
    assert.equal(await goes(), "capture_records_in_use", "it can still be paid");
    await worker.call("buddy", "endSuperseded", []);
    assert.deepEqual((await marked()).map((x: Json) => x["state"]), ["canceled", "canceled"]);
    // What only this part knows is not thrown away: an attempt that was cleared and may land, and a first payment that was late.
    const asks = await c.booked(worker, "h1asks", false);
    assert.equal((await asks.checkout(worker, 4400)).httpStatus, 201);
    w.processor.control.script.requireActionOnNextConfirm();
    assert.equal((await asks.confirm(worker)).httpStatus, 202);
    await w.deliver(worker);
    await c.accepted(asks, 3000);
    assert.equal(await w.one(`SELECT capture_cleared_at FROM ${PAYMENTS} WHERE booking_id=$1`, [asks.booking]), null);
    assert.equal(await goes(), "capture_records_in_use", "its price was replaced while the bank was asking, and it can still be paid");
    await worker.call("buddy", "endSuperseded", []);
    assert.equal(await w.one(`SELECT state FROM ${PAYMENTS} WHERE booking_id=$1`, [asks.booking]), "canceled");
    const late = await c.booked(worker, "h1late", false);
    assert.equal((await late.checkout(worker, 4400)).httpStatus, 201);
    const held = w.stall("confirmPaymentIntent"), answer = late.confirm(worker);
    await held.arrived;
    assert.equal(await goes(), "capture_records_in_use", "cleared, and under way");
    await c.accepted(late, 3000);
    held.release(); await answer; await w.deliver(worker);
    assert.equal(await goes(), "capture_records_in_use", "late");
    // The attempt that was open all along is still paid as the booking's first payment.
    assert.equal((await unpaid.confirm(worker)).httpStatus, 200);
    await w.deliver(worker);
    assert.deepEqual(await c.classes(unpaid), [{ class: "original", captured: 4400 }]);
  });
});
