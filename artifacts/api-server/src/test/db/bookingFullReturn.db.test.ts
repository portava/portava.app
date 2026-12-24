/**
 * bookingFullReturn.db.test.ts: what a payment still brings the Buddy when all of it went back in the ordinary way, as one table:
 * how it went back, the state of the booking, the server that plans and sends, and whether another payment had taken its place
 * and went back as well. All six drafts of the booking payments are installed.
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's, once per booking.
 *
 * Beside it the same Buddy has another booking of 36.00 in the same month. It shows what the payout really holds: 36.00 when the
 * returned payment brings nothing. Stripe is the local simulator, which is not Stripe.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { supabaseDuplicateFinance } from "./fixtures/changeStore.ts";
import { resolveDuplicatePayment } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { requestBookingRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { NET, financeProposalWorld, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB } from "./localDb.ts";

type Json = Record<string, any>;
const WHY = "Compared both charges at Stripe";
const WAYS = ["a refund", "two refunds", "a refund by hand at Stripe", "a confirmed transfer", "a transfer that is only entered", "a lost dispute"] as const;
const BOOKINGS = ["completed", "cancelled", "cancelled after it was completed"] as const;
const SERVERS = ["this server", "an older server"] as const;
const BESIDE = ["alone", "replaced, and the other one went back too"] as const;

describe("a payment of which everything went back", { skip: !HAVE_DB }, () => {
  let f: FinanceWorld, w: FinanceWorld["w"], n = 0, givesWay = false;
  before(async () => {
    f = await financeProposalWorld(["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "rabDuplicateDecisionsProposal", "rabChangeFinanceProposal", "bookingSupplementaryCaptureProposal", "bookingMaterialChangeFinanceLinkProposal"]
      .map((x) => readFileSync(new URL(`./fixtures/${x}.sql`, import.meta.url), "utf8")));
    w = f.w;
    // The capture side stops refusing a payment that is all back once all that had taken its place is back and decided.
    givesWay = await w.one<boolean>("SELECT to_regprocedure('public.rab_replacements_gone(uuid)') IS NOT NULL");
  });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  const older = (): PaymentSliceDeps => { const { transfers: _, ...rest } = f.deps; return rest; };
  const said = async (paymentId: string, replacesId: string | null = null) => { const r = await resolveDuplicatePayment(f.deps, supabaseDuplicateFinance(f.bridge.client), { paymentId, replacesId, operatorUserId: f.fin, reason: WHY }); return String(r.body["error"] ?? r.body["outcome"]); };
  const refusal = (id: string) => w.one<string | null>("SELECT public.rab_payment_payout_refusal($1)", [id]);
  const asked = (b: Earned) => f.sim.requests.filter((r) => r.method === "POST" && r.path === "/v1/payouts" && r.headers["Stripe-Account"] === b.recipient).length;
  const back = async (b: Earned, id: string, minor: number, key: string) => { const r = await requestBookingRefund(f.deps, { bookingId: b.booking, paymentId: id, actorUserId: f.fin, actorIsAdmin: true, trigger: "support_decision", amountMinor: minor, requestKey: key }); assert.ok(r.httpStatus < 300, JSON.stringify(r.body)); await f.deliver(); };

  /** All of the payment goes back like this. */
  async function goesBack(b: Earned, how: (typeof WAYS)[number]): Promise<void> {
    if (how === "a refund") return void (await f.refunded(b, b.payment));
    if (how === "two refunds") { await back(b, b.payment, 1100, "one"); return back(b, b.payment, 3300, "two"); }
    if (how === "a refund by hand at Stripe") { f.sim.control.refundByHand(await w.one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 4400); return f.deliver(); }
    if (how === "a lost dispute") return (await f.disputed(b.payment)).closes("lost", 1);
    await f.refunded(b, b.payment);
    const [r] = await w.all<Json>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
    f.sim.control.settleRefund(r!["refund_ref"], "failed");
    await f.deliver();
    const closed = await w.one<Json>("SELECT public.rab_close_failed_refund($1,$2,$3,$4,$5,$6)", [f.fin, r!["id"], 4400, 4400, WHY, null]);
    assert.ok(!closed["refused"], JSON.stringify(closed));
    if (how === "a confirmed transfer") assert.equal((await f.transfer(r!["id"], 4400)).httpStatus, 200);
  }
  const becomes = async (b: Earned, state: (typeof BOOKINGS)[number]) => {
    if (state !== "completed") await w.db.query("UPDATE public.rent_buddy_bookings SET status='cancelled_by_buddy' WHERE id=$1", [b.booking]);
  };

  /** The other booking of the month is paid by itself, unless an older server plans both: it knows no transfers, and the database refuses its payout as a whole. */
  function expected(how: (typeof WAYS)[number], beside: (typeof BESIDE)[number], state: (typeof BOOKINGS)[number], server: (typeof SERVERS)[number]) {
    const chain = beside !== "alone", entered = how === "a transfer that is only entered", transfer = entered || how === "a confirmed transfer", replaced = chain && !entered && !(givesWay && how !== "a lost dispute");
    const base = { decided: chain ? [entered ? "transfer_not_confirmed" : "duplicate_replacement", "duplicate_returned"] : [], refusal: replaced ? "payment_replaced" : null, balance: 0 };
    // Portava kept its 8.00 when somebody refunded by hand: they are missing on the Buddy's account, so the next payout is less.
    const paid = (reason: string | null) => ({ ...base, reasons: [reason, reason], held: [false, false], sent: ["requested"], amounts: [how === "a refund by hand at Stripe" ? NET - 800 : NET], asked: 1 });
    if (how === "a lost dispute") return paid("not_settled");
    if (!transfer) return paid(null);
    if (how === "a confirmed transfer" && server === "this server") return paid("not_settled");
    if (state === "cancelled") return paid("not_completed");
    if (server === "this server") return paid("transfer_not_confirmed");
    if (replaced) return paid("duplicate_capture_reconciliation_required");
    const why = entered ? "transfer_not_confirmed" : "transfer_not_counted";
    return { ...base, reasons: [null, null], held: [true, true], sent: [why, why], amounts: [NET + 800 + NET, NET + 800 + NET], asked: 0 };
  }

  for (const how of WAYS) for (const beside of BESIDE) for (const state of BOOKINGS) for (const server of SERVERS) it(`${how} / ${beside} / ${state} / ${server}`, async () => {
    const b = await f.paid(`back_${n++}`), by = server === "this server" ? f.deps : older();
    if (state !== "cancelled") await f.completed(b);
    const second = beside === "alone" ? null : await f.again(b);
    await goesBack(b, how);
    const decided: string[] = [];
    if (second) { decided.push(await said(second.id, b.payment)); await f.refunded(b, second.id); decided.push(await said(second.id)); }
    await becomes(b, state);
    const other = await f.completed(await f.another(b));
    const reasons: (string | null)[] = [], sent: string[] = [], amounts: number[] = [], held: boolean[] = [];
    for (const m of [2, 1]) {
      reasons.push((await f.planning(m, [b.payment], by))[0]!);
      held.push(Boolean(await f.payoutOf(b.payment)));
      const ids = new Set([await f.payoutOf(b.payment), second && await f.payoutOf(second.id), await f.payoutOf(other.payment)].filter(Boolean) as string[]);
      for (const id of ids) if ((await f.payoutRow(id))["state"] === "planned") { sent.push(await f.send(id, by)); amounts.push((await f.payoutRow(id))["amount"]); }
    }
    const row = { decided, refusal: await refusal(b.payment), reasons, held, sent, amounts, asked: asked(b), balance: await w.one<number>("SELECT public.rab_payout_balance((SELECT recipient_party_id FROM public.rent_buddy_booking_payments WHERE id=$1),'USD',NULL)::int", [b.payment]) };
    // Whatever left holds the other booking's 36.00 and nothing of this payment.
    assert.deepEqual(row, expected(how, beside, state, server), f.trouble());
    const left = amounts.filter((_, i) => sent[i] === "requested");
    assert.ok(left.length <= 1 && left.every((x) => x <= NET), JSON.stringify(row));
    assert.equal(asked(b), left.length, JSON.stringify(row));
  });
});
