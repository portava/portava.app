/**
 * Raising and answering a change to a Buddy booking. The database decides both, in one transaction each (migration 4467):
 * rab_raise_booking_change files a request, and rab_decide_booking_change changes the booking and records the answer. Each
 * writes its line of the history with it, or does none of it. The routes in routes/rentABuddy.ts check what they can say
 * better beforehand, and tell the other person only after `ok`.
 *
 * There is no other way to answer. Where the two functions are not installed yet the server refuses with 503.
 */
import { isDeepStrictEqual } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bookingChangeRefusal } from "../../lib/bookingChangeRefusal.js";
import type { CertifiedLayoverChange } from "../airport/LayoverBuddyBooking.js";

type Failure = { code?: string; message: string; details?: string };
export type Refusal = { status: number; body: Record<string, unknown> };

/** The function is missing, or our own client could not see whether its migration is installed. */
const NOT_INSTALLED = ["PGRST202", "42883", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"];
/** PostgreSQL ended the transaction because two of them waited for each other. Nothing of it is written, and the other one goes on. */
const ENDED = ["40P01", "40001"];
/** The answer of `call`, which is sent again, twice at most, when the database ended it. For a call that looks at everything again. */
export async function repeatWhenEnded<T extends { error: { code?: string } | null } = any>(call: () => PromiseLike<T>): Promise<T> {
  let answer = await call();
  for (let again = 0; again < 2 && ENDED.includes(answer.error?.code ?? ""); again += 1) answer = await call();
  return answer;
}
/** The same after a limit on the wait or on the time: nothing is written, but the lock may still be held. */
const WAITED_TOO_LONG = ["55P03", "57014"];
/** What the database refuses has a code. Without one, or when its gateway lost the connection to it (PGRST001), the reply is lost and the work may be done. */
export const replyLost = (error: { code?: string } | null | undefined): boolean => !!error && (!error.code || error.code === "PGRST001");
export const noAnswer: Refusal = { status: 504, body: { error: "no_answer", message: "We did not get an answer, so this may or may not have been saved. Look at the booking before you try again." } };
const tryLater = (message: string): Refusal => ({ status: 503, body: { error: "precondition_unavailable", retryable: true, message } });
const refuse = (status: number, error: string, message?: string): Refusal => ({ status, body: { error, ...(message ? { message } : {}) } });

const expired = refuse(409, "change_request_expired", "This change request has expired. Suggest the change again.");
const decidedAs = (status: string): Refusal => ({ status: 409, body: { error: "change_request_decided", message: `This change request was already ${status === "approved" ? "accepted" : "declined"}.`, requestStatus: status } });

/** Why the database takes no such new terms (rab_change_refusal), when they are asked for and when they are accepted. */
const NOT_POSSIBLE: Record<string, string> = {
  unusable: "What this change asks for cannot be put on the booking.",
  day_over: "That day is over.",
  service_fixed: "The service was bought with this booking and cannot be exchanged on it.",
  service_not_offered: "This Buddy does not offer that service.", price_settled: "The price of this booking is already paid, or a payment for it was started and is still open.",
};
export const changeNotPossible = (outcome: string | undefined): Refusal | null =>
  outcome && NOT_POSSIBLE[outcome] ? refuse(409, "change_not_possible", `${NOT_POSSIBLE[outcome]} Suggest another change.`) : null;

/** The same for a request that is on file. */
export const unusable = (outcome = "unusable") => refuse(409, "change_request_unusable", `${NOT_POSSIBLE[outcome]} Decline it and suggest another change.`);

/** A notice about one request. Two requests of a booking are told apart, and the same answer is told once. */
export const aboutChange = (requestId: string) => ({ sourceType: "booking_change_request", sourceId: requestId });

/**
 * What a change request is now, for reading. A request is open strictly before its deadline, and nobody writes `expired`
 * at that moment. Whether an answer comes in time is decided by the database, by its own clock.
 */
export function changeStatusNow(row: { status: string; expires_at?: string | null }): string {
  return row.status === "pending" && row.expires_at && Date.parse(row.expires_at) <= Date.now() ? "expired" : row.status;
}

export interface NewChange { actor: string; bookingId: string; field: string; proposed: unknown; reason: unknown }
type Raised = { ok: true; request: Record<string, any> } | { ok: false; refusal: Refusal; failure?: Failure };

export async function raiseBookingChange(db: SupabaseClient, change: NewChange): Promise<Raised> {
  const before = await openOf(db, change);
  const { data, error } = await db.rpc("rab_raise_booking_change", {
    p_actor: change.actor, p_booking: change.bookingId, p_field: change.field, p_proposed: change.proposed, p_reason: change.reason ?? null,
  });
  if (data?.outcome === "ok") return { ok: true, request: data.request };
  if (replyLost(error)) {
    const [request] = await filedAfterLostReply(db, change, [change], before);
    return request ? { ok: true, request } : { ok: false, refusal: noAnswer, failure: error! };
  }
  const no = (refusal: Refusal): Raised => ({ ok: false, refusal, ...(error ? { failure: error } : {}) });
  switch (data?.outcome) {
    case "open_request": return no(refuse(409, "conflict", `A pending change request for '${change.field}' already exists. Respond to it before raising another.`));
    case "request_expired": return no(refuse(422, "request_expired", "This booking request has expired; changes can no longer be suggested."));
    case "invalid_transition": return no({ status: 409, body: { error: "invalid_transition", message: "Change requests can only be raised before the session starts.", currentStatus: data.status } });
    case "not_found": return no(refuse(404, "not_found"));
    case "forbidden": return no(refuse(403, "forbidden"));
    default: return no(changeNotPossible(data?.outcome) ?? tryLater("We could not file this change request. Please try again shortly."));
  }
}

type By = { actor: string; bookingId: string; reason: unknown };
/** The open requests of this person on the booking, or null when they cannot be read. */
async function openOf(db: SupabaseClient, by: By): Promise<Record<string, any>[] | null> {
  const { data, error } = await db.from("buddy_booking_change_requests").select("*").eq("booking_id", by.bookingId).eq("requested_by", by.actor).eq("status", "pending");
  return error ? null : (data ?? []);
}
/**
 * The requests for exactly these changes that were not there `before`. None when one of them is missing or they cannot be
 * read: then nobody knows, because it may still be on its way. An earlier request for the same is not this one: it may be
 * past its deadline or about an old value, and the other person has been told of it.
 */
async function filedAfterLostReply(db: SupabaseClient, by: By, changes: { field: string; proposed: unknown }[], before: Record<string, any>[] | null): Promise<Record<string, any>[]> {
  const now = before && await openOf(db, by);
  if (!now) return [];
  const found = changes.map((change) => now.find((row) => !before.some((old) => old.id === row.id) && row.change_field === change.field
    && isDeepStrictEqual(row.proposed_value, change.proposed) && row.reason === (by.reason ?? null)));
  return found.every((row) => row !== undefined) ? found : [];
}

type Suggestion = { actor: string; bookingId: string; buddy: string; traveler: string; quote: number | null; changes: { field: string; proposed: unknown }[]; reason: unknown };
/** The answer of rab_suggest_booking_changes. `recorded`: the line of the history is written, which 4372's text does not do. */
export async function suggestBookingChanges(db: SupabaseClient, s: Suggestion): Promise<{ decision: { outcome: string; status?: string; recorded?: boolean } | null; error: Failure | null }> {
  const before = await openOf(db, s);
  const { data, error } = await db.rpc("rab_suggest_booking_changes", {
    p_actor: s.actor, p_booking: s.bookingId, p_buddy: s.buddy, p_traveler: s.traveler, p_quote: s.quote, p_changes: s.changes, p_reason: s.reason ?? null,
  });
  const [filed] = replyLost(error) ? await filedAfterLostReply(db, s, s.changes, before) : [];
  if (filed) {
    const { data: lines, error: unread } = await db.from("buddy_booking_events").select("id").eq("booking_id", s.bookingId).eq("actor_user_id", s.actor)
      .eq("event", "changes_suggested").gte("created_at", filed.created_at).limit(1);
    return { decision: { outcome: "ok", recorded: !!unread || (lines ?? []).length > 0 }, error: null }; // unread: rather no line than two
  }
  return { decision: data, error };
}

export interface ChangeAnswer { actor: string; bookingId: string; requestId: string; decision: "accept" | "decline"; note: unknown; layover?: CertifiedLayoverChange | null }
type Decided = { ok: true }
  | { ok: false; refusal?: Refusal; blockedDay?: string; failure?: Failure };

export async function decideBookingChange(db: SupabaseClient, answer: ChangeAnswer): Promise<Decided> {
  const { data, error } = await repeatWhenEnded(() => db.rpc("rab_decide_booking_change", {
    p_actor: answer.actor, p_booking: answer.bookingId, p_request: answer.requestId, p_decision: answer.decision,
    p_note: answer.note ?? null, p_layover: answer.layover ?? null,
  }));
  if (replyLost(error)) return afterLostReply(db, answer, error!);
  if (error || !data?.outcome) {
    if (!error || [...NOT_INSTALLED, ...ENDED, ...WAITED_TOO_LONG].includes(error.code)) return { ok: false, refusal: tryLater("Changes to a booking cannot be answered at the moment. Please try again shortly."), ...(error ? { failure: error } : {}) };
    if (answer.layover) return { ok: false, refusal: refuse(409, "layover_change_not_applied"), failure: error };
    if (error.code === "23P01") return { ok: false, refusal: refuse(409, "schedule_conflict", "Another booking takes that time.") };
    if (error.code === "23503") return { ok: false, refusal: unusable() }; // a package that does not exist, or not any more
    const terms = bookingChangeRefusal(error, "terms");
    if (terms) return { ok: false, refusal: { status: 409, body: terms } };
    if (error.message === "immutable_appointment_terms") return { ok: false, refusal: refuse(409, "appointment_review_required", "An exact appointment does not change. Agree on a new offer.") };
    return { ok: false, failure: error };
  }
  const no = (refusal: Refusal): Decided => ({ ok: false, refusal });
  switch (data.outcome) {
    case "ok": return { ok: true };
    case "decided": return no(decidedAs(data.status));
    case "expired": return no(expired);
    case "stale": return no(refuse(409, "change_request_stale", "The booking or this change request changed in the meantime. Look at the booking and suggest the change again."));
    case "request_expired": return no(refuse(422, "request_expired", "This booking request has expired and can no longer be changed."));
    case "invalid_transition": return no(refuse(409, "invalid_transition", "This booking can't be changed any more."));
    case "buddy_unavailable": return { ok: false, blockedDay: data.exceptionType };
    case "layover_not_certified": return no(refuse(409, "layover_change_not_applied"));
    case "own_request": return no(refuse(403, "forbidden", "You cannot respond to your own change request."));
    case "forbidden": return no(refuse(403, "forbidden"));
    case "unusable": case "day_over": case "service_fixed": case "service_not_offered": case "price_settled": return no(unusable(data.outcome));
    default: return no(refuse(404, "not_found", "No pending change request found."));
  }
}

/** The request says how it was answered. While it is still open the answer may be on its way, so nobody is told that it failed. */
async function afterLostReply(db: SupabaseClient, answer: ChangeAnswer, failure: Failure): Promise<Decided> {
  const { data: now } = await db.from("buddy_booking_change_requests").select("status, responded_by")
    .eq("id", answer.requestId).eq("booking_id", answer.bookingId).maybeSingle();
  const row = now as { status: string; responded_by: string | null } | null;
  if (row?.status === "approved" || row?.status === "declined") {
    return row.responded_by === answer.actor && row.status === (answer.decision === "accept" ? "approved" : "declined")
      ? { ok: true } : { ok: false, refusal: decidedAs(row.status), failure };
  }
  return { ok: false, refusal: row?.status === "expired" ? expired : noAnswer, failure };
}
