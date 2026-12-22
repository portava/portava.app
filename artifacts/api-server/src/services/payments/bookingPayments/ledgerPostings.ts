/**
 * ledgerPostings — the double-entry postings a Rent-a-Buddy payment produces,
 * planned as pure data, and the port they are posted through.
 *
 * `09` (hash-verified spec, docs/specs/discovery-v1/09_Payment_Architecture.md):
 * "Never make wallet balance the source of truth. Use immutable ledger entries"
 * (§2); "Never mutate old ledger rows. Create reversing entries" (§6); "Store
 * monetary amounts as integers in minor units" (§8); idempotency keys (§10).
 *
 * ── THE ACCOUNTS (the vocabulary of PR #598's ledger, 3821) ─────────────────
 *   processor_clearing  money on a provider balance. Under a DIRECT charge the
 *                       charge lands on the BUDDY's provider balance, so the
 *                       clearing entries name the buddy as party.
 *   user_payable        what the buddy has earned and not yet been paid out.
 *   platform_revenue    the platform's commission.
 *   tax_withheld        tax the PLATFORM must remit (`remittedBy: platform`).
 * Signed integer minor units: positive = debit, negative = credit. Every
 * posting sums to zero in its one currency.
 *
 * ── IDEMPOTENT BY CONSTRUCTION ──────────────────────────────────────────────
 * A posting's key is derived from the CUMULATIVE counters the provider reported
 * (captured 5000 / fee 500), never from a delivery. The same snapshot delivered
 * twice plans the same key and the same entries, so the ledger replays it; a
 * late, smaller snapshot plans nothing (the webhook processor discards stale
 * snapshots before planning). A counter that FALLS (a refund that failed after
 * it was reported) plans the exact reversal of the difference.
 *
 * ── NO PERSON IN A KEY ───────────────────────────────────────────────────────
 * Keys name THINGS — a payment row id, a refund ref, a payout id — never a
 * profile id (#598 refuses a profile id in any ledger text column).
 */
import type { BookingPaymentRecord, MonthlyPayoutRecord } from "./model.js";
import { refundFeeInAllMinor, refundFeeMinor, share } from "./lossShare.js";

export type LedgerAccount = "user_receivable" | "processor_clearing" | "user_payable" | "platform_revenue" | "tax_withheld";
export type LedgerReason = "principal" | "tip" | "platform_fee" | "processor_fee" | "tax" | "refund" | "chargeback" | "payout" | "payout_return" | "adjustment";
export type LedgerPostingKind = "capture" | "refund" | "fee" | "chargeback" | "payout" | "payout_return";

export interface LedgerEntry {
  readonly account: LedgerAccount;
  /**
   * For `user_payable`: the buddy's PAYMENT PARTY id (3821's pseudonym — never a
   * profile id). Null for the processor's clearing account and the platform's
   * accounts, whose owner the account type decides (3821 pa_account_type_owner_kind).
   */
  readonly partyId: string | null;
  /** Signed integer minor units: + debit, − credit. Never 0. */
  readonly amountMinor: number;
  readonly reason: LedgerReason;
}

export interface LedgerPosting {
  /** The account resolver consumes the payer identity. The journal only receives account IDs. */
  readonly fare?: { payer: string; trip: string };
  readonly key: string;
  readonly kind: LedgerPostingKind;
  readonly currency: string;
  readonly occurredAt: string;
  /** What the money is about — a payment row or a payout row id. Never a person. */
  readonly subjectId: string;
  /** The booking the money is for, when there is exactly one (null for a monthly payout). */
  readonly bookingId: string | null;
  /** The provider holding the money: owner label of the processor_clearing account. */
  readonly processor: string;
  /** The provider's object id (`pi_…`, `po_…`), for disputes and reconciliation. */
  readonly externalRef: string | null;
  readonly entries: readonly LedgerEntry[];
}

/**
 * A posting in the form its own journal takes, with nothing booked yet. Only a store that writes to the same database can
 * book it: BookingPaymentStore.commitPayment does, together with the payment it belongs to (4393).
 */
export type PreparedPosting = Readonly<Record<string, unknown>>;

export type LedgerPostResult =
  | { readonly ok: true; readonly replayed: boolean }
  | LedgerRefusal;
export type LedgerRefusal = {
  readonly ok: false;
  /** ledger_unavailable: no ledger that can record settled money is reachable (PR #598 not merged/applied). held: a lost trail fare dispute other evidence contradicts (4347). */
  readonly reason: "ledger_unavailable" | "held" | "idempotency_conflict" | "unbalanced" | "rejected";
  readonly detail: string;
};

export interface PaymentLedgerPort {
  /** When this payment was first taken, or null when no capture of it is booked. A port that cannot say leaves it out, and its callers stop. */
  firstCapture?(payment: Pick<BookingPaymentRecord, "id" | "bookingId">): Promise<{ readonly ok: true; readonly value: FirstCapture | null } | { readonly ok: false }>;
  post(posting: LedgerPosting): Promise<LedgerPostResult>;
  /** The same posting, made ready and not booked. A port that cannot leaves it out, and a payment that owes a posting is then not written. */
  prepare?(posting: LedgerPosting): Promise<{ readonly ok: true; readonly posting: PreparedPosting } | LedgerRefusal>;
  /** Whether a transaction is booked under this key, under which provider reference, and not reversed. A port that cannot say leaves it out, and its callers stop. */
  booked?(key: string): Promise<{ readonly ok: true; readonly value: boolean; readonly externalRef?: string | null } | { readonly ok: false }>;
}

/** The entry stays as it was first booked, so no later report about the payment moves these times. */
export interface FirstCapture {
  /** The provider's own time for it, or, when it says none (PaymentIntentSnapshot.capturedAt), of the first report of it. */
  readonly takenAt: string;
  /** When we booked it. */
  readonly bookedAt: string;
}

/** What the key of every capture entry of a payment begins with. */
export const captureKeys = (paymentId: string): string => `rabpay:${paymentId}:captured:`;

/**
 * The production binding on a tree without PR #598's ledger. It books nothing
 * and says so; every caller that must book money refuses on it.
 */
export const LEDGER_NOT_AVAILABLE: PaymentLedgerPort = Object.freeze({
  post: async (): Promise<LedgerPostResult> => ({
    ok: false,
    reason: "ledger_unavailable",
    detail:
      "no ledger that can record settled money is available on this tree: the double-entry payment ledger is PR #598 " +
      "(payment_post_transaction, migrations 3821-3823). Nothing was booked.",
  }),
});

/** Sum of entries; a valid posting sums to 0. */
export function postingBalance(p: Pick<LedgerPosting, "entries">): number {
  return p.entries.reduce((n, e) => n + e.amountMinor, 0);
}

function entry(account: LedgerAccount, partyId: string | null, amountMinor: number, reason: LedgerReason): LedgerEntry | null {
  return amountMinor === 0 ? null : { account, partyId, amountMinor, reason };
}

function compact(entries: Array<LedgerEntry | null>): LedgerEntry[] {
  return entries.filter((e): e is LedgerEntry => e !== null);
}

export interface CaptureCounters {
  readonly capturedMinor: number;
  readonly refundedMinor: number;
  readonly feeCollectedMinor: number;
  readonly feeRefundedMinor: number;
  /** Every dispute lost on this charge, and the part of it Portava bears that no returned fee covers (lossShare.ts). */
  readonly lostMinor?: number;
  readonly lossAdjustmentMinor?: number;
}

type PaymentForPosting = Pick<BookingPaymentRecord, "id" | "bookingId" | "provider" | "intentRef" | "recipientPartyId" | "amount" | "components" | "platformFee" | "refundAllocation"> & {
  readonly updatedAt?: string;
};

const base = (p: Pick<BookingPaymentRecord, "id" | "bookingId" | "provider" | "intentRef" | "amount">, occurredAt: string) => ({
  currency: p.amount.currency,
  occurredAt,
  subjectId: p.id,
  bookingId: p.bookingId,
  processor: p.provider,
  externalRef: p.intentRef,
});

/**
 * The postings that move a payment's books from `prev` to `next` counters.
 * Up to two: the capture delta, and the refund delta with what Portava bears of
 * a lost dispute. Each may be negative (a reported counter fell) and then plans
 * the exact reversal of that difference. The fee Portava returns for a loss and
 * the adjustment it replaces are one entry: the Buddy is owed the same before
 * and after, and the tax on the fee stays owed, because the service was sold.
 *
 * The money of a DIRECT charge sits with the PROCESSOR (on the buddy's account
 * there), so the debit side is the processor's clearing account — 3821 lets
 * only a `processor` party own one. The credits name who it is for: the buddy's
 * `user_payable` (principal and tip, kept apart), the platform's revenue (the
 * commission) and the tax the platform must remit.
 *
 * The first capture is timed by the provider's own time for it, where it says one. `occurredAt` may be the time of any
 * event of the charge, before or after that: the first one that was heard.
 */
export function planPaymentPostings(payment: PaymentForPosting, prev: CaptureCounters, next: CaptureCounters, occurredAt: string, capturedAt?: string): LedgerPosting[] {
  const out: LedgerPosting[] = [];
  const party = payment.recipientPartyId;
  const total = payment.amount.amountMinor;
  const feeTotal = payment.platformFee.commissionMinor + payment.platformFee.taxMinor;

  const dCap = next.capturedMinor - prev.capturedMinor;
  const dFee = next.feeCollectedMinor - prev.feeCollectedMinor;
  if (dCap !== 0 || dFee !== 0) {
    const taxPart = share(next.feeCollectedMinor, payment.platformFee.taxMinor, feeTotal) - share(prev.feeCollectedMinor, payment.platformFee.taxMinor, feeTotal);
    const revenue = dFee - taxPart;
    const tipShare = share(next.capturedMinor, payment.components.tipMinor, total) - share(prev.capturedMinor, payment.components.tipMinor, total);
    const principal = dCap - dFee - tipShare;
    out.push({
      key: `${captureKeys(payment.id)}${next.capturedMinor}:fee:${next.feeCollectedMinor}`,
      kind: "capture",
      ...base(payment, prev.capturedMinor === 0 && capturedAt ? capturedAt : occurredAt),
      entries: compact([
        entry("processor_clearing", null, dCap, "principal"),
        entry("user_payable", party, -principal, "principal"),
        entry("user_payable", party, -tipShare, "tip"),
        entry("platform_revenue", null, -revenue, "platform_fee"),
        entry("tax_withheld", null, -taxPart, "tax"),
      ]),
    });
  }

  const credit = payment.refundAllocation;
  const approved = credit ? credit.taxCreditMinor + credit.commissionCreditMinor : null;
  const refundedTax = (fee: number): number => {
    if (!credit || approved === null) return share(fee, payment.platformFee.taxMinor, feeTotal);
    // Decision by decision, so a later one never changes how the fee of an earlier one was booked.
    if (credit.parts && fee < approved) {
      let left = fee, tax = 0;
      for (const { taxCreditMinor, commissionCreditMinor } of credit.parts) {
        const own = Math.min(left, taxCreditMinor + commissionCreditMinor);
        tax += share(own, taxCreditMinor, taxCreditMinor + commissionCreditMinor); left -= own;
      }
      return tax;
    }
    if (fee <= approved) return share(fee, credit.taxCreditMinor, approved);
    return credit.taxCreditMinor + share(fee - approved, payment.platformFee.taxMinor - credit.taxCreditMinor, feeTotal - approved);
  };
  /** What refunds and losses have moved in all, as the journal has it at these counters (+ debit). */
  const moved = (c: CaptureCounters) => {
    const lost = (c.lostMinor ?? 0) > 0, adjustment = c.lossAdjustmentMinor ?? 0;
    const forRefunds = refundFeeMinor({ ...c, approvedFeeMinor: approved }), ordinary = refundFeeMinor({ ...c, approvedFeeMinor: null });
    // Tax goes back only with a refund. A fee returned for anything else is Portava's own loss. A refund beyond a reviewed one returns the
    // ordinary proportion, of no more than that where the review's refund is known. A loss does not take that back. One unit is the provider's rounding.
    const most = Math.min(Math.max(forRefunds, ordinary), lost || credit?.refundMinor !== undefined ? refundFeeInAllMinor({ ...c, approvedFeeMinor: approved, reviewedRefundMinor: credit?.refundMinor ?? null }) : Infinity) + (lost ? 0 : 1);
    const taxedFee = Math.min(c.feeRefundedMinor, c.refundedMinor <= 0 ? forRefunds : most);
    const tax = refundedTax(taxedFee);
    return { payable: c.refundedMinor - c.feeRefundedMinor - adjustment, revenue: c.feeRefundedMinor + adjustment - tax, tax };
  };
  const was = moved(prev), is = moved(next);
  const dRef = next.refundedMinor - prev.refundedMinor;
  const dFeeRef = next.feeRefundedMinor - prev.feeRefundedMinor;
  const refund = dRef !== 0 || dFeeRef !== 0;
  const reason: LedgerReason = refund ? "refund" : "adjustment";
  const entries = compact([
    entry("processor_clearing", null, -dRef, reason),
    entry("user_payable", party, is.payable - was.payable, reason),
    entry("platform_revenue", null, is.revenue - was.revenue, reason),
    entry("tax_withheld", null, is.tax - was.tax, reason),
  ]);
  if (entries.length > 0) {
    // Counters can fall and rise again to the same totals. The row this change starts from is written once and never
    // stands again, so its time tells the second change from the first, and a retry of either is still the same.
    const from = payment.updatedAt === undefined ? "" : `:from:${new Date(payment.updatedAt).toISOString()}`;
    out.push({
      key: (refund ? `rabpay:${payment.id}:refunded:${next.refundedMinor}:feeref:${next.feeRefundedMinor}` : `rabpay:${payment.id}:lossshare:${next.lossAdjustmentMinor ?? 0}`) + from,
      kind: refund ? "refund" : "fee",
      ...base(payment, occurredAt),
      entries,
    });
  }
  return out;
}

/**
 * The provider's OWN processing fee, debited from the buddy's balance (direct
 * charges): what is payable to the buddy falls by it. Its own `fee`
 * transaction — 3822 requires a transaction's credits to total its original
 * amount, so a fee is never a rider on a capture. Keyed by the reported
 * cumulative fee, so a re-report of the same fee replays.
 */
export function planProviderFeePosting(
  payment: Pick<BookingPaymentRecord, "id" | "bookingId" | "provider" | "intentRef" | "recipientPartyId" | "amount">,
  prevFeeMinor: number,
  nextFeeMinor: number,
  occurredAt: string,
): LedgerPosting | null {
  const d = nextFeeMinor - prevFeeMinor;
  if (d === 0) return null;
  return {
    key: `rabpay:${payment.id}:providerfee:${nextFeeMinor}`,
    kind: "fee",
    ...base(payment, occurredAt),
    entries: compact([
      entry("user_payable", payment.recipientPartyId, d, "processor_fee"),
      entry("processor_clearing", null, -d, "processor_fee"),
    ]),
  };
}

/**
 * A LOST dispute: the disputed amount leaves the buddy's provider balance by chargeback. `again` is the time of the row a
 * second booking for the same dispute starts from: Finance took the first one back, or the amount changed (4393).
 */
export function planChargebackPosting(
  payment: Pick<BookingPaymentRecord, "id" | "bookingId" | "provider" | "intentRef" | "recipientPartyId" | "amount">,
  disputeRef: string,
  amountMinor: number,
  occurredAt: string,
  again: string | null = null,
): LedgerPosting {
  return {
    key: `rabpay:${payment.id}:dispute:${disputeRef}:lost${again === null ? "" : `:${Date.parse(again)}`}`,
    kind: "chargeback",
    ...base(payment, occurredAt),
    entries: compact([
      entry("user_payable", payment.recipientPartyId, amountMinor, "chargeback"),
      entry("processor_clearing", null, -amountMinor, "chargeback"),
    ]),
  };
}

type PayoutForPosting = Pick<MonthlyPayoutRecord, "id" | "recipientPartyId" | "currency" | "amountMinor" | "payoutRef"> & { readonly provider: string };

const payoutBase = (p: PayoutForPosting, occurredAt: string) => ({
  currency: p.currency,
  occurredAt,
  subjectId: p.id,
  bookingId: null,
  processor: p.provider,
  externalRef: p.payoutRef,
});

/**
 * The journal's key for one payout. A payout that is paid again after its return was booked is a new booking: the second
 * payment and its own return end in `:2`, and so on. rab_journal_payable (4393), the exception that 4394 gives
 * payment_post_transaction, and sql/rab-dispute-payout-reconciliation.sql read the same keys.
 */
export const payoutKey = (payoutId: string, what: "paid" | "returned", nth = 1): string => `rabpayout:${payoutId}:${what}${nth > 1 ? `:${nth}` : ""}`;

/** A payout reached the buddy's bank: what was payable leaves the provider's balance. */
export function planPayoutPaidPosting(payout: PayoutForPosting, occurredAt: string, nth = 1): LedgerPosting {
  return {
    key: payoutKey(payout.id, "paid", nth),
    kind: "payout",
    ...payoutBase(payout, occurredAt),
    entries: compact([
      entry("user_payable", payout.recipientPartyId, payout.amountMinor, "payout"),
      entry("processor_clearing", null, -payout.amountMinor, "payout"),
    ]),
  };
}

/** A paid payout came back (returned by the bank): the exact reversal. */
export function planPayoutReturnedPosting(payout: PayoutForPosting, occurredAt: string, nth = 1): LedgerPosting {
  return {
    key: payoutKey(payout.id, "returned", nth),
    kind: "payout_return",
    ...payoutBase(payout, occurredAt),
    entries: compact([
      entry("processor_clearing", null, payout.amountMinor, "payout_return"),
      entry("user_payable", payout.recipientPartyId, -payout.amountMinor, "payout_return"),
    ]),
  };
}
