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
  const rows = a.p_changes.map((c: any) => ({
    booking_id: a.p_booking, requested_by: a.p_actor, change_field: c.field,
    current_value: c.current ?? {}, proposed_value: c.proposed ?? {}, reason: a.p_reason ?? null,
  }));
  if (rows.length > 0) {
    const { error: insertError } = await db.from("buddy_booking_change_requests").insert(rows);
    if (insertError) return { data: null, error: insertError };
  }
  return { data: { outcome: "ok", status: b.status, stored: rows.length }, error: null };
}

/** Wrap a fake client so the RAB-05 answer owners resolve against its own store. */
export function withAnswerOwner<C extends Client>(client: C): C {
  const inner = typeof client.rpc === "function" ? client.rpc.bind(client) : null;
  const wrapped = Object.create(client) as C;
  (wrapped as any).rpc = (name: string, args: any) => {
    if (name === "rab_answer_open_request") return answer(client, args);
    if (name === "rab_suggest_booking_changes") return suggest(client, args);
    if (inner) return inner(name, args);
    return Promise.resolve({ data: null, error: { code: "PGRST202", message: `fake: no rpc ${name}` } });
  };
  return wrapped;
}
