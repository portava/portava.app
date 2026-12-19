/**
 * The administrators' queue of Rent-a-Buddy safety alerts (rent_buddy_safety_events).
 *
 * Owner, 2026-12-18: "Keep safety reports confidential. Only authorized
 * administrators may see the reporter's identity and report contents."
 *
 *  - Order: the most urgent kind first, the newest first inside a kind.
 *  - A failed read THROWS. The caller answers an error: an alert that could not
 *    be read must never look like "no open alerts".
 *  - An administrator who is on the booking, or is the person an alert is about,
 *    is not an authorized reader of it. It is left out of their list, totals,
 *    counts and cursors (lib/adminOwnCases.ts): nothing says that it exists.
 *  - Who handled an alert, and their note, are rows of rent_buddy_admin_actions.
 *    They are NOT written to rent_buddy_safety_events.admin_notes: that row is
 *    also read by the route that answers the person who reported. No client
 *    reads the table itself (migration 4399).
 */

import { UnreadableError, leaveOutOwnCases, readOwnCases, type OwnCases } from "./adminOwnCases.js";

/** Every rent_buddy_safety_event_type, by urgency. The database test compares this list with the enum. */
export const SAFETY_ALERT_TIERS: readonly (readonly string[])[] = [
  ["emergency_phrase_triggered", "feel_unsafe"],
  ["comfort_check_distress", "end_early", "harassment_reported", "nightlife_unsafe_end", "private_meetup_violation", "abandoned_booking"],
  ["no_show", "unapproved_extra_guest", "off_app_payment_attempt", "venue_scam_complaint", "route_change_unapproved"],
];
export const SAFETY_ALERT_STATUSES = ["open", "reviewing", "resolved"] as const;
export type SafetyAlertStatus = (typeof SAFETY_ALERT_STATUSES)[number];

export const SAFETY_ALERT_TARGET = "safety_event"; // rent_buddy_admin_actions.target_type
const PAGE_SIZE = 25;

/** What an administrator may do with an alert. Each step starts from one status, so of two people acting at once one is refused. */
export const SAFETY_ALERT_ACTIONS = {
  take:    { from: "open",      to: "reviewing", logged: "safety_alert_taken" },
  release: { from: "reviewing", to: "open",      logged: "safety_alert_released" },
  resolve: { from: "reviewing", to: "resolved",  logged: "safety_alert_resolved" },
  reopen:  { from: "resolved",  to: "open",      logged: "safety_alert_reopened" },
} as const;
export type SafetyAlertAction = keyof typeof SAFETY_ALERT_ACTIONS;

export { UnreadableError as SafetyAlertReadError } from "./adminOwnCases.js";
/** The columns of an alert that name a person of it. */
export const ALERT_PEOPLE = ["actor_user_id", "target_user_id"] as const;
/** An alert somebody took this long ago and has not closed is marked. */
export const HELD_LONG_MS = 60 * 60_000;

type Row = Record<string, any>;
type Answer = { data: unknown; error: unknown; count?: number | null };

async function must(what: string, read: PromiseLike<Answer>): Promise<{ rows: Row[]; count: number | null }> {
  const { data, error, count } = await read;
  if (error || (data !== null && !Array.isArray(data))) throw new UnreadableError(what, error ?? "not a row list");
  return { rows: (data ?? []) as Row[], count: count ?? null };
}
const ids = (values: unknown[]) => [...new Set(values.filter((v): v is string => typeof v === "string" && v !== ""))];
async function byId(sc: any, what: string, table: string, columns: string, wanted: string[]): Promise<Map<string, Row>> {
  if (wanted.length === 0) return new Map();
  const { rows } = await must(what, sc.from(table).select(columns).in("id", wanted));
  return new Map(rows.map((r) => [r.id, r]));
}

/** Who is on the booking of each event: user ids, and which of them is the traveller and the Buddy. */
export interface BookingPeople { booking: Row | null; travelerId: string | null; buddyUserId: string | null; everyone: string[] }

/** Throws when the bookings or the Buddy profiles cannot be read: an unknown person on a booking is not "nobody". */
export async function readBookingPeople(sc: any, bookingIds: unknown[]): Promise<Map<string, BookingPeople>> {
  const bookings = await byId(sc, "bookings", "rent_buddy_bookings",
    "id, traveler_id, buddy_id, group_lead_id, city, category, status, booking_date, start_time, duration_h, rab_starts_at, rab_zone", ids(bookingIds));
  const profiles = await byId(sc, "Buddy profiles", "rent_buddy_profiles", "id, user_id", ids([...bookings.values()].map((b) => b.buddy_id)));
  return new Map([...bookings].map(([id, booking]) => {
    const buddyUserId = (profiles.get(booking.buddy_id)?.user_id as string | undefined) ?? null;
    return [id, { booking, travelerId: booking.traveler_id ?? null, buddyUserId, everyone: ids([booking.traveler_id, buddyUserId, booking.group_lead_id]) }];
  }));
}
export const NOBODY_KNOWN: BookingPeople = { booking: null, travelerId: null, buddyUserId: null, everyone: [] };

// ── The cursor: "<tier>~<created_at>~<id>" of the last row shown. An offset would skip an alert whenever a colleague takes one above it. ──
const CURSOR = /^([0-2])~(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d))~([0-9a-f-]{36})$/i;
export function parseAlertCursor(value: unknown): { tier: number; at: string; id: string } | null {
  const m = typeof value === "string" ? CURSOR.exec(value) : null;
  return m ? { tier: Number(m[1]), at: m[2]!, id: m[3]! } : null;
}
export const tierOf = (type: string) => SAFETY_ALERT_TIERS.findIndex((t) => t.includes(type));

export async function countSafetyAlerts(sc: any, own: OwnCases, status: SafetyAlertStatus, types?: readonly string[]): Promise<number> {
  let query = leaveOutOwnCases(sc.from("rent_buddy_safety_events").select("id", { count: "exact", head: true }).eq("event_status", status), own, ALERT_PEOPLE);
  if (types) query = query.in("event_type", [...types]);
  const { data, error, count } = await query;
  // A head request answers a count and no rows. Without the count nothing was measured.
  if (error || typeof count !== "number") throw new UnreadableError("the number of alerts", error ?? { data, count });
  return count;
}

/** How many alerts an administrator took more than an hour ago, or that are in no one's hands although they read as taken. */
export async function countAlertsHeldLong(sc: any, own: OwnCases, nowMs: number = Date.now()): Promise<number> {
  let held = 0;
  for (let from = 0; ; from += 100) {
    const { rows } = await must("the alerts being handled", leaveOutOwnCases(sc.from("rent_buddy_safety_events").select("id")
      .eq("event_status", "reviewing"), own, ALERT_PEOPLE).order("id").range(from, from + 99));
    const history = await readAlertHistory(sc, rows.map((r) => r.id));
    held += rows.filter((r) => heldLong(holderOf(history.get(r.id) ?? []), nowMs)).length;
    if (rows.length < 100) return held;
  }
}
const isTake = (s: Row) => s.action === SAFETY_ALERT_ACTIONS.take.logged;
const isPutBack = (s: Row) => s.action === SAFETY_ALERT_ACTIONS.release.logged || s.action === SAFETY_ALERT_ACTIONS.reopen.logged;
/** The row is written before the status and marked after it. Not marked: the step was lost to a colleague, or its answer never came. */
const happened = (s: Row) => s.details?.confirmed !== false;
/** Every "taken" that could be the one that counts now. `steps` is newest first. */
function takers(steps: Row[]): Row[] {
  const known = steps.findIndex((s) => happened(s) && (isTake(s) || isPutBack(s)));
  if (known >= 0 && isTake(steps[known]!)) return [steps[known]!];
  return (known < 0 ? steps : steps.slice(0, known)).filter(isTake);
}
/**
 * The row of the administrator who holds an alert now. Of two who took it at once
 * the one who lost is never the holder: a row that is not marked counts only when
 * no other can be the one.
 */
export function holderOf(steps: Row[]): Row | null {
  const all = takers(steps);
  return all.length === 1 ? all[0]! : null;
}
/** Several took it and no row says who did: nobody may close it before it was put back. */
export const isContested = (steps: Row[]) => takers(steps).length > 1;
/** The step that put an open alert back into the open list, or null when it was never taken. */
export function putBackBy(steps: Row[]): Row | null {
  const taken = steps.findIndex((s) => happened(s) && isTake(s));
  const back = (taken < 0 ? steps : steps.slice(0, taken)).filter(isPutBack);
  return back.find(happened) ?? back.at(-1) ?? null;
}
/** The history as it is shown: without a step that did not happen. The newest row counts when the alert is where it leads. */
function shownSteps(steps: Row[], status: string): Row[] {
  const leads = Object.values(SAFETY_ALERT_ACTIONS).find((a) => a.logged === steps[0]?.action)?.to;
  return steps.filter((s, n) => happened(s) || (isTake(s) ? s === holderOf(steps) : n === 0 && leads === status));
}
const heldLong = (holder: Row | null, nowMs: number) => !holder || nowMs - Date.parse(holder.created_at) > HELD_LONG_MS;

function person(id: string | null, profiles: Map<string, Row>, people: BookingPeople) {
  if (!id) return null;
  const p = profiles.get(id);
  return {
    id,
    name: p?.display_name || p?.name || p?.handle || null,
    handle: p?.handle || p?.username || null,
    role: id === people.travelerId ? "traveler" : id === people.buddyUserId ? "buddy" : null,
  };
}

export async function listSafetyAlerts(
  sc: any,
  opts: { status: SafetyAlertStatus; adminId: string; after: ReturnType<typeof parseAlertCursor> },
): Promise<{ events: Row[]; total: number; next: string | null; own: OwnCases }> {
  const own = await readOwnCases(sc, opts.adminId, "rent_buddy_safety_events");
  const found: Row[] = [];
  for (let tier = opts.after?.tier ?? 0; tier < SAFETY_ALERT_TIERS.length && found.length <= PAGE_SIZE; tier++) {
    let query = leaveOutOwnCases(sc.from("rent_buddy_safety_events").select("*")
      .eq("event_status", opts.status).in("event_type", [...SAFETY_ALERT_TIERS[tier]!]), own, ALERT_PEOPLE);
    if (opts.after?.tier === tier) {
      query = query.or(`created_at.lt.${opts.after.at},and(created_at.eq.${opts.after.at},id.lt.${opts.after.id})`);
    }
    const { rows } = await must("safety alerts", query
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE + 1 - found.length));
    found.push(...rows);
  }
  const total = await countSafetyAlerts(sc, own, opts.status);
  const page = found.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  const next = found.length > PAGE_SIZE && last ? `${tierOf(last.event_type)}~${last.created_at}~${last.id}` : null;

  const [people, history] = await Promise.all([
    readBookingPeople(sc, page.map((e) => e.booking_id)),
    readAlertHistory(sc, page.map((e) => e.id)),
  ]);
  const on = (e: Row) => people.get(e.booking_id) ?? NOBODY_KNOWN;
  const profiles = await byId(sc, "profiles", "profiles", "id, display_name, name, username, handle", ids([
    ...page.flatMap((e) => [e.actor_user_id, e.target_user_id, ...on(e).everyone]),
    ...[...history.values()].flat().map((h) => h.admin_id),
  ]));
  const nowMs = Date.now();
  return {
    total, next, own,
    events: page.map((e) => {
      const steps = shownSteps(history.get(e.id) ?? [], e.event_status).map((h) => ({
        action: h.action, by: profiles.get(h.admin_id)?.display_name || profiles.get(h.admin_id)?.name || null,
        by_me: h.admin_id === opts.adminId, note: h.notes ?? null, at: h.created_at,
      }));
      const p = on(e);
      const b = p.booking;
      const otherId = e.actor_user_id === p.travelerId ? p.buddyUserId : e.actor_user_id === p.buddyUserId ? p.travelerId : e.target_user_id ?? null;
      return {
        ...e,
        held_long: e.event_status === "reviewing" && heldLong(holderOf(history.get(e.id) ?? []), nowMs),
        reporter: person(e.actor_user_id, profiles, p),
        other_person: person(otherId, profiles, p),
        booking: b && {
          id: b.id, city: b.city, category: b.category, status: b.status, booking_date: b.booking_date,
          start_time: b.start_time ?? null, duration_h: b.duration_h ?? null, starts_at: b.rab_starts_at ?? null, zone: b.rab_zone ?? null,
        },
        history: steps,
      };
    }),
  };
}

/** What administrators did with these alerts, newest first. */
export async function readAlertHistory(sc: any, eventIds: unknown[]): Promise<Map<string, Row[]>> {
  const wanted = ids(eventIds);
  const out = new Map<string, Row[]>(wanted.map((id) => [id, []]));
  if (wanted.length === 0) return out;
  const { rows } = await must("the log of administrators' actions", sc.from("rent_buddy_admin_actions")
    .select("id, target_id, admin_id, action, notes, details, created_at")
    .eq("target_type", SAFETY_ALERT_TARGET).in("target_id", wanted)
    .order("created_at", { ascending: false }));
  for (const r of rows) out.get(r.target_id)?.push(r);
  return out;
}

/** One row per alert shown (or one for the empty list) in the access log the Buddy administration already has. A failure is logged and never hides an emergency. */
export async function logSafetyAlertAccess(sc: any, log: any, adminId: string, eventIds: string[], reason: string): Promise<void> {
  const rows = (eventIds.length ? eventIds : ["list"]).map((id) => ({ admin_id: adminId, resource: "safety_alert", resource_id: id, reason }));
  try {
    const { error } = await sc.from("rent_buddy_admin_access_logs").insert(rows);
    if (error) log?.error?.({ err: error, adminId, reason }, "rent_buddy_admin_access_logs insert failed — the access log of safety alerts has a hole");
  } catch (err) {
    log?.error?.({ err, adminId, reason }, "rent_buddy_admin_access_logs insert threw — the access log of safety alerts has a hole");
  }
}
