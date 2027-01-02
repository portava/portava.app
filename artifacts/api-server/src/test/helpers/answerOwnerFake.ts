/**
 * An in-memory stand-in for the RAB-05 answer write owners, for the hand-rolled
 * supabase fakes that mount routes/rentABuddy.ts (Accept, Decline, Suggest).
 *
 * The real owners are SQL (rab_answer_open_request, rab_suggest_booking_changes):
 * they lock the booking, recheck the actor, the parties, the quote revision, the
 * status and the answer window by PostgreSQL's clock, write, and read the clock
 * again after the write, rolling a late write back. A fake has no locks, no
 * second clock and no rollback, so this reproduces only the OUTCOMES the routes
 * branch on, deciding the window with lib/rentBuddyAnswerWindow.ts at the JS
 * clock (which tests may freeze). It writes through the fake's own table API,
 * with the same compare-and-set the routes used before RAB-05, so the fakes'
 * stores see exactly the rows they saw before.
 *
 * The real owners' behaviour — the boundary at equality, a write that waits past
 * the close, a competing sweep, multi-field atomicity — is proven against
 * PostgreSQL by the RAB-05 lab harness, not here.
 *
 * The two owners of a change to a booking (rab_raise_booking_change and
 * rab_decide_booking_change, migration 4467) are here in the same way.
 *
 * Any other rpc name reaches the wrapped client's own rpc (or fails as it would).
 */
import { answerWindowOpen } from "../../lib/rentBuddyAnswerWindow.js";
import type { AnswerWindowRow } from "../../lib/rentBuddyAnswerWindow.js";

type Client = { from: (table: string) => any; rpc?: (name: string, args: any) => any };
type Result = { data: unknown; error: unknown };

const AWAITING = ["pending", "requested"];

async function readBooking(db: Client, id: unknown): Promise<{ row: any; error: unknown }> {
  const { data, error } = await db.from("rent_buddy_bookings").select("*").eq("id", id).maybeSingle();
  return { row: data, error };
}

async function answer(db: Client, a: any): Promise<Result> {
  if (!["accept", "decline"].includes(a?.p_action)) return { data: { outcome: "invalid" }, error: null };
  const { row: b, error } = await readBooking(db, a.p_booking);
  if (error) return { data: null, error };
  if (!b || (b.buddy_id !== undefined && b.buddy_id !== a.p_buddy)) return { data: { outcome: "not_found" }, error: null };
  if (b.traveler_id !== undefined && b.traveler_id !== a.p_traveler) return { data: { outcome: "party_changed", status: b.status }, error: null };
  if (b.rab_quote_version != null) return { data: { outcome: "quote_owned", status: b.status }, error: null };
  if (!AWAITING.includes(b.status)) return { data: { outcome: "invalid_transition", status: b.status }, error: null };
  if (!answerWindowOpen(b as AnswerWindowRow, Date.now())) return { data: { outcome: "request_expired", status: b.status }, error: null };
  const at = new Date().toISOString();
  const patch = a.p_action === "accept"
    ? { status: "scheduled", confirmed_at: at, updated_at: at }
    : { status: "declined", decline_reason: a.p_decline_reason ?? null, updated_at: at };
  const { data: rows, error: writeError } = await db.from("rent_buddy_bookings")
    .update(patch).eq("id", a.p_booking).in("status", AWAITING).select("id");
  if (writeError) return { data: null, error: writeError };
  if (Array.isArray(rows) && rows.length === 0) return { data: { outcome: "invalid_transition", status: b.status }, error: null };
  return { data: { outcome: "ok", fromStatus: b.status }, error: null };
}

async function suggest(db: Client, a: any): Promise<Result> {
  if (!Array.isArray(a?.p_changes)) return { data: { outcome: "invalid" }, error: null };
  const { row: b, error } = await readBooking(db, a.p_booking);
  if (error) return { data: null, error };
  if (!b) return { data: { outcome: "not_found" }, error: null };
  if ((b.buddy_id !== undefined && b.buddy_id !== a.p_buddy) || (b.traveler_id !== undefined && b.traveler_id !== a.p_traveler)) {
    return { data: { outcome: "party_changed", status: b.status }, error: null };
  }
  if ((b.rab_quote_version ?? null) !== (a.p_quote ?? null)) return { data: { outcome: "quote_changed", status: b.status }, error: null };
  if (AWAITING.includes(b.status)) {
    if (!answerWindowOpen(b as AnswerWindowRow, Date.now())) return { data: { outcome: "request_expired", status: b.status }, error: null };
  } else if (!["confirmed", "scheduled"].includes(b.status)) {
    return { data: { outcome: "invalid_transition", status: b.status }, error: null };
  }
  for (const c of a.p_changes) await closeOpen(db, a.p_booking, c.field); // the newest suggestion for a field takes the place of an open one (4467)
  const rows = a.p_changes.map((c: any) => ({
    booking_id: a.p_booking, requested_by: a.p_actor, change_field: c.field,
    current_value: c.field === "meeting_place" ? {} : { [TERMS[c.field]![0]]: b[TERMS[c.field]![1]] ?? null }, proposed_value: c.proposed ?? {}, reason: a.p_reason ?? null,
  }));
  if (rows.length > 0) {
    const { error: insertError } = await db.from("buddy_booking_change_requests").insert(rows);
    if (insertError) return { data: null, error: insertError };
  }
  return { data: { outcome: "ok", status: b.status, stored: rows.length }, error: null };
}

const REQUESTS = "buddy_booking_change_requests";
const closeOpen = (db: Client, booking: unknown, field: unknown) =>
  db.from(REQUESTS).update({ status: "expired" }).eq("booking_id", booking).eq("change_field", field).eq("status", "pending");
const past = (at: unknown) => typeof at === "string" && Date.parse(at) <= Date.now();
const CHANGEABLE = ["pending", "requested", "confirmed", "scheduled"];
/** Each field: its key in the request, and its column on the booking. */
const TERMS: Record<string, [string, string]> = {
  date: ["date", "booking_date"], start_time: ["start_time", "start_time"], duration_h: ["duration_h", "duration_h"],
  service: ["service_id", "package_id"], price_usd: ["price_usd", "total_usd"], meeting_place: ["meeting_place", "rab_meeting_label"],
};

/** rab_raise_booking_change (4467), without its lock: one open request for each booking and field. */
async function raiseChange(db: Client, a: any): Promise<Result> {
  const { row: b, error } = await readBooking(db, a.p_booking);
  if (error) return { data: null, error };
  if (!b) return { data: { outcome: "not_found" }, error: null };
  if (!CHANGEABLE.includes(b.status)) return { data: { outcome: "invalid_transition", status: b.status }, error: null };
  if (AWAITING.includes(b.status) && !answerWindowOpen(b, Date.now())) return { data: { outcome: "request_expired" }, error: null };
  const { data: open, error: unread } = await db.from(REQUESTS).select("*")
    .eq("booking_id", a.p_booking).eq("change_field", a.p_field).eq("status", "pending").maybeSingle();
  if (unread) return { data: null, error: unread };
  const [key, column] = TERMS[a.p_field]!;
  if (open && !past(open.expires_at) && (open.current_value?.[key] ?? null) === (b[column] ?? null)) return { data: { outcome: "open_request" }, error: null };
  if (open) await closeOpen(db, a.p_booking, a.p_field);
  const { data: request, error: refused } = await db.from(REQUESTS).insert({
    booking_id: a.p_booking, requested_by: a.p_actor, change_field: a.p_field, status: "pending",
    current_value: { [key]: b[column] ?? null }, proposed_value: a.p_proposed, reason: a.p_reason ?? null,
  }).select().maybeSingle();
  if (refused) return { data: null, error: refused };
  await db.from("buddy_booking_events").insert({ booking_id: a.p_booking, actor_user_id: a.p_actor, event: "change_request_raised", from_status: b.status, to_status: b.status,
    metadata: { change_field: a.p_field, proposed_value: a.p_proposed, change_request_id: request?.id } });
  return { data: { outcome: "ok", status: b.status, request }, error: null };
}

/**
 * rab_decide_booking_change (4467), without its locks, its second look at the clock and its one transaction, and without
 * the layover path. Those are proven on PostgreSQL by db/rabOneChangeDecision.db.test.ts.
 */
async function decideChange(db: Client, a: any): Promise<Result> {
  const { row: b, error } = await readBooking(db, a.p_booking);
  if (error) return { data: null, error };
  const { data: c, error: unread } = await db.from(REQUESTS).select("*").eq("id", a.p_request).eq("booking_id", a.p_booking).maybeSingle();
  if (unread) return { data: null, error: unread };
  if (!b || !c) return { data: { outcome: "not_found" }, error: null };
  const say = (outcome: string, more: object = {}): Result => ({ data: { outcome, ...more }, error: null });
  if (c.requested_by === a.p_actor) return say("own_request");
  if (["approved", "declined"].includes(c.status)) return say("decided", { status: c.status });
  if (past(c.expires_at)) return say("expired");
  if (c.status !== "pending") return say("stale");
  const at = new Date().toISOString(), status = a.p_decision === "accept" ? "approved" : "declined";
  if (a.p_decision === "accept") {
    if (!CHANGEABLE.includes(b.status)) return say("invalid_transition", { status: b.status });
    if (AWAITING.includes(b.status) && !answerWindowOpen(b, Date.now())) return say("request_expired");
    const [key, column] = TERMS[c.change_field]!, proposed = c.proposed_value?.[key];
    if (key !== "meeting_place" && (c.current_value?.[key] ?? null) !== (b[column] ?? null)) return say("stale");
    if (proposed === undefined || proposed === null || proposed === "") return say("unusable");
    const { data: rows, error: refused } = await db.from("rent_buddy_bookings")
      .update({ [column]: proposed, updated_at: at }).eq("id", a.p_booking).in("status", CHANGEABLE).select("id");
    if (refused) return { data: null, error: refused };
    if (Array.isArray(rows) && rows.length === 0) return say("invalid_transition", { status: b.status });
  }
  const { error: refused } = await db.from(REQUESTS)
    .update({ status, responded_by: a.p_actor, response_note: a.p_note ?? null, responded_at: at }).eq("id", a.p_request);
  if (refused) return { data: null, error: refused };
  await db.from("buddy_booking_events").insert({ booking_id: a.p_booking, actor_user_id: a.p_actor, event: `change_request_${status}`, from_status: b.status, to_status: b.status,
    metadata: { change_request_id: a.p_request, change_field: c.change_field, decision: a.p_decision, response_note: a.p_note ?? null } });
  return say("ok", { status, field: c.change_field, requestedBy: c.requested_by, bookingStatus: b.status });
}

/** Wrap a fake client so the RAB-05 answer owners resolve against its own store. */
export function withAnswerOwner<C extends Client>(client: C): C {
  const inner = typeof client.rpc === "function" ? client.rpc.bind(client) : null;
  const wrapped = Object.create(client) as C;
  (wrapped as any).rpc = (name: string, args: any) => {
    if (name === "rab_answer_open_request") return answer(client, args);
    if (name === "rab_suggest_booking_changes") return suggest(client, args);
    if (name === "rab_raise_booking_change") return raiseChange(client, args);
    if (name === "rab_decide_booking_change") return decideChange(client, args);
    if (inner) return inner(name, args);
    return Promise.resolve({ data: null, error: { code: "PGRST202", message: `fake: no rpc ${name}` } });
  };
  return wrapped;
}
