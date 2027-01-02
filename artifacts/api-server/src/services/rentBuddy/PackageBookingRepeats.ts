/**
 * Booking a package is asked for once, however often the request arrives.
 *
 * The booking carries a key (rent_buddy_bookings.rab_open_key), and the database keeps one booking for each traveler and key
 * (rab_open_key_once, 4202). An app that sends an `operationId` gets that one. Without it the key is made of what is asked
 * for: the same package, day, group, notes and way of paying is the same request while the first one is still waiting or
 * arranged. Once that is over it can be asked for again: then the key is made of the earlier booking as well, so that two
 * taps are one booking again.
 *
 * A request that names no day is for today, and is stored with that day. With an `operationId` its repeat is the same request
 * on the next day too: then "today" is the day on which the first one was made. Without one it is another request then:
 * nothing tells a repeat from somebody who wants today, and yesterday's booking is no answer to that.
 */
import { createHash } from "node:crypto";
import { answerWindowOpen } from "../../lib/rentBuddyAnswerWindow.js";

const OPERATION = /^[A-Za-z0-9._:-]{8,100}$/;
/** The columns came with 4202. Without them a package is booked as before. */
const NOT_THERE = ["42703", "PGRST204", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"];
const ARRANGED = ["scheduled", "confirmed", "in_progress"], WAITING = ["pending", "requested"];
const digestOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export interface PackageRequest { traveler: string; packageId: string; /** The day it is for, and what the request itself said. */ day: unknown; sentDay: unknown; groupSize: unknown; notes: unknown; paymentMode: unknown; operationId: unknown }
export type PackageRequestState =
  /** Not booked yet: store these with the booking. */
  | { kind: "new"; columns: { rab_open_key?: string; rab_open_digest?: string } }
  | { kind: "booked"; booking: Record<string, any> }
  | { kind: "other_terms" } | { kind: "invalid" } | { kind: "unread"; error: unknown };

export async function packageRequestState(db: any, asked: PackageRequest): Promise<PackageRequestState> {
  if (asked.operationId !== undefined && (typeof asked.operationId !== "string" || !OPERATION.test(asked.operationId))) return { kind: "invalid" };
  const digestFor = (day: unknown) => digestOf(["package", asked.packageId, day, asked.groupSize ?? 1, asked.notes ?? null, asked.paymentMode ?? null]), digest = digestFor(asked.day);
  const mine = db.from("rent_buddy_bookings").select("*").eq("traveler_id", asked.traveler);
  const { data, error } = await (asked.operationId ? mine.eq("rab_open_key", `package:${asked.operationId}`) : mine.eq("rab_open_digest", digest))
    .order("created_at", { ascending: false }).limit(1);
  if (error) return NOT_THERE.includes(error.code) ? { kind: "new", columns: {} } : { kind: "unread", error };
  const earlier = data?.[0];
  if (asked.operationId) {
    if (!earlier) return { kind: "new", columns: { rab_open_key: `package:${asked.operationId}`, rab_open_digest: digest } };
    const days = asked.sentDay == null ? daysOfRequest(earlier.created_at) : [asked.sentDay];
    return days.some((day) => digestFor(day) === earlier.rab_open_digest) ? { kind: "booked", booking: earlier } : { kind: "other_terms" };
  }
  if (earlier && (ARRANGED.includes(earlier.status) || (WAITING.includes(earlier.status) && answerWindowOpen(earlier, Date.now())))) return { kind: "booked", booking: earlier };
  return { kind: "new", columns: { rab_open_key: `package:${earlier ? digestOf([digest, earlier.id]) : digest}`, rab_open_digest: digest } };
}

/** What was "today" when this booking was asked for. Around midnight the server and the database can be on two days. */
function daysOfRequest(createdAt: string): string[] {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? [] : [at, at - 300_000, at + 300_000].map((moment) => new Date(moment).toISOString().slice(0, 10));
}

/** What the traveler reads of their own booking: what they asked for, what it costs, and what GET /rent-a-buddy/bookings/:id says. */
const THEIR_COLUMNS = ["id", "buddy_id", "traveler_id", "package_id", "trip_id", "booking_date", "start_time", "duration_h", "group_size", "is_group_booking", "city", "country_code", "category",
  "notes", "route_plan", "payment_mode", "pricing_type", "total_usd", "deposit_usd", "cash_balance_usd", "deposit_rule_applied", "deposit_percent", "deposit_reason",
  "cash_balance_confirmed_by_buddy", "cash_balance_confirmed_by_traveler", "status", "expires_at", "cancelled_at", "confirmed_at", "started_at", "completed_at", "telegraph_thread_id",
  "stay_connected_traveler", "stay_connected_buddy", "is_test_booking", "created_at", "updated_at"];

/**
 * The booking as this route answers it, the first time and again. The row also holds what one person told only our team
 * (safety_status, dispute_reason) and what the server keeps for itself. By the time of a repeat that can be there.
 */
export function packageBookingForTraveler(row: Record<string, any>): Record<string, any> {
  const shown = Object.fromEntries(THEIR_COLUMNS.filter((column) => column in row).map((column) => [column, row[column]]));
  return row.rab_assignment_ended_at ? { ...shown, telegraph_thread_id: null } : shown;
}
