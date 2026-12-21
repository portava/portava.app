/**
 * In-memory BookingPaymentStore and PaymentLedgerPort for the payment-slice
 * suites. Both enforce what the database and #598's ledger enforce, so a test
 * that passes here cannot rely on a laxer double:
 *
 *   store   unique idempotency key on payments, refunds and payouts (conflict),
 *           compare-and-swap payout transitions (state and dispatch marker), 4344's dispute CHECK (a state
 *           the held dispute evidence forbids is refused for EVERY writer, as
 *           the database refuses it), webhook events recorded once
 *           and marked processed separately, and any operation can be made to
 *           FAIL on demand (`failNext`) to prove the callers fail closed.
 *           A payment and its postings land together or not at all, as rab_commit_payment (4393) writes them.
 *   ledger  every posting must sum to zero in one currency and carry no zero
 *           entry; a replayed key with the SAME content replays, with
 *           DIFFERENT content conflicts; it can be made unavailable.
 */
import { netForRecipientMinor, payoutMayHaveLeft } from "../../services/payments/bookingPayments/payouts.js";
import type {
  BookingForPayment,
  BookingPaymentRecord,
  BookingPaymentStore,
  PaymentCasKey,
  MonthlyPayoutRecord,
  MonthlyPayoutState,
  RecipientRecord,
  RefundRecord,
  WebhookEventOutcome,
  Write,
  Read,
} from "../../services/payments/bookingPayments/model.js";
import type { LedgerPosting, LedgerPostResult, PaymentLedgerPort, PreparedPosting } from "../../services/payments/bookingPayments/ledgerPostings.js";
import { canonicalJson } from "../../services/payments/paymentEventFold.js";
import { evidenceAllowsState, stateMoveNeedsEvidence, type DisputeEvidence } from "../../services/payments/bookingPayments/disputeEvidence.js";
import { heldMinor, lostMinor } from "../../services/payments/bookingPayments/lossShare.js";
import { refundOwedMinor } from "../../services/payments/bookingPayments/refundAttempts.js";
import { createHash } from "node:crypto";
import { captureKeys } from "../../services/payments/bookingPayments/ledgerPostings.js";

/** A deterministic uuid-shaped payment party id for a profile (requireIdempotencyKey checks the shape). */
export function partyIdFor(profileId: string): string {
  const h = createHash("sha256").update(`party:${profileId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const PLATFORM_PARTY_ID = partyIdFor("platform:portava");

type Op = keyof BookingPaymentStore;

export interface MemoryStore extends BookingPaymentStore {
  readonly bookings: Map<string, BookingForPayment>;
  /** Bookings with an open internal hold (rab_internal_holds, 4406). */
  readonly internalHolds: Set<string>;
  readonly recipients: Map<string, RecipientRecord>;
  readonly payments: Map<string, BookingPaymentRecord>;
  readonly refunds: Map<string, RefundRecord>;
  readonly payouts: Map<string, MonthlyPayoutRecord>;
  readonly events: Map<string, { processed: WebhookEventOutcome | null }>;
  /** payment id -> its 4344 dispute evidence (the `disputes` column); absent means `{}`. */
  readonly disputeEvidence: Map<string, DisputeEvidence>;
  readonly bookingStatusWrites: Array<{ bookingId: string; status: string }>;
  /** profile id -> payment party id (3821's pseudonym); a removed identity maps to nothing. */
  readonly parties: Map<string, string>;
  /** The party a profile has (created as `party:<profile>` by ensureUserParty). */
  partyOf(profileId: string): string;
  /** Erasure as 3823 performs it: the party stays, its link to the profile goes. */
  removeIdentity(profileId: string): void;
  /** The next call of `op` answers a failure (read: ok:false; write: ok:false, conflict:false). */
  failNext(op: Op, times?: number): void;
}

export function createMemoryStore(): MemoryStore {
  const bookings = new Map<string, BookingForPayment>();
  const internalHolds = new Set<string>();
  const recipients = new Map<string, RecipientRecord>();
  const payments = new Map<string, BookingPaymentRecord>();
  const refunds = new Map<string, RefundRecord>();
  const payouts = new Map<string, MonthlyPayoutRecord>();
  const events = new Map<string, { processed: WebhookEventOutcome | null }>();
  const disputeEvidence = new Map<string, DisputeEvidence>();
  const bookingStatusWrites: Array<{ bookingId: string; status: string }> = [];
  const parties = new Map<string, string>();
  const failing = new Map<Op, number>();
  const fails = (op: Op): boolean => {
    const n = failing.get(op) ?? 0;
    if (n <= 0) return false;
    failing.set(op, n - 1);
    return true;
  };
  const r = <T>(op: Op, v: () => T): Promise<Read<T>> => Promise.resolve(fails(op) ? { ok: false, detail: `${op} failed (injected)` } : { ok: true, value: v() });
  const w = (op: Op, f: () => Write): Promise<Write> => Promise.resolve(fails(op) ? { ok: false, conflict: false, detail: `${op} failed (injected)` } : f());
  const ok: Write = { ok: true };
  const clone = <T>(v: T): T => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const casMatches = (p: BookingPaymentRecord, held: PaymentCasKey): boolean =>
    p.updatedAt === held.updatedAt && p.state === held.state && p.intentState === held.intentState
    && p.amountCapturedMinor === held.amountCapturedMinor && p.amountRefundedMinor === held.amountRefundedMinor;
  /** 4344's rbbp_dispute_fence, for a write that names `state` and not the evidence. */
  const fence = (p: BookingPaymentRecord, patch: Partial<BookingPaymentRecord>): Write | null => {
    if (patch.state === undefined) return null;
    const rest = (r: BookingPaymentRecord) => JSON.stringify({ ...r, state: null, updatedAt: null });
    return stateMoveNeedsEvidence(p.state, patch.state, rest({ ...p, ...patch }) === rest(p))
      ? { ok: false, conflict: false, detail: "refused by rbbp_dispute_fence (4344)" } : null;
  };
  /** 4344's rbbp_dispute_state CHECK, for whichever write would set `state`. */
  const disputeCheck = (id: string, state: string | undefined, evidence?: DisputeEvidence): Write | null =>
    state !== undefined && !evidenceAllowsState(state, evidence ?? disputeEvidence.get(id) ?? {})
      ? { ok: false, conflict: false, detail: "violates rbbp_dispute_state (4344)" }
      : null;

  const store: MemoryStore = {
    bookings, internalHolds, recipients, payments, refunds, payouts, events, disputeEvidence, bookingStatusWrites, parties,
    failNext(op, times = 1) { failing.set(op, times); },
    partyOf: (profileId) => partyIdFor(profileId),
    removeIdentity(profileId) { parties.delete(profileId); },

    partyForProfile: (profileId) => r("partyForProfile", () => parties.get(profileId) ?? null),
    profileForParty: (partyId) => r("profileForParty", () => [...parties.entries()].find(([, p]) => p === partyId)?.[0] ?? null),
    ensureUserParty: (profileId) => r("ensureUserParty", () => {
      const p = parties.get(profileId) ?? partyIdFor(profileId);
      parties.set(profileId, p);
      return p;
    }),

    loadBooking: (id) => r("loadBooking", () => clone(bookings.get(id) ?? null)),
    internalHold: (id) => r("internalHold", () => internalHolds.has(id)),
    setBookingPaymentStatus: (id, status, expectedStatus) => w("setBookingPaymentStatus", () => {
      const b = bookings.get(id);
      if (!b) return { ok: false, conflict: false, detail: "no booking" };
      if (expectedStatus !== undefined && b.paymentStatus !== expectedStatus) return {ok:false,conflict:true,detail:"booking status changed"};
      bookings.set(id, { ...b, paymentStatus: status });
      bookingStatusWrites.push({ bookingId: id, status });
      return ok;
    }),

    ensurePlatformParty: () => r("ensurePlatformParty", () => PLATFORM_PARTY_ID),
    getRecipient: (partyId) => r("getRecipient", () => clone(recipients.get(partyId) ?? null)),
    findRecipientByRef: (provider, ref) => r("findRecipientByRef", () => clone([...recipients.values()].find((x) => x.provider === provider && x.recipientRef === ref) ?? null)),
    upsertRecipient: (rec) => w("upsertRecipient", () => { recipients.set(rec.partyId, clone(rec)); return ok; }),

    listPaymentsForBooking: (id) => r("listPaymentsForBooking", () => clone([...payments.values()].filter((p) => p.bookingId === id).sort((a, b) => a.attemptNo - b.attemptNo))),
    findPaymentByIntent: (provider, ref) => r("findPaymentByIntent", () => clone([...payments.values()].find((p) => p.provider === provider && p.intentRef === ref) ?? null)),
    insertPayment: (rec) => w("insertPayment", () => {
      if ([...payments.values()].some((p) => p.idempotencyKey === rec.idempotencyKey)) return { ok: false, conflict: true, detail: "duplicate idempotency key" };
      payments.set(rec.id, clone(rec));
      return ok;
    }),
    updatePayment: (id, patch) => w("updatePayment", () => {
      const p = payments.get(id);
      if (!p) return { ok: false, conflict: false, detail: "no payment" };
      const refused = disputeCheck(id, patch.state) ?? fence(p, patch);
      if (refused) return refused;
      payments.set(id, { ...p, ...clone(patch) });
      return ok;
    }),
    updatePaymentIfUnchanged: (id, held, patch) => w("updatePaymentIfUnchanged", () => {
      const p = payments.get(id);
      if (!p) return { ok: false, conflict: false, detail: "no payment" };
      if (!casMatches(p, held)) return { ok: false, conflict: true, detail: "payment changed since it was read" };
      const refused = disputeCheck(id, patch.state) ?? fence(p, patch);
      if (refused) return refused;
      payments.set(id, { ...p, ...clone(patch) });
      return ok;
    }),
    readDisputeEvidence: (id) => Promise.resolve(
      fails("readDisputeEvidence") ? { ok: false, detail: "readDisputeEvidence failed (injected)" }
        : payments.has(id) ? { ok: true, value: clone(disputeEvidence.get(id) ?? {}) }
          : { ok: false, detail: "no payment" }),
    // Without the journal, which this double does not join, and without Finance: a loss has only its first key here, and
    // posting it again replays.
    lossBooked: () => r("lossBooked", () => false),
    disputeSettledAt: () => r("disputeSettledAt", () => null),
    commitPayment: (id, held, { disputes, ...patch }, postings) => w("commitPayment", () => {
      const p = payments.get(id);
      if (!p || !casMatches(p, held)) return { ok: false, conflict: true, detail: "payment changed since it was read" };
      const before = disputeEvidence.get(id) ?? {}, after = disputes ?? before;
      const refused = disputeCheck(id, patch.state ?? p.state, after) ?? (canonicalJson(after) === canonicalJson(before) ? fence(p, patch) : null);
      if (refused) return refused;
      const booked: MemoryPrepared[] = [];
      for (const posting of postings as readonly MemoryPrepared[]) {
        // 4344's ptx_rab_chargeback_fence: a loss is booked only once the row accepts it.
        const lost = posting.planned.kind === "chargeback" ? Object.entries(after).find(([ref]) => posting.planned.key === `rabpay:${id}:dispute:${ref}:lost`)?.[1].accepted?.state === "lost" : true;
        const r = lost ? posting.book() : { ok: false as const, reason: "rejected", detail: "refused by ptx_rab_chargeback_fence (4344)" };
        if (!r.ok) { for (const x of booked) x.undo(); return { ok: false, conflict: false, detail: `${r.reason}: ${r.detail}` }; }
        if (!r.replayed) booked.push(posting);
      }
      payments.set(id, { ...p, ...clone(patch) });
      if (disputes) disputeEvidence.set(id, clone(disputes));
      return ok;
    }),
    // What a payout had counted is kept by the database alone (4394), and rabLossFindings.db.test.ts covers it there.
    listRefundFeesOwed: () => r("listRefundFeesOwed", () => []),
    listUncoveredLosses: (party, currency) => r("listUncoveredLosses", () =>
      clone([...payments.values()].filter((p) => p.recipientPartyId === party && p.amount.currency === currency && p.state === "reversed" && (p.lossAdjustmentMinor ?? 0) > 0))),
    releasedPayoutCredits: () => r("releasedPayoutCredits", () => [...payouts.values()].filter(payoutMayHaveLeft)),
    payoutBalance: (party, currency, exclude) => r("payoutBalance", () => {
      const committed = [...payouts.values()].filter(x => x.id !== exclude && x.recipientPartyId === party && x.currency === currency && payoutMayHaveLeft(x));
      let balance = -committed.reduce((sum, x) => sum + x.amountMinor, 0);
      for (const p of payments.values()) {
        if (p.recipientPartyId !== party || p.amount.currency !== currency) continue;
        const evidence = disputeEvidence.get(p.id) ?? {}, net = netForRecipientMinor(p) - lostMinor(evidence);
        const held = heldMinor(evidence, currency, net) + refundOwedMinor(p, [...refunds.values()].filter((x) => x.bookingPaymentId === p.id));
        balance += committed.some(x => x.id === p.payoutId) ? net - Math.min(held, Math.max(net, 0)) : Math.min(net, 0);
      }
      return balance;
    }),
    listUnpaidSucceededPayments: (partyId) => r("listUnpaidSucceededPayments", () =>
      clone([...payments.values()].filter((p) => p.payoutId === null && (partyId === null || p.recipientPartyId === partyId) && (p.state === "succeeded" || p.state === "partially_refunded" || p.state === "disputed" || p.state === "reversed")))),
    movePaymentToPayout: (held, payoutId, updatedAt) => w("movePaymentToPayout", () => {
      const p = payments.get(held.id);
      if (!p || !casMatches(p, held) || p.payoutId !== held.payoutId) return { ok: false, conflict: true, detail: "payment changed since it was read" };
      payments.set(p.id, { ...p, payoutId, updatedAt });
      return ok;
    }),
    releasePayoutPayments: (payoutId, updatedAt) => w("releasePayoutPayments", () => {
      for (const [id, p] of payments) if (p.payoutId === payoutId) payments.set(id, { ...p, payoutId: null, updatedAt });
      return ok;
    }),
    listPaymentsForPayout: (payoutId) => r("listPaymentsForPayout", () => clone([...payments.values()].filter((p) => p.payoutId === payoutId))),

    insertRefund: (rec) => w("insertRefund", () => {
      if ([...refunds.values()].some((x) => x.idempotencyKey === rec.idempotencyKey)) return { ok: false, conflict: true, detail: "duplicate idempotency key" };
      refunds.set(rec.id, clone(rec));
      return ok;
    }),
    findRefundByRef: (provider, ref) => r("findRefundByRef", () => clone([...refunds.values()].find((x) => x.provider === provider && x.refundRef === ref) ?? null)),
    updateRefund: (id, patch, held) => w("updateRefund", () => {
      const x = refunds.get(id);
      if (!x) return { ok: false, conflict: held !== undefined, detail: "no refund" };
      if (held && (!held.states.includes(x.state) || (held.refundRef === null && x.refundRef !== null) || (held.updatedAt !== undefined && x.updatedAt !== held.updatedAt))) {
        return { ok: false, conflict: true, detail: "refund changed" };
      }
      refunds.set(id, { ...x, updatedAt: new Date().toISOString(), ...clone(patch) });
      return ok;
    }),
    // Without the journal, which this double does not join: rab_refund_covered (4393) also asks whether the Buddy's account has it.
    refundCovered: (id, _refund, minor) => r("refundCovered", () => {
      const p = payments.get(id);
      return p !== undefined && minor > 0 && minor <= refundOwedMinor(p, [...refunds.values()].filter((x) => x.bookingPaymentId === id));
    }),
    listRefundsForPayment: (id) => r("listRefundsForPayment", () => clone([...refunds.values()].filter((x) => x.bookingPaymentId === id))),

    payoutReported: () => w("payoutReported", () => ok), // without the proof that 4394 asks for
    insertPayout: (rec) => w("insertPayout", () => {
      if ([...payouts.values()].some((x) => x.idempotencyKey === rec.idempotencyKey)) return { ok: false, conflict: true, detail: "duplicate idempotency key" };
      payouts.set(rec.id, clone(rec));
      return ok;
    }),
    getPayout: (id) => r("getPayout", () => clone(payouts.get(id) ?? null)),
    findPayoutByRef: (_provider, ref) => r("findPayoutByRef", () => clone([...payouts.values()].find((x) => x.payoutRef === ref) ?? null)),
    findPayoutByKey: (key) => r("findPayoutByKey", () => clone([...payouts.values()].find((x) => x.idempotencyKey === key) ?? null)),
    transitionPayout: (id, from: readonly MonthlyPayoutState[], patch, expect) => w("transitionPayout", () => {
      const x = payouts.get(id);
      if (!x) return { ok: false, conflict: false, detail: "no payout" };
      if (!from.includes(x.state)) return { ok: false, conflict: true, detail: `state is ${x.state}` };
      if (expect && x.failureCode !== expect.failureCode) return { ok: false, conflict: true, detail: `marker is ${x.failureCode}` };
      if (expect?.updatedAt !== undefined && x.updatedAt !== expect.updatedAt) return { ok: false, conflict: true, detail: `updated at ${x.updatedAt}` };
      payouts.set(id, { ...x, ...clone(patch) });
      return ok;
    }),

    recordWebhookEvent: (provider, id) => r("recordWebhookEvent", () => {
      const k = `${provider}:${id}`;
      const e = events.get(k);
      if (!e) events.set(k, { processed: null });
      return { alreadyProcessed: e?.processed != null };
    }),
    markWebhookEventProcessed: (provider, id, outcome) => w("markWebhookEventProcessed", () => {
      events.set(`${provider}:${id}`, { processed: outcome });
      return ok;
    }),
  };
  return store;
}

export interface MemoryLedger extends PaymentLedgerPort {
  readonly postings: Map<string, LedgerPosting>;
  /** How many post() calls replayed an existing key with identical content. */
  readonly replays: () => number;
  setAvailable(available: boolean): void;
  /** Σ entries per (account, party, currency). Processor and platform accounts have party null. */
  balance(account: string, partyId: string | null, currency: string): number;
}

/** What `prepare` hands to the memory store in place of the journal's own JSON. */
interface MemoryPrepared extends PreparedPosting {
  readonly planned: LedgerPosting;
  readonly book: () => LedgerPostResult;
  readonly undo: () => void;
}

export function createMemoryLedger(): MemoryLedger {
  const postings = new Map<string, LedgerPosting>();
  let available = true;
  let replays = 0;
  const unavailable = { ok: false, reason: "ledger_unavailable", detail: "ledger off (test)" } as const;
  const book = (p: LedgerPosting): LedgerPostResult => {
    if (p.entries.length < 2 || p.entries.some((e) => e.amountMinor === 0 || !Number.isSafeInteger(e.amountMinor))) return { ok: false, reason: "rejected", detail: "a posting needs ≥2 non-zero integer entries" };
    if (p.entries.reduce((n, e) => n + e.amountMinor, 0) !== 0) return { ok: false, reason: "unbalanced", detail: "entries do not sum to zero" };
    const held = postings.get(p.key);
    if (held) {
      if (canonicalJson(held.entries) === canonicalJson(p.entries) && held.currency === p.currency) { replays += 1; return { ok: true, replayed: true }; }
      return { ok: false, reason: "idempotency_conflict", detail: "same key, different content" };
    }
    postings.set(p.key, JSON.parse(JSON.stringify(p)));
    return { ok: true, replayed: false };
  };
  return {
    postings,
    replays: () => replays,
    setAvailable(a) { available = a; },
    balance(account, party, currency) {
      let n = 0;
      for (const p of postings.values()) {
        if (p.currency !== currency) continue;
        for (const e of p.entries) if (e.account === account && e.partyId === party) n += e.amountMinor;
      }
      return n;
    },
    booked: async (key) => available ? { ok: true, value: postings.has(key) } : { ok: false },
    async post(p) { return available ? book(p) : unavailable; },
    async prepare(p) {
      if (!available) return unavailable;
      return { ok: true, posting: { planned: p, book: () => book(p), undo: () => { postings.delete(p.key); } } satisfies MemoryPrepared };
    },
  };
}

/** The same books, which also know when each entry was booked (`now`), so that they can say when a payment was first taken. */
export function withCaptureTimes(ledger: MemoryLedger, now: () => Date): MemoryLedger {
  const bookedAt = new Map<string, string>(), set = ledger.postings.set.bind(ledger.postings);
  ledger.postings.set = (key, posting) => { bookedAt.set(key, now().toISOString()); return set(key, posting); };
  return {
    ...ledger,
    async firstCapture(p) {
      if (!(await ledger.booked!("any")).ok) return { ok: false };
      const first = [...ledger.postings.values()].filter((x) => x.key.startsWith(captureKeys(p.id))).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))[0];
      return { ok: true, value: first ? { takenAt: first.occurredAt, bookedAt: bookedAt.get(first.key)! } : null };
    },
  };
}
