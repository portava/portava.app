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
 *   null                          stored, and nothing done yet
 *   "Automatic: …"                waits for the provider; asked again by every sweep
 *   "Automatic, and needs a …"    the same, and a person has to decide too
 *   anything else                 a person's, or a decision that is needed. Nothing is done by itself any more.
 * Support takes a request over by changing its status or its notes.
 */
import { createHash } from "node:crypto";
import { logger } from "../../../lib/logger.js";
import { CANCELLED_STATUSES, readPaymentOutcome, type BookingPaymentOutcome } from "./cancelledBookingPayment.js";
import { outcome, refusal, stampAfter, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import type { BookingForPayment, BookingPaymentRecord, Read, Write } from "./model.js";
import { endAttempt, mayStillBeTaken } from "./openAttempts.js";
import { requestBookingRefund } from "./refunds.js";

export const REFUND_REASONS = {
  cancelled: "The booking was cancelled",
  no_show: "The Buddy did not come",
  not_as_agreed: "The service was not as agreed",
  wrong_charge: "The amount or the number of payments is wrong",
  other: "Something else",
} as const;
export type RefundRequestReason = keyof typeof REFUND_REASONS;

export const REFUND_REQUEST_DETAILS_MAX = 2000;
/** The support queue's own limit for `refund_request` (SUPPORT_WINDOWS, routes/rentABuddy.ts). */
export const REFUND_REQUEST_WINDOW_HOURS = 72;

export interface RefundRequestRow {
  readonly id: string;
  readonly bookingId: string;
  readonly reporterId: string;
  readonly details: string | null;
  readonly status: "open" | "in_review" | "resolved" | "closed";
  /** Never sent to the traveller. */
  readonly notes: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RefundRequestStore {
  /** This person's refund requests on this booking, newest first. */
  list(bookingId: string, reporterId: string): Promise<Read<readonly RefundRequestRow[]>>;
  /** `conflict: true` when a request with this id is stored already. */
  insert(row: RefundRequestRow): Promise<Write>;
  /** Only while it is open and its notes are as they were read: `conflict: true` when somebody changed it. */
  note(held: RefundRequestRow, patch: { readonly notes: string; readonly status?: "resolved"; readonly updatedAt: string }): Promise<Write>;
  /** Open requests the sweep has to look at, the one that waited longest first. */
  waiting(newSince: string, limit: number): Promise<Read<readonly RefundRequestRow[]>>;
}

const AUTOMATIC = "Automatic";
const WAITING = `${AUTOMATIC}: waiting for the payment provider to confirm. No decision is needed yet.`;
const unfinished = (r: RefundRequestRow) => r.status === "open" || r.status === "in_review";
const isAutomatic = (r: RefundRequestRow) => r.status === "open" && (r.notes === null || r.notes.startsWith(AUTOMATIC));
/** A decision is needed beside the waiting. */
const needsPerson = (r: RefundRequestRow) => !isAutomatic(r) || r.notes?.startsWith(`${AUTOMATIC},`) === true;

const SETTLED: readonly BookingPaymentOutcome[] = ["none", "ended", "returned"];
const isCancelled = (b: BookingForPayment) => CANCELLED_STATUSES.includes(b.status);

/**
 * Which attempts this request is about. A booking that still stands can be paid again after the request, and that
 * new payment is not what was asked about.
 */
const covers = (b: BookingForPayment, r: Pick<RefundRequestRow, "createdAt">) => (p: BookingPaymentRecord) =>
  isCancelled(b) || Date.parse(p.createdAt) <= Date.parse(r.createdAt);

const FAILED_BEFORE = "refund_failed_before";
/** Why a person has to decide, in words for support. */
function whyPerson(b: BookingForPayment, r: RefundRequestRow, error: unknown): string {
  const facts = [
    b.status === "cancelled_by_buddy" ? "The Buddy cancelled it, which is a full refund by the rules." : "",
    b.startsAt && Date.parse(r.createdAt) < Date.parse(b.startsAt) ? "It was asked for before the start." : "",
  ].filter(Boolean).join(" ");
  const why = !isCancelled(b) ? `the booking is not cancelled (${b.status})`
    : error === "service_already_started" ? "the booking had already started when the refund was asked for"
    : error === "contact_support" ? "the start time of the booking is not known"
    : error === "prior_payout_review" ? "the Buddy was already paid, so Finance decides who covers it"
    : error === "nothing_to_refund" ? "the payment is disputed with the payer's bank"
    : error === FAILED_BEFORE ? "the payment provider could not complete the refund"
    : `the automatic refund was refused (${String(error)})`;
  return `needs a decision: ${why}.${facts ? ` ${facts}` : ""}`;
}

/** The provider or our records may still answer, and asking again cannot refund twice. */
const asksAgain = (r: SliceOutcome) => r.httpStatus < 300 || r.httpStatus >= 500 || ["refund_in_progress", "payment_reconciling", "cancel_failed"].includes(String(r.body["error"]));

/**
 * A refund that the provider gave up on would be sent again as a new one by every request. Once is for the traveller
 * to ask; whether it goes out again is for a person to say.
 */
async function failedBefore(deps: PaymentSliceDeps, payments: readonly BookingPaymentRecord[]): Promise<boolean> {
  for (const p of payments.filter((x) => x.amountCapturedMinor > x.amountRefundedMinor)) {
    const rows = await deps.store.listRefundsForPayment(p.id);
    if (!rows.ok) continue; // the refund process reads them again, and refuses when it cannot
    const own = rows.value.filter((x) => x.reason === "cancelled_before_service");
    if (own.length > 0 && own.every((x) => x.state === "failed" || x.state === "canceled")) return true;
  }
  return false;
}

/** Do what can be done by itself for one stored request, and note what is left. Safe to repeat and to run twice at once. */
async function work(deps: PaymentSliceDeps, requests: RefundRequestStore, b: BookingForPayment, r: RefundRequestRow): Promise<void> {
  if (!isAutomatic(r)) return;
  const mine = covers(b, r), read = () => readPaymentOutcome(deps.store, b.bookingId, mine);
  let held = r;
  const note = async (notes: string, status?: "resolved"): Promise<boolean> => {
    const updatedAt = stampAfter(held.updatedAt, deps.now()), w = await requests.note(held, { notes, updatedAt, ...(status ? { status } : {}) });
    if (w.ok) held = { ...held, notes, updatedAt, ...(status ? { status } : {}) };
    return w.ok;
  };
  const before = await read();
  if (before === "unknown") return;
  if (held.notes === null) {
    // Nothing that can be ended or given back: what the traveller means is for a person to find out.
    if (SETTLED.includes(before)) {
      await note(`Needs a decision: our records show ${before === "none" ? "no payment in the app" : before === "ended" ? "a payment that ended without money taken" : "that all the money was returned already"}.`);
      return;
    }
    // From here on the provider is asked. Whoever changed the request meanwhile has it now.
    if (!(await note(WAITING))) return;
  }
  const payments = await deps.store.listPaymentsForBooking(b.bookingId);
  if (!payments.ok) return;
  for (const p of payments.value.filter((x) => mine(x) && mayStillBeTaken(x))) {
    if (!(await endAttempt(deps, p, "requested_by_payer")).ended) continue;
    await deps.store.updatePayment(p.id, { state: "canceled", providerCancelOwed: false, intentState: "canceled", updatedAt: deps.now().toISOString() });
  }
  let person: string | null = null;
  const between = await read();
  if (between === "captured" || between === "captured_and_pending") {
    const failed = await failedBefore(deps, payments.value);
    const asked = isCancelled(b) && !failed ? await requestBookingRefund(deps, { bookingId: b.bookingId, actorUserId: b.travelerId, actorIsAdmin: false, trigger: "cancelled_before_service" }) : null;
    if (!asked || !asksAgain(asked)) person = whyPerson(b, r, failed ? FAILED_BEFORE : asked?.body["error"]);
  }
  const after = await read();
  if (SETTLED.includes(after)) {
    if (after === "ended") {
      const all = await deps.store.listPaymentsForBooking(b.bookingId);
      if (all.ok && all.value.every((p) => p.amountCapturedMinor === 0 && !mayStillBeTaken(p))) await deps.store.setBookingPaymentStatus(b.bookingId, "failed", "pending");
    }
    await note(`${AUTOMATIC}: ${after === "ended" ? "the payment provider ended the payment. Nothing was taken." : "the money was returned."}`, "resolved");
    return;
  }
  const open = after !== "captured";
  await note(!person ? WAITING : open ? `${AUTOMATIC}, and ${person} Another payment attempt is still being ended.` : `${person[0]!.toUpperCase()}${person.slice(1)}`);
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
 * What the traveller sees. `progress`:
 *   waiting    the payment provider has not confirmed yet
 *   support    a person decides
 *   finished   the request is closed
 */
async function view(deps: PaymentSliceDeps, requests: RefundRequestStore, b: BookingForPayment, httpStatus: number): Promise<SliceOutcome> {
  const all = await requests.list(b.bookingId, b.travelerId);
  if (!all.ok) return UNREADABLE;
  const r = all.value.find(unfinished) ?? all.value[0];
  return outcome(httpStatus, {
    payment: await readPaymentOutcome(deps.store, b.bookingId), bookingCancelled: isCancelled(b),
    request: r ? { id: r.id, createdAt: r.createdAt, details: r.details, progress: !unfinished(r) ? "finished" : needsPerson(r) ? "support" : "waiting" } : null,
    mayAsk: !(r && unfinished(r)) && !windowClosed(deps, b),
    windowHours: REFUND_REQUEST_WINDOW_HOURS,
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

/**
 * `after` is the finished request that the traveller saw when asking, or null. A press that was late or repeated names an
 * older one than the newest, and gets the newest as its answer: it was about the same thing.
 */
export async function submitRefundRequest(
  deps: PaymentSliceDeps, requests: RefundRequestStore,
  req: { readonly bookingId: string; readonly userId: string; readonly reason: RefundRequestReason; readonly details: string; readonly after: string | null },
): Promise<SliceOutcome> {
  const found = await travellersBooking(deps, req.bookingId, req.userId);
  if ("refused" in found) return found.refused;
  const b = found.booking, before = await requests.list(b.bookingId, b.travelerId);
  if (!before.ok) return UNREADABLE;
  let row = before.value.find(unfinished), stored = false;
  if (!row && (before.value[0]?.id ?? null) !== req.after) return view(deps, requests, b, 200);
  if (!row) {
    if (windowClosed(deps, b)) return refusal(409, "report_window_expired", `A refund can be asked for until ${REFUND_REQUEST_WINDOW_HOURS} hours after the booking was completed.`);
    const at = deps.now().toISOString();
    const fresh: RefundRequestRow = {
      id: requestId(b, req.after), bookingId: b.bookingId, reporterId: b.travelerId, status: "open", notes: null, createdAt: at, updatedAt: at,
      details: `Reason: ${REFUND_REASONS[req.reason]}${req.details ? `\n${req.details}` : ""}`,
    };
    const w = await requests.insert(fresh);
    if (!w.ok && !w.conflict) return refusal(503, "degraded_unavailable", "Your request could not be saved, so nothing was asked for. Please try again.");
    if (w.ok) { row = fresh; stored = true; }
    else {
      const again = await requests.list(b.bookingId, b.travelerId);
      row = again.ok ? again.value.find((r) => r.id === fresh.id) : undefined;
      if (!row) return UNREADABLE;
    }
  }
  // It is stored. Whatever happens now, the sweep or support goes on with it.
  try { await work(deps, requests, b, row); }
  catch (err) { logger.warn({ err, bookingId: b.bookingId }, "refund request stored, its payment awaits the next try"); }
  return view(deps, requests, b, stored ? 201 : 200);
}

/** How many requests one sweep looks at, and how old a request may be that nothing was done about yet. */
const SWEEP_LIMIT = 50, NEW_FOR_HOURS = 24;

/** Go on with the requests that wait for the provider, and with those that were stored and then interrupted. */
export async function retryRefundRequests(deps: PaymentSliceDeps, requests: RefundRequestStore): Promise<number> {
  const rows = await requests.waiting(new Date(deps.now().getTime() - NEW_FOR_HOURS * 3_600_000).toISOString(), SWEEP_LIMIT);
  if (!rows.ok) { logger.warn({ detail: rows.detail }, "refund requests could not be read"); return 0; }
  for (const r of rows.value) {
    try {
      const b = await deps.store.loadBooking(r.bookingId);
      if (!b.ok) continue;
      if (b.value && b.value.travelerId === r.reporterId) await work(deps, requests, b.value, r);
      // The support queue also takes this category from a Buddy, who has no payment to ask back.
      else await requests.note(r, { notes: "Needs a decision: this was not asked by the traveller of the booking.", updatedAt: stampAfter(r.updatedAt, deps.now()) });
    } catch (err) { logger.warn({ err, bookingId: r.bookingId }, "refund request awaits the next try"); }
  }
  return rows.value.length;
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
    list: (bookingId, reporterId) => many(table().select(COLUMNS).eq("booking_id", bookingId).eq("reporter_id", reporterId).eq("category", "refund_request").order("created_at", { ascending: false })),
    insert: (r) => written(table().insert({
      id: r.id, booking_id: r.bookingId, reporter_id: r.reporterId, category: "refund_request", details: r.details, status: r.status, created_at: r.createdAt, updated_at: r.updatedAt,
    }).select("id")),
    note: (held, patch) => {
      const q = table().update({ admin_notes: patch.notes, updated_at: patch.updatedAt, ...(patch.status ? { status: patch.status, resolved_at: patch.updatedAt } : {}) }).eq("id", held.id).eq("status", "open");
      return written((held.notes === null ? q.is("admin_notes", null) : q.eq("admin_notes", held.notes)).select("id"));
    },
    waiting: async (newSince, limit) => {
      const open = () => table().select(COLUMNS).eq("category", "refund_request").eq("status", "open");
      const [fresh, held] = await Promise.all([
        many(open().is("admin_notes", null).gte("created_at", newSince).order("updated_at", { ascending: true }).limit(limit)),
        many(open().like("admin_notes", `${AUTOMATIC}%`).order("updated_at", { ascending: true }).limit(limit)),
      ]);
      return !fresh.ok ? fresh : !held.ok ? held : { ok: true, value: [...fresh.value, ...held.value] };
    },
  };
}
