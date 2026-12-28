/**
 * Raising and answering a change to a Buddy booking. The database decides both, in one transaction each (migration 4467):
 * rab_raise_booking_change files a request, and rab_decide_booking_change changes the booking and records the answer
 * together, or does neither. The routes in routes/rentABuddy.ts check what they can say better beforehand, and tell the
 * history and the other person only after `ok`.
 *
 * There is no other way to answer. Where the two functions are not installed yet the server refuses with 503.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { bookingChangeRefusal } from "../../lib/bookingChangeRefusal.js";
import type { CertifiedLayoverChange } from "../airport/LayoverBuddyBooking.js";

type Failure = { code?: string; message: string; details?: string };
export type Refusal = { status: number; body: Record<string, unknown> };

/** The function is missing, or our own client could not see whether its migration is installed. */
const NOT_INSTALLED = ["PGRST202", "42883", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"];
/** PostgreSQL ended the transaction because two of them waited for each other. Nothing of it is written, and the other one goes on. */
const ENDED = ["40P01", "40001"];
/** The same after a limit on the wait or on the time: nothing is written, but the lock may still be held. */
const WAITED_TOO_LONG = ["55P03", "57014"];
const tryLater = (message: string): Refusal => ({ status: 503, body: { error: "precondition_unavailable", retryable: true, message } });
const refuse = (status: number, error: string, message?: string): Refusal => ({ status, body: { error, ...(message ? { message } : {}) } });

const unusable = refuse(409, "change_request_unusable", "What this change request asks for cannot be put on the booking. Decline it and suggest another change.");

/**
 * What a change request is now, for reading. A request is open strictly before its deadline, and nobody writes `expired`
 * at that moment. Whether an answer comes in time is decided by the database, by its own clock.
 */
export function changeStatusNow(row: { status: string; expires_at?: string | null }): string {
  return row.status === "pending" && row.expires_at && Date.parse(row.expires_at) <= Date.now() ? "expired" : row.status;
}

export interface NewChange { actor: string; bookingId: string; field: string; proposed: unknown; reason: unknown }
type Raised = { ok: true; request: Record<string, any>; bookingStatus: string } | { ok: false; refusal: Refusal; failure?: Failure };

export async function raiseBookingChange(db: SupabaseClient, change: NewChange): Promise<Raised> {
  const { data, error } = await db.rpc("rab_raise_booking_change", {
    p_actor: change.actor, p_booking: change.bookingId, p_field: change.field, p_proposed: change.proposed, p_reason: change.reason ?? null,
  });
  if (data?.outcome === "ok") return { ok: true, request: data.request, bookingStatus: data.status };
  const no = (refusal: Refusal): Raised => ({ ok: false, refusal, ...(error ? { failure: error } : {}) });
  switch (data?.outcome) {
    case "open_request": return no(refuse(409, "conflict", `A pending change request for '${change.field}' already exists. Respond to it before raising another.`));
    case "request_expired": return no(refuse(422, "request_expired", "This booking request has expired; changes can no longer be suggested."));
    case "invalid_transition": return no({ status: 409, body: { error: "invalid_transition", message: "Change requests can only be raised before the session starts.", currentStatus: data.status } });
    case "not_found": return no(refuse(404, "not_found"));
    case "forbidden": return no(refuse(403, "forbidden"));
    default: return no(tryLater("We could not file this change request. Please try again shortly."));
  }
}

export interface ChangeAnswer { actor: string; bookingId: string; requestId: string; decision: "accept" | "decline"; note: unknown; layover?: CertifiedLayoverChange | null }
type Decided = { ok: true; status: "approved" | "declined"; field: string; requestedBy: string | null; bookingStatus: string }
  | { ok: false; refusal?: Refusal; blockedDay?: string; failure?: Failure };

export async function decideBookingChange(db: SupabaseClient, answer: ChangeAnswer): Promise<Decided> {
  const decide = () => db.rpc("rab_decide_booking_change", {
    p_actor: answer.actor, p_booking: answer.bookingId, p_request: answer.requestId, p_decision: answer.decision,
    p_note: answer.note ?? null, p_layover: answer.layover ?? null,
  });
  let { data, error } = await decide();
  if (error && ENDED.includes(error.code)) ({ data, error } = await decide()); // it looks at everything again, so this is safe
  if (error || !data?.outcome) {
    if (!error || [...NOT_INSTALLED, ...ENDED, ...WAITED_TOO_LONG].includes(error.code)) return { ok: false, refusal: tryLater("Changes to a booking cannot be answered at the moment. Please try again shortly."), ...(error ? { failure: error } : {}) };
    if (answer.layover) return { ok: false, refusal: refuse(409, "layover_change_not_applied"), failure: error };
    if (error.code === "23P01") return { ok: false, refusal: refuse(409, "schedule_conflict", "Another booking takes that time.") };
    if (error.code === "23503") return { ok: false, refusal: unusable }; // a package that does not exist, or not any more
    const terms = bookingChangeRefusal(error, "terms");
    if (terms) return { ok: false, refusal: { status: 409, body: terms } };
    if (error.message === "immutable_appointment_terms") return { ok: false, refusal: refuse(409, "appointment_review_required", "An exact appointment does not change. Agree on a new offer.") };
    return { ok: false, failure: error };
  }
  const no = (refusal: Refusal): Decided => ({ ok: false, refusal });
  switch (data.outcome) {
    case "ok": return { ok: true, status: data.status, field: data.field, requestedBy: data.requestedBy ?? null, bookingStatus: data.bookingStatus };
    case "decided": return no({ status: 409, body: { error: "change_request_decided", message: `This change request was already ${data.status === "approved" ? "accepted" : "declined"}.`, requestStatus: data.status } });
    case "expired": return no(refuse(409, "change_request_expired", "This change request has expired. Suggest the change again."));
    case "stale": return no(refuse(409, "change_request_stale", "The booking or this change request changed in the meantime. Look at the booking and suggest the change again."));
    case "unusable": return no(unusable);
    case "request_expired": return no(refuse(422, "request_expired", "This booking request has expired and can no longer be changed."));
    case "invalid_transition": return no(refuse(409, "invalid_transition", "This booking can't be changed any more."));
    case "buddy_unavailable": return { ok: false, blockedDay: data.exceptionType };
    case "layover_not_certified": return no(refuse(409, "layover_change_not_applied"));
    case "own_request": return no(refuse(403, "forbidden", "You cannot respond to your own change request."));
    case "forbidden": return no(refuse(403, "forbidden"));
    default: return no(refuse(404, "not_found", "No pending change request found."));
  }
}
