/**
 * changeAccounting — what a change to a confirmed Buddy booking does to its money (owner, 2026-12-22).
 *
 * The booking side decides that a change happened and who agreed to it. It hands over INSTRUCTIONS. This file works out the
 * money from them and from the charges. It sends nothing, stores nothing and reads no clock.
 *
 *   price reduced     the difference to the price in force goes back, with the tax on it. The tip stays. Portava returns its
 *                     commission on the difference.
 *   price increased   the traveller agreed to it, and one further charge pays for the difference to the price that was paid
 *                     for. That charge is explained. Any other further charge is not.
 *   cancelled         a change that the traveller did not accept, or did not answer: everything goes back, the tip too.
 *   partly delivered  the traveller still gets everything back. The Buddy keeps what the delivered service would have
 *                     earned, and Portava bears it. How much was delivered is Finance's decision and never assumed.
 *
 * PRICE BANDS. Each charge paid for a band of the service price: the first one from 0 to the price at checkout, a further
 * one from there to the price of its increase. A reduction takes from the top, so from the newest charge
 * first. Every charge was quoted by itself, so its tax and commission are those of its own band, and a reduction gives back
 * the difference between the band before and after it. Many small changes therefore give back exactly what one large change
 * would, to the minor unit.
 *
 * ONE CHANGE, ONE AMOUNT. What a change gives back depends only on the prices before and after it. It does not depend on
 * whether an earlier refund has arrived, failed or is still on its way: that one stays owed under its own change.
 *
 * A CHARGE COUNTS FROM WHEN IT WAS MADE. It has to be for exactly what was outstanding then: the last agreed price less what
 * was paid for. A change that was agreed while the charge was on its way comes after it, and lowers or raises the price from
 * there. Where two charges were taken for one place, everything is held, whichever of them the change made pointless and
 * also after one of them went back: only Finance decides that a charge counts for nothing (duplicateDecisions.ts).
 *
 * WHAT DOES NOT ADD UP IS HELD. An instruction is checked and not trusted. A gap in the prices, a missing consent, a charge
 * nobody can explain or a tax rule that changed gives `held` with a reason, and never a guess. A full refund needs none of
 * that: whatever was taken goes back, so nothing that is unclear about the price keeps the traveller waiting for it.
 */
import type { TaxProvider } from "../TaxProvider.js";
import { commissionMinor } from "./commissionPolicy.js";
import type { LedgerPosting } from "./ledgerPostings.js";
import type { BookingPaymentRecord } from "./model.js";
import { CLOCKS_MS } from "./refundAttempts.js";

export type ChangeParty = "buddy" | "platform" | "traveller";

/** One agreed change, as the booking side hands it over. It is a fixed record: sent again, it says the same. */
export interface AdjustmentInstruction {
  /** Names the decision. One refund, or one further charge, belongs to it. */
  readonly changeId: string;
  readonly bookingId: string;
  /** Rises with every agreed change of the booking. */
  readonly revision: number;
  readonly kind: "price_reduced" | "price_increased" | "cancelled";
  /** Only for `cancelled`: declined, or not answered in time. Both give the same refund. */
  readonly cause: "material_change_declined" | "reconfirmation_expired" | null;
  /** Whose change it is by now. */
  readonly initiator: ChangeParty;
  /**
   * Only for `cancelled`: who had imposed what the traveller declined, where that is not the initiator. A traveller who cancels after the
   * Buddy or Portava changed their own request and took that back still gets everything (owner, 2026-12-22).
   */
  readonly imposedBy?: "buddy" | "platform";
  /** The service price that was agreed before this change, without tax and tip. */
  readonly previousServiceMinor: number;
  /** The service price agreed by it. The previous one again for `cancelled`. */
  readonly revisedServiceMinor: number;
  readonly currency: string;
  /** Who agreed, and to which revision. Null when nobody had to, or nobody did. */
  readonly consent: { readonly party: "buddy" | "traveller"; readonly revision: number } | null;
  /** Had the service begun when this was decided? */
  readonly delivery: "not_started" | "started" | "unknown";
  readonly decidedAt: string;
}

/** Ties a further charge to the change that was decided last when it was made: its price is what the charge pays up to. */
export interface SupplementLink {
  readonly paymentId: string;
  readonly changeId: string;
  /** When the traveller agreed to this charge, by the clock that dates the changes. A payment's own date is another server's. */
  readonly agreedAt?: string;
}

/** Finance's decision on what was delivered, with what it rests on. */
export interface DeliveryDecision {
  readonly changeId: string;
  /** The part of the service price in force that was delivered. 0 is a decision too. */
  readonly deliveredServiceMinor: number;
  readonly basis: "verified_time" | "accepted_milestones" | "agreed_handoff" | "finance_evidence";
  readonly reference: string;
  /** Misconduct or deliberate non-performance is under review: nothing is kept for the Buddy until that ends. */
  readonly conductReview: boolean;
}

export type HeldReason =
  /** These two pass by themselves. For all others a person has to look. */
  | "payment_open"
  | "tax_unavailable"
  /** The tax provider will not answer this question, however often it is asked: no such market, or an amount it does not take. */
  | "tax_not_answered"
  | "instruction_changed"
  | "instruction_invalid"
  | "revision_conflict"
  | "price_chain_broken"
  | "consent_missing"
  | "changed_after_cancellation"
  | "unexplained_charge"
  /** Nothing was paid for this booking yet, so nothing can be said about a further charge. */
  | "not_paid"
  /** All of a payment went back for something else than a lower price, and the booking is not cancelled. */
  | "payment_gone_back"
  /** Finance had settled a second payment, and what that rested on is not so any more. */
  | "duplicate_reopened"
  | "charge_terms_differ"
  | "charge_disputed"
  | "other_refund_on_charge"
  /** A refund of the whole charge lacks what the traveller had twice and returned (confirmedTransfers.ts). */
  | "refund_incomplete"
  | "tax_rules_changed"
  | "delivery_unknown"
  | "delivery_review_required"
  | "delivered_in_full"
  | "conduct_review"
  | "recorded_differs";

export interface Held {
  readonly ok: false;
  readonly reason: HeldReason;
  readonly detail: string;
}
export type Checked<T> = { readonly ok: true; readonly value: T } | Held;
const held = (reason: HeldReason, detail: string): Held => ({ ok: false, reason, detail });
const fine = <T>(value: T): Checked<T> => ({ ok: true, value });

export const waitsByItself = (reason: HeldReason): boolean => reason === "payment_open" || reason === "tax_unavailable";

export type ChargeForChange = Pick<BookingPaymentRecord, "id" | "bookingId" | "attemptNo" | "state" | "amount" | "components" | "platformFee" | "commissionBps" | "buyerMarket" | "sellerMarket" |
  "amountCapturedMinor" | "amountRefundedMinor" | "createdAt">;

/** What goes back on one charge for one change, by component. `refundMinor` is service + tax + tip. */
export interface AdjustmentPart {
  readonly changeId: string;
  readonly paymentId: string;
  readonly serviceMinor: number;
  readonly taxMinor: number;
  readonly tipMinor: number;
  readonly refundMinor: number;
  /** What Portava returns of its own fee with it: its commission, and the tax where Portava is the one that remits it. */
  readonly commissionMinor: number;
  readonly platformTaxMinor: number;
}

const money = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const same = (a: AdjustmentInstruction, b: AdjustmentInstruction): boolean =>
  (["changeId", "bookingId", "revision", "kind", "cause", "initiator", "previousServiceMinor", "revisedServiceMinor", "currency", "delivery", "imposedBy"] as const).every((k) => a[k] === b[k]) &&
  a.consent?.party === b.consent?.party && a.consent?.revision === b.consent?.revision && Date.parse(a.decidedAt) === Date.parse(b.decidedAt);

const imposer = (i: AdjustmentInstruction): ChangeParty => i.imposedBy ?? i.initiator;

/** What is wrong with one instruction, looked at alone. */
function flaw(i: AdjustmentInstruction, bookingId: string, currency: string | null): Held | null {
  const bad = (detail: string) => held("instruction_invalid", `${i.changeId}: ${detail}`);
  if (!i.changeId || i.bookingId !== bookingId) return bad("it belongs to another booking");
  if (!Number.isSafeInteger(i.revision) || i.revision < 1 || !Number.isFinite(Date.parse(i.decidedAt))) return bad("it has no revision or time");
  if (!money(i.previousServiceMinor) || !money(i.revisedServiceMinor)) return bad("a price is not a whole number of minor units");
  if (!/^[A-Z]{3}$/.test(i.currency) || (currency !== null && i.currency !== currency)) return bad("the currency differs from the charge");
  const agreed = (party: "buddy" | "traveller") => i.consent?.party === party && i.consent.revision === i.revision;
  switch (i.kind) {
    case "price_reduced":
      if (i.cause !== null || i.revisedServiceMinor >= i.previousServiceMinor) return bad("a reduction has to lower the price");
      // It lowers what the Buddy earns: only the Buddy can do that alone.
      return i.initiator === "buddy" || agreed("buddy") ? null : held("consent_missing", `${i.changeId}: the Buddy did not agree to this lower price`);
    case "price_increased":
      if (i.cause !== null || i.revisedServiceMinor <= i.previousServiceMinor) return bad("an increase has to raise the price");
      return agreed("traveller") ? null : held("consent_missing", `${i.changeId}: the traveller did not agree to this higher price`);
    case "cancelled":
      if (i.cause === null || i.revisedServiceMinor !== i.previousServiceMinor) return bad("a cancellation names its cause and leaves the price");
      return imposer(i) === "traveller" ? bad("declining the traveller's own request restores the booking and refunds nothing") : null;
    default:
      return bad("unknown kind of change");
  }
}

/** The instructions in order, each once. The same one delivered twice counts once; another one under its name is held. */
export function readInstructions(all: readonly AdjustmentInstruction[], bookingId: string, currency: string | null): Checked<readonly AdjustmentInstruction[]> {
  const byId = new Map<string, AdjustmentInstruction>();
  for (const i of all) {
    const known = byId.get(i.changeId);
    if (known && !same(known, i)) return held("instruction_changed", `${i.changeId} was handed over twice with different terms`);
    const wrong = flaw(i, bookingId, currency);
    if (wrong) return wrong;
    byId.set(i.changeId, i);
  }
  const list = [...byId.values()].sort((a, b) => a.revision - b.revision);
  for (const [n, i] of list.entries()) {
    const before = list[n - 1];
    if (before && Date.parse(before.decidedAt) > Date.parse(i.decidedAt)) return held("revision_conflict", `${i.changeId} was decided before ${before.changeId} and has the later revision`);
    if (before?.revision === i.revision) return held("revision_conflict", `${before.changeId} and ${i.changeId} both claim revision ${i.revision}`);
    if (before?.kind === "cancelled") return held("changed_after_cancellation", `${i.changeId} came after the booking was cancelled`);
  }
  return fine(list);
}

/** The part of the service price that a charge still pays for: above `lowMinor`, up to `topMinor`. */
interface Band {
  readonly charge: ChargeForChange;
  readonly lowMinor: number;
  readonly topMinor: number;
}
interface Cut {
  readonly changeId: string;
  readonly charge: ChargeForChange;
  readonly fromMinor: number;
  readonly toMinor: number;
}
export interface PriceWalk {
  /** The service price in force and paid for. */
  readonly priceMinor: number;
  readonly bands: readonly Band[];
  readonly cuts: readonly Cut[];
  /** The service price agreed last, paid for or not. */
  readonly agreedMinor: number;
  /** What the traveller agreed to and has not paid. It is not in force. */
  readonly outstanding: Outstanding | null;
}
/** The one further charge that may be made now: `serviceMinor` is `agreedServiceMinor` less `paidServiceMinor`. */
export interface Outstanding {
  /** The change that was decided last. The charge is tied to it, also where it lowered a price that was accepted and not paid. */
  readonly changeId: string;
  readonly paidServiceMinor: number;
  readonly agreedServiceMinor: number;
  readonly serviceMinor: number;
}
export interface ChangeInput {
  readonly bookingId: string;
  readonly charges: readonly ChargeForChange[];
  readonly instructions: readonly AdjustmentInstruction[];
  readonly links: readonly SupplementLink[];
  /** Charges that count for nothing, by Finance's decision. That their money went back does not say so by itself. */
  readonly settled: readonly string[];
  /** Charges that Finance settled, and that are not settled any more. Nothing is worked out from such a booking. */
  readonly reopened: readonly string[];
  /** Can a payment attempt of the booking still go through? */
  readonly open: boolean;
}

/** The charges that took money and count for something, in the order in which they were made. */
const counting = (charges: readonly ChargeForChange[], settled: readonly string[]): readonly ChargeForChange[] =>
  charges.filter((c) => c.amountCapturedMinor > 0 && !settled.includes(c.id)).sort((a, b) => a.attemptNo - b.attemptNo);

const reopened = (input: Pick<ChangeInput, "reopened">): Held | null =>
  input.reopened.length > 0 ? held("duplicate_reopened", `${input.reopened.join(" and ")}: Finance decided that this payment counts for nothing, and that has to be decided again`) : null;

interface Followed extends PriceWalk {
  /** Up to which change each further charge pays. */
  readonly supplements: ReadonlyMap<string, AdjustmentInstruction | null>;
  readonly broken: Held | null;
}

/**
 * After which revision was the first charge made? 0: before all of them. Its date is of a server's clock and those of the changes
 * are of the database's, so near a change they do not say which came first. The price it was charged does: the order moves by no
 * more than the clocks may be apart, and only where exactly one place fits that price.
 */
function paidAfter(first: ChargeForChange, all: readonly AdjustmentInstruction[]): number {
  const paidAt = Date.parse(first.createdAt), list = [...all].sort((a, b) => a.revision - b.revision), at = (n: number) => Date.parse(list[n]!.decidedAt);
  const price = (n: number) => (n > 0 ? list[n - 1]!.revisedServiceMinor : list[0]?.previousServiceMinor ?? first.components.serviceMinor);
  const byClock = list.filter((i) => Date.parse(i.decidedAt) <= paidAt).length, place = (n: number) => (n > 0 ? list[n - 1]!.revision : 0);
  if (price(byClock) === first.components.serviceMinor) return place(byClock);
  const fits = Array.from({ length: list.length + 1 }, (_, n) => n).filter((n) => price(n) === first.components.serviceMinor && (n === 0 || at(n - 1) <= paidAt + CLOCKS_MS) && (n === list.length || at(n) >= paidAt - CLOCKS_MS));
  return place(fits.length === 1 ? fits[0]! : byClock);
}

/** Go through the changes and the further charges in the order in which they came, from the first charge on. */
function follow(first: ChargeForChange, startMinor: number, all: readonly AdjustmentInstruction[], extras: readonly ChargeForChange[], links: readonly SupplementLink[]): Followed {
  const at = (c: ChargeForChange) => Date.parse(links.find((l) => l.paymentId === c.id)?.agreedAt ?? c.createdAt), supplements = new Map<string, AdjustmentInstruction | null>();
  let priceMinor = startMinor, agreedMinor = startMinor, last: AdjustmentInstruction | null = null, broken: Held | null = null;
  const bands: Band[] = [{ charge: first, lowMinor: 0, topMinor: startMinor }], cuts: Cut[] = [];

  // The chain of agreed prices has to hold: a gap in it means that a change is missing. An increase that was not paid may be
  // counted in it or not, since both name one price for certain. Money counts from the price that was paid for.
  const change = (i: AdjustmentInstruction): void => {
    if (i.previousServiceMinor !== agreedMinor && i.previousServiceMinor !== priceMinor) broken ??= held("price_chain_broken", `${i.changeId} starts from ${i.previousServiceMinor}, and the agreed price is ${agreedMinor}`);
    agreedMinor = i.revisedServiceMinor; last = i;
    if (agreedMinor >= priceMinor) return; // the higher price is in force only once it is paid
    for (let n = bands.length - 1; n >= 0; n--) {
      const b = bands[n]!, to = Math.max(b.lowMinor, Math.min(b.topMinor, agreedMinor));
      if (to === b.topMinor) continue;
      cuts.push({ changeId: i.changeId, charge: b.charge, fromMinor: b.topMinor, toMinor: to });
      bands[n] = { ...b, topMinor: to };
    }
    priceMinor = agreedMinor;
  };
  const extra = (c: ChargeForChange): void => {
    supplements.set(c.id, null);
    const own = links.filter((l) => l.paymentId === c.id), i = last, fromMinor = agreedMinor - c.components.serviceMinor;
    if (!i || own.length === 0 || own.some((l) => l.changeId !== i.changeId) || c.bookingId !== first.bookingId || c.amount.currency !== i.currency) return;
    if (c.components.serviceMinor <= 0 || c.components.tipMinor !== 0 || c.components.payerFeeMinor !== 0) return;
    if (priceMinor !== fromMinor) return;
    bands.push({ charge: c, lowMinor: fromMinor, topMinor: agreedMinor });
    priceMinor = agreedMinor;
    supplements.set(c.id, i);
  };

  const after = paidAfter(first, all), later = [...new Map(all.map((i) => [i.changeId, i])).values()].filter((i) => i.kind !== "cancelled" && i.revision > after).sort((a, b) => a.revision - b.revision);
  let next = 0;
  for (const c of [...extras].sort((a, b) => at(a) - at(b) || a.attemptNo - b.attemptNo)) {
    while (next < later.length && Date.parse(later[next]!.decidedAt) <= at(c)) change(later[next++]!);
    extra(c);
  }
  while (next < later.length) change(later[next++]!);
  // Above the paid price stands only what the traveller accepted: every increase needs that consent, and a reduction stays below it.
  const lately = last as AdjustmentInstruction | null;
  const outstanding = lately && agreedMinor > priceMinor ? { changeId: lately.changeId, paidServiceMinor: priceMinor, agreedServiceMinor: agreedMinor, serviceMinor: agreedMinor - priceMinor } : null;
  return { priceMinor, agreedMinor, bands, cuts, outstanding, supplements, broken };
}

/**
 * Up to which change each further charge pays, by payment id. `null`: the charge is linked, but nobody agreed to it as it is.
 * A charge without a link pays for the booking itself and is not in the map.
 */
export function supplementsOf(input: Pick<ChangeInput, "charges" | "instructions" | "links" | "settled">): ReadonlyMap<string, AdjustmentInstruction | null> {
  const { instructions, links } = input, taken = counting(input.charges, input.settled), linked = new Set(links.map((l) => l.paymentId)), extras = taken.filter((c) => linked.has(c.id));
  const first = taken.find((c) => !linked.has(c.id));
  return first ? follow(first, first.components.serviceMinor, instructions, extras, links).supplements : new Map(extras.map((c) => [c.id, null]));
}

/**
 * May these two charges of one booking both be kept? Only when each pays for something else that was agreed: the booking
 * itself, or up to a change of its own. Two charges for the same thing are a duplicate, and so is one that nobody can explain.
 */
export function bothAgreed(a: Pick<ChargeForChange, "id">, b: Pick<ChargeForChange, "id">, supplements: ReadonlyMap<string, AdjustmentInstruction | null>): boolean {
  const slot = (id: string): string | null => (supplements.has(id) ? supplements.get(id)?.changeId ?? null : "booking");
  const one = slot(a.id), other = slot(b.id);
  return one !== null && other !== null && one !== other;
}

/** Follow the agreed prices from the first charge on. Null: nothing was paid. */
export function walkPrices(input: ChangeInput): Checked<PriceWalk | null> {
  const again = reopened(input), taken = counting(input.charges, input.settled);
  if (again) return again;
  const read = readInstructions(input.instructions, input.bookingId, taken[0]?.amount.currency ?? null);
  if (!read.ok) return read;
  if (taken.length === 0) return input.open ? held("payment_open", "a payment of this booking may still go through") : fine(null);

  const linked = new Set(input.links.map((l) => l.paymentId)), own = taken.filter((c) => !linked.has(c.id)), first = own[0];
  if (!first) return held("unexplained_charge", "a further charge was taken and the booking itself was not paid");
  if (own.length > 1) return held("unexplained_charge", `${own.map((c) => c.id).join(" and ")} pay for the same thing`);

  // The price in force when the booking was paid: what was agreed before that needs no refund and no further charge.
  const after = paidAfter(first, read.value), later = read.value.filter((i) => i.revision > after), before = read.value.filter((i) => i.revision <= after);
  const start = before.at(-1)?.revisedServiceMinor ?? later[0]?.previousServiceMinor ?? first.components.serviceMinor;
  const { supplements, broken, ...walk } = follow(first, start, read.value, taken.filter((c) => linked.has(c.id)), input.links);
  const unexplained = taken.find((c) => supplements.get(c.id) === null);
  if (unexplained) return held("unexplained_charge", `${unexplained.id} is not a charge that anybody agreed to, or not the only one for it`);
  if (first.components.serviceMinor !== start) return held("charge_terms_differ", `${first.id} was charged for ${first.components.serviceMinor}, and the agreed price was ${start}`);
  if (before.at(-1)?.kind === "cancelled") return held("changed_after_cancellation", "the booking was paid after it was cancelled");
  if (broken) return broken;
  for (const { charge } of walk.bands) {
    if (charge.amountCapturedMinor !== charge.amount.amountMinor) return held("charge_terms_differ", `${charge.id} took another amount than it asked for`);
  }
  return fine(walk);
}

const inDispute = (c: Pick<ChargeForChange, "state">): boolean => c.state === "disputed" || c.state === "reversed";
/** A dispute decides about the money of its own charge. Whoever needs all of the booking's money to be clear asks this. */
export const disputeHolds = (disputed: readonly string[]): Held | null => (disputed.length === 0 ? null : held("charge_disputed", `${disputed.join(" and ")}: the dispute decides about this money`));

/** Tax on the service of one charge, by the rules in force, for each part of its band; and does Portava remit it? */
interface TaxAt {
  readonly minor: ReadonlyMap<number, number>;
  readonly byPlatform: boolean;
}

/**
 * The existing tax rules for the whole of a charge and for what is left of it after each reduction. For the whole they have
 * to give what the charge was taxed: where the rules changed since, nobody here can say which tax goes back.
 */
async function taxesOf(tax: TaxProvider, charge: ChargeForChange, amounts: readonly number[]): Promise<Checked<TaxAt>> {
  const minor = new Map<number, number>([[0, 0]]);
  let remitter = "none";
  const ask = async (productKind: "service" | "tip", amountMinor: number): Promise<Checked<number>> => {
    const r = await tax.computeTax({ sellerMarket: charge.sellerMarket, buyerMarket: charge.buyerMarket, productKind, amountMinor, currency: charge.amount.currency });
    if (r.status !== "ok") return held(r.retriable ? "tax_unavailable" : "tax_not_answered", `the tax on ${charge.id} could not be worked out (${r.reason})`);
    if (r.value.taxMinor > 0) {
      if (remitter !== "none" && remitter !== r.value.remittedBy) return held("charge_terms_differ", `the tax on ${charge.id} has two remitters`);
      remitter = r.value.remittedBy;
    }
    return fine(r.value.taxMinor);
  };
  const whole = charge.components.serviceMinor;
  for (const amount of new Set([whole, ...amounts])) {
    if (minor.has(amount)) continue;
    const r = await ask("service", amount);
    if (!r.ok) return r;
    minor.set(amount, r.value);
  }
  const tip = charge.components.tipMinor === 0 ? fine(0) : await ask("tip", charge.components.tipMinor);
  if (!tip.ok) return tip;
  const byPlatform = remitter === "platform", all = minor.get(whole)! + tip.value;
  if (all !== charge.components.taxMinor || charge.platformFee.taxMinor !== (byPlatform ? all : 0)) return held("tax_rules_changed", `the tax rules no longer give what ${charge.id} was taxed`);
  return fine({ minor, byPlatform });
}

/** The provider's key for the refund of one reduction on one charge. The same change is one refund, however often it is asked for. */
export const priceRefundRequest = (changeId: string): string => `change/${changeId}`;
export const priceRefundKey = (paymentId: string, changeId: string): string => `rab-refund:${paymentId}:price_reduced:req:${priceRefundRequest(changeId)}`;

export interface PricePlan {
  readonly priceMinor: number;
  readonly agreedMinor: number;
  /** What each reduction gives back, on each charge it touches, in the order of the changes. */
  readonly parts: readonly AdjustmentPart[];
  readonly outstanding: Outstanding | null;
  /** Charges that a dispute decides about. What a reduction gives back on them is in `parts` and is not asked for. */
  readonly disputed: readonly string[];
}

/** What every agreed reduction of the booking gives back. Null: nothing was paid, so nothing goes back. */
export async function planPriceChanges(tax: TaxProvider, input: ChangeInput): Promise<Checked<PricePlan | null>> {
  const walked = walkPrices(input);
  if (!walked.ok) return walked;
  if (walked.value === null) return fine(null);
  const { priceMinor, agreedMinor, bands, cuts, outstanding } = walked.value, parts: AdjustmentPart[] = [];
  for (const { charge, lowMinor } of bands) {
    const own = cuts.filter((c) => c.charge.id === charge.id);
    if (own.length === 0) continue;
    const taxes = await taxesOf(tax, charge, own.flatMap((c) => [c.fromMinor - lowMinor, c.toMinor - lowMinor]));
    if (!taxes.ok) return taxes;
    const fee = (serviceMinor: number) => commissionMinor(serviceMinor, charge.commissionBps);
    if (fee(charge.components.serviceMinor) !== charge.platformFee.commissionMinor || charge.platformFee.payerFeeMinor !== 0 || charge.components.payerFeeMinor !== 0) {
      return held("charge_terms_differ", `the commission on ${charge.id} is not the one of its price`);
    }
    for (const c of own) {
      const from = c.fromMinor - lowMinor, to = c.toMinor - lowMinor, taxMinor = taxes.value.minor.get(from)! - taxes.value.minor.get(to)!;
      parts.push({ changeId: c.changeId, paymentId: charge.id, serviceMinor: from - to, taxMinor, tipMinor: 0, refundMinor: from - to + taxMinor, commissionMinor: fee(from) - fee(to), platformTaxMinor: taxes.value.byPlatform ? taxMinor : 0 });
    }
  }
  const order = new Map(input.instructions.map((i) => [i.changeId, i.revision]));
  parts.sort((a, b) => order.get(a.changeId)! - order.get(b.changeId)!);
  return fine({ priceMinor, agreedMinor, parts, outstanding, disputed: bands.filter((b) => inDispute(b.charge)).map((b) => b.charge.id) });
}

/** The parts that are not recorded yet. What is recorded is never worked out anew: a difference goes to a person. */
export function notYetRecorded(parts: readonly AdjustmentPart[], recorded: readonly AdjustmentPart[]): Checked<readonly AdjustmentPart[]> {
  const FIELDS = ["serviceMinor", "taxMinor", "tipMinor", "refundMinor", "commissionMinor", "platformTaxMinor"] as const;
  const key = (p: AdjustmentPart) => `${p.changeId} on ${p.paymentId}`;
  const known = new Map(recorded.map((p) => [key(p), p])), planned = new Set(parts.map(key));
  const gone = recorded.find((p) => !planned.has(key(p)));
  if (gone) return held("recorded_differs", `${key(gone)} is recorded and no longer follows from the agreed changes`);
  const changed = parts.find((p) => { const r = known.get(key(p)); return r && FIELDS.some((f) => r[f] !== p[f]); });
  if (changed) return held("recorded_differs", `${key(changed)} is recorded with other amounts`);
  return fine(parts.filter((p) => !known.has(key(p))));
}

export interface CancellationPlan {
  readonly change: AdjustmentInstruction;
  /** Why the money goes back, in the words of refunds.ts. */
  readonly trigger: "provider_cancelled" | "service_unavailable";
  /** What was taken and is not yet given back or owed for a lower price, on every charge of the booking, by component. */
  readonly parts: readonly AdjustmentPart[];
  /** Charges whose money a dispute decides about. They are left alone. */
  readonly disputed: readonly string[];
  /** What Portava pays the Buddy for service that was delivered. Null when none was. */
  readonly compensation: DeliveredPay | null;
}

/** The pay for delivered service, which Portava bears. */
export interface DeliveredPay {
  readonly changeId: string;
  readonly deliveredServiceMinor: number;
  /** Price in force less what was delivered: this is reversed, and nobody bears it. */
  readonly undeliveredServiceMinor: number;
  /** Portava's commission on the delivered part. The Buddy never earned it, and Portava does not keep it either. */
  readonly commissionMinor: number;
  /** What the Buddy keeps: the delivered service less that commission. */
  readonly payMinor: number;
  readonly currency: string;
  readonly basis: DeliveryDecision["basis"];
  readonly reference: string;
}

/**
 * What a declined or expired change gives back: whatever the booking took, a charge that nobody can explain included, and
 * one that goes through later as well. One that Finance settled is left out: its money is gone. So is one that it would have
 * to decide again while all its money is with the traveller (`closed`): whatever is decided, nothing more goes back on it,
 * and the others do not wait for that. Where the service had begun, or nobody knows, only after Finance decided what was
 * delivered: the traveller gets everything all the same, but the Buddy is paid for that part. Null: no change cancelled
 * this booking.
 */
export function planCancellation(all: ChangeInput & { readonly recorded: readonly AdjustmentPart[]; readonly delivery: DeliveryDecision | null; readonly closed: readonly string[] }): Checked<CancellationPlan | null> {
  const input = { ...all, settled: [...all.settled, ...all.closed], reopened: all.reopened.filter((id) => !all.closed.includes(id)) }, { delivery } = input, taken = counting(input.charges, input.settled);
  // Only the cancellation has to hold. What is wrong with an earlier change of the price makes no difference to a full refund.
  const read = readInstructions(input.instructions.filter((i) => i.kind === "cancelled"), input.bookingId, taken[0]?.amount.currency ?? null);
  if (!read.ok) return read;
  const change = read.value.at(-1);
  if (!change) return fine(null);
  const again = reopened(input);
  if (again) return again;
  const after = input.instructions.find((i) => i.kind !== "cancelled" && i.revision >= change.revision);
  if (after) return held("changed_after_cancellation", `${after.changeId} did not come before the cancellation`);
  // Then only Finance can say what was given, also that it was nothing. Without a word of theirs it stays open.
  if (change.delivery === "unknown" && delivery?.changeId !== change.changeId) return held("delivery_unknown", `${change.changeId}: nobody recorded whether the service had begun`);
  const disputed = taken.filter(inDispute).map((c) => c.id);
  const parts = taken.filter((c) => !disputed.includes(c.id)).map((c): AdjustmentPart => {
    const less = (f: (p: AdjustmentPart) => number) => input.recorded.reduce((n, p) => n + (p.paymentId === c.id && p.changeId !== change.changeId ? f(p) : 0), 0);
    return {
      changeId: change.changeId, paymentId: c.id,
      serviceMinor: c.components.serviceMinor - less((p) => p.serviceMinor), taxMinor: c.components.taxMinor - less((p) => p.taxMinor), tipMinor: c.components.tipMinor - less((p) => p.tipMinor),
      refundMinor: c.amount.amountMinor - less((p) => p.refundMinor),
      commissionMinor: c.platformFee.commissionMinor - less((p) => p.commissionMinor), platformTaxMinor: c.platformFee.taxMinor - less((p) => p.platformTaxMinor),
    };
  }).filter((p) => p.refundMinor > 0);
  const done = { change, trigger: imposer(change) === "buddy" ? "provider_cancelled" as const : "service_unavailable" as const, parts, disputed };
  if (change.delivery === "not_started") {
    return delivery ? held("recorded_differs", `${change.changeId}: a delivered part was decided for service that had not begun`) : fine({ ...done, compensation: null });
  }
  if (!delivery || delivery.changeId !== change.changeId) return held("delivery_review_required", `${change.changeId}: the service had begun, and Finance has not decided what was delivered`);
  if (delivery.conductReview) return held("conduct_review", `${change.changeId}: the Buddy's conduct is under review`);
  const delivered = delivery.deliveredServiceMinor;
  if (!money(delivered) || !delivery.reference.trim()) return held("instruction_invalid", `${change.changeId}: the delivered part is not an amount with a reference`);
  // Then the Buddy is paid nothing, whatever the price was: neither an earlier change of it nor a dispute makes a difference.
  if (delivered === 0) return fine({ ...done, compensation: null });
  const walked = walkPrices(input);
  if (!walked.ok) return walked;
  if (walked.value === null) return fine({ ...done, compensation: null });
  const lost = disputeHolds(walked.value.bands.filter((b) => inDispute(b.charge)).map((b) => b.charge.id));
  if (lost) return lost;
  const { priceMinor, bands } = walked.value;
  if (delivered > priceMinor) return held("instruction_invalid", `${change.changeId}: the delivered part does not fit the price in force`);
  if (delivered === priceMinor) return held("delivered_in_full", `${change.changeId}: all of the service was delivered`);
  const bps = bands[0]!.charge.commissionBps;
  if (bands.some((b) => b.charge.commissionBps !== bps)) return held("charge_terms_differ", "the charges of this booking have different commission rates");
  const commission = commissionMinor(delivered, bps);
  return fine({ ...done, compensation: {
    changeId: change.changeId, deliveredServiceMinor: delivered, undeliveredServiceMinor: priceMinor - delivered, commissionMinor: commission, payMinor: delivered - commission,
    currency: change.currency, basis: delivery.basis, reference: delivery.reference,
  } });
}

/**
 * The journal entry for delivered pay. The refund has already reversed the whole charge, the Buddy's part included. This
 * makes the pay Portava's cost and the Buddy's money again. It moves nothing at the provider: the Buddy's balance there
 * holds nothing for it until Portava's own money has been sent, so no payout may include it before that.
 */
export function planDeliveredPayPosting(pay: DeliveredPay, charge: Pick<BookingPaymentRecord, "bookingId" | "provider" | "recipientPartyId" | "id">, occurredAt: string): LedgerPosting {
  return {
    key: `rabpay:${charge.id}:deliveredpay:${pay.changeId}`, kind: "fee", currency: pay.currency, occurredAt, subjectId: charge.id, bookingId: charge.bookingId, processor: charge.provider, externalRef: null,
    entries: [
      { account: "platform_revenue", partyId: null, amountMinor: pay.payMinor, reason: "adjustment" },
      { account: "user_payable", partyId: charge.recipientPartyId, amountMinor: -pay.payMinor, reason: "adjustment" },
    ],
  };
}

/**
 * What Finance agreed to return of the fee on one charge: the sum of its parts, and each part with the refund that carries it
 * out. A part that other money had given back already has no such refund: the fee went back with that money, in proportion.
 */
export function allocationOf(parts: readonly (AdjustmentPart & { readonly request: string; readonly coveredBy?: string | null })[], paymentId: string): NonNullable<BookingPaymentRecord["refundAllocation"]> | undefined {
  const own = parts.filter((p) => p.paymentId === paymentId && !p.coveredBy);
  if (own.length === 0) return undefined;
  const sum = (f: (p: AdjustmentPart) => number) => own.reduce((n, p) => n + f(p), 0);
  return {
    taxCreditMinor: sum((p) => p.platformTaxMinor), commissionCreditMinor: sum((p) => p.commissionMinor), refundMinor: sum((p) => p.refundMinor),
    parts: own.map((p) => ({ request: p.request, refundMinor: p.refundMinor, taxCreditMinor: p.platformTaxMinor, commissionCreditMinor: p.commissionMinor })),
  };
}

/**
 * The same beside a reviewed settlement (4317), which has an allocation of its own on the charge. A review works from the
 * charge as it was made, so what it gives back holds what the lower prices gave back before it. Its own refund carries only
 * the rest, under the review's key, and the fee is given back once. Where less is left than the prices have given back
 * already, the review adds nothing.
 */
export function agreedAllocation(recorded: Parameters<typeof allocationOf>[0], p: Pick<BookingPaymentRecord, "id" | "bookingId" | "refundAllocation">): BookingPaymentRecord["refundAllocation"] {
  const prices = allocationOf(recorded, p.id), review = p.refundAllocation;
  if (!prices?.parts || review?.refundMinor === undefined) return prices ?? review;
  const less = (f: (a: AdjustmentPart) => number) => recorded.reduce((n, a) => n + (a.paymentId === p.id ? f(a) : 0), 0);
  const rest = { refundMinor: review.refundMinor - less((a) => a.refundMinor), taxCreditMinor: review.taxCreditMinor - less((a) => a.platformTaxMinor), commissionCreditMinor: review.commissionCreditMinor - less((a) => a.commissionMinor) };
  if (rest.refundMinor <= 0 || rest.taxCreditMinor < 0 || rest.commissionCreditMinor < 0) return prices;
  return {
    taxCreditMinor: prices.taxCreditMinor + rest.taxCreditMinor, commissionCreditMinor: prices.commissionCreditMinor + rest.commissionCreditMinor, refundMinor: prices.refundMinor! + rest.refundMinor,
    parts: [...prices.parts, { request: `rab-refund:${p.id}:support_decision:req:segment/${p.bookingId}`, ...rest }],
  };
}
