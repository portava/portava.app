/**
 * changeStore — the agreed changes of a booking and Finance's records about them, in the database.
 *
 * It binds the ports of changeRecords.ts, duplicateDecisions.ts, confirmedTransfers.ts and changeObligation.ts to
 *   rab_material_change_refund_basis   what was decided about the price (booking side)
 *   rab_payment_classes                which charge pays for which change (capture side)
 *   rab_finance_decisions and the rab_change_… tables   Finance's own
 * These are proposals without a migration number (src/test/db/fixtures). So nothing in the running program builds this, and a
 * server that did without them would answer "unreadable", which holds everything.
 */
import type { AdjustmentInstruction, DeliveryDecision } from "../../../services/payments/bookingPayments/changeAccounting.js";
import { agreedAllocation } from "../../../services/payments/bookingPayments/changeAccounting.js";
import type { ObligationRecords } from "../../../services/payments/bookingPayments/changeObligation.js";
import type { AdjustmentRecord, ChangeRecords, CompensationRecord, RefundCover } from "../../../services/payments/bookingPayments/changeRecords.js";
import type { ConfirmedTransfers, TransferFinance } from "../../../services/payments/bookingPayments/confirmedTransfers.js";
import type { DuplicateDecision, DuplicateDecisions } from "../../../services/payments/bookingPayments/duplicateDecisions.js";
import { readFail, readOk, writeFail, writeOk, type BookingPaymentStore, type Read } from "../../../services/payments/bookingPayments/model.js";

import type { DuplicateFinance } from "../../../services/payments/bookingPayments/duplicateResolution.js";
import { financeRead, isFinanceOperator } from "../../../services/payments/bookingPayments/refundReconciliation.js";
import { financeSelect, toPayment } from "../../../services/payments/bookingPayments/supabaseStore.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the service-role client, untyped as in supabaseStore.ts
export function supabaseDuplicateFinance(sc: any): DuplicateFinance {
  return {
    isOperator: (userId) => isFinanceOperator(sc, userId),
    load: (paymentId) => financeRead(financeSelect.payment(sc).eq("id", paymentId).maybeSingle(), (r) => (r ? toPayment(r as Record<string, unknown>) : null)),
    resolve: (d) => financeRead(sc.rpc("rab_resolve_duplicate", { p_operator: d.operatorUserId, p_payment: d.paymentId, p_replaces: d.replacesId, p_reason: d.reason, p_seen: d.seen, p_evidence: d.evidence }),
      (v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" })),
  };
}

const answerOf = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the service-role client, untyped as in supabaseStore.ts
export const supabaseTransferFinance = (sc: any): TransferFinance => ({
  isOperator: (userId) => isFinanceOperator(sc, userId),
  confirm: (d) => financeRead(sc.rpc("rab_confirm_transfer", { p_operator: d.operatorUserId, p_refund: d.refundId, p_amount: d.amountMinor, p_currency: d.currency, p_reference: d.reference, p_paid_on: d.paidOn, p_reason: d.reason, p_after: d.afterDecisionId }), answerOf),
  takeBack: (d) => financeRead(sc.rpc("rab_take_back_transfer", { p_operator: d.operatorUserId, p_confirmation: d.confirmationId, p_reason: d.reason }), answerOf),
  reopen: (d) => financeRead(sc.rpc("rab_reopen_refund", { p_operator: d.operatorUserId, p_refund: d.refundId, p_closed_by: d.closedBy, p_reason: d.reason }), answerOf),
  settleMade: (d) => financeRead(sc.rpc("rab_settle_made_refund", { p_operator: d.operatorUserId, p_refund: d.refundId, p_closed_by: d.closedBy, p_twice: d.twiceMinor, p_reason: d.reason, p_reference: d.reference }), answerOf),
});

type Row = Readonly<Record<string, unknown>>;
const CHANGES_A_PAGE = 50;

const minor = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isSafeInteger(n)) throw new Error("not a whole number of minor units");
  return n;
};
const text = (v: unknown): string => { if (typeof v !== "string") throw new Error("not a text"); return v; };
const isoOf = (v: unknown): string => new Date(text(v)).toISOString();

/**
 * One decided record of the booking side as Finance's instruction, or null when it changes no price and cancels nothing.
 * Read by its outcome and its two agreed prices, never by a word that was worked out from them.
 */
export function instructionOf(r: Row): AdjustmentInstruction | null {
  const outcome = text(r["outcome"]), was = minor(r["original_minor"]), becomes = minor(r["revised_minor"]), revision = minor(r["seq"]);
  const base = {
    changeId: text(r["change_id"]), bookingId: text(r["booking_id"]), revision, initiator: r["initiator"] as AdjustmentInstruction["initiator"], previousServiceMinor: was,
    currency: text(r["currency"]), delivery: (r["delivery"] ?? "unknown") as AdjustmentInstruction["delivery"], decidedAt: isoOf(r["decided_at"]),
  };
  if (outcome === "accepted" || outcome === "applied") {
    if (becomes === was) return null;
    if (becomes > was) return { ...base, kind: "price_increased", cause: null, revisedServiceMinor: becomes, consent: outcome === "accepted" && r["decided_by"] ? { party: "traveller", revision } : null };
    return { ...base, kind: "price_reduced", cause: null, revisedServiceMinor: becomes, consent: r["price_set_by"] === "buddy" || r["agreed_by"] ? { party: "buddy", revision } : null };
  }
  // The reason names who had imposed what was declined. That need not be the initiator: a request of the traveller's own that
  // somebody changed for a while keeps the traveller's name, and cancelling it still gives everything back.
  const imposedBy = r["refund_reason"] === "provider_cancelled" ? "buddy" as const : r["refund_reason"] === "service_unavailable" ? "platform" as const : undefined;
  const cancelled = { ...base, kind: "cancelled" as const, cause: r["cause"] as AdjustmentInstruction["cause"], revisedServiceMinor: was, consent: null, ...(imposedBy && imposedBy !== base.initiator && { imposedBy }) };
  if (outcome === "declined" || outcome === "expired") return cancelled;
  // It waits for a person. Where the Buddy cancelled, the installed rule gives everything back without this record. Otherwise
  // Finance decides what was delivered, and nobody has said yet what follows where that is not known either.
  if (outcome === "needs_review" && r["booking_status_after"] === "cancelled_by_buddy") return null;
  if (outcome === "needs_review") return { ...cancelled, delivery: base.delivery === "started" ? "started" : "unknown" };
  return null;
}

const toAdjustment = (r: Row): AdjustmentRecord => ({
  changeId: text(r["change_id"]), paymentId: text(r["payment_id"]), bookingId: text(r["booking_id"]), request: text(r["request"]), reason: r["reason"] as AdjustmentRecord["reason"], initiator: r["initiator"] as AdjustmentRecord["initiator"],
  originalServiceMinor: minor(r["original_minor"]), previousServiceMinor: minor(r["previous_minor"]), revisedServiceMinor: minor(r["revised_minor"]), currency: text(r["currency"]),
  serviceMinor: minor(r["service_minor"]), taxMinor: minor(r["tax_minor"]), tipMinor: minor(r["tip_minor"]), refundMinor: minor(r["refund_minor"]), commissionMinor: minor(r["commission_minor"]), platformTaxMinor: minor(r["platform_tax_minor"]),
  consent: r["consent_party"] ? { party: r["consent_party"] as "buddy" | "traveller", revision: minor(r["consent_revision"]) } : null,
  delivery: r["delivery"] as AdjustmentRecord["delivery"], decidedAt: isoOf(r["decided_at"]), recordedAt: isoOf(r["recorded_at"]), coveredBy: (r["covered_by"] ?? null) as string | null,
});

const toDecision = (r: Row): DuplicateDecision => ({
  id: text(r["id"]), paymentId: text(r["payment_id"]), outcome: r["kind"] === "duplicate_returned" ? "returned" : "replacement", replacesId: (r["replaces_id"] ?? null) as string | null,
  lost: ((r["evidence"] as { lost: Row[] }).lost).map((l) => ({ disputeRef: text(l["disputeRef"]), amountMinor: minor(l["amountMinor"]), updatedAt: text(l["updatedAt"]) })),
  stays: ((r["evidence"] as { stays?: unknown[] }).stays ?? []).map(text),
});

type Answer = { data: unknown; error: { code?: string; message?: string } | null };

/** Reads answer "unreadable" for a failed query and for a row that is not as it should be: neither is ever taken for "none". */
async function list<T>(q: PromiseLike<Answer>, map: (r: Row) => T): Promise<Read<readonly T[]>> {
  try {
    const { data, error } = await q;
    return error || !Array.isArray(data) ? readFail("read failed") : readOk((data as Row[]).map(map));
  } catch { return readFail("read threw"); }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the service-role client, untyped as in supabaseStore.ts
export function supabaseDuplicateDecisions(sc: any): DuplicateDecisions {
  return {
    async forBooking(bookingId) {
      const own = await list(sc.from("rent_buddy_booking_payments").select("id").eq("booking_id", bookingId), (r) => text(r["id"]));
      if (!own.ok || own.value.length === 0) return own.ok ? readOk([]) : own;
      return list(sc.from("rab_finance_decisions").select("id, kind, payment_id, replaces_id, evidence").in("kind", ["duplicate_returned", "duplicate_replacement"]).in("payment_id", own.value).order("recorded_at", { ascending: true }).order("id", { ascending: true }), toDecision);
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
export function supabaseConfirmedTransfers(sc: any): ConfirmedTransfers {
  return {
    forBooking: (bookingId) => list(sc.rpc("rab_booking_transfers", { p_booking: bookingId }), (r) => ({ paymentId: text(r["payment_id"]), refundId: text(r["refund_id"]), amountMinor: minor(r["amount_minor"]), ...(r["twice"] === true && { twice: true }), ...(r["short"] === true && { short: true }) })),
    async keptMinor(paymentId) {
      try {
        const { data, error } = (await sc.rpc("rab_kept_for_transfers", { p_payment: paymentId })) as Answer;
        return error ? readFail("read failed") : readOk(minor(data));
      } catch { return readFail("read threw"); }
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
export function supabaseChangeRecords(sc: any): ChangeRecords {
  const first = <T>(r: Read<readonly T[]>): Read<T | null> => (r.ok ? readOk(r.value[0] ?? null) : r);
  return {
    async listInstructions(bookingId) {
      const all = await list(sc.from("rab_material_change_refund_basis").select("*").eq("booking_id", bookingId).order("seq", { ascending: true }), instructionOf);
      return all.ok ? readOk(all.value.filter((i): i is AdjustmentInstruction => i !== null)) : all;
    },
    /** A charge that the capture side could not explain has no link, so it counts as one that nobody agreed to. One that Finance put in the place of a further charge pays for the same change. */
    async listSupplementLinks(bookingId) {
      const rows = await list(sc.from("rab_payment_classes").select("payment_id, change_id, capture_class, authorized_at").eq("booking_id", bookingId).not("change_id", "is", null), (r) => ({ paymentId: text(r["payment_id"]), changeId: text(r["change_id"]), agreedAt: text(r["authorized_at"]), capture: r["capture_class"] }));
      if (!rows.ok || rows.value.every((r) => r.capture !== "duplicate")) return rows.ok ? readOk(rows.value.filter((r) => r.capture === "supplementary").map(({ capture: _, ...link }) => link)) : rows;
      const decided = await supabaseDuplicateDecisions(sc).forBooking(bookingId);
      if (!decided.ok) return decided;
      const instead = new Set(decided.value.filter((d) => d.outcome === "replacement").map((d) => d.paymentId));
      return readOk(rows.value.filter((r) => r.capture === "supplementary" || (r.capture === "duplicate" && instead.has(r.paymentId))).map(({ capture: _, ...link }) => link));
    },
    listAdjustments: (bookingId) => list(sc.from("rab_change_adjustments").select("*").eq("booking_id", bookingId).order("decided_at", { ascending: true }).order("payment_id", { ascending: true }), toAdjustment),
    async readDelivery(bookingId) {
      const own = await list(sc.from("rab_material_change_refund_basis").select("change_id").eq("booking_id", bookingId), (r) => text(r["change_id"]));
      if (!own.ok || own.value.length === 0) return own.ok ? readOk(null) : own;
      return first(await list(sc.from("rab_delivery_decisions").select("*").in("change_id", own.value).order("seq", { ascending: false }).limit(1), (r): DeliveryDecision => ({
        changeId: text(r["change_id"]), deliveredServiceMinor: minor(r["delivered_minor"]), basis: r["basis"] as DeliveryDecision["basis"], reference: text(r["reference"]), conductReview: r["conduct_review"] === true,
      })));
    },
    readCompensation: async (bookingId) => first(await list(sc.from("rab_delivered_pay").select("*, decision:rab_delivery_decisions(basis, reference)").eq("booking_id", bookingId), (r): CompensationRecord => {
      const d = r["decision"] as Row;
      return {
        bookingId: text(r["booking_id"]), changeId: text(r["change_id"]), deliveredServiceMinor: minor(r["delivered_minor"]), undeliveredServiceMinor: minor(r["undelivered_minor"]), commissionMinor: minor(r["commission_minor"]), payMinor: minor(r["pay_minor"]),
        currency: text(r["currency"]), basis: d["basis"] as DeliveryDecision["basis"], reference: text(d["reference"]), recordedAt: isoOf(r["recorded_at"]),
      };
    })),
    listRefundCovers: (bookingId) => list(sc.from("rab_refund_covers").select("id, change_id, payment_id, covers").eq("booking_id", bookingId).order("seq", { ascending: true }), (r): RefundCover => ({ id: text(r["id"]), changeId: text(r["change_id"]), paymentId: text(r["payment_id"]), covers: r["covers"] === true })),
    async listChangedBookings(after) {
      const page = await list(sc.rpc("rab_changed_bookings", { p_after: after, p_limit: CHANGES_A_PAGE }), (r) => text(typeof r === "string" ? r : r["rab_changed_bookings"]));
      return page.ok ? readOk({ bookingIds: page.value, last: page.value.length < CHANGES_A_PAGE }) : page;
    },
    async record(adjustments, compensation) {
      const bookingId = adjustments[0]?.bookingId ?? compensation?.bookingId;
      if (!bookingId) return writeOk;
      try {
        const { error } = await sc.rpc("rab_record_change_adjustments", { p_booking: bookingId, p_adjustments: adjustments, p_pay: compensation });
        return error ? writeFail("write failed", error.code === "23505") : writeOk;
      } catch { return writeFail("write threw"); }
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
export function supabaseObligations(sc: any): ObligationRecords {
  return {
    async basis(bookingId) {
      try {
        const { data, error } = await sc.rpc("rab_finance_basis", { p_booking: bookingId });
        return error || typeof data !== "object" || data === null ? readFail("read failed") : readOk(data as Record<string, unknown>);
      } catch { return readFail("read threw"); }
    },
    async record(bookingId, basis, answer) {
      try {
        const { data, error } = await sc.rpc("rab_record_finance_answer", {
          p_booking: bookingId, p_basis: basis, p_service_minor: answer.held === null ? answer.serviceMinor : null, p_refund_minor: answer.held === null ? answer.refundMinor : null,
          p_currency: answer.held === null ? answer.currency : null, p_held: answer.held, p_payable: answer.payable,
        });
        if (error) return writeFail("write failed");
        const refused = (data as { refused?: string } | null)?.refused;
        return refused ? writeFail(refused, refused === "changed_since") : writeOk;
      } catch { return writeFail("write threw"); }
    },
  };
}

/** The store with what Finance recorded beside a payment, where the journal and the fee rules read it, as it already does for a reviewed settlement. One that has both keeps both. */
export function withAgreedChanges(store: BookingPaymentStore, changes: Pick<ChangeRecords, "listAdjustments">): BookingPaymentStore {
  return {
    ...store,
    async findPaymentByIntent(provider, intentRef) {
      const read = await store.findPaymentByIntent(provider, intentRef);
      if (!read.ok || read.value === null) return read;
      const recorded = await changes.listAdjustments(read.value.bookingId);
      if (!recorded.ok) return recorded;
      const refundAllocation = agreedAllocation(recorded.value, read.value);
      return refundAllocation ? readOk({ ...read.value, refundAllocation }) : read;
    },
  };
}
