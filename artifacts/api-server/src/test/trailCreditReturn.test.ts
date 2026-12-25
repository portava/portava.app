/**
 * A credit of the carrier goes back although its payer never takes it, and an operator can take one over: what the
 * server does around the database, with the local processor and a made-up carrier. Which credit goes back by itself,
 * and when, only the database decides. That is tested on the real schema (db/).
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { logger } from "../lib/logger.js";
import { getTrailFareReleaseStatus, runTrailFareReleaseTick } from "../lib/trailFareReleaseSweep.js";
import adminTrailPaymentsRouter from "../routes/adminTrailPayments.js";
import { createFakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { askDueCredits, decideFare, fareHistory, findFarePayments, openFarePayments, recordReturn, takeOverCredit, type TrailFareOwners } from "../services/payments/trailFareAuthority.js";
import { makeRulesDb } from "./helpers/fakeTrailRulesDb.js";
import { buildCharge } from "./helpers/paymentFixtures.js";

const uid = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = uid(1), PAYER = uid(2), TRIP = uid(3), REQUEST = uid(4), PAYMENT = uid(50), DESK = "synthetic-desk", AT = "2026-12-24T10:00:00Z";
type Answer = { data: any; error: any };
type Rpc = Record<string, (args: any) => any>;
const ok = (data: unknown): Answer => ({ data, error: null });
const FAILED: Answer = { data: null, error: { message: "Synthetic database unavailable" } };
const without = (code: string): Answer => ({ data: null, error: { code, message: "no such function" } });
afterEach(() => _clearTestClient());

/** A database that says what it is told to say. `seen`: everything that the server asked of anybody, in order. */
function database(rpc: Rpc, seen: string[] = []) {
  const db = makeRulesDb({ profiles: [ADMIN, PAYER].map((id) => ({ id, role: id === ADMIN ? "admin" : "user", account_status: "active" })) }, { rpc });
  const send = db.rpc;
  db.rpc = (name, args) => { seen.push(name); return send(name, args); };
  _setTestClient(db as any, true);
  return { db: db as any, seen, asked: (name: string) => db.writes.filter((w) => w.op === "rpc" && w.table === name).map((w) => w.rows as any) };
}

const locator = { trip: TRIP, request: REQUEST, quote: uid(21), line: 3, receipt: "R-1" };
/** What the carrier credits, unless a test says something else. */
const CREDIT = { locator, issuer: DESK, booking: "B-1", native_receipt: "R-1", credit: "credit-1", payer: PAYER, currency: "USD", amount_minor: 300, state: "refund_authorized" };

/** Payments of one payer at the local processor, and the database's rows about them. All of them are due for a look. */
async function world({ count = 1, upTo = "taken" as "held" | "taken", rpc = {} as Rpc, credit = (async () => CREDIT) as (n: number) => Promise<unknown> } = {}) {
  const processor = createFakePaymentProvider(), seen: string[] = [], rows: any[] = [];
  const { idempotencyKey: _key, reference: _reference, payerProfileId: _payer, capture: _capture, ...pricing } = await buildCharge({ key: "fare", recipientRef: null, serviceMinor: 1200, chargeModel: "platform" });
  const amount = pricing.amount.amountMinor;
  for (let n = 0; n < count; n++) {
    const id = uid(50 + n), made = await processor.createPaymentIntent({ ...pricing, idempotencyKey: `trail-fare:${id}`, reference: { kind: "trail_fare", id }, payerProfileId: PAYER, capture: "manual" });
    assert.ok(made.status === "ok", JSON.stringify(made));
    const intent = { processor: "fake", intentRef: made.value.intentRef, chargeModel: made.value.chargeModel, recipientRef: made.value.recipientRef };
    assert.equal((await processor.confirmPaymentIntent({ intent, idempotencyKey: `hold:${id}`, paymentMethodRef: "pm", returnUrl: null })).status, "ok");
    if (upTo === "taken") assert.equal((await processor.capturePaymentIntent({ intent, idempotencyKey: `take:${id}`, amountMinor: "full", partial: null })).status, "ok");
    rows.push({ id, created_at: AT, request: REQUEST, version: uid(20), quote: uid(21), line: 3, provider: DESK, amount, currency: "USD", until: 4_000_000_000, last_verified: null, native_canceled: false,
      void_requested: false, withdrawn: false, claimed: true, capture_pending: false, cancel_requested: false, intent, disputes: [],
      binding: { trip_id: TRIP, revision_digest: "a".repeat(64), quote_digest: "b".repeat(64), payer: PAYER, amount_minor: amount, currency: "USD", native_amount_minor: amount, issuer: DESK, booking: "B-1", native_receipt: "R-1",
        locator, settlement: { processor: "fake", chargeModel: "platform", recipientRef: null, recipientCountry: null } } });
  }
  const due = rows.map((row) => ({ instruction: row.id, payer: PAYER, trip: TRIP, request: REQUEST }));
  const db = database({
    trail_fare_due_looks: () => ok(due),
    trail_fare_instruction: ({ actor, target, request_id, op }) => ok({ instructions: actor === PAYER && target === TRIP && request_id === REQUEST && op === "history" ? rows : [] }),
    trail_link_fare_intent: ({ observed }) => ok(observed),
    trail_fare_credit_by_itself: () => ok("asked"), ...rpc,
  }, seen);
  // Every call of the processor and of the carrier is seen between those of the database.
  const payments = Object.fromEntries(Object.entries(processor).map(([name, real]) => [name, typeof real === "function" ? (...args: any[]) => { seen.push(name); return (real as any)(...args); } : real])) as unknown as typeof processor;
  let reads = 0;
  const owners: TrailFareOwners = { payments, carriers: new Map([[DESK, { lookup: async () => null, readRefundCredit: (_ref: unknown, payer: string) => { assert.equal(payer, PAYER); seen.push("readRefundCredit"); return credit(reads++); } }]]) };
  const why: [string, unknown][] = [];
  const look = (more: { most?: number; limitMs?: number } = {}, who: TrailFareOwners | undefined = owners) =>
    askDueCredits(who, { ...more, unfinished: (instruction, reason) => why.push([instruction, reason instanceof Error ? reason.message : reason]) });
  return { ...db, processor, owners, rows, why, look };
}
type World = Awaited<ReturnType<typeof world>>;

describe("a credit that nobody took", () => {
  it("is asked for as its payer would, once the processor and the carrier were read, and nothing is sent", async () => {
    const w = await world({ rpc: { trail_fare_credit: ({ p }) => ok(p.mode === "read" ? { state: "available" } : { reserved: true }) } });
    assert.deepEqual([await w.look(), w.why], [{ looked: 1, asked: 1 }, []]);
    assert.deepEqual(w.seen.splice(0), ["trail_fare_due_looks", "trail_fare_instruction", "getPaymentIntent", "trail_link_fare_intent", "readRefundCredit", "trail_fare_credit_by_itself"]);
    assert.deepEqual(w.asked("trail_fare_due_looks"), [{ most: 20 }]);
    // Now the payer presses. Two requests that are the same in everything, the key included, are one refund.
    const [mine] = await fareHistory(PAYER, TRIP, REQUEST, w.owners);
    const pressed = await decideFare({ actor: PAYER, target: TRIP, request_id: REQUEST }, { action: "request_refund", instruction: PAYMENT, token: mine!.refund_offer!.token }, w.owners);
    assert.deepEqual([pressed, w.seen.includes("refundPayment")], [{ state: "partially_refunded" }, true], "a press sends it at once");
    const press = w.asked("trail_fare_credit").find(({ p }) => !p.mode && !p.operation);
    assert.match(press.p.command_key, /^trail-fare-credit:[0-9a-f]{64}$/);
    assert.deepEqual(w.asked("trail_fare_credit_by_itself"), [{ instruction_id: PAYMENT, p: press.p }]);
  });

  it("is not asked for where the payment, the processor or the carrier say nothing that can be used, and only a failure is reported", async () => {
    const dispute = (state: string) => (w: World) => { w.rows[0].disputes = [{ state, amount_minor: 100, currency: "USD", at: AT }]; };
    const states = (credit: unknown) => ({ credit: async () => credit }), NO_REFERENCE = "the payment has no reference";
    for (const [name, options, change, reported, carrierRead] of [
      ["the payment is not there", {}, (w) => { w.rows.length = 0; }, NO_REFERENCE, false],
      ["it was never linked", {}, (w) => { w.rows[0].intent = null; }, NO_REFERENCE, false],
      ["another processor has it", {}, (w) => { w.rows[0].intent.processor = "other"; }, NO_REFERENCE, false],
      ["the bank decides", {}, dispute("under_review"), null, false],
      ["the processor cannot be read", {}, (w) => w.processor.control.script.failNextOperation("getPaymentIntent", "provider_unreachable"), "the processor cannot be read", false],
      ["it is only held", { upTo: "held" }, null, null, false],
      ["nobody knows this carrier", {}, (w) => { (w.owners.carriers as Map<string, unknown>).clear(); }, null, false],
      ["the carrier credits nothing", states(null), null, null, true],
      ["the carrier cannot be read", { credit: async () => { throw new Error("Synthetic carrier unavailable"); } }, null, null, true],
      ["the credit is somebody else's", states({ ...CREDIT, payer: ADMIN }), null, null, true],
      ["it is for another booking", states({ ...CREDIT, booking: "B-2" }), null, null, true],
      ["it is more than was paid", states({ ...CREDIT, amount_minor: 1_000_000 }), null, null, true],
    ] as [string, Parameters<typeof world>[0], ((w: World) => void) | null, string | null, boolean][]) {
      const w = await world(options);
      change?.(w);
      assert.deepEqual([await w.look(), w.asked("trail_fare_credit_by_itself"), w.why, w.seen.includes("readRefundCredit")], [{ looked: 1, asked: 0 }, [], reported ? [[PAYMENT, reported]] : [], carrierRead], name);
    }
    const won = await world();
    dispute("won")(won);
    assert.deepEqual(await won.look(), { looked: 1, asked: 1 }, "a dispute that the payer lost leaves the charge as it is");
    // The bank took some of it. The database makes a question of what the carrier credits then, and without this look nobody would hear of it.
    const lost = await world({ rpc: { trail_fare_credit_by_itself: () => ok("held") } });
    dispute("lost")(lost);
    assert.deepEqual([await lost.look(), lost.asked("trail_fare_credit_by_itself").length, lost.why], [{ looked: 1, asked: 0 }, 1, []]);
    lost.rows[0].disputes.push({ state: "needs_response", amount_minor: 100, currency: "USD", at: AT });
    assert.deepEqual([await lost.look(), lost.asked("trail_fare_credit_by_itself").length], [{ looked: 1, asked: 0 }, 1], "and a second one is open");
  });

  it("counts as asked for only when the database says so, and one failure does not stop the others", async () => {
    for (const said of ["waiting", "held", "pending", "confirmed", "rejected", null]) {
      const w = await world({ rpc: { trail_fare_credit_by_itself: () => ok(said) } });
      assert.deepEqual([await w.look(), w.why], [{ looked: 1, asked: 0 }, []], String(said));
    }
    const answers = [ok("sent"), FAILED, ok("asked")], w = await world({ count: 3, rpc: { trail_fare_credit_by_itself: ({ instruction_id }) => answers[Number(instruction_id.slice(-2)) - 50] } });
    assert.deepEqual(await w.look(), { looked: 3, asked: 1 });
    assert.deepEqual(w.why.map(([instruction]) => instruction).sort(), [uid(50), uid(51)], "a word that nobody knows is a failure too");
  });

  it("is looked for in four payments at a time, and one that never answers holds nobody up and is not asked for afterwards", async () => {
    let open = 0, most = 0, late = (_: unknown) => {};
    const w = await world({ count: 10, credit: async (n) => {
      if (n === 0) return new Promise((answer) => { late = answer; });
      most = Math.max(most, ++open);
      await new Promise((next) => setTimeout(next, 5));
      open--;
      return CREDIT;
    } });
    assert.deepEqual(await w.look({ most: 10, limitMs: 100 }), { looked: 10, asked: 9 });
    assert.deepEqual([w.asked("trail_fare_due_looks"), most, w.why], [[{ most: 10 }], 4, [[PAYMENT, "no answer within 100 ms"]]]);
    late(CREDIT);
    await new Promise((next) => setTimeout(next, 20));
    assert.equal(w.asked("trail_fare_credit_by_itself").length, 9, "by then the carrier may state something else");
  });

  it("does not exist where the database does not know this step, where there is no processor and outside a local run", async (t) => {
    for (const code of ["SCHEMA_MISSING", "PGRST202", "42883"]) {
      const w = await world({ rpc: { trail_fare_due_looks: () => without(code) } });
      assert.deepEqual([await w.look(), w.seen, w.why], [{ looked: 0, asked: 0 }, ["trail_fare_due_looks"], []], code);
    }
    for (const answer of [FAILED, without("SCHEMA_UNKNOWN"), ok("not a list")]) await assert.rejects((await world({ rpc: { trail_fare_due_looks: () => answer } })).look(), "a list that cannot be read is not an empty one");
    const w = await world();
    assert.deepEqual([await askDueCredits(undefined), await askDueCredits({ carriers: w.owners.carriers }), await askDueCredits({ ...w.owners, payments: { id: "other" } as any })], Array(3).fill({ looked: 0, asked: 0 }));
    t.after(() => { delete process.env["REPLIT_DEPLOYMENT"]; });
    process.env["REPLIT_DEPLOYMENT"] = "1";
    assert.deepEqual([await w.look(), w.seen], [{ looked: 0, asked: 0 }, []], "the database is not asked either");
  });
});

describe("the sweep", () => {
  const lists: Rpc = { trail_fare_due_releases: () => ok([]), trail_fare_unreleased: () => ok({ waiting: 0, since: null }), trail_fare_due_reads: () => ok([]), trail_fare_due_credits: () => ok([]), trail_fare_pending_payers: () => ok([]), trail_fare_untold_news: () => ok([]) };

  it("looks for credits last, and says so only when something was asked for", async (t) => {
    const logged: unknown[][] = [];
    for (const level of ["info", "warn"]) t.mock.method(logger as any, level, (about: unknown, text: string) => { logged.push([level, about, text]); });
    const tick = async (rpc: Rpc = {}, change?: (w: World) => void) => {
      const w = await world({ rpc: { ...lists, ...rpc } });
      change?.(w); logged.length = 0;
      const run = await runTrailFareReleaseTick(w.owners);
      return { done: run !== null, order: w.seen.filter((name) => /^trail_fare_due_/.test(name)), logged: logged.splice(0) };
    };
    // A look can take long, and a refund that somebody asked for does not wait for it.
    const order = ["trail_fare_due_releases", "trail_fare_due_reads", "trail_fare_due_credits", "trail_fare_due_looks"];
    assert.deepEqual(await tick(), { done: true, order, logged: [["info", { looked: 1, asked: 1 }, "Trail credits asked for by themselves"]] });
    assert.deepEqual(await tick({ trail_fare_credit_by_itself: () => ok("waiting") }), { done: true, order, logged: [] });
    assert.deepEqual(await tick({ trail_fare_due_looks: () => without("PGRST202") }), { done: true, order, logged: [] }, "a database without this step");
    assert.deepEqual(await tick({}, (w) => w.processor.control.script.failNextOperation("getPaymentIntent", "provider_unreachable")),
      { done: true, order, logged: [["warn", { instruction: PAYMENT, why: "the processor cannot be read" }, "Trail payment not looked at for a credit yet"]] });
    const failed = await tick({ trail_fare_due_looks: () => FAILED });
    assert.deepEqual([failed.done, failed.order, failed.logged.map(([, , text]) => text), getTrailFareReleaseStatus().consecutiveFailures], [false, order, ["Trail payment release sweep failed"], 1]);
    assert.deepEqual([(await tick()).done, getTrailFareReleaseStatus().consecutiveFailures], [true, 0]);
  });
});

/** A payment as trail_fare_operator_row describes it. */
const listed = (instruction: string) => ({
  instruction, trip: TRIP, request: REQUEST, payer: PAYER, provider: DESK, amount: 1200, currency: "USD", last_verified: null, carrier_answered_at: AT, seen: "c".repeat(64), earlier_payment: null, maybe_replaced: [], refunds: [],
  ...Object.fromEntries(["capture_started_at", "permission_ended_at", "cancel_requested_at", "operator_canceled_at", "operator_case", "release_tried_at", "withdrawal_requested_at", "case_closed_at", "case_closed_ref"].map((key) => [key, null])),
  ...Object.fromEntries(["linked", "over", "taken", "others_unpaid", "blocks_new_fare", "withdrawal_paused", "others_withdrawing", "refund_refused", "refund_unanswered", "refund_accepted", "refund_after_close", "credit_held", "credit_short",
    "credit_changed", "refund_ended", "refund_waiting", "dispute_open", "bank_after_return", "refund_after_return", "return_corrected", "refund_undone", "share_waiting", "case_open", "returned_twice"].map((key) => [key, false])),
  ...Object.fromEntries(["release_tries", "return_owed", "by_hand", "payer_can_take", "with_processor", "case_by_hand", "promise_void", "promise_other", "unclaimed", "left", "returned_outside", "bank_returned", "refunded_directly"].map((key) => [key, 0])),
});

describe("what operators see of it", () => {
  const ONE = uid(61), TWO = uid(62), THREE = uid(63);
  const waits = { credit: "credit-1", amount: 300, how: "waits", from: "2026-12-25T10:00:00+00:00", case: null, since: null }, taken = { credit: "credit-2", amount: 200, how: "taken", from: null, case: "CASE-1", since: "2026-12-24T11:00:00+00:00" };
  const both = ok([{ instruction: TWO, ...waits }, { instruction: ONE, ...taken }, { instruction: ONE, ...waits, from: null }]);

  it("every payment on the list says what becomes of its credits, and that is read once for the page", async () => {
    const page = (by_itself: Answer, payments = [ONE, TWO, THREE].map(listed)) => database({ trail_fare_payment_window: () => ok({ payments, next: null }), trail_fare_by_itself: () => by_itself });
    const w = page(both), { payments, next } = await openFarePayments(null);
    assert.deepEqual([payments.map((x) => x.by_itself), next], [[[taken, { ...waits, from: null }], [waits], []], null], "without a time while the bank decides, or something else has to be settled first");
    assert.deepEqual(w.asked("trail_fare_by_itself"), [{ instruction_ids: [ONE, TWO, THREE] }]);
    page(without("PGRST202"));
    assert.deepEqual((await openFarePayments(null)).payments.map((x) => x.by_itself), [[], [], []], "a database where nothing goes back by itself");
    page(FAILED);
    await assert.rejects(openFarePayments(null), "nobody is told that nothing goes back by itself when that could not be read");
    page(ok([{ instruction: ONE, ...waits, how: "sent" }]));
    await assert.rejects(openFarePayments(null));
    const none = page(FAILED, []);
    assert.deepEqual([await openFarePayments(null), none.seen], [{ payments: [], next: null }, ["trail_fare_payment_window"]]);
  });

  it("a payment is found by its own number or a case first, then by its payer, and is there once", async () => {
    const find = (payer: Answer, exact = ok([listed(TWO)])) => database({ trail_fare_operator_find: () => exact, trail_fare_operator_find_payer: () => payer, trail_fare_by_itself: () => both });
    const w = find(ok([ONE, TWO, THREE].map(listed))), { payments, payers } = await findFarePayments(` ${PAYER} `);
    assert.deepEqual([payments.map((x) => [x.instruction, x.by_itself.length]), payers], [[[TWO, 1], [ONE, 2], [THREE, 0]], true]);
    assert.deepEqual([w.asked("trail_fare_operator_find"), w.asked("trail_fare_operator_find_payer"), w.asked("trail_fare_by_itself")], [[{ word: PAYER }], [{ word: PAYER }], [{ instruction_ids: [TWO, ONE, THREE] }]]);
    find(ok([]), ok([]));
    assert.deepEqual(await findFarePayments(PAYER), { payments: [], payers: true }, "a person without payments");
    find(without("PGRST202"));
    const older = await findFarePayments("CASE-1");
    assert.deepEqual([older.payments.map((x) => x.instruction), older.payers], [[TWO], false], "a database that cannot look for a person finds the rest, and says so");
    find(without("PGRST202"), ok([]));
    assert.deepEqual(await findFarePayments(PAYER), { payments: [], payers: false }, "nothing was found, and that says nothing about this person");
    for (const [payer, exact] of [[FAILED, ok([listed(TWO)])], [ok([listed(TWO)]), FAILED]] as const) { find(payer, exact); await assert.rejects(findFarePayments("CASE-1"), "a search that failed did not find nothing"); }
  });
});

describe("an operator takes a credit over, or looks for one", () => {
  const app = express();
  app.use(express.json());
  app.use(adminTrailPaymentsRouter);
  const server = http.createServer(app), path = `/admin/trail-payments/${PAYMENT}/take-over`, SAID = { case: "CASE-1", credit: "credit-1" };
  let base = "";
  before(async () => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(server.address() as any).port}`; });
  after(() => server.close());
  async function call(answer: Answer, who: string, body: unknown, to = path, rpc: Rpc = {}) {
    const says = () => answer;
    const { db, asked } = database({ trail_fare_operator_take_over: says, trail_fare_operator_find: says, trail_fare_operator_find_payer: () => ok([]), trail_fare_operator_sent: says, trail_fare_operator_replaced: says, trail_fare_operator_close: says, ...rpc });
    db.auth.getUser = async () => ({ data: { user: { id: who } }, error: null });
    const token = ["e30", Buffer.from(JSON.stringify({ sub: who, session_id: uid(9) })).toString("base64url"), "x"].join(".");
    const r = await fetch(base + to, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    // The log entry and the request itself, in the order in which they were made.
    const kept = db.writes.filter((w: any) => ["admin_access_log", "trail_fare_operator_take_over", "trail_fare_operator_find"].includes(w.table))
      .map((w: any) => w.op === "rpc" ? "asked" : w.rows.map((x: any) => [x.admin_id, x.record_type, x.record_id, x.action_taken, x.reason]).flat());
    return { status: r.status, body: await r.json() as any, cache: r.headers.get("cache-control"), asked: asked("trail_fare_operator_take_over"), kept };
  }
  const ON_RECORD = [ADMIN, "trip", `trail-payment:${PAYMENT}`, "expand", "asked to take over a credit, case CASE-1"];

  it("under a case, which is on record before it is carried out, whether or not it is refused", async () => {
    for (const [data, status, says] of [[{ taken: true, sends: 300, since: null }, 200, null], [{ taken: true, sends: null, since: "2026-12-24T11:00:00+00:00" }, 200, null], [{ error: "not_found" }, 404, null], [{ error: "invalid" }, 400, null],
      [{ error: "own_payment" }, 409, /You are the payer of this payment.*Nothing was changed\. Ask another administrator/],
      [{ error: "refund_waiting" }, 409, /A refund of this payment was asked for and has no outcome yet.*can still go through.*Nothing was changed\. Do not send any money/],
      [{ error: "dispute_open" }, 409, /bank has not decided a dispute.*Nothing was changed\. Do not send any money before it has decided/],
      [{ error: "other_case", case: "CASE-9" }, 409, /Case CASE-9 took this credit over before, or said that it sends money for this payment\. Nothing was changed\. Do not send any money before you know what was done under that case/],
      [{ error: "too_much" }, 409, /not enough left of this payment to send this as well\. Nothing was changed\. Do not send any money\. If another credit of this payment was taken over, find out what was done, and record that first\. If the payer can take another credit, take that one over instead/],
      [{ error: "promised" }, 409, /^Your case said when it was closed that it sends money for this payment, and that is not on record yet\. It may have been for this credit\. Nothing was changed\. Do not send any money for this one yet\. Find out what was sent, and record that first\. If your case sends less than it said, or nothing, close it once more with the amount that it really sends\. Then take this one over\.$/],
      [{ error: "by_hand" }, 409, /^This has to be sent by hand already: its payer cannot take it, and the app does not send it\. Nothing was changed\. So that nobody else sends it too, close the case and say how much you send/],
      [{ error: "other_entry" }, 409, /This case has an amount on record for this credit already\. Nothing was changed\. If more still has to go back, take it over under another case/],
      [{ error: "conflict" }, 409, /cannot be taken over any more.*Nothing was changed\. Do not send any money before you have looked at the payment again/]] as const) {
      const r = await call(ok(data), ADMIN, SAID);
      assert.deepEqual([r.status, r.cache, r.kept, r.asked], [status, "private, no-store", [ON_RECORD, "asked"], [{ operator: ADMIN, instruction_id: PAYMENT, credit: "credit-1", case_ref: "CASE-1" }]], JSON.stringify(data));
      // This server has no processor and no carrier, so nobody can say whether the carrier still states it.
      if (says) assert.match(r.body.message, says); else if (status === 200) assert.deepEqual(r.body, { ...data, stated: null });
    }
  });

  it("only as an administrator, and only with a case and one credit", async () => {
    const other = await call(ok({ taken: true, sends: 300, since: null }), PAYER, SAID);
    assert.deepEqual([other.status, other.kept], [403, []]);
    for (const bad of [{}, { case: "CASE-1" }, { credit: "credit-1" }, { ...SAID, case: "no spaces" }, { ...SAID, credit: "" }, { ...SAID, credit: null }, { ...SAID, amount_minor: 300 }]) {
      const r = await call(ok({ taken: true, sends: 300, since: null }), ADMIN, bad);
      assert.deepEqual([r.status, r.kept], [400, []], JSON.stringify(bad));
    }
    assert.equal((await call(ok({ taken: true, sends: 300, since: null }), ADMIN, SAID, "/admin/trail-payments/1/take-over")).status, 400);
  });

  it("and another case can neither answer for it nor say that it sends the money: the tables refuse that with an error, and the operator hears whose case it is", async () => {
    const TAKEN: Answer = { data: null, error: { code: "TF409", message: "case CASE-9 took this credit over", details: "CASE-9", hint: null } }, said = { case: "CASE-1", entry: uid(60), credit: "credit-1" };
    for (const [to, body, says] of [
      ["returns", { ...said, amount_minor: 0 }, /^Case CASE-9 took this credit over, or said that it sends this money, so it may have left already\. Nothing was changed, and the payer is not offered this credit yet\. Find out what was done, and say this under that case\.$/],
      ["replaced", { ...said, same_as: null }, /^Case CASE-9 said that it sends money for one of these refunds, or took this one over, so it may have left already\. Nothing was recorded\. Find out what was done/],
      ["close", { case: "CASE-1", seen: "a".repeat(64), by_hand_minor: 300 }, /^Case CASE-9 said that it sends this money back, or took a credit of this payment over, and that is not on record yet\. Nothing was closed\. Find out what was done/]] as const) {
      const r = await call(TAKEN, ADMIN, body, `/admin/trail-payments/${PAYMENT}/${to}`);
      // Nobody is asked whether the money has left: this answer is not about money that was sent.
      assert.deepEqual([r.status, r.body.reason, r.cache], [409, undefined, "private, no-store"], to); assert.match(r.body.message, says);
    }
    // The case itself closes: it has one of its own that is not on record yet, and an amount does not say which one it is for.
    const own = await call({ data: null, error: { ...TAKEN.error!, details: "CASE-1" } }, ADMIN, { case: "CASE-1", seen: "a".repeat(64), by_hand_minor: 300 }, `/admin/trail-payments/${PAYMENT}/close`);
    assert.deepEqual([own.status, own.body.reason], [409, undefined]); assert.match(own.body.message, /^Your case took a credit of this payment over, and has nothing on record for it yet\. Nothing was closed\. First record what was sent for it, or say there that nothing was\. Then close the case, and say only how much you send besides that\.$/);
    // What a case took over may have left already, so another credit is not given to the payer beside it if both are more than what is left.
    const full = await call({ data: null, error: { code: "TF413", message: "more than what is left beside what an operator sends by hand", details: null, hint: null } }, ADMIN, { ...said, amount_minor: 0 }, `/admin/trail-payments/${PAYMENT}/returns`);
    assert.deepEqual([full.status, full.body.reason], [409, undefined]); assert.match(full.body.message, /^A case took another credit of this payment over, .*more than what is left of the charge\. Nothing was changed, and the payer is not offered this credit yet\. If both are the same money, say that\. Otherwise settle the other one first: record what was sent under that case, or say there that nothing was\./);
  });

  it("and another case that records money for it is asked whether that has left already", async () => {
    const said = { case: "CASE-1", entry: uid(60), credit: "credit-1", amount_minor: 300 }, to = `/admin/trail-payments/${PAYMENT}/returns`;
    for (const [error, says] of [[{ error: "other_case", case: "CASE-9" }, /^Case CASE-9 already stands for this money\. Nothing was recorded/], [{ error: "too_much" }, /^This is more than was charged and has not gone back yet, also counting what a case took over to send by hand\. Nothing was recorded/]] as const) {
      const r = await call(ok(error), ADMIN, said, to);
      assert.deepEqual([r.status, r.body.reason], [409, "already_sent"]); assert.match(r.body.message, says);
    }
    const sent = { entry: uid(60), case: "CASE-1", amount_minor: 300, credit: "credit-1", already_sent: true }, args = { operator: ADMIN, instruction_id: PAYMENT, entry: uid(60), case_ref: "CASE-1", amount: 300, already_sent: true, about: "credit-1", whole: false };
    const now = database({ trail_fare_operator_sent: () => ok({ entry: uid(60), owed: 0 }) });
    assert.deepEqual([await recordReturn(ADMIN, PAYMENT, sent), now.asked("trail_fare_operator_sent"), now.seen], [{ entry: uid(60), owed: 0 }, [args], ["trail_fare_operator_sent"]]);
    // Where nobody can take a credit over, nobody has to be asked about it.
    const older = database({ trail_fare_operator_sent: () => without("PGRST202"), trail_fare_operator_return: () => ok({ entry: uid(60), owed: 0 }) });
    assert.deepEqual([await recordReturn(ADMIN, PAYMENT, sent), older.asked("trail_fare_operator_return")], [{ entry: uid(60), owed: 0 }, [args]]);
    const failed = database({ trail_fare_operator_sent: () => FAILED, trail_fare_operator_return: () => ok({ entry: uid(60), owed: 0 }) });
    await assert.rejects(recordReturn(ADMIN, PAYMENT, sent)); assert.deepEqual(failed.asked("trail_fare_operator_return"), [], "a database that failed may know somebody who has it");
  });

  // With a limit, because one of the carriers in it never answers.
  it("after the carrier was read, so that the amount is the one of now, and it hears whether the carrier states this credit", { timeout: 60_000 }, async () => {
    const taken = { taken: true, sends: 300, since: null }, rpc = { trail_fare_operator_find: () => ok([{ ...listed(PAYMENT), trip: TRIP, request: REQUEST, payer: PAYER }]), trail_fare_operator_take_over: () => ok(taken), trail_fare_credit: () => ok({ state: "available" }) };
    const take = (w: World, limitMs?: number) => takeOverCredit(ADMIN, PAYMENT, SAID, w.owners, limitMs);
    const w = await world({ rpc });
    assert.deepEqual(await take(w), { ...taken, stated: true });
    assert.deepEqual(w.seen.splice(0), ["trail_fare_operator_find", "trail_fare_instruction", "getPaymentIntent", "trail_link_fare_intent", "readRefundCredit", "trail_fare_credit", "trail_fare_operator_take_over"], "what the carrier states is on record before it is taken over");
    const [read] = w.asked("trail_fare_credit");
    assert.deepEqual([w.asked("trail_fare_operator_find"), read.actor, read.target, read.request_id, read.p.mode, read.p.credit, read.p.amount_minor, read.p.instruction, "operation" in read.p], [[{ word: PAYMENT }], PAYER, TRIP, REQUEST, "read", "credit-1", 300, PAYMENT, false], "as when the payer opens the payment: nothing is asked for");
    const another = await world({ rpc, credit: async () => ({ ...CREDIT, credit: "credit-2", amount_minor: 350 }) });
    assert.deepEqual([await take(another), another.asked("trail_fare_credit")[0].p.credit], [{ ...taken, stated: false }, "credit-2"], "the carrier states another one now");
    // Whatever cannot be read is no reason to refuse it: that is often why somebody takes it over.
    const dispute = (state: string) => (x: World) => { x.rows[0].disputes = [{ state, amount_minor: 100, currency: "USD", at: AT }]; };
    for (const [name, options, change, carrierRead] of [
      ["the carrier credits nothing", { rpc, credit: async () => null }, null, true], ["the carrier cannot be read", { rpc, credit: async () => { throw new Error("Synthetic carrier unavailable"); } }, null, true],
      ["the processor cannot be read", { rpc }, (x) => x.processor.control.script.failNextOperation("getPaymentIntent", "provider_unreachable"), false], ["it was never linked", { rpc }, (x) => { x.rows[0].intent = null; }, false], ["it is held and was not charged", { rpc, upTo: "held" }, null, false], ["another processor has it", { rpc }, (x) => { x.rows[0].intent.processor = "other"; }, false],
      ["the payment is not there", { rpc: { ...rpc, trail_fare_operator_find: () => ok([]) } }, null, false], ["another payment of theirs was found under that word", { count: 2, rpc: { ...rpc, trail_fare_operator_find: () => ok([listed(uid(51))]) } }, null, false],
      ["the bank decides, and reading would make a question of what the payer can take", { rpc }, dispute("under_review"), false], ["the search failed", { rpc: { ...rpc, trail_fare_operator_find: () => FAILED } }, null, false],
    ] as [string, Parameters<typeof world>[0], ((x: World) => void) | null, boolean][]) {
      const x = await world(options); change?.(x);
      assert.deepEqual([await take(x), x.seen.includes("readRefundCredit"), x.asked("trail_fare_credit").length, x.asked("trail_fare_operator_take_over").length], [{ ...taken, stated: null }, carrierRead, 0, 1], name);
    }
    const lost = await world({ rpc }); dispute("lost")(lost);
    assert.deepEqual([await take(lost), lost.asked("trail_fare_credit").length], [{ ...taken, stated: true }, 1], "after the bank took money the carrier is read all the same");
    const slow = await world({ rpc, credit: () => new Promise(() => {}) });
    assert.deepEqual(await take(slow, 30), { ...taken, stated: null }, "one that does not answer holds nobody up for longer than that");
    const unread = await world({ rpc: { ...rpc, trail_fare_credit: () => FAILED } });
    assert.deepEqual(await take(unread), { ...taken, stated: null }, "what could not be put on record was not read");
    // The route hands over the processor and the carriers of this server.
    const { owners, rows } = await world(); app.locals.trailFareOwners = owners;
    const r = await call(ok(taken), ADMIN, SAID, path, { ...rpc, trail_fare_instruction: () => ok({ instructions: rows }), trail_link_fare_intent: ({ observed }) => ok(observed) }).finally(() => { delete app.locals.trailFareOwners; });
    assert.deepEqual([r.status, r.body], [200, { ...taken, stated: true }]);
  });

  it("and its payer cannot take another one beside it that does not fit into what is left: the table refuses the request, and nothing is sent", async () => {
    const w = await world({ rpc: { trail_fare_credit: ({ p }) => p.mode === "read" ? ok({ state: "available" }) : { data: null, error: { code: "TF413", message: "more than what is left beside what an operator sends by hand" } } } });
    const [mine] = await fareHistory(PAYER, TRIP, REQUEST, w.owners);
    assert.deepEqual([await decideFare({ actor: PAYER, target: TRIP, request_id: REQUEST }, { action: "request_refund", instruction: PAYMENT, token: mine!.refund_offer!.token }, w.owners), w.seen.includes("refundPayment")], [null, false]);
  });

  it("and who looks for a payment by an identifier is on record with it, because it can be a person's. Nothing else that was typed is", async () => {
    for (const [word, record, says] of [[PAYER, PAYER, " by this identifier"], [` ${PAYMENT.toUpperCase()} `, PAYMENT, " by this identifier"], ["CASE-1", "list", ""], ["someone@example.com", "list", ""], [`${PAYER}0`, "list", ""]] as const) {
      const r = await call(ok([]), ADMIN, undefined, `/admin/trail-payments/find?word=${encodeURIComponent(word)}`);
      assert.deepEqual([r.status, r.body, r.kept], [200, { payments: [], payers: true }, [[ADMIN, "trip", record, "view", `looked for a trail payment${says}`], "asked"]], word);
    }
  });

  it("not in a database that does not know this step yet, and an answer that nobody knows is a failure", async () => {
    database({ trail_fare_operator_take_over: () => without("PGRST202") });
    await assert.rejects(takeOverCredit(ADMIN, PAYMENT, SAID), { status: 503, code: "degraded_unavailable" });
    // An error of the database is one, also when it has details. It says nothing about another case.
    database({ trail_fare_operator_take_over: () => ({ data: null, error: { code: "23505", message: "duplicate key value", details: "CASE-9" } }) });
    await assert.rejects(takeOverCredit(ADMIN, PAYMENT, SAID), /^Error: Trips storage unavailable$/);
    for (const data of [null, {}, { taken: false, sends: 300, since: null }, { taken: true, since: null }, { taken: true, sends: 0, since: null }, { taken: true, sends: 300 }, { error: "sent" }, { error: "other_case" }]) { database({ trail_fare_operator_take_over: () => ok(data) }); await assert.rejects(takeOverCredit(ADMIN, PAYMENT, SAID), JSON.stringify(data)); }
  });
});
