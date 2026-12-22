/**
 * What only a Finance operator decides about a lost or contradictory dispute (owner, 2026-12-18; migration 4393).
 *
 *   "Finance resolves contradictory dispute reports and deleted-account losses manually. Preserve the financial history
 *    and require an audited decision for any write-off."
 *
 * SETTLE A DISPUTE. Reports that contradict each other hold the disputed amount and change nothing booked. The operator
 * decides that the dispute is settled, never how: the outcome is the provider's own, read here, and the database works
 * out from that reading what becomes of the payment. A dispute the provider still calls open settles nothing. When the
 * reading contradicts nothing on record, it is simply taken in as the provider's event would have been: no decision was
 * needed and none is recorded. That also brings in a dispute whose event never came.
 *
 * WRITE A DEBT OFF. What a Buddy owes after a loss, or an erased payer's lost fare, is given up only by naming the exact
 * debt that was seen. Nothing is written off by itself, and what was booked before stays as it was booked.
 *
 * Every decision is one row in rab_finance_decisions, written in the transaction that books it. Nothing here asks the
 * provider to move money, except the return of Portava's own fee for a loss (returnLossFee), which any event would ask.
 */
import { intentHandle } from "../PaymentProvider.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { factsOf, heldDispute, parseDisputeEvidence, projectDisputeEvidence, settledEvidence, settledState, type DisputeEvidence } from "./disputeEvidence.js";
import { readFail, readOk, type BookingPaymentRecord, type Read } from "./model.js";
import { lossShareOf, planChange, preparePostings } from "./paymentWrite.js";
import { admitOperator, financeRead, isFinanceOperator } from "./refundReconciliation.js";
import { financeSelect, heldRow, paymentRow, settledDispute, toPayment, withReviewedRefund } from "./supabaseStore.js";
import { applyDispute, applyIntent, balanceTooLow, bookIntent } from "./webhookProcessor.js";

type Answer = Record<string, unknown>;

/** What 4393 gives Finance. Separate from the payment store: no other code may decide anything through it. */
export interface DisputeFinance {
  isOperator(userId: string): Promise<Read<boolean>>;
  load(paymentId: string): Promise<Read<{ readonly payment: BookingPaymentRecord; readonly disputes: DisputeEvidence } | null>>;
  settleDispute(d: {
    readonly operatorUserId: string; readonly payment: BookingPaymentRecord; readonly disputeRef: string; readonly reason: string; readonly evidence: Answer;
    readonly feeGivenUpMinor: number; readonly row: Answer; readonly postings: readonly Answer[];
  }): Promise<Read<Answer>>;
  /** The last decision on this dispute, or null. */
  decision(paymentId: string, disputeRef: string): Promise<Read<{ readonly id: string; readonly feeGivenUpMinor: number } | null>>;
  debt(partyId: string, currency: string): Promise<Read<Answer | null>>;
  /** `paymentId` is the charge whose debt is given up. It and `amountMinor` null: take back what was written off for debts that are gone. */
  writeOffDebt(d: { readonly operatorUserId: string; readonly partyId: string; readonly currency: string; readonly paymentId: string | null; readonly amountMinor: number | null; readonly seenMinor: number; readonly reason: string }): Promise<Read<Answer>>;
  writeOffFareLoss(d: { readonly operatorUserId: string; readonly fareId: string; readonly disputeRef: string; readonly amountMinor: number; readonly reason: string }): Promise<Read<Answer>>;
}

export function supabaseDisputeFinance(sc: any): DisputeFinance {
  const answer = (v: unknown): Answer => (typeof v === "object" && v !== null ? (v as Answer) : { refused: "unreadable_answer" });
  return {
    isOperator: (userId) => isFinanceOperator(sc, userId),
    async load(paymentId) {
      const reviewed = () => financeRead(financeSelect.reviewedPayment(sc).eq("id", paymentId).maybeSingle(), (v) => v as Answer | null);
      const evidence = () => financeRead(sc.from("rent_buddy_booking_payments").select("disputes, updated_at").eq("id", paymentId).maybeSingle(), (v) => v as Answer | null);
      let r = await reviewed(), held = r.ok && r.value ? await evidence() : r;
      // Written between the two reads: they are not of the same payment as it was at one moment, so both are read again.
      for (let again = 0; again < 3 && r.ok && r.value && held.ok && held.value && held.value["updated_at"] !== r.value["updated_at"]; again++) {
        r = await reviewed();
        held = await evidence();
      }
      if (!r.ok || !r.value) return r as Read<null>;
      const disputes = held.ok && held.value?.["updated_at"] === r.value["updated_at"] ? parseDisputeEvidence(held.value?.["disputes"]) : null;
      const payment = await withReviewedRefund(sc, readOk(toPayment(r.value)));
      return disputes && payment.ok && payment.value ? readOk({ payment: payment.value, disputes }) : readFail("the payment's disputes could not be read");
    },
    settleDispute: (d) => financeRead(sc.rpc("rab_settle_dispute", {
      p_operator: d.operatorUserId, p_payment: d.payment.id, p_dispute: d.disputeRef, p_reason: d.reason, p_held: heldRow(d.payment), p_evidence: d.evidence,
      p_fee_given_up: d.feeGivenUpMinor, p_row: d.row, p_postings: d.postings,
    }), answer),
    decision: (paymentId, disputeRef) => settledDispute(sc, paymentId, disputeRef),
    debt: (partyId, currency) => financeRead(sc.rpc("rab_buddy_debt", { p_party: partyId, p_currency: currency }), (v) => (v ? answer(v) : null)),
    writeOffDebt: (d) => financeRead(sc.rpc("rab_write_off_debt", {
      p_operator: d.operatorUserId, p_party: d.partyId, p_currency: d.currency, p_payment: d.paymentId, p_amount: d.amountMinor, p_seen: d.seenMinor, p_reason: d.reason,
    }), answer),
    writeOffFareLoss: (d) => financeRead(sc.rpc("rab_write_off_fare_loss", {
      p_operator: d.operatorUserId, p_fare: d.fareId, p_dispute: d.disputeRef, p_amount: d.amountMinor, p_reason: d.reason,
    }), answer),
  };
}

const INCONCLUSIVE: Record<string, string> = {
  still_open: "The provider has not closed this dispute yet. Its amount stays held.",
  old_reading: "The provider was read too long ago.",
};
const REFUSED: Record<string, readonly [number, string]> = {
  not_a_finance_operator: [403, "Only a Finance operator can do this."],
  invalid_request: [400, "Something in this request is missing or not valid. Nothing was changed."],
  not_found: [404, "There is no such record."],
  payment_changed: [409, "This payment changed while the provider was being read. Run this again."],
  evidence_does_not_match: [409, "What the provider answered does not match this payment. Nothing was changed."],
  amount_differs: [409, "The amount is not the one on record. Nothing was changed."],
  exceeds_charge: [409, "The provider's amount is more than this charge has left. Nothing was changed."],
  state_unexplained: [409, "The provider has closed this dispute, and no dispute explains why this charge is still held here. Nothing was settled."],
  balance_too_low: [409, "The Buddy's account in the journal cannot take this, so nothing was changed. Compare the two first."],
  share_differs: [409, "The share worked out for this loss is not the one the database works out. Nothing was changed."],
  journal_differs: [409, "The journal does not agree with this, so nothing was changed. Compare the two first."],
  fee_given_up: [409, "Portava has already given back a fee for this loss and cannot take it back. Run this again naming that exact amount to accept it."],
  debt_changed: [409, "The debt is not the amount you were shown. Look at it again. Nothing was written off."],
  more_than_owed: [409, "That is more than is owed. Nothing was written off."],
  not_this_charge: [409, "That charge does not account for this much of the debt. Nothing was written off."],
  take_back_first: [409, "An earlier write-off for that charge covers nothing any more. Take it back first. Nothing was written off."],
  payment_replaced: [409, "Another payment of this booking has its money, or Finance decided that it took the place of this one. What the Buddy earns with that one pays this debt. When that one has gone back as well, record it as one too many first. Nothing was written off."],
  not_owed: [409, "This loss is not waiting to be booked. Nothing was written off."],
  payer_still_has_an_account: [409, "This payer still has an account, so the loss can be booked against it. Nothing was written off."],
};
const NOT_KNOWN = refusal(503, "outcome_unknown", "Whether this was recorded is not known. Run this again to find out.");

function refused(a: Answer): SliceOutcome | null {
  const why = a["refused"];
  if (typeof why !== "string") return null;
  if (why === "not_conclusive") return refusal(409, why, INCONCLUSIVE[String(a["why"])] ?? "The provider's answer does not settle this. Nothing was changed.", { why: a["why"] });
  const [status, message] = REFUSED[why] ?? [503, "This could not be done now. Nothing was changed."], { refused: _why, ...rest } = a;
  return refusal(status, why, message, rest);
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const minor = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Refusals that arrive as an error with this code: the journal would not agree afterwards, or the account cannot take it. Nothing was written. */
const NOT_WRITTEN: Record<string, string> = { RB409: "journal_differs", PL402: "balance_too_low" };

export async function settleDispute(deps: PaymentSliceDeps, finance: DisputeFinance, req: {
  readonly paymentId: string; readonly disputeRef: string; readonly operatorUserId: string; readonly reason: unknown; readonly acceptFeeLossMinor?: unknown;
}): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  const accepted = req.acceptFeeLossMinor ?? 0;
  if (!minor(accepted)) return refusal(400, "invalid_request", "The fee to give up is a whole amount in minor units.");
  if (!deps.provider.findDispute) return refusal(503, "capability_not_supported", "The payment provider cannot look a dispute up.");
  const unreadable = refusal(503, "degraded_unavailable", "The payment could not be read. Nothing was changed.");

  // Twice, because the provider's event or another operator may write the payment while the provider is being read.
  for (let attempt = 1; ; attempt++) {
    const found = await finance.load(req.paymentId);
    if (!found.ok) return unreadable;
    if (!found.value) return refused({ refused: "not_found" })!;
    const { intentRef } = found.value.payment;
    if (found.value.payment.provider !== deps.provider.id) return refusal(409, "other_provider", "This payment was made through another payment provider than the one configured.");
    if (!intentRef) return refused({ refused: "not_found" })!;
    const checkedAt = deps.now().toISOString();
    const read = await deps.provider.findDispute({ intent: intentHandle({ ...found.value.payment, intentRef }), disputeRef: req.disputeRef });
    if (read.status === "failed" && read.reason === "not_found") return refusal(404, "not_found", "The provider has no such dispute on this payment.");
    if (read.status !== "ok") return refusal(503, "provider_unavailable", "The payment provider could not be read, or says something about this dispute that this server does not know. Nothing was changed.", { reason: read.reason });
    const { dispute, intent, requestIds } = read.value;
    if (dispute.disputeRef !== req.disputeRef || dispute.intentRef !== intentRef || dispute.recipientRef !== found.value.payment.recipientRef) return refused({ refused: "evidence_does_not_match" })!;

    // The charge's own money first: who bears a loss depends on what was captured and refunded. No fee goes back here: the
    // provider may have just said that there was no loss.
    const booked = await bookIntent(deps, intent, checkedAt);
    // The account may be too low to book them, and this very dispute may be why: they are then booked with the settlement.
    const together = balanceTooLow(booked);
    if (!together && booked !== "applied" && booked !== "stale") return refusal(503, "degraded_unavailable", "This payment could not be brought up to date. Nothing was settled.");
    if (!heldDispute(found.value.disputes, req.disputeRef)?.reconcile) {
      if (together) return refused({ refused: "balance_too_low" })!;
      const taken = await applyDispute(deps, dispute);
      if (taken !== "applied" && taken !== "stale") return refusal(503, "degraded_unavailable", "The dispute could not be recorded now. Run this again.");
    }
    const held = await finance.load(req.paymentId);
    if (!held.ok || !held.value) return unreadable;
    const { payment, disputes } = held.value;
    if (together && payment.updatedAt !== found.value.payment.updatedAt) {
      if (attempt < 2) continue; // something was booked since the provider was read: these figures may be older than it
      return refused({ refused: "payment_changed" })!;
    }
    const entry = heldDispute(disputes, req.disputeRef);
    const answer = { paymentId: payment.id, disputeRef: req.disputeRef, outcome: dispute.state, state: payment.state, decisionId: null as unknown, feeGivenUpMinor: 0 as unknown, writeOffTakenBackMinor: 0 as unknown };
    if (entry && !entry.reconcile) {
      if ((payment.state === "disputed" || payment.state === "reversed") && settledState(payment, disputes) !== payment.state) return refused({ refused: "state_unexplained", state: payment.state })!;
      // Settled, now by the provider's word alone or before by a decision: that one is named again.
      const decided = await finance.decision(payment.id, req.disputeRef);
      if (!decided.ok) return unreadable;
      return outcome(200, { ...answer, outcome: entry.accepted?.state ?? dispute.state, decisionId: decided.value?.id ?? null, feeGivenUpMinor: decided.value?.feeGivenUpMinor ?? 0 });
    }

    const said = { ...factsOf(dispute), updatedAt: checkedAt };
    const evidence = {
      provider: deps.provider.id, account: dispute.recipientRef, intentRef: dispute.intentRef, disputeRef: dispute.disputeRef, currency: said.currency, livemode: dispute.livemode,
      state: said.state, amountMinor: said.amountMinor, requestIds, checkedAt,
    };
    const after = settledEvidence(disputes, req.disputeRef, said);
    const counted = {
      amountCapturedMinor: intent.amountCapturedMinor, amountRefundedMinor: intent.amountRefundedMinor, platformFeeCollectedMinor: intent.platformFeeCollectedMinor,
      platformFeeRefundedMinor: intent.platformFeeRefundedMinor, settlement: intent.settlement ?? payment.settlement,
    };
    const next = together ? counted : payment, carried = together ? paymentRow({ ...counted, intentState: intent.state, lastSnapshot: intent }) : {};
    const change = planChange(payment, disputes, after, next, checkedAt, intent.capturedAt);
    const changes = entry?.accepted?.state === "lost" && (said.state === "won" || said.amountMinor !== entry.accepted.amountMinor);
    // What went back for nothing now, without what an earlier decision had given up already.
    const tooMuch = (evidence: DisputeEvidence): number => Math.max(0, next.platformFeeRefundedMinor - lossShareOf(payment, next, evidence).feeTargetMinor);
    const given = changes ? Math.max(0, tooMuch(after) - tooMuch(disputes)) : 0;
    const closed = said.state === "won" || said.state === "lost";
    if (closed && given !== accepted) return refused({ refused: "fee_given_up", feeGivenUpMinor: given, currency: payment.amount.currency })!;
    const prepared = await preparePostings(deps, change.postings);
    if (!prepared.ok) return refusal(503, "degraded_unavailable", "The journal could not be reached. Nothing was changed.");
    const settled = await finance.settleDispute({
      operatorUserId: req.operatorUserId, payment, disputeRef: req.disputeRef, reason: admitted.reason, evidence, feeGivenUpMinor: given,
      row: { ...carried, state: settledState({ ...payment, ...next }, after), disputes: projectDisputeEvidence(after), loss_adjustment_minor: change.lossAdjustmentMinor, updated_at: stampAfter(payment.updatedAt, deps.now()) },
      postings: prepared.ready,
    });
    if (!settled.ok) return NOT_WRITTEN[settled.detail] ? refused({ refused: NOT_WRITTEN[settled.detail] })! : NOT_KNOWN;
    const why = settled.value["refused"];
    if ((why === "payment_changed" || why === "nothing_to_settle") && attempt < 2) continue;
    const no = refused(settled.value);
    if (no) return no;
    // The booking's own status, and the fee Portava owes on a loss. A provider's event would do the same later.
    await applyIntent(deps, intent, checkedAt);
    const { state, decisionId, feeGivenUpMinor, writeOffTakenBackMinor } = settled.value;
    return outcome(200, { ...answer, state, decisionId, feeGivenUpMinor, writeOffTakenBackMinor });
  }
}

/** What a Buddy owes now, for the operator to look at before deciding. It names nobody. */
export async function readDebt(finance: DisputeFinance, req: { readonly partyId: string; readonly currency: string; readonly operatorUserId: string }): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, "reads the debt");
  if (!admitted.ok) return admitted.answer;
  const debt = await finance.debt(req.partyId, req.currency);
  return debt.ok && debt.value ? outcome(200, { partyId: req.partyId, currency: req.currency, ...debt.value }) : refusal(503, "degraded_unavailable", "The debt could not be read.");
}

export async function writeOffDebt(finance: DisputeFinance, req: {
  readonly partyId: string; readonly currency: string; readonly operatorUserId: string; readonly reason: unknown; readonly paymentId?: unknown; readonly amountMinor: unknown; readonly seenMinor: unknown; readonly takeBack?: unknown;
}): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  const takeBack = req.takeBack === true;
  if (!minor(req.seenMinor) || (takeBack ? req.amountMinor != null || req.paymentId != null : !minor(req.amountMinor) || req.amountMinor === 0 || typeof req.paymentId !== "string" || !UUID.test(req.paymentId))) return refused({ refused: "invalid_request" })!;
  const done = await finance.writeOffDebt({ operatorUserId: req.operatorUserId, partyId: req.partyId, currency: req.currency, paymentId: takeBack ? null : req.paymentId as string, amountMinor: takeBack ? null : req.amountMinor as number, seenMinor: req.seenMinor, reason: admitted.reason });
  return done.ok ? refused(done.value) ?? outcome(200, { partyId: req.partyId, currency: req.currency, ...done.value }) : NOT_KNOWN;
}

export async function writeOffFareLoss(finance: DisputeFinance, req: {
  readonly fareId: string; readonly disputeRef: string; readonly operatorUserId: string; readonly reason: unknown; readonly amountMinor: unknown;
}): Promise<SliceOutcome> {
  const admitted = await admitOperator(finance, req.operatorUserId, req.reason);
  if (!admitted.ok) return admitted.answer;
  if (!minor(req.amountMinor) || req.amountMinor === 0) return refused({ refused: "invalid_request" })!;
  const done = await finance.writeOffFareLoss({ operatorUserId: req.operatorUserId, fareId: req.fareId, disputeRef: req.disputeRef, amountMinor: req.amountMinor, reason: admitted.reason });
  return done.ok ? refused(done.value) ?? outcome(200, { fareId: req.fareId, disputeRef: req.disputeRef, ...done.value }) : NOT_KNOWN;
}
