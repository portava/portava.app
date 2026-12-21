/**
 * Dispute evidence for one Buddy payment (migration 4344).
 *
 * WHY IT EXISTS. The webhook receipt stops a repeat of ONE processed event id.
 * An older dispute event carries its own id, so it is not a repeat: before
 * 4344 the dispute event that arrived LAST set the payment's state, and a
 * closure delivered before its opening ended `disputed`. The payment row now
 * holds, per provider dispute reference, the facts this platform ACCEPTED and
 * the latest report that contradicted them. Each dispute is ordered on its own
 * by the payment fold's rule (compareDisputeReports: time, then open before
 * closed); two disputes are never ordered against each other.
 *
 * PER DISPUTE
 *   nothing accepted yet     the report is accepted, unless it cannot be: another
 *                            currency than the charge, more than the charge, or a
 *                            loss that with the other losses exceeds the charge
 *   an open one is held      a strictly later report replaces it; an older or
 *                            identical one is stale
 *   a closed one is held     it is final. An older or same-instant opening and the
 *                            same outcome restated are stale. Anything else (the
 *                            other outcome, another amount or currency, an opening
 *                            reported AFTER the close) is held for reconciliation
 *                            by a person and changes nothing booked.
 * PER PAYMENT (stateWithDisputes; 4344's CHECK enforces the first two lines for
 * every writer, and its fence refuses any dispute write, or chargeback, without
 * the evidence for it, so a worker that ignores the evidence can decide nothing)
 *   any accepted loss        `reversed`, and that loss owes one chargeback
 *   any open or held one     `disputed`, so payout planning checks its held amount
 *   otherwise                the money state from the payment's own counters: a
 *                            won dispute after a refund restores neither credit
 *                            nor payout eligibility
 * Who bears a loss, and how much of a charge an open dispute holds, is in
 * lossShare.ts. A held contradiction is settled by a Finance operator from the
 * provider's own answer (disputeReconciliation.ts).
 */
import type { DisputeSnapshot, DisputeState, UnreadableDispute } from "../PaymentProvider.js";
import { compareDisputeReports } from "../paymentEventFold.js";
import type { BookingPaymentRecord, BookingPaymentState } from "./model.js";

/** What one report says about a dispute. No reason code, evidence, intent, recipient or raw event is kept. */
export interface DisputeFacts {
  readonly state: DisputeState;
  readonly amountMinor: number;
  readonly currency: string;
  readonly updatedAt: string;
}

/**
 * Why a report is held. `state_moved` is written by 4344's replay alone: while 4344 was rolled back a worker that keeps
 * no evidence moved the payment's state, and what it was told is not on record, so the entry restates its own facts.
 * `unreadable` (4393): the report could not be read in full. What it did not say is null, and the whole charge is held.
 */
export type ReconcileReason = "outcome_changed" | "amount_changed" | "currency_differs" | "reopened_after_close" | "exceeds_charge" | "state_moved";
export type UnreadFacts = { readonly [K in Exclude<keyof DisputeFacts, "updatedAt">]: DisputeFacts[K] | null } & Pick<DisputeFacts, "updatedAt">;

export interface HeldDispute {
  /** The facts this platform acted on; null while no report could be accepted. */
  readonly accepted: DisputeFacts | null;
  /** The latest report that contradicted `accepted` or could not be accepted. Cleared by a person, never by a delivery. */
  readonly reconcile: (DisputeFacts & { readonly reason: ReconcileReason }) | (UnreadFacts & { readonly reason: "unreadable" }) | null;
}

/** Keyed by the provider's dispute reference. */
export type DisputeEvidence = Readonly<Record<string, HeldDispute>>;

export type DisputeDecision =
  | { readonly kind: "stale" }
  | { readonly kind: "accept" | "reconcile"; readonly evidence: DisputeEvidence };

const STALE: DisputeDecision = Object.freeze({ kind: "stale" });
const CLOSED: ReadonlySet<string> = new Set(["won", "lost"]);
const STATES: ReadonlySet<string> = new Set(["needs_response", "under_review", "won", "lost"]);
const REASONS: ReadonlySet<string> = new Set(["outcome_changed", "amount_changed", "currency_differs", "reopened_after_close", "exceeds_charge", "state_moved"]);

export function factsOf(s: DisputeSnapshot): DisputeFacts {
  return { state: s.state, amountMinor: s.amount.amountMinor, currency: s.amount.currency, updatedAt: s.updatedAt };
}

/** The held entry for `ref`, never one inherited from Object.prototype. */
export function heldDispute(evidence: DisputeEvidence, ref: string): HeldDispute | null {
  return Object.prototype.hasOwnProperty.call(evidence, ref) ? evidence[ref] ?? null : null;
}

const sameFacts = (a: UnreadFacts, b: UnreadFacts): boolean =>
  a.state === b.state && a.amountMinor === b.amountMinor && a.currency === b.currency && Date.parse(a.updatedAt) === Date.parse(b.updatedAt);

/** Why a report cannot be accepted against this charge, or null. */
function insufficient(evidence: DisputeEvidence, ref: string, f: DisputeFacts, charge: Pick<BookingPaymentRecord, "amount">): ReconcileReason | null {
  if (f.currency !== charge.amount.currency) return "currency_differs";
  if (f.amountMinor > charge.amount.amountMinor) return "exceeds_charge";
  if (f.state === "lost") {
    let others = 0;
    for (const [k, e] of Object.entries(evidence)) if (k !== ref && e.accepted?.state === "lost") others += e.accepted.amountMinor;
    if (others + f.amountMinor > charge.amount.amountMinor) return "exceeds_charge";
  }
  return null;
}

/** What one dispute report does to the evidence. Pure: the caller writes the result with a compare-and-set. */
export function decideDispute(evidence: DisputeEvidence, snap: DisputeSnapshot, charge: Pick<BookingPaymentRecord, "amount">): DisputeDecision {
  const ref = snap.disputeRef;
  const f = factsOf(snap);
  const held = heldDispute(evidence, ref);
  const acc = held?.accepted ?? null;
  const next = (entry: HeldDispute): DisputeEvidence => ({ ...evidence, [ref]: entry });
  const hold = (reason: ReconcileReason): DisputeDecision => {
    if (held?.reconcile?.reason === "unreadable") return STALE; // all of the charge is held already, until Finance has asked the provider
    const r = { ...f, reason };
    if (held?.reconcile && held.reconcile.reason === reason && sameFacts(held.reconcile, r)) return STALE; // the same contradiction again: already held
    return { kind: "reconcile", evidence: next({ accepted: acc, reconcile: r }) };
  };
  if (acc !== null && CLOSED.has(acc.state)) {
    if (f.state === acc.state && f.amountMinor === acc.amountMinor && f.currency === acc.currency) return STALE;
    if (!CLOSED.has(f.state)) return compareDisputeReports(acc, f) > 0 ? hold("reopened_after_close") : STALE;
    return hold(f.state !== acc.state ? "outcome_changed" : f.currency !== acc.currency ? "currency_differs" : "amount_changed");
  }
  const order = acc === null ? 1 : compareDisputeReports(acc, f);
  if (order <= 0 && !CLOSED.has(f.state)) return STALE; // an older or identical open report
  const why = insufficient(evidence, ref, f, charge);
  if (why) return hold(why);
  if (acc !== null && order < 0) {
    // A closure timed BEFORE the open report held: the close is final, so the held report is the contradiction.
    // Either arrival order ends here: the closure accepted, the later open report held for a person.
    return { kind: "reconcile", evidence: next({ accepted: f, reconcile: held?.reconcile?.reason === "unreadable" ? held.reconcile : { ...acc, reason: "reopened_after_close" } }) };
  }
  return { kind: "accept", evidence: next({ accepted: f, reconcile: held?.reconcile ?? null }) };
}

/**
 * A report that could not be read in full. It is held for Finance with what it did say, whatever else is on record: it is
 * never taken for a win, and no amount is made up. One from before the report accepted last says nothing new.
 */
export function holdUnreadable(evidence: DisputeEvidence, report: UnreadableDispute): DisputeDecision {
  const held = heldDispute(evidence, report.disputeRef), at = Date.parse(report.updatedAt);
  if (held?.accepted && at < Date.parse(held.accepted.updatedAt)) return STALE;
  if (held?.reconcile?.reason === "unreadable" && at <= Date.parse(held.reconcile.updatedAt)) return STALE;
  const { state, amountMinor, currency, updatedAt } = report;
  return { kind: "reconcile", evidence: { ...evidence, [report.disputeRef]: { accepted: held?.accepted ?? null, reconcile: { state, amountMinor, currency, updatedAt, reason: "unreadable" } } } };
}

const isLost = (e: HeldDispute): boolean => e.accepted?.state === "lost";
const isHeld = (e: HeldDispute): boolean => e.reconcile !== null || (e.accepted !== null && !CLOSED.has(e.accepted.state));

/** The money state from the payment's own counters, as stateFromIntent reads a succeeded intent. */
function moneyState(p: Pick<BookingPaymentRecord, "amountCapturedMinor" | "amountRefundedMinor">): BookingPaymentState {
  if (p.amountCapturedMinor <= 0) return "processing"; // the dispute arrived before the capture did; the intent event settles it
  if (p.amountRefundedMinor <= 0) return "succeeded";
  return p.amountRefundedMinor >= p.amountCapturedMinor ? "refunded" : "partially_refunded";
}

/** The payment's state once `evidence` is held. */
export function stateWithDisputes(
  payment: Pick<BookingPaymentRecord, "state" | "amountCapturedMinor" | "amountRefundedMinor">,
  evidence: DisputeEvidence,
): BookingPaymentState {
  const entries = Object.values(evidence);
  if (entries.some(isLost)) return "reversed";
  // A loss booked before 4344 has no evidence until the replay seeds it from the journal: never un-reverse without it.
  if (payment.state === "reversed") return "reversed";
  if (entries.some(isHeld)) return "disputed";
  return payment.state === "disputed" ? moneyState(payment) : payment.state;
}

/** The evidence once the provider's closing answer settles `ref`, as rab_settle_dispute (4393) works it out. A loss already booked for the same amount keeps the time it was booked with. */
export function settledEvidence(evidence: DisputeEvidence, ref: string, said: DisputeFacts): DisputeEvidence {
  const was = heldDispute(evidence, ref)?.accepted ?? null;
  return { ...evidence, [ref]: { accepted: was?.state === "lost" && said.state === "lost" && was.amountMinor === said.amountMinor ? was : said, reconcile: null } };
}

/** The state that evidence leaves. Unlike a delivery, a settled dispute may take a loss back. */
export function settledState(payment: Pick<BookingPaymentRecord, "amountCapturedMinor" | "amountRefundedMinor">, evidence: DisputeEvidence): BookingPaymentState {
  const entries = Object.values(evidence);
  return entries.some(isLost) ? "reversed" : entries.some(isHeld) ? "disputed" : moneyState(payment);
}

/**
 * The TS twin of 4344's rbbp_dispute_fence for a write that leaves the evidence as it is: the payment may not enter or
 * leave a dispute, and a write of nothing but a dispute report's state (the worker before 4344) is refused even when the
 * state does not move. `onlyState`: the write changes nothing but the state and its timestamp.
 */
export function stateMoveNeedsEvidence(from: string, to: string, onlyState: boolean): boolean {
  const dispute = (s: string): boolean => s === "disputed" || s === "reversed";
  return (from !== to && (dispute(from) || dispute(to))) || (onlyState && (dispute(to) || to === "succeeded" || to === "partially_refunded"));
}

/** The TS twin of 4344's rbbp_dispute_state CHECK: a state no writer may set while `evidence` is held. */
export function evidenceAllowsState(state: string, evidence: DisputeEvidence): boolean {
  const entries = Object.values(evidence);
  if (entries.some(isLost)) return state === "reversed";
  if (entries.some(isHeld)) return state === "disputed" || state === "reversed";
  return true;
}

function parseUnread(v: unknown): UnreadFacts | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { state, amountMinor, currency } = v as Record<string, unknown>;
  // What is there has to be a fact like any other. What is not there is null, never left out.
  const known = parseFacts({ ...v, state: state === null ? "lost" : state, amountMinor: amountMinor === null ? 0 : amountMinor, currency: currency === null ? "USD" : currency });
  return known && { state: state === null ? null : known.state, amountMinor: amountMinor === null ? null : known.amountMinor, currency: currency === null ? null : known.currency, updatedAt: known.updatedAt };
}

function parseFacts(v: unknown): DisputeFacts | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const { state, amountMinor, currency, updatedAt } = o;
  if (typeof state !== "string" || !STATES.has(state)) return undefined;
  if (typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor) || amountMinor < 0) return undefined;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return undefined;
  if (typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt))) return undefined;
  return { state: state as DisputeState, amountMinor, currency, updatedAt };
}

/** The stored column read back, or null when it is not exactly the shape 4344's CHECK admits (fail closed). */
export function parseDisputeEvidence(raw: unknown): DisputeEvidence | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Array<[string, HeldDispute]> = [];
  for (const [ref, v] of Object.entries(raw)) {
    if (ref.length < 1 || ref.length > 255 || typeof v !== "object" || v === null || Array.isArray(v)) return null;
    const e = v as Record<string, unknown>;
    const accepted = e["accepted"] === null ? null : parseFacts(e["accepted"]);
    if (accepted === undefined) return null;
    let reconcile: HeldDispute["reconcile"] = null;
    if (e["reconcile"] !== null) {
      const f = parseFacts(e["reconcile"]);
      const reason = (e["reconcile"] as Record<string, unknown> | undefined)?.["reason"], unread = reason === "unreadable" ? parseUnread(e["reconcile"]) : undefined;
      if (unread) reconcile = { ...unread, reason: "unreadable" };
      else if (!f || typeof reason !== "string" || !REASONS.has(reason)) return null;
      else reconcile = { ...f, reason: reason as ReconcileReason };
    }
    if (accepted === null && reconcile === null) return null;
    out.push([ref, { accepted, reconcile }]);
  }
  return Object.fromEntries(out); // own data properties only, whatever a reference is called
}

/** Exactly the fields 4344 stores, whatever else an object carries. */
export function projectDisputeEvidence(e: DisputeEvidence): Record<string, unknown> {
  const facts = (f: UnreadFacts) => ({ state: f.state, amountMinor: f.amountMinor, currency: f.currency, updatedAt: f.updatedAt });
  return Object.fromEntries(Object.entries(e).map(([ref, d]) => [ref, {
    accepted: d.accepted ? facts(d.accepted) : null,
    reconcile: d.reconcile ? { ...facts(d.reconcile), reason: d.reconcile.reason } : null,
  }]));
}
