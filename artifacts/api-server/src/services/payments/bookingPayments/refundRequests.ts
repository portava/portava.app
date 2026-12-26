/**
 * A traveller asks for a booking's money back, from the booking itself (owner decisions, 2026-12-18).
 *
 *   "A refund request should cancel any payment attempt still open with the processor. Keep it pending
 *    until cancellation is confirmed. If already charged, use the refund process."
 *
 * The request is stored first, in the support queue (`rent_buddy_support_reports`, `refund_request`), so an
 * interruption never loses it. Then every attempt the provider can still capture is ended, and money that was
 * taken for a booking that is cancelled goes through `requestBookingRefund`. What its rules leave to a person
 * stays in the queue with the reason. The request closes by itself only when the provider's own records say that
 * the payment ended or that the money came back.
 *
 * `admin_notes` says what is left to do, for support and for the retry:
 *   null                                      stored, and nothing done yet
 *   "Automatic: … (auto 1a2b3c4d)"            waits for the provider; asked again by every sweep
 *   "Automatic, and needs a … (auto …)"       the same, and a person has to decide or look too
 *   anything else                             a person's, or a decision that is needed. Nothing is done by itself any more.
 * The code at the end is made from the words before it. Support takes a request over by changing its status or its
 * notes, also by adding to them: then the code is not that of the words any more.
 */
import { createHash } from "node:crypto";
import { logger } from "../../../lib/logger.js";
import { CANCELLABLE_STATUSES } from "../../../lib/rentBuddyBookingStatus.js";
import { readPaymentOutcome, type BookingPaymentOutcome } from "./cancelledBookingPayment.js";
import { asksAgain, cancelledInTime, isByTheRules, isCancelled, LOOKED_AT_FOR_MS, nothingIsTaken, refundByTheRules, refundRule, whyNotByItself, type ForSupport } from "./cancelledBookingStop.js";
import { readRefunds } from "./confirmedTransfers.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingForPayment, BookingPaymentRecord, Read, Write } from "./model.js";
import { CHECKOUT_LEASE_MS, endOpenAttempts, mayStillBeTaken } from "./openAttempts.js";
import { hadTwiceMinor } from "./refundAttempts.js"; import { withTodaysName } from "../../../i18n/formerName.js";

export const REFUND_REASONS = {
  cancelled: "The booking was cancelled",
  no_show: "The Buddy did not come",
  not_as_agreed: "The service was not as agreed",
  wrong_charge: "The amount or the number of payments is wrong",
  other: "Something else",
} as const;
export type RefundRequestReason = keyof typeof REFUND_REASONS;

export const REFUND_REQUEST_DETAILS_MAX = 2000;
/** What one request can hold when its traveller adds to it. */
const ALL_DETAILS_MAX = 10_000;
/** The support queue's own limit for `refund_request` (SUPPORT_WINDOWS, routes/rentABuddy.ts). */
export const REFUND_REQUEST_WINDOW_HOURS = 72;

export interface RefundRequestRow {
  readonly id: string;
  readonly bookingId: string;
  /** Null once this person has deleted the account. */ readonly reporterId: string | null;
  readonly details: string | null;
  readonly status: "open" | "in_review" | "resolved" | "closed";
  /** Never sent to the traveller. */
  readonly notes: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RefundRequestStore {
  /** This person's refund requests on this booking, newest first. Null: those that have no name any more, whoever sent them. */
  list(bookingId: string, reporterId: string | null): Promise<Read<readonly RefundRequestRow[]>>;
  /** With its notes. `conflict: true` when a request with this id is stored already. */
  insert(row: RefundRequestRow): Promise<Write>;
  /** Only while it is open and its notes are as they were read: `conflict: true` when somebody changed it. */
  note(held: RefundRequestRow, patch: { readonly notes: string; readonly status?: "resolved"; readonly updatedAt: string }): Promise<Write>;
  /** The traveller's words, only while it is unfinished and nobody wrote it since it was read: `conflict: true` otherwise. */
  say(held: RefundRequestRow, patch: { readonly details: string; readonly updatedAt: string }): Promise<Write>;
  /** It has had its turn and goes behind the others. Changes nothing else, whatever was written since it was read. */
  pass(id: string, updatedAt: string): Promise<Write>;
  /** Open requests the sweep has to look at, at most `limit` new ones and `limit` that wait, the one that waited longest first. */
  waiting(newSince: string, limit: number): Promise<Read<readonly RefundRequestRow[]>>;
}

/** stampAfter, also for a time that somebody stored as "-infinity", which the database sorts before all others. */
const later = (held: string, now: Date) => Number.isFinite(Date.parse(held)) ? stampAfter(held, now) : now.toISOString();
const AUTOMATIC = "Automatic", HOUR_MS = 3_600_000;
const code = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);
const automatic = (text: string) => `${AUTOMATIC}${text} (auto ${code(text)})`;
const WAITING = automatic(": waiting for the payment provider to confirm. No decision is needed yet.");
const unfinished = (r: RefundRequestRow) => r.status === "open" || r.status === "in_review";
/** Nobody has written to it, or only this file has. */
function isAutomatic(r: RefundRequestRow): boolean {
  if (r.status !== "open" || r.notes === null) return r.status === "open";
  const [, text, written] = /^Automatic(.*) \(auto ([0-9a-f]{8})\)$/s.exec(r.notes) ?? [];
  return text !== undefined && code(text) === written;
}
/** A request that nothing was done about is taken up by the sweep this long. An older one is for a person. */
const NEW_FOR_MS = 24 * HOUR_MS;
const untouched = (r: RefundRequestRow, now: Date) => r.notes === null && now.getTime() - Date.parse(r.createdAt) > NEW_FOR_MS;
/** A person is needed, alone or beside the waiting. */
const needsPerson = (r: RefundRequestRow, now: Date) => !isAutomatic(r) || untouched(r, now) || r.notes?.startsWith(`${AUTOMATIC},`) === true;

/** In the support queue without a request of the traveller. */
const BY_THE_SYSTEM = "Added by Rumazi: this booking was cancelled, and money was taken for it.";
/** Also after the traveller has added to it, and in a row from before the app was called Rumazi. */
const addedBySystem = (r: RefundRequestRow) => withTodaysName(r.details ?? "").startsWith(BY_THE_SYSTEM);

const SETTLED: readonly BookingPaymentOutcome[] = ["none", "ended", "returned"];
const settledNote = (o: BookingPaymentOutcome) => `${AUTOMATIC}: ${o === "ended" ? "the payment provider ended the payment. Nothing was taken." : "the money was returned."}`;
const closedByItself = (r: RefundRequestRow) => r.status === "resolved" && (r.notes === settledNote("ended") || r.notes === settledNote("returned"));

/**
 * Which attempts this request is about. A booking that still stands can be paid again after the request, and that
 * new payment is not what was asked about.
 */
const covers = (b: BookingForPayment, r: Pick<RefundRequestRow, "createdAt">) => (p: BookingPaymentRecord) =>
  isCancelled(b) || Date.parse(p.createdAt) <= Date.parse(r.createdAt);

/** It can still be cancelled before its start, and then its money goes back by itself. */
const mayStillCancel = (b: BookingForPayment, now: Date) =>
  (CANCELLABLE_STATUSES as readonly string[]).includes(b.status) && !!b.startsAt && now.getTime() < Date.parse(b.startsAt);

const STILL_HELD = "still_held";
/** Why a person has to decide, in words for support. */
function whyPerson(b: BookingForPayment, r: RefundRequestRow, error: unknown, now: Date): string {
  const facts = [
    b.status === "cancelled_by_buddy" ? `The Buddy cancelled it${refundRule(b, now) ? ", which is a full refund by the rules" : ""}.` : "",
    !addedBySystem(r) && b.startsAt && Date.parse(r.createdAt) < Date.parse(b.startsAt) ? "It was asked for before the start." : "",
    cancelledInTime(b) ? "It was cancelled before the start, which is a full refund by the rules." : "",
  ].filter(Boolean).join(" ");
  const why = !isCancelled(b) ? `the booking is not cancelled (${b.status})`
    : error === "service_already_started" ? "the booking had already started when the refund was asked for"
    : error === "for_support" || error === "contact_support" ? `the time of ${b.startsAt ? "the cancellation" : "the start of the booking"} is not known`
    : error === "prior_payout_review" ? "the Buddy was already paid, so Finance decides who covers it"
    : error === "nothing_to_refund" ? "the payment is disputed with the payer's bank"
    : error === "disputed" ? "there is, or was, a dispute about the payment with the payer's bank"
    : error === STILL_HELD ? "money for this booking is held that no refund is on its way for, such as a second payment"
    : error === "refund_given_up" ? "Finance decided that the refund is not asked for again"
    : error === "refunded_by_hand" ? "money went back on this payment by hand, and Finance says whether that was this refund"
    : error === "failed_before" ? "the payment provider could not complete the refund"
    : `the automatic refund was refused (${String(error)})`;
  return `needs a decision: ${why}.${facts ? ` ${facts}` : ""}`;
}
/** The same as a note, which is a person's from then on. */
const decision = (why: string) => `${why[0]!.toUpperCase()}${why.slice(1)}`;

/**
 * What became of the refund of each payment that held money when it was asked for. Null: it is on its way.
 *   "unanswered"  another refund, one that support made, was never answered by the provider. Nothing else is refunded
 *                 before Finance has settled it, because it may have gone out.
 *   STILL_HELD    the refund process did what it does, and nothing is on its way for this money
 *   "returned"    nothing is missing: the traveller has the rest by a bank transfer beside a refund that was made after all
 */
async function notComing(deps: PaymentSliceDeps, asked: readonly BookingPaymentRecord[], b: BookingForPayment, done: boolean): Promise<"unanswered" | typeof STILL_HELD | "returned" | null> {
  const payments = await deps.store.listPaymentsForBooking(b.bookingId);
  if (!payments.ok) return null;
  const kept = payments.value.filter((x) => x.amountCapturedMinor > x.amountRefundedMinor);
  let held = false, returned = 0;
  for (const p of kept.filter((x) => x.state !== "reversed" && asked.some((a) => a.id === x.id && a.amountCapturedMinor > 0))) {
    const rows = await readRefunds(deps, p);
    if (!rows.ok) return null;
    const under = rows.value.filter((x) => x.state === "requested" || x.state === "pending");
    if (under.some((x) => x.refundRef === null && !isByTheRules(x))) return "unanswered";
    // One that the provider has finished is booked by its own report, which can be late.
    const sent = rows.value.reduce((sum, x) => sum + (x.state === "succeeded" ? x.amountMinor ?? p.amountCapturedMinor : 0), 0);
    if (under.length || sent > p.amountRefundedMinor) continue;
    if (p.amountCapturedMinor > p.amountRefundedMinor + hadTwiceMinor(rows.value)) held = true;
    else returned++;
  }
  return held && done ? STILL_HELD : returned > 0 && returned === kept.length ? "returned" : null;
}

const LOOK = {
  unread: "our records of this payment cannot be read",
  unanswered: "another refund of this payment was never answered by the payment provider. Nothing else is refunded before Finance has settled it: refund_outcome_unknown in Finance's report after an hour, reconcile-refund after 24 hours",
  noReference: "a payment attempt has no reference from the payment provider, so it cannot be ended from here. It has to be looked up there",
} as const;

/** Do what can be done by itself for one stored request, and note what is left. Safe to repeat and to run twice at once. */
async function work(deps: PaymentSliceDeps, requests: RefundRequestStore, b: BookingForPayment, r: RefundRequestRow): Promise<void> {
  if (!isAutomatic(r)) return;
  const mine = covers(b, r), read = () => readPaymentOutcome(deps.store, b.bookingId, mine);
  // Cancelling the booking starts it anew: until then there may have been nothing to wait for.
  const waitsLong = deps.now().getTime() - Math.max(Date.parse(r.createdAt), Date.parse(b.cancelledAt ?? r.createdAt)) > 24 * HOUR_MS;
  let held = r;
  const note = async (notes: string, status?: "resolved"): Promise<boolean> => {
    const updatedAt = later(held.updatedAt, deps.now()), w = await requests.note(held, { notes, updatedAt, ...(status ? { status } : {}) });
    if (w.ok) held = { ...held, notes, updatedAt, ...(status ? { status } : {}) };
    return w.ok;
  };
  const look = (why: string) => note(automatic(`, and needs a person: ${why}.`));
  const before = await read();
  if (before === "unknown") { if (waitsLong) await look(LOOK.unread); return; }
  if (held.notes === null) {
    // Nothing that can be ended or given back: what the traveller means is for a person to find out.
    if (SETTLED.includes(before)) {
      const sent = await deps.store.listPaymentsForBooking(b.bookingId);
      // It was settled only after it was asked for: the cancellation of the booking ends payments by itself.
      if (before !== "none" && sent.ok && sent.value.some((p) => mine(p) && Date.parse(p.updatedAt) >= Date.parse(r.createdAt))) { await note(settledNote(before), "resolved"); return; }
      await note(`Needs a decision: our records show ${before === "none" ? "no payment in the app" : before === "ended" ? "a payment that ended without money taken" : "that all the money was returned already"}.`);
      return;
    }
    // From here on the provider is asked. Whoever changed the request meanwhile has it now.
    if (!(await note(WAITING))) return;
  }
  const payments = await deps.store.listPaymentsForBooking(b.bookingId);
  if (!payments.ok) return;
  const left = await endOpenAttempts(deps, payments.value.filter(mine), "requested_by_payer");
  let decide: string | null = null, missing: Awaited<ReturnType<typeof notComing>> = null;
  const between = await read();
  if (between === "captured" || between === "captured_and_pending") {
    const asked = isCancelled(b) ? await refundByTheRules(deps, b, "traveller") : null;
    if (asked === null || typeof asked === "string" || !asksAgain(asked)) decide = whyPerson(b, r, typeof asked === "string" ? asked : asked?.body["error"], deps.now());
    else {
      missing = await notComing(deps, payments.value, b, asked.httpStatus < 300);
      if (missing === STILL_HELD) decide = whyPerson(b, r, STILL_HELD, deps.now());
    }
  }
  const after = await read(), now = await deps.store.listPaymentsForBooking(b.bookingId), all = now.ok ? now.value : payments.value;
  if (SETTLED.includes(after) || (missing === "returned" && after === "captured")) {
    if (after === "ended" && now.ok) await nothingIsTaken(deps, b.bookingId, all);
    await note(settledNote(after === "captured" ? "returned" : after), "resolved");
    return;
  }
  if (decide) {
    const open = after !== "captured", later = !isCancelled(b) && mayStillCancel(b, deps.now());
    const goesOn = [open ? "Another payment attempt is still being ended." : "", later ? "If it is cancelled before its start, the refund goes on by itself." : ""].filter(Boolean).join(" ");
    await note(goesOn ? automatic(`, and ${decide} ${goesOn}`) : decision(decide));
    return;
  }
  if (missing === "unanswered") { await look(LOOK.unanswered); return; }
  // A checkout that is still creating its attempt records the reference within this time.
  if (all.some((p) => mine(p) && mayStillBeTaken(p) && !p.intentRef && deps.now().getTime() - Date.parse(p.createdAt) >= CHECKOUT_LEASE_MS)) { await look(LOOK.noReference); return; }
  if (!waitsLong) { await note(WAITING); return; }
  await look(left.length ? `the payment provider has not ended a payment attempt for more than a day (${[...new Set(left.map((x) => x.reason))].join(", ")})`
    : "the payment provider has not confirmed the refund for more than a day");
}

const NOT_FOUND = refusal(404, "not_found", "Booking not found.");
const UNREADABLE = refusal(503, "degraded_unavailable", "We couldn't load this booking's payment. Please try again.");

/** The booking, for its traveller. Its Buddy is refused, and anybody else learns nothing about it. */
async function travellersBooking(deps: PaymentSliceDeps, bookingId: string, userId: string): Promise<{ readonly booking: BookingForPayment } | { readonly refused: SliceOutcome }> {
  const b = await deps.store.loadBooking(bookingId);
  if (!b.ok) return { refused: UNREADABLE };
  if (b.value?.travelerId === userId) return { booking: b.value };
  return { refused: b.value?.buddyUserId === userId ? refusal(403, "forbidden", "Only the traveller on this booking can ask for a refund.") : NOT_FOUND };
}

const windowClosed = (deps: PaymentSliceDeps, b: BookingForPayment): boolean =>
  b.completedAt !== null && deps.now().getTime() - Date.parse(b.completedAt) > REFUND_REQUEST_WINDOW_HOURS * 3_600_000;

/**
 * The Buddy cancelled, and money of the booking is still here (owner, 2026-12-19): it goes back "by_itself", or "support"
 * looks at it first. The same checks as when it is asked for (refundByTheRules), so this does not promise what nobody does.
 * Null when neither can be said: a person has decided about it since, it was cancelled too long ago, or something cannot
 * be read.
 */
export type MoneyBack = "by_itself" | "support";
export async function moneyBack(deps: PaymentSliceDeps, b: BookingForPayment, rows: readonly RefundRequestRow[], payment: BookingPaymentOutcome): Promise<MoneyBack | null> {
  if (b.status !== "cancelled_by_buddy" || (payment !== "captured" && payment !== "captured_and_pending")) return null;
  if (rows.some((r) => unfinished(r) && needsPerson(r, deps.now()))) return "support";
  const since = Date.parse(b.cancelledAt ?? "");
  if (rows.some((r) => !unfinished(r) && !closedByItself(r) && !(Date.parse(r.updatedAt) < since))) return null;
  try {
    if (await whyNotByItself(deps, b)) return "support";
    return deps.now().getTime() - since <= LOOKED_AT_FOR_MS ? "by_itself" : null;
  } catch (err) { logger.warn({ err, bookingId: b.bookingId }, "whether the money of a cancelled booking goes back by itself could not be read"); return null; }
}

/**
 * What the traveller sees. `progress`:
 *   waiting    the payment provider has not confirmed yet
 *   support    a person decides
 *   finished   the request is closed
 */
async function view(deps: PaymentSliceDeps, requests: RefundRequestStore, b: BookingForPayment, httpStatus: number, answer: { readonly received?: boolean } = {}): Promise<SliceOutcome> {
  const all = await requests.list(b.bookingId, b.travelerId);
  if (!all.ok) return UNREADABLE;
  const r = all.value.find(unfinished) ?? all.value[0], payment = await readPaymentOutcome(deps.store, b.bookingId), back = await moneyBack(deps, b, all.value, payment);
  return outcome(httpStatus, {
    payment, ...(back ? { moneyBack: back } : {}), bookingCancelled: isCancelled(b),
    request: r ? { id: r.id, createdAt: r.createdAt, details: r.details, progress: !unfinished(r) ? "finished" : needsPerson(r, deps.now()) ? "support" : "waiting" } : null,
    mayAsk: !(r && unfinished(r)) && !windowClosed(deps, b),
    windowHours: REFUND_REQUEST_WINDOW_HOURS, ...answer,
  });
}

export async function readRefundRequest(deps: PaymentSliceDeps, requests: RefundRequestStore, req: { readonly bookingId: string; readonly userId: string }): Promise<SliceOutcome> {
  const b = await travellersBooking(deps, req.bookingId, req.userId);
  return "refused" in b ? b.refused : view(deps, requests, b.booking, 200);
}

/** The id comes from the booking and from the request before it, so every press of one screen stores the same request. */
const requestId = (b: BookingForPayment, after: string | null): string => {
  const h = createHash("sha256").update(`rab-refund-request/${b.bookingId}/${b.travelerId}/${after ?? "first"}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const ADDED = "\n\nAdded ";
const isIn = (details: string | null, said: string) => `: ${details ?? ""}${ADDED}`.includes(`: ${said}${ADDED}`);
/** What the traveller says now goes into the request that is under way, once. False when it is not in there. */
async function addWords(deps: PaymentSliceDeps, requests: RefundRequestStore, row: RefundRequestRow, said: string): Promise<boolean> {
  let held: RefundRequestRow | undefined = row;
  for (let look = 0; held && look < 3; look++) {
    if (isIn(held.details, said)) return true;
    const now = deps.now(), details = `${held.details ?? ""}${ADDED}${now.toISOString().slice(0, 16).replace("T", " ")} UTC: ${said}`.trimStart();
    if (!unfinished(held) || details.length > ALL_DETAILS_MAX) return false;
    const w = await requests.say(held, { details, updatedAt: later(held.updatedAt, now) });
    if (w.ok || !w.conflict) return w.ok;
    const again = await requests.list(row.bookingId, row.reporterId);
    held = again.ok ? again.value.find((r) => r.id === row.id) : undefined;
  }
  return false;
}

/** Pressing again this soon asks the provider nothing: it was just asked. */
const ASKED_JUST_NOW_MS = 10_000;

/**
 * `after` is the finished request that the traveller saw when asking, or null. A press that was late or repeated names an
 * older one than the newest, and gets the newest as its answer. `received` says whether these words are in the request
 * that is shown: one that is finished takes no more of them.
 */
export async function submitRefundRequest(
  deps: PaymentSliceDeps, requests: RefundRequestStore,
  req: { readonly bookingId: string; readonly userId: string; readonly reason: RefundRequestReason; readonly details: string; readonly after: string | null },
): Promise<SliceOutcome> {
  const found = await travellersBooking(deps, req.bookingId, req.userId);
  if ("refused" in found) return found.refused;
  const b = found.booking, before = await requests.list(b.bookingId, b.travelerId);
  if (!before.ok) return UNREADABLE;
  const said = `Reason: ${REFUND_REASONS[req.reason]}${req.details ? `\n${req.details}` : ""}`, last = before.value[0];
  let row = before.value.find(unfinished), stored = false;
  if (!row && (last?.id ?? null) !== req.after) return view(deps, requests, b, 200, { received: !!last && isIn(last.details, said) });
  if (!row) {
    if (windowClosed(deps, b)) return refusal(409, "report_window_expired", `A refund can be asked for until ${REFUND_REQUEST_WINDOW_HOURS} hours after the booking was completed.`);
    const at = deps.now().toISOString();
    let fresh: RefundRequestRow = { id: requestId(b, req.after), bookingId: b.bookingId, reporterId: b.travelerId, status: "open", notes: null, createdAt: at, updatedAt: at, details: said };
    let w = await requests.insert(fresh);
    if (!w.ok && w.conflict) {
      const again = await requests.list(b.bookingId, b.travelerId);
      if (!again.ok) return UNREADABLE;
      row = again.value.find((r) => r.id === fresh.id);
      // It is not this traveller's request. The id can be worked out, and the database lets anybody store a report of
      // their own under any id, so it must not stop this one.
      if (!row) { fresh = { ...fresh, id: deps.newId() }; w = await requests.insert(fresh); }
    }
    if (w.ok) { row = fresh; stored = true; }
    if (!row) return refusal(503, "degraded_unavailable", "Your request could not be saved, so nothing was asked for. Please try again.");
  }
  const justNow = !stored && row.notes !== null && Math.abs(deps.now().getTime() - Date.parse(row.updatedAt)) < ASKED_JUST_NOW_MS;
  const received = stored || (await addWords(deps, requests, row, said));
  // It is stored. Whatever happens now, the sweep or support goes on with it.
  if (!justNow) {
    try { await work(deps, requests, b, row); }
    catch (err) { logger.warn({ err, bookingId: b.bookingId }, "refund request stored, its payment awaits the next try"); }
  }
  return view(deps, requests, b, stored ? 201 : 200, { received });
}

/**
 * Money of a cancelled booking that only a person can decide about (stopCancelledBooking). Nobody asked for it, so it is
 * put into the support queue here, once, with the reason in the same write: nothing about it is automatic. The traveller
 * reads on the booking's refund page that support has it. A request of the traveller that is under way is enough.
 */
export async function handToSupport(deps: PaymentSliceDeps, requests: RefundRequestStore, { booking: b, why }: ForSupport): Promise<void> {
  const list = async () => { const r = await requests.list(b.bookingId, b.travelerId); if (!r.ok) throw new Error(r.detail); return r.value; };
  const before = await list();
  if (before.some((r) => (unfinished(r) && r.reporterId !== null) || addedBySystem(r))) return; // one without a name can be anybody's
  const at = deps.now().toISOString(), blank: RefundRequestRow = { id: requestId(b, before[0]?.id ?? null), bookingId: b.bookingId, reporterId: b.travelerId, status: "open", notes: null, createdAt: at, updatedAt: at, details: BY_THE_SYSTEM };
  const row = { ...blank, notes: decision(whyPerson(b, blank, why, deps.now())) };
  let w = await requests.insert(row);
  // Another sweep stored it, or the traveller's own request got this id. If neither, somebody else took the id, as in submitRefundRequest.
  if (!w.ok && w.conflict) w = (await list()).some((r) => r.id === row.id) ? { ok: true } : await requests.insert({ ...row, id: deps.newId() });
  if (!w.ok) throw new Error(w.detail);
}

/** How many bookings one sweep works on, and how many requests it looks at to find them: so many of each kind, so often. */
const SWEEP_LIMIT = 50, LOOK_AT = 100, LOOKS = 10;

/**
 * Go on with the requests that wait for the provider, and with those that were stored and then interrupted. Returns how
 * many were worked on.
 *
 * The database lets anybody store reports of their own, with any dates. So each request that is looked at goes behind the
 * others first, whatever becomes of it, and a booking has one turn in a sweep: neither one that cannot be read nor a pile
 * of them stands in front of the rest.
 */
export async function retryRefundRequests(deps: PaymentSliceDeps, requests: RefundRequestStore): Promise<number> {
  const newSince = new Date(deps.now().getTime() - NEW_FOR_MS).toISOString(), seen = new Set<string>(), done = new Map<string, string>();
  for (let look = 0; look < LOOKS && done.size < SWEEP_LIMIT; look++) {
    const rows = await requests.waiting(newSince, LOOK_AT);
    if (!rows.ok) { logger.warn({ detail: rows.detail }, "refund requests could not be read"); break; }
    const next = rows.value.filter((r) => !seen.has(r.id));
    if (next.length === 0) break;
    for (const r of next) {
      if (done.size >= SWEEP_LIMIT) break;
      seen.add(r.id);
      try {
        const updatedAt = later(r.updatedAt, deps.now());
        await requests.pass(r.id, updatedAt);
        const traveller = done.get(r.bookingId);
        if (traveller === r.reporterId || !isAutomatic(r)) continue;
        const b = traveller ? null : await deps.store.loadBooking(r.bookingId);
        if (b && !b.ok) continue;
        if (r.reporterId !== null && b?.value?.travelerId === r.reporterId) { done.set(r.bookingId, r.reporterId); await work(deps, requests, b.value, { ...r, updatedAt }); }
        // The support queue also takes this category from a Buddy, who has no payment to ask back. And one without a name can be anybody's.
        else await requests.note(r, { notes: "Needs a decision: this was not asked by the traveller of the booking.", updatedAt: later(updatedAt, deps.now()) });
      } catch (err) { logger.warn({ err, bookingId: r.bookingId }, "refund request awaits the next try"); }
    }
  }
  return done.size;
}

const COLUMNS = "id, booking_id, reporter_id, details, status, admin_notes, created_at, updated_at";
const toRow = (r: any): RefundRequestRow => ({
  id: r.id, bookingId: r.booking_id, reporterId: r.reporter_id, details: r.details ?? null, status: r.status, notes: r.admin_notes ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
});

/** Over the service client. The queue, its screens and its categories existed before (0134). */
export function supabaseRefundRequestStore(sc: any): RefundRequestStore {
  const table = () => sc.from("rent_buddy_support_reports");
  const many = async (q: PromiseLike<{ data: any; error: any }>): Promise<Read<readonly RefundRequestRow[]>> => {
    try {
      const { data, error } = await q;
      return error || !Array.isArray(data) ? { ok: false, detail: "refund requests read failed" } : { ok: true, value: data.map(toRow) };
    } catch { return { ok: false, detail: "refund requests read threw" }; }
  };
  const written = async (q: PromiseLike<{ data: any; error: any }>): Promise<Write> => {
    try {
      const { data, error } = await q;
      if (error) return { ok: false, conflict: error.code === "23505", detail: "refund request write failed" };
      return Array.isArray(data) && data.length === 1 ? { ok: true } : { ok: false, conflict: true, detail: "refund request changed" };
    } catch { return { ok: false, conflict: false, detail: "refund request write threw" }; }
  };
  return {
    list: (bookingId, reporterId) => many((reporterId === null ? table().select(COLUMNS).is("reporter_id", null) : table().select(COLUMNS).eq("reporter_id", reporterId)).eq("booking_id", bookingId).eq("category", "refund_request").order("created_at", { ascending: false })),
    insert: (r) => written(table().insert({
      id: r.id, booking_id: r.bookingId, reporter_id: r.reporterId, category: "refund_request", details: r.details, status: r.status, admin_notes: r.notes, created_at: r.createdAt, updated_at: r.updatedAt,
    }).select("id")),
    note: (held, patch) => {
      const q = table().update({ admin_notes: patch.notes, updated_at: patch.updatedAt, ...(patch.status ? { status: patch.status, resolved_at: patch.updatedAt } : {}) }).eq("id", held.id).eq("status", "open");
      return written((held.notes === null ? q.is("admin_notes", null) : q.eq("admin_notes", held.notes)).select("id"));
    },
    // Compared by its time and not by its words, which would go into the address of the request.
    say: (held, patch) => written(table().update({ details: patch.details, updated_at: patch.updatedAt }).eq("id", held.id).eq("updated_at", held.updatedAt).in("status", ["open", "in_review"]).select("id")),
    pass: (id, updatedAt) => written(table().update({ updated_at: updatedAt }).eq("id", id).eq("status", "open").select("id")),
    waiting: async (newSince, limit) => {
      const open = () => table().select(COLUMNS).eq("category", "refund_request").eq("status", "open");
      const [fresh, held] = await Promise.all([
        many(open().is("admin_notes", null).gte("created_at", newSince).order("updated_at", { ascending: true }).limit(limit)),
        many(open().like("admin_notes", `${AUTOMATIC}%(auto ________)`).order("updated_at", { ascending: true }).limit(limit)),
      ]);
      return !fresh.ok ? fresh : !held.ok ? held : { ok: true, value: [...fresh.value, ...held.value].sort((x, y) => x.updatedAt < y.updatedAt ? -1 : x.updatedAt > y.updatedAt ? 1 : 0) };
    },
  };
}
