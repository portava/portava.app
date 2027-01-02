/**
 * LayoverSessionService
 *
 * Creates and manages layover sessions. Handles lifecycle transitions
 * (active → completed / cancelled / expired) and emits layover_events rows.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js"; import type { SessionConstraintContext } from "./LayoverConstraints.js"; import { attachConstraintContext as attachStoredConstraintContext, attachConstraintContexts as attachStoredConstraintContexts } from "../layover/LayoverConstraintStore.js"; // same line: this file's lines are citation-anchored

const logger = rootLogger.child({ service: "LayoverSessionService" });

export interface LayoverSessionInput {
  userId: string;
  airportId?: string | null;
  tripId?: string | null;
  arrivalTime: string;
  departureTime: string;
  boardingTime?: string | null;
  flightType?: "domestic" | "international";
  immigrationRequired?: boolean;
  checkedBags?: boolean;
  loungeAccess?: boolean;
  wantsToLeave?: boolean;
  comfortLevel?: "safe_only" | "moderate" | "adventurous";
  vibeChips?: string[];
  manualAirportName?: string | null;
  manualCity?: string | null;
  manualCountry?: string | null;
  manualIata?: string | null;
  canonicalCityId?: string | null; /** 3827 (census L21/L267): the two Trips flight segments a DETECTED session joins. Absent = a session typed into the sheet, and the insert is exactly what it was. */ connection?: LayoverConnectionInput; /** What was typed about bags and the connection: only to know the same layover again. `checkedBags` in it is compared in place of the column, which declared details rewrite. */ stated?: Record<string, unknown>;
}

/**
 * The statuses that mean "this layover is still happening".
 *
 * `'returning'` (migration 2741, spec §15.1) is a LIVE state, not a terminal
 * one: the traveller pressed RETURN TO AIRPORT and is on their way back, which
 * is the moment they need the countdown MOST. Every reader that treats
 * `'active'` as live must treat this set as live, or an aborting traveller
 * disappears from the surface that is telling them when to be at the gate.
 *
 * Migration 2741's header names twelve such readers. It is NINE, and the
 * discrepancy is worth keeping written down because acting on the list
 * unchecked would have been an error: three of the twelve filter `status` on a
 * DIFFERENT TABLE — `discovery_places` (LayoverRecommendationService),
 * `rent_buddy_profiles` and `posts` (both routes/airport.ts). Widening those
 * would have admitted archived places, inactive buddy profiles and unpublished
 * posts into a layover surface. A `status` column is not a session status just
 * because a layover file reads it.
 */
export const LAYOVER_LIVE_SESSION_STATUSES = ["active", "returning"] as const;

/** The terminal session statuses. A status outside this set (including one this code does not know) is live. */
export const LAYOVER_ENDED_SESSION_STATUSES = ["completed", "cancelled", "expired"] as const;

/**
 * LEAD RULING L-CL02c (2026-10-09, from V-R8 F3): "live" = status-live OR
 * clock-live. A session is LIVE if its status is not terminal, OR its scheduled
 * departure is still in the future, OR that departure is unknown/unparseable
 * (fail closed). A `cancelled` session whose flight has not left is a traveller
 * still mid-layover — the Compass card stays mounted on ended sessions — so a
 * terminal status alone must not hand the question back to the model.
 *
 * Pure; the one rule both Compass doors (routes/compass.ts via
 * certifiedLayoverSnapshot's `clockLive`, and the layover service's own door)
 * should read. `departure_time` is NOT NULL (0127_layover_system.sql), the
 * latest time a session carries (boarding precedes it). "Latest known
 * departure" is the row's SCHEDULED departure_time: a `flight.departure_delayed`
 * event is applied in memory by LayoverEventReplanner and never written to the
 * row, so a delayed traveller on a terminal-status session reads as ended at the
 * scheduled departure — the same instant the Layover surface's expiry sweep
 * (expireOldSessions) retires the session (V-L7c N2).
 */
export function layoverSessionIsLiveAt(
  session: Pick<LayoverSession, "status" | "departureTime">,
  nowMs: number,
): boolean {
  if (!(LAYOVER_ENDED_SESSION_STATUSES as readonly string[]).includes(String(session.status))) return true;
  const departs = Date.parse(String(session.departureTime ?? ""));
  if (!Number.isFinite(departs)) return true; // unknown / unreadable departure: fail closed
  return departs > nowMs;
}

/**
 * Whether the code half of the one-tap abort capability is in place — that is,
 * whether the live-set readers above actually honour `'returning'`.
 *
 * This exists so the abort route can require FLAG_ENABLED **and**
 * CAPABILITY_READY rather than the flag alone. A feature flag says what an
 * operator wants; it cannot say whether the code can survive the state it
 * enables. Turning `layover_safe_return_status_enabled` on while the readers
 * still filtered `'active'` would mark a session returning and then hide it
 * from `GET /sessions/active`, `setReturnReminder` and `endSession` — the
 * failure 2741's header describes.
 *
 * It is a constant rather than a probe because what it asserts is a property of
 * THIS BUILD, not of the database: the deployed code either honours the state
 * or it does not, and a running server cannot discover that about itself.
 */
export const LAYOVER_RETURNING_READERS_WIDENED = true;

export interface LayoverSession {
  id: string;
  userId: string;
  airportId: string | null;
  tripId: string | null;
  arrivalTime: string;
  departureTime: string;
  boardingTime: string | null;
  layoverMinutes: number;
  flightType: "domestic" | "international";
  immigrationRequired: boolean;
  checkedBags: boolean;
  loungeAccess: boolean;
  wantsToLeave: boolean;
  comfortLevel: "safe_only" | "moderate" | "adventurous";
  vibeChips: string[];
  manualAirportName: string | null;
  manualCity: string | null;
  manualCountry: string | null;
  manualIata: string | null;
  canonicalCityId: string | null;
  shareCityStatus: boolean;
  returnReminderAt: string | null;
  status: "active" | "returning" | "completed" | "cancelled" | "expired";
  createdAt: string;
  updatedAt: string; /** §4 the declared constraint set and the entry policy, ATTACHED BY THE LOADERS BELOW — absent when both flags are off, so a session serialises exactly as it did. Every certification reads it off the session; see LayoverConstraints.ts. */ constraints?: SessionConstraintContext; /** Current linked flight observations; never writable session fields. */ arrivalTerminalId?: string | null; departureTerminalId?: string | null;
}

/**
 * V-R9 (2026-10-09): a session whose departure cannot be parsed is
 * an UNREADABLE row, not a session. Every certification divides by these
 * instants, and `new Date(NaN)` throws inside formatting — a 500. The column is
 * a NOT NULL timestamptz, so only a malformed fixture or a future column change
 * reaches this; the readers below refuse it as `{ ok: false }`, which every
 * route answers as a retryable `degraded_unavailable`.
 */
function sessionTimesUnreadable(row: any): boolean {
  return !Number.isFinite(Date.parse(String(row?.departure_time ?? "")));
}

function rowToSession(row: any): LayoverSession {
  const arrival  = new Date(row.arrival_time).getTime();
  const depart   = new Date(row.departure_time).getTime();
  const computed = Math.max(0, Math.round((depart - arrival) / 60000));
  const session: LayoverSession = {
    id:                 row.id,
    userId:             row.user_id,
    airportId:          row.airport_id ?? null,
    tripId:             row.trip_id ?? null,
    arrivalTime:        row.arrival_time,
    departureTime:      row.departure_time,
    boardingTime:       row.boarding_time ?? null,
    layoverMinutes:     row.layover_minutes ?? computed,
    flightType:         row.flight_type ?? "domestic",
    immigrationRequired: Boolean(row.immigration_required),
    checkedBags:        Boolean(row.checked_bags),
    loungeAccess:       Boolean(row.lounge_access),
    wantsToLeave:       row.wants_to_leave !== false,
    comfortLevel:       row.comfort_level ?? "moderate",
    vibeChips:          row.vibe_chips ?? [],
    manualAirportName:  row.manual_airport_name ?? null,
    manualCity:         row.manual_city ?? null,
    manualCountry:      row.manual_country ?? null,
    manualIata:         row.manual_iata ?? null,
    canonicalCityId:    row.canonical_city_id ?? null,
    shareCityStatus:    Boolean(row.share_city_status),
    returnReminderAt:   row.return_reminder_at ?? null,
    status:             row.status ?? "active",
    createdAt:          row.created_at,
    updatedAt:          row.updated_at,
  }; sessionFlightLinks.set(session, { arrival: row.arrival_segment_id, departure: row.departure_segment_id }); return session;
}

async function emitEvent(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  eventType: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  // non-fatal
  const { error } = await db.from("layover_events").insert({
    session_id: sessionId,
    user_id:    userId,
    event_type: eventType,
    metadata,
  });
  if (error) logger.warn({ err: error, sessionId, eventType }, "layover event write failed (non-fatal)");
}

async function insertSession( // through createSessionWrite, at the end of this file
  db: SupabaseClient,
  input: LayoverSessionInput,
): Promise<SessionWrite> {
  const { data, error } = await db
    .from("layover_sessions")
    .insert({
      user_id:             input.userId,
      airport_id:          input.airportId   ?? null,
      trip_id:             input.tripId       ?? null,
      arrival_time:        input.arrivalTime,
      departure_time:      input.departureTime,
      boarding_time:       input.boardingTime ?? null,
      flight_type:         input.flightType   ?? "domestic",
      immigration_required: input.immigrationRequired ?? false,
      checked_bags:        input.checkedBags  ?? false,
      lounge_access:       input.loungeAccess ?? false,
      wants_to_leave:      input.wantsToLeave ?? true,
      comfort_level:       input.comfortLevel ?? "moderate",
      vibe_chips:          input.vibeChips    ?? [],
      manual_airport_name: input.manualAirportName ?? null,
      manual_city:         input.manualCity        ?? null,
      manual_country:      input.manualCountry     ?? null,
      manual_iata:         input.manualIata         ?? null,
      canonical_city_id:   input.canonicalCityId    ?? null,
      status:              "active", ...connectionInsertColumns(input.connection), // 3827: {} for a typed session
    })
    .select("*")
    .maybeSingle();

  if (error) {
    logger.warn({ err: error, userId: input.userId }, "layover session insert failed — refusing rather than reporting an empty create");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, session: null };
  const session = await attachFlightTerminalContext(db, rowToSession(data));
  await emitEvent(db, session.id, input.userId, "session_created", {
    flightType: session.flightType,
    layoverMinutes: session.layoverMinutes, ...statedIn(input),
  });
  return { ok: true, session };
}

/**
 * COMPATIBILITY SHIM — `createSessionWrite` is the honest one.
 *
 * It exists only because `src/test/airport.test.ts` binds this name and this
 * lane does not own that file. It collapses the two answers again, which is
 * exactly the defect above, so nothing in `routes/` may call it: the guard in
 * `__tests__/layoverSessionWriteFailClosed.test.ts` asserts the route layer
 * imports the `*Write` forms. Delete this together with the three call sites in
 * `src/test/airport.test.ts`.
 */
export async function createSession(
  db: SupabaseClient,
  input: LayoverSessionInput,
): Promise<LayoverSession | null> {
  const r = await createSessionWrite(db, input);
  return r.ok ? r.session : null;
}

export async function updateSession(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  updates: Partial<Omit<LayoverSessionInput, "userId">>, how: { /** On the way back to the airport too. */ live?: boolean; /** Only while its times are still these. */ times?: SessionTimes; /** Only while it is still in this trip, or in none. */ trip?: string | null } = {},
): Promise<SessionWrite> {
  const patch: any = { updated_at: new Date().toISOString() };
  if (updates.arrivalTime        !== undefined) patch.arrival_time         = updates.arrivalTime;
  if (updates.departureTime      !== undefined) patch.departure_time       = updates.departureTime;
  if (updates.boardingTime       !== undefined) patch.boarding_time        = updates.boardingTime;
  if (updates.flightType         !== undefined) patch.flight_type          = updates.flightType;
  if (updates.immigrationRequired !== undefined) patch.immigration_required = updates.immigrationRequired;
  if (updates.checkedBags        !== undefined) patch.checked_bags         = updates.checkedBags;
  if (updates.loungeAccess       !== undefined) patch.lounge_access        = updates.loungeAccess;
  if (updates.wantsToLeave       !== undefined) patch.wants_to_leave       = updates.wantsToLeave;
  if (updates.comfortLevel       !== undefined) patch.comfort_level        = updates.comfortLevel;
  if (updates.vibeChips          !== undefined) patch.vibe_chips           = updates.vibeChips;
  if (updates.airportId          !== undefined) patch.airport_id           = updates.airportId;
  if (updates.tripId             !== undefined) patch.trip_id              = updates.tripId; const links = await linksAfterTripChange(db, sessionId, userId, updates.tripId); if (!links.ok) return links; Object.assign(patch, links.patch); // census-trips TR425: another trip, so none of the old one's flights
  if (updates.manualAirportName  !== undefined) patch.manual_airport_name  = updates.manualAirportName;
  if (updates.manualCity         !== undefined) patch.manual_city          = updates.manualCity;
  if (updates.manualCountry      !== undefined) patch.manual_country       = updates.manualCountry;

  const { data, error } = await whileTripIs(whileTimesAre(db
    .from("layover_sessions")
    .update(patch)
    .eq("id", sessionId)
    .eq("user_id", userId)
    .in("status", how.live ? [...LAYOVER_LIVE_SESSION_STATUSES] : ["active"]), how.times), how.trip)
    .select("*")
    .maybeSingle();

  if (error) {
    logger.warn({ err: error, sessionId }, "layover session update failed — refusing rather than reporting 'not found or already closed'");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, session: null };
  const session = await attachConstraintContext(db, rowToSession(data)); // the edited session certifies under the same declared set as the one it replaced
  await emitEvent(db, session.id, userId, "session_updated", links.history);
  return { ok: true, session };
}

export async function endSessionWrite(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  reason: "completed" | "cancelled",
): Promise<SessionWrite> {
  const { data, error } = await db
    .from("layover_sessions")
    .update({ status: reason, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
    .select("*")
    .maybeSingle();

  if (error) {
    logger.warn({ err: error, sessionId, reason }, "layover session close failed — refusing rather than reporting 'not found or already closed'");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, session: null };
  const session = rowToSession(data);
  const eventType = reason === "completed" ? "session_completed" : "session_cancelled";
  await emitEvent(db, session.id, userId, eventType);
  return { ok: true, session };
}

/** COMPATIBILITY SHIM — see `createSession`. `endSessionWrite` is the honest one. */
export async function endSession(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  reason: "completed" | "cancelled",
): Promise<LayoverSession | null> {
  const r = await endSessionWrite(db, sessionId, userId, reason);
  return r.ok ? r.session : null;
}

/**
 * "There is no such session" and "the session table could not be read" are
 * DIFFERENT ANSWERS and this type is what keeps them apart.
 *
 * supabase-js RESOLVES on a database error, so the old `const { data } = await`
 * with an unbound `error` made a failed read indistinguishable from an empty
 * one. Every session route in routes/airport.ts turns a null session into 404
 * "Session not found" — so an unreadable `layover_sessions` told the traveller
 * their layover did not exist, on `/safety` and `/return-deadline` too: the two
 * surfaces whose entire job is saying when to head back for a flight. A 404 is
 * a claim about the world; the server was not in a position to make it.
 *
 * `ok: false` is the caller's cue to answer 503 `degraded_unavailable`
 * (retryable) instead — the same code circle.ts and SafeReturn use for "the
 * check could not be performed", not "it was performed and you failed it".
 */
export type SessionRead =
  | { ok: true; session: LayoverSession | null }
  | { ok: false; message: string };

/**
 * The WRITE counterpart of `SessionRead`, and it exists for the same reason.
 *
 * Every writer below used to answer `LayoverSession | null` and compute that
 * null as `if (error || !data) return null` — so "the database refused the
 * write" and "there is no live session with that id for that user" were the
 * same value, and every route in routes/airport.ts turned it into
 * **404 "Session not found or already closed"**. A traveller whose
 * `layover_sessions` write failed was told their layover did not exist, on the
 * close path and the edit path both. That is census L294's C2 exactly: a data
 * error swallowed into plausible empty operational state.
 *
 * `ok: false` is the caller's cue to answer 503 `degraded_unavailable`
 * (retryable). `ok: true, session: null` is the only honest 404: the statement
 * was executed and matched no live row.
 */
export type SessionWrite =
  | { ok: true; session: LayoverSession | null }
  | { ok: false; message: string };

export type SessionListRead =
  | { ok: true; sessions: LayoverSession[] }
  | { ok: false; message: string };

export async function getSession(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
): Promise<SessionRead> {
  // No try/catch: supabase-js resolves on a database error AND on a network
  // error (postgrest-js catches fetch failures itself), so a catch here would
  // be dead code that only ever fired on a wiring bug. Measured against
  // supabase-js 2.108.2.
  const { data, error } = await db
    .from("layover_sessions")
    .select("*")
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "layover session read failed — refusing rather than reporting 'not found'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  if (data && sessionTimesUnreadable(data)) {
    logger.warn({ sessionId }, "layover session times unreadable — refusing rather than certifying an unknown clock");
    return { ok: false, message: "layover_sessions departure_time unreadable" };
  }
  return { ok: true, session: data ? await attachConstraintContext(db, rowToSession(data)) : null };
}

export async function getActiveSession(
  db: SupabaseClient,
  userId: string,
  nowMs: number = Date.now(),
): Promise<SessionRead> {
  const { data: live, error } = await db
    .from("layover_sessions")
    .select("*")
    .eq("user_id", userId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
    .order("created_at", { ascending: false }).limit(200);
  if (error) {
    logger.warn({ err: error, userId }, "active layover session read failed — refusing rather than reporting 'no active layover'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  const data = layoverOfNow(live ?? [], nowMs); // a trip can have several, and the one that was started last need not be the one they are in
  if (data && sessionTimesUnreadable(data)) {
    logger.warn({ userId }, "active layover session times unreadable — refusing rather than certifying an unknown clock");
    return { ok: false, message: "layover_sessions departure_time unreadable" };
  }
  return { ok: true, session: data ? await attachConstraintContext(db, rowToSession(data)) : null };
}

/**
 * L-CL02c: the caller's LIVE session by status OR clock (`layoverSessionIsLiveAt`).
 * First the status-live session (exactly `getActiveSession`); with none, a
 * terminal-status session whose departure is still ahead (or unreadable), and
 * of several the one `layoverOfNow` names, as among the status-live ones.
 * Either read failing is a read failure (never "no live layover").
 */
export async function getLiveLayoverSessionAt(
  db: SupabaseClient,
  userId: string,
  nowMs: number,
): Promise<SessionRead> {
  const byStatus = await getActiveSession(db, userId, nowMs);
  if (!byStatus.ok || byStatus.session) return byStatus;
  const { data, error } = await db
    .from("layover_sessions")
    .select("*")
    .eq("user_id", userId)
    .in("status", [...LAYOVER_ENDED_SESSION_STATUSES])
    // The LATEST departures among the ended sessions: the ones still ahead come
    // first, and if the first has passed, every one has (departure_time is NOT NULL).
    .order("departure_time", { ascending: false })
    .limit(50);
  if (error) {
    logger.warn({ err: error, userId }, "ended-but-not-departed layover session read failed — refusing rather than reporting 'no live layover'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  const row = layoverOfNow((data ?? []).filter((r) => layoverSessionIsLiveAt(rowToSession(r), nowMs)), nowMs);
  return { ok: true, session: row ? await attachConstraintContext(db, rowToSession(row)) : null };
}

/** List a user's sessions, newest first. Optional status filter. */
export async function listSessions(
  db: SupabaseClient,
  userId: string,
  status?: "active" | "returning" | "completed" | "cancelled" | "expired",
  limit = 20,
): Promise<SessionListRead> {
  let query = db
    .from("layover_sessions")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (status) query = query.eq("status", status);
  const { data, error } = await query;
  if (error) {
    logger.warn({ err: error, userId, status }, "layover session list read failed — refusing rather than reporting 'no layovers'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  return { ok: true, sessions: await attachConstraintContexts(db, (data ?? []).map(rowToSession)) };
}

/**
 * Sessions by id, WITHOUT an ownership filter.
 *
 * ── WHY THIS EXISTS AND WHY IT IS NOT `getSession` ───────────────────────────
 * Every other read in this module is scoped to one traveller, because every
 * other caller is asking about their own layover. §14 Layover Crew is the first
 * caller that is not: `certifyCrewPlan` takes `shared_return_by =
 * min(member.required_return_by)` over the WHOLE crew, so certifying a crew
 * plan means reading OTHER people's sessions to derive their deadlines.
 *
 * ── WHAT THIS IS NOT ─────────────────────────────────────────────────────────
 * It is not an authorization decision and it must never be treated as one. It
 * answers "what are these layovers", and the caller is responsible for having
 * established that it is entitled to ask — for the crew surface that is
 * membership of the crew whose `session_id` column supplied the ids, which is
 * the only place those ids can come from.
 *
 * Nothing derived from these rows is published to another traveller: the crew
 * route folds them into a MINIMUM (a shared deadline) and a per-member slack in
 * minutes, and it takes names and avatars from the presence pipeline — blocks,
 * `publishableUserIds`, `nameVisibilitySet` — not from here.
 *
 * Bounded by `limit` because an unbounded `.in()` over a caller-supplied id
 * list is a fan-out an attacker chooses the size of.
 */
export async function readSessionsByIds(
  db: SupabaseClient,
  sessionIds: string[],
  limit = 12,
): Promise<SessionListRead> {
  if (sessionIds.length === 0) return { ok: true, sessions: [] };
  const { data, error } = await db
    .from("layover_sessions")
    .select("*")
    .in("id", sessionIds.slice(0, limit))
    .limit(limit);
  if (error) {
    logger.warn({ err: error, count: sessionIds.length }, "layover session batch read failed — refusing rather than reporting an empty crew");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  return { ok: true, sessions: await attachConstraintContexts(db, (data ?? []).map(rowToSession)) }; // a crewmate's deadline is computed from THEIR declared bags, and only the deadline is ever published
}

/** Toggle opt-in city-level layover visibility for a session. */
export async function setShareStatus(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  enabled: boolean,
): Promise<SessionWrite> {
  const { data, error } = await db
    .from("layover_sessions")
    .update({ share_city_status: enabled, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .in("status", enabled ? ["active"] : [...LAYOVER_LIVE_SESSION_STATUSES]) // turning it off is possible as long as the layover runs
    .select("*")
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "layover share toggle failed — refusing rather than reporting 'could not update'");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, session: null };
  const session = rowToSession(data);
  await emitEvent(db, sessionId, userId, "share_toggled", { enabled });
  return { ok: true, session };
}

/** Persist the return reminder instant the user asked for. */
export async function setReturnReminder(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  remindAtIso: string,
): Promise<{ ok: true; /** false: the layover has ended. */ saved: boolean } | { ok: false; message: string }> {
  const { data, error } = await db
    .from("layover_sessions")
    .update({ return_reminder_at: remindAtIso, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES]).select("id");
  if (error) {
    logger.warn({ err: error, sessionId }, "layover return reminder write failed — refusing rather than reporting a saved reminder");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  return { ok: true, saved: ((data ?? []) as unknown[]).length > 0 };
}

/** Mark expired sessions (departure in past) as expired — called by scheduler or inline. */
export async function expireOldSessions(
  db: SupabaseClient,
): Promise<number | null> {
  const { data, error } = await db
    .from("layover_sessions")
    .update({ status: "expired", updated_at: new Date().toISOString() })
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
    .lt("departure_time", new Date().toISOString())
    .select("id, user_id");

  // Bound so a failed expiry sweep is not reported as "nothing was expired".
  // The callers treat this as best-effort housekeeping and continue either
  // way; what they must not do is log a clean 0.
  if (error) {
    logger.warn({ err: error }, "layover session expiry sweep failed — 0 expired is not a measurement here");
    // `null`, not `0`. `0` is a COUNT, and a sweep that never ran counted
    // nothing; returning the count for "none were due" is the plausible empty
    // operational state C2 names. Callers treat this as best-effort
    // housekeeping either way, but they may no longer log a clean zero.
    return null;
  }
  const rows = (data ?? []) as any[];
  for (const row of rows) {
    await emitEvent(db, row.id, row.user_id, "session_expired");
  }
  return rows.length;
}

/**
 * census L294/C2 — the expiry sweep's failure, made visible on the answer.
 *
 * `expireOldSessions` answers `null` when the sweep could not run, which was
 * §19.2's fix and half the job: BOTH callers threw that value away, so at the
 * route a failed sweep looked exactly like a sweep that found nothing to do.
 * The difference matters because the sweep is what retires a session whose
 * flight has already gone. When it fails, those rows stay `active`, and the two
 * endpoints that read them serve a finished layover as a live one — including
 * `GET /sessions/active`, which is what mounts the hard-return countdown.
 *
 * WHY NOT 503. The list itself is readable and mostly right, and refusing the
 * whole endpoint over a housekeeping sweep would take the countdown away from
 * every traveller whose layover is genuinely live. C2 asks for degraded
 * CONFIDENCE, not for a refusal, and this is the shape of it.
 *
 * `possiblyExpired` is a MEASUREMENT and not a guess: it counts the rows being
 * served as live whose own `departureTime` is already in the past — the exact
 * rows the sweep would have retired. A departure that does not parse is not
 * counted, because "we cannot read this timestamp" is not "this flight has
 * gone".
 */
export interface ExpirySweepDisclosure {
  degraded: boolean;
  degradedReasons: string[];
  /** Rows served as live whose departure has already passed. `0` unless degraded. */
  possiblyExpired: number;
}

export function expirySweepDisclosure(
  /** `expireOldSessions`'s answer. `null` means the sweep did not run. */
  swept: number | null,
  sessions: ReadonlyArray<Pick<LayoverSession, "status" | "departureTime">>,
  nowMs: number = Date.now(),
): ExpirySweepDisclosure {
  // A sweep that RAN is a measurement whatever it counted — including zero.
  // Degrading on a clean zero is how a degraded flag stops being read.
  if (swept !== null) return { degraded: false, degradedReasons: [], possiblyExpired: 0 };
  const live = new Set<string>(LAYOVER_LIVE_SESSION_STATUSES);
  let possiblyExpired = 0;
  for (const s of sessions) {
    if (!live.has(s.status)) continue;
    const departedAt = Date.parse(s.departureTime);
    if (Number.isFinite(departedAt) && departedAt < nowMs) possiblyExpired += 1;
  }
  return { degraded: true, degradedReasons: ["session_expiry_sweep_failed"], possiblyExpired };
}

export async function emitLayoverEvent(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  eventType: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await emitEvent(db, sessionId, userId, eventType, metadata);
}

/**
 * §4 / census L35 — keep `checked_bags` in step with a DECLARED baggage mode.
 *
 * The declared set is the truth the engine computes with while
 * `layover_constraints_enabled` is on. This boolean is what it computes with
 * when that flag is off — on a database that does not have 2992 yet, or after
 * the flag is turned off again — so it is written to the CONSERVATIVE reading
 * of the mode (`baggageChargesBags`): a traveller who said "not sure" is never
 * silently downgraded to "no bags" by a flag flip.
 *
 * ONE write and ONE audit event, carrying what was declared. `updateSession`
 * would have been two events for one act, the second with no metadata.
 *
 * `active` sessions only — the same predicate every other session edit uses.
 * `ok: true, session: null` means the statement ran and matched no active row.
 */
export async function syncSessionBaggage(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  checkedBags: boolean,
  metadata: Record<string, unknown>,
): Promise<SessionWrite> {
  const { data, error } = await db
    .from("layover_sessions")
    .update({ checked_bags: checkedBags, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .eq("status", "active")
    .select("*")
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "layover session baggage sync failed — the declared set (if stored) still governs the engine");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, session: null };
  const session = await attachConstraintContext(db, rowToSession(data));
  await emitEvent(db, session.id, userId, "session_updated", metadata);
  return { ok: true, session };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3827 — FLIGHT CONNECTIONS: the session's link to Trips, and its stored state
// (census-layover L21, L33, L259, L267; Layover 165 program, lane B1-F)
// ─────────────────────────────────────────────────────────────────────────────
// Appended at the tail: this file's lines are citation-anchored. Everything
// here is read and written ONLY by callers that have checked
// `layover_flight_connections_enabled` (seeded FALSE by 3827), because the
// columns exist only where 3827 is applied. With the flag off nothing below
// runs and every existing reader and writer above is byte-identical.

import type { LayoverState } from "./LayoverConstraints.js";
import { LAYOVER_STATES } from "./LayoverConstraints.js";
import { operationContext, transition, STORED_OPERATION_EVENTS, type LifecycleEvent, type LifecycleGuardContext, type StoredOperation } from "./LayoverLifecycle.js";

export const LAYOVER_FLIGHT_CONNECTIONS_FLAG = "layover_flight_connections_enabled";

/** 3827's CHECK vocabulary: what the two segments' booking references say, and nothing more. */
export const LAYOVER_CONNECTION_TYPES = ["single_booking", "separate_bookings", "unknown"] as const;
export type LayoverConnectionType = (typeof LAYOVER_CONNECTION_TYPES)[number];

export interface LayoverConnectionInput {
  arrivalSegmentId: string;
  departureSegmentId: string;
  connectionType: LayoverConnectionType;
}

/** The columns a DETECTED session is born with. `{}` for a typed session: the trigger stamps DETECTED / manual itself. */
function connectionInsertColumns(c: LayoverConnectionInput | undefined): Record<string, unknown> {
  if (!c) return {};
  return {
    arrival_segment_id: c.arrivalSegmentId,
    departure_segment_id: c.departureSegmentId,
    connection_type: c.connectionType,
    detected_source: "trip_itinerary",
    state: "DETECTED",
  };
}

export interface SessionConnection {
  sessionId: string;
  userId: string;
  status: string;
  arrivalSegmentId: string | null;
  departureSegmentId: string | null;
  /** §4.1 LayoverState as stored; null = not recorded (a session from before 3827). */
  state: LayoverState | null;
  connectionType: LayoverConnectionType | null;
  detectedSource: "manual" | "trip_itinerary" | null;
  expiresAt: string | null;
}

const CONNECTION_COLUMNS = "id, user_id, status, arrival_segment_id, departure_segment_id, state, connection_type, detected_source, expires_at";

function asState(v: unknown): LayoverState | null {
  return typeof v === "string" && (LAYOVER_STATES as readonly string[]).includes(v) ? (v as LayoverState) : null;
}

export function rowToSessionConnection(row: Record<string, any>): SessionConnection {
  return {
    sessionId: String(row.id),
    userId: String(row.user_id ?? ""),
    status: String(row.status ?? ""),
    arrivalSegmentId: typeof row.arrival_segment_id === "string" ? row.arrival_segment_id : null,
    departureSegmentId: typeof row.departure_segment_id === "string" ? row.departure_segment_id : null,
    state: asState(row.state),
    connectionType: (LAYOVER_CONNECTION_TYPES as readonly string[]).includes(row.connection_type) ? row.connection_type : null,
    detectedSource: row.detected_source === "manual" || row.detected_source === "trip_itinerary" ? row.detected_source : null,
    expiresAt: typeof row.expires_at === "string" ? row.expires_at : null,
  };
}

export type ConnectionRead =
  | { ok: true; connection: SessionConnection | null }
  | { ok: false; message: string };

export type ConnectionListRead =
  | { ok: true; connections: SessionConnection[] }
  | { ok: false; message: string };

/** One session's connection facts, owner-scoped. */
export async function readSessionConnection(db: SupabaseClient, sessionId: string, userId: string): Promise<ConnectionRead> {
  const { data, error } = await db
    .from("layover_sessions")
    .select(CONNECTION_COLUMNS)
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "layover session connection read failed — refusing rather than reporting 'not linked'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  return { ok: true, connection: data ? rowToSessionConnection(data as Record<string, any>) : null };
}

/**
 * The traveller's LIVE sessions linked to any of these Trips flight segments,
 * on either side. Two reads, not an `.or()` (the fake client models `.or()` as a
 * no-op, and the two columns are two indexes). A failed read is `ok: false`.
 */
export async function readLiveConnectionSessions(db: SupabaseClient, userId: string, segmentIds: string[]): Promise<ConnectionListRead> {
  const ids = [...new Set(segmentIds.filter(Boolean))].slice(0, 200);
  if (ids.length === 0) return { ok: true, connections: [] };
  const out = new Map<string, SessionConnection>();
  for (const col of ["arrival_segment_id", "departure_segment_id"] as const) {
    const { data, error } = await db
      .from("layover_sessions")
      .select(CONNECTION_COLUMNS)
      .eq("user_id", userId)
      .in(col === "arrival_segment_id" ? "arrival_segment_id" : "departure_segment_id", ids)
      .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
      .limit(200);
    if (error) {
      logger.warn({ err: error, userId, col }, "layover connection sessions read failed — refusing rather than reporting 'no session'");
      return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
    }
    for (const row of (data ?? []) as Record<string, any>[]) out.set(String(row.id), rowToSessionConnection(row));
  }
  return { ok: true, connections: [...out.values()] };
}

/**
 * §24 / census L259 — THE FLIGHT-SUBJECT AXIS of the replan fan-out: every
 * ACTIVE session linked to one of these Trips flight segments, on either side,
 * whoever it belongs to. Full rows, for the replan port. Served by 3827's
 * layover_sessions_arrival_segment_idx / _departure_segment_idx. Bounded by
 * `limit` per side and reported when the bound is hit.
 */
export async function readActiveSessionRowsByFlightSubjects(
  db: SupabaseClient,
  segmentIds: string[],
  limit: number, /** With "live" also the ones on their way back to the airport. */ which: "active" | "live" = "active",
): Promise<{ ok: true; rows: Array<Record<string, any>>; limitReached: boolean } | { ok: false; message: string }> {
  const ids = [...new Set(segmentIds.filter(Boolean))].slice(0, 50);
  const rows = new Map<string, Record<string, any>>();
  let limitReached = false;
  if (ids.length === 0) return { ok: true, rows: [], limitReached };
  for (const col of ["arrival_segment_id", "departure_segment_id"] as const) {
    const { data, error } = await db
      .from("layover_sessions")
      .select("*")
      .in(col === "arrival_segment_id" ? "arrival_segment_id" : "departure_segment_id", ids)
      .in("status", which === "live" ? [...LAYOVER_LIVE_SESSION_STATUSES] : ["active"])
      .limit(limit);
    if (error) return { ok: false, message: `layover_sessions unreadable by ${col}: ${String(error.message ?? "unknown")}` };
    const got = (data ?? []) as Array<Record<string, any>>;
    if (got.length >= limit) limitReached = true;
    for (const r of got) rows.set(String(r.id), r);
  }
  return { ok: true, rows: [...rows.values()], limitReached };
}

/** The live session a traveller already holds for this exact connection, if any (3827's unique pair). */
export async function readLiveSessionForConnection(
  db: SupabaseClient,
  userId: string,
  arrivalSegmentId: string,
  departureSegmentId: string,
): Promise<SessionRead> {
  const { data, error } = await db
    .from("layover_sessions")
    .select("*")
    .eq("user_id", userId)
    .eq("arrival_segment_id", arrivalSegmentId)
    .eq("departure_segment_id", departureSegmentId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
    .limit(1)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, userId }, "layover connection session read failed");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  return { ok: true, session: data ? await attachFlightTerminalContext(db, rowToSession(data)) : null };
}

export type StateWrite =
  | { ok: true; written: boolean; from: LayoverState | null; to: LayoverState | null; refusal?: string }
  | { ok: false; message: string };

/**
 * Write a session's §4.1 state, COMPARE-AND-SWAP on the state it was read in,
 * live sessions only (an ended session's state is its terminal state, which
 * 3827's trigger owns). `written: false` = the row moved under us or ended.
 */
export async function writeSessionState(db: SupabaseClient, sessionId: string, prior: LayoverState | null, next: LayoverState): Promise<StateWrite> {
  let q: any = db
    .from("layover_sessions")
    .update({ state: next, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES]);
  q = prior === null ? q.is("state", null) : q.eq("state", prior);
  const { data, error } = await q.select("id");
  if (error) {
    logger.warn({ err: error, sessionId, next }, "layover session state write failed");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  return { ok: true, written: ((data ?? []) as unknown[]).length > 0, from: prior, to: next };
}

async function readStoredState(db: SupabaseClient, sessionId: string): Promise<{ ok: true; state: LayoverState | null; status: string } | { ok: false; message: string }> {
  const { data, error } = await db.from("layover_sessions").select("state, status").eq("id", sessionId).maybeSingle();
  if (error) return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  if (!data) return { ok: false, message: "session not found" };
  return { ok: true, state: asState((data as any).state), status: String((data as any).status ?? "") };
}

/**
 * Take a §5 EVENT on the STORED state: read it, ask the graph (LayoverLifecycle's
 * `transition`, unchanged) and CAS-write the target. The graph decides; this
 * never writes a state the graph has no edge to. A null stored state (a session
 * from before 3827) is the graph's `from === null`, "unresolved", which takes an
 * event only when every active state agrees.
 */
export async function advanceSessionLifecycle(
  db: SupabaseClient,
  sessionId: string,
  event: LifecycleEvent,
  ctx: LifecycleGuardContext = {},
): Promise<StateWrite> {
  const read = await readStoredState(db, sessionId);
  if (!read.ok) return read;
  if (!(LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(read.status)) {
    return { ok: true, written: false, from: read.state, to: null, refusal: "session_ended" };
  }
  const t = transition(read.state, event, ctx);
  if (!t.ok) return { ok: true, written: false, from: read.state, to: null, refusal: t.refusal };
  if (t.to === read.state) return { ok: true, written: false, from: read.state, to: t.to, refusal: "already_there" };
  return writeSessionState(db, sessionId, read.state, t.to);
}

/** A stored operation of LayoverLifecycle's map (a checkpoint, the abort, a close), taken on the stored state. */
export async function advanceSessionLifecycleForOperation(db: SupabaseClient, sessionId: string, op: StoredOperation): Promise<StateWrite> {
  return advanceSessionLifecycle(db, sessionId, STORED_OPERATION_EVENTS[op], operationContext(op));
}

/**
 * The states the overview's PROJECTION cannot see, and so must not overwrite:
 * RETURNING comes from the traveller's RETURN TO AIRPORT (§15.1), which leaves
 * the stored status `active` unless layover_safe_return_status_enabled is on,
 * and only the re-entry checkpoint (the graph) moves it on; a cancelled
 * departure and boarding come from flight observations; the terminal states
 * end the graph. Everything else the projection places from
 * the certified record and the traveller's checkpoints, which is §5's own
 * reading, and it is stored as placed.
 */
export const PROJECTION_HELD_STATES: readonly LayoverState[] = ["RETURNING", "CANCELLED", "BOARDING", "COMPLETED", "EXPIRED", "ABANDONED"];

/** Store the lifecycle projection's state (GET /airport/sessions/:id/overview, lifecycle machine ON). */
export async function recordProjectedSessionState(db: SupabaseClient, sessionId: string, projected: LayoverState): Promise<StateWrite> {
  const read = await readStoredState(db, sessionId);
  if (!read.ok) return read;
  if (read.state !== null && (PROJECTION_HELD_STATES.includes(read.state) || read.state === "EXECUTING" && ["DETECTED", "NEEDS_INFO", "EVALUATING", "AIRPORT_ONLY", "LANDSIDE_AVAILABLE", "PLAN_SELECTED"].includes(projected))) {
    return { ok: true, written: false, from: read.state, to: null, refusal: "held_by_observation" };
  } if (read.state === "PLAN_SELECTED" && BEFORE_A_PLAN.includes(projected) && await selectedPlanStands(db, sessionId)) return { ok: true, written: false, from: read.state, to: null, refusal: "held_by_selected_plan" };
  if (read.state === projected) return { ok: true, written: false, from: read.state, to: projected, refusal: "already_there" };
  return writeSessionState(db, sessionId, read.state, projected);
}

/**
 * Move a linked session's schedule to what its Trips segments now say (an
 * approved feed's update, LayoverFlightStatus.ts). By id, not by owner: the
 * caller found the session through the flight it is linked to. Live sessions,
 * also on the way back to the airport. The whole-window rules the PATCH and the
 * disruption route apply are the CALLER's to check first, against `times`.
 */
export async function syncConnectionSessionTimes(
  db: SupabaseClient,
  sessionId: string,
  patch: { arrivalTime?: string; departureTime?: string; boardingTime?: string | null },
  metadata: Record<string, unknown>, times?: SessionTimes,
): Promise<SessionWrite> {
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.arrivalTime !== undefined) update.arrival_time = patch.arrivalTime;
  if (patch.departureTime !== undefined) update.departure_time = patch.departureTime; if (patch.boardingTime !== undefined) update.boarding_time = patch.boardingTime; // null clears a boarding time the moved window no longer holds
  const { data, error } = await whileTimesAre(db
    .from("layover_sessions")
    .update(update)
    .eq("id", sessionId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES]), times)
    .select("*")
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "linked session schedule sync failed");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, session: null };
  const session = await attachFlightTerminalContext(db, rowToSession(data));
  await emitEvent(db, session.id, session.userId, "session_updated", metadata);
  return { ok: true, session };
}

// ── the stored lifecycle, from the API's own lifecycle code paths ────────────
// routes/airport.ts calls these two from `lifecycleForWrite` and
// `overviewLifecycle`, which run them only while `layover_lifecycle_machine_enabled`
// is ON; each also needs 3827's storage flag. Neither ever fails the request.

import { isFlagEnabled } from "../../lib/featureFlags.js";

/**
 * The stored operations the graph moves the stored state for: the two
 * checkpoints (AIRPORT_EXITED, AIRPORT_REENTERED) and the one-tap abort
 * (RETURN_BEGINS → RETURNING, §15.1 — whether or not the status column follows,
 * which it does only under layover_safe_return_status_enabled). The traveller's
 * close is the status write's, and 3827's trigger stores it.
 */
const GRAPH_OPERATIONS: readonly StoredOperation[] = ["checkpoint_landside_exit", "checkpoint_airport_reentry", "return_now"];

/** A checkpoint or the abort, taken on the stored §5 state. */
export async function storeLifecycleForOperation(db: SupabaseClient, sessionId: string, op: StoredOperation): Promise<StateWrite | null> {
  if (!GRAPH_OPERATIONS.includes(op)) return null;
  if (!await isFlagEnabled(db, "layover_flight_connections_enabled")) return null;
  return advanceSessionLifecycleForOperation(db, sessionId, op);
}

/** The overview's placement of the session in §5's graph, stored (unless an observation holds it). */
export async function storeProjectedLifecycle(db: SupabaseClient, sessionId: string, state: LayoverState): Promise<StateWrite | null> {
  if (!await isFlagEnabled(db, "layover_flight_connections_enabled")) return null;
  return recordProjectedSessionState(db, sessionId, state);
}

/** Internal worker projection of a database row whose ownership/revision was leased by 3908. */
export { rowToSession as layoverSessionFromStoredRow };

// Terminal observations belong to the Trips segments. Keep linkage private and
// project it at read time so a changed or withdrawn observation cannot leave a
// stale session column behind. No client session patch can populate these IDs.
import { readFlightSegmentsByIds } from "../../domain/trips/services/TripFlightSegments.js";
import { normalizeTimingTerminalId } from "./layoverTimingEvidence.js";
const sessionFlightLinks = new WeakMap<LayoverSession, { arrival: unknown; departure: unknown }>();
export function normalizeFlightTerminalId(value: unknown): string | null {
  return normalizeTimingTerminalId(value);
}
export async function attachFlightTerminalContext(db: SupabaseClient, session: LayoverSession): Promise<LayoverSession> {
  const links = sessionFlightLinks.get(session);
  if (!links || !session.tripId || !(typeof links.arrival === "string" || typeof links.departure === "string")) return session;
  if (!await isFlagEnabled(db, "layover_flight_connections_enabled")) return session;
  const ids = [links.arrival, links.departure].filter((id): id is string => typeof id === "string" && id.length > 0);
  const read = await readFlightSegmentsByIds(db, ids);
  if (!read.ok) logger.warn({ sessionId: session.id, tripId: session.tripId, detail: read.message }, "linked flight terminals unreadable; terminal context remains unknown");
  const segments = read.ok ? read.segments.filter(segment => segment.tripId === session.tripId && segment.createdBy === session.userId) : [];
  const arrival = segments.find(segment => segment.id === links.arrival);
  const departure = segments.find(segment => segment.id === links.departure);
  return { ...session, arrivalTerminalId: normalizeFlightTerminalId(arrival?.arrivalTerminal), departureTerminalId: normalizeFlightTerminalId(departure?.departureTerminal) };
}
async function attachConstraintContext(db: SupabaseClient, session: LayoverSession): Promise<LayoverSession> {
  return attachStoredConstraintContext(db, await attachFlightTerminalContext(db, session));
}
async function attachConstraintContexts(db: SupabaseClient, sessions: LayoverSession[]): Promise<LayoverSession[]> {
  return attachStoredConstraintContexts(db, await Promise.all(sessions.map(session => attachFlightTerminalContext(db, session))));
}

// ─────────────────────────────────────────────────────────────────────────────
// A LAYOVER AND THE TRIP IT IS PART OF (census-trips TR425)
// ─────────────────────────────────────────────────────────────────────────────
// Appended at the tail: this file's lines are citation-anchored. What
// services/airport/LayoverJourney.ts reads and writes of a session's row (its
// trip, its two flights and its times), and what updateSession and
// getActiveSession above need for the same. The link columns exist only where
// 3827 is applied, so the callers have asked `layover_flight_connections_enabled`
// first; linksAfterTripChange asks it itself. Every read and write is scoped to
// the traveller: a layover is one person's, and somebody else's is never read,
// named or written here.

/** A session and its connection facts from ONE read of its row, so the two cannot disagree. */
export interface LinkedSession {
  session: LayoverSession;
  connection: SessionConnection;
}

export type LinkedSessionRead =
  | { ok: true; found: LinkedSession | null }
  | { ok: false; message: string };

export type LinkedSessionListRead =
  | { ok: true; sessions: LinkedSession[] }
  | { ok: false; message: string };

function rowToLinkedSession(row: Record<string, any>): LinkedSession {
  return { session: rowToSession(row), connection: rowToSessionConnection(row) };
}

/** One of the traveller's own sessions, whatever its status, with what it is linked to. */
export async function readLinkedSession(db: SupabaseClient, sessionId: string, userId: string): Promise<LinkedSessionRead> {
  const { data, error } = await db
    .from("layover_sessions")
    .select("*")
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "linked layover session read failed: refusing rather than reporting 'not found'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  if (data && sessionTimesUnreadable(data)) return { ok: false, message: "layover_sessions departure_time unreadable" };
  return { ok: true, found: data ? rowToLinkedSession(data as Record<string, any>) : null };
}

/** The traveller's own live sessions in one trip, the hand-typed ones too, in the order they begin. */
export async function readLiveSessionsInTrip(db: SupabaseClient, userId: string, tripId: string): Promise<LinkedSessionListRead> {
  const { data, error } = await db
    .from("layover_sessions")
    .select("*")
    .eq("user_id", userId)
    .eq("trip_id", tripId)
    .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
    .order("arrival_time", { ascending: true })
    .limit(200);
  if (error) {
    logger.warn({ err: error, userId, tripId }, "a trip's live layover sessions could not be read: refusing rather than reporting 'none'");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  const rows = (data ?? []) as Record<string, any>[];
  if (rows.some(sessionTimesUnreadable)) return { ok: false, message: "layover_sessions departure_time unreadable" };
  return { ok: true, sessions: rows.map(rowToLinkedSession) };
}

/** What linking a session to its trip's flights writes. `detected_source` is not in it: how the layover was started does not change. */
export interface SessionFlightLink {
  tripId: string;
  arrivalSegmentId: string | null;
  departureSegmentId: string | null;
  /** What the two flights' booking references say. Null when one flight is linked, so a value here beside an empty side means that a flight was removed. */
  connectionType: LayoverConnectionType | null;
  arrivalTime: string;
  departureTime: string;
  boardingTime: string | null;
  /** Written only when it is given: the stored state no longer describes the layover. */
  state?: LayoverState;
}

export type SessionLinkWrite =
  | { ok: true; linked: LinkedSession | null }
  | { ok: false; refusal: "pair_in_use" | "flight_gone" | "unwritable"; message: string };

/**
 * Link one of the traveller's own ACTIVE sessions to flights of a trip, and move
 * its times to them, in one statement. The checks (membership, the airport, the
 * pair, the window) are the CALLER's and come first; what the database itself
 * refuses is told apart, because each is another answer: another live session
 * holds this pair (3827's unique index), a flight that was removed in the
 * meantime (the foreign key), or a table that cannot be written.
 *
 * `read` is the layover that the checks were made with. It is linked only while it is still in that trip and has those
 * times; otherwise `linked` is null, as for one that is not active any more, and the caller looks again.
 */
export async function linkSessionToFlights(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  link: SessionFlightLink,
  metadata: Record<string, unknown>,
  read?: SessionTimes & Pick<LayoverSession, "tripId">,
): Promise<SessionLinkWrite> {
  const { data, error } = await whileTripIs(whileTimesAre(db
    .from("layover_sessions")
    .update({
      trip_id: link.tripId,
      arrival_segment_id: link.arrivalSegmentId,
      departure_segment_id: link.departureSegmentId,
      connection_type: link.connectionType,
      arrival_time: link.arrivalTime,
      departure_time: link.departureTime,
      boarding_time: link.boardingTime,
      ...(link.state === undefined ? {} : { state: link.state }),
      updated_at: new Date().toISOString(),
    })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .eq("status", "active"), read), read?.tripId)
    .select("*")
    .maybeSingle();
  if (error) {
    const refusal = error.code === "23505" ? "pair_in_use" as const : error.code === "23503" ? "flight_gone" as const : "unwritable" as const;
    logger.warn({ err: error, sessionId, refusal }, "layover session could not be linked to its flights");
    return { ok: false, refusal, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, linked: null };
  const linked = rowToLinkedSession(data as Record<string, any>);
  await emitEvent(db, sessionId, userId, "session_updated", metadata);
  return { ok: true, linked };
}

/** A session whose row was read above, as every other loader returns it: with its flights' terminals and its declared constraints. What certifies it needs both. */
export async function withSessionContext(db: SupabaseClient, session: LayoverSession): Promise<LayoverSession> {
  return attachConstraintContext(db, session);
}

/**
 * On no flight, and the kind of connection with it: beside an empty side a `connection_type` says that a flight of a pair
 * was removed, and here none was.
 */
const ON_NO_FLIGHT = { arrival_segment_id: null, departure_segment_id: null, connection_type: null } as const;

/**
 * What the history of a layover says when its traveller took it off its flights: the mark linkSessionToFlights' caller
 * leaves, with no flight in it. The last of these marks and of LayoverFlightLinkSync's `flightRemoved` tells a layover that
 * is on no flight by its traveller's choice from one whose flight was removed. Its row cannot.
 */
const onNoFlight = (tripId: string | null, previousTripId: string | null): Record<string, unknown> =>
  ({ flightLink: { tripId, previousTripId, arrivalSegmentId: null, departureSegmentId: null } });

/**
 * Take one of the traveller's own ACTIVE sessions out of its trip and off its flights, in one statement. Its times, its
 * boarding time, its state and how it was started are not in it: the layover goes on as it is. Only while it is still in
 * `previousTripId`, for the caller takes it out of that trip's plan.
 */
export async function unlinkSessionFromTrip(
  db: SupabaseClient, sessionId: string, userId: string, previousTripId: string | null,
): Promise<{ ok: true; /** false: there is no such active session of this traveller, or it is in another trip by now. */ unlinked: boolean } | { ok: false; message: string }> {
  const { data, error } = await whileTripIs(db
    .from("layover_sessions")
    .update({ trip_id: null, ...ON_NO_FLIGHT, updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .eq("status", "active"), previousTripId)
    .select("id")
    .maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "layover session could not be taken out of its trip");
    return { ok: false, message: String(error.message ?? "layover_sessions unwritable") };
  }
  if (!data) return { ok: true, unlinked: false };
  await emitEvent(db, sessionId, userId, "session_updated", onNoFlight(null, previousTripId));
  return { ok: true, unlinked: true };
}

/**
 * What else updateSession writes when it puts a session into another trip, or into none. The flights it is linked to are
 * the old trip's, and a linked flight moves its layover whichever trip that is in (LayoverFlightStatus), so the links go in
 * the same statement. Nothing while the trip stays the same one, or while the switch is off: then none of these columns is
 * written and the session is not read for it.
 */
async function linksAfterTripChange(
  db: SupabaseClient, sessionId: string, userId: string, tripId: string | null | undefined,
): Promise<{ ok: true; patch: Record<string, null>; history?: Record<string, unknown> } | { ok: false; message: string }> {
  if (tripId === undefined || !await isFlagEnabled(db, "layover_flight_connections_enabled")) return { ok: true, patch: {} };
  const { data, error } = await db.from("layover_sessions").select("trip_id").eq("id", sessionId).eq("user_id", userId).maybeSingle();
  if (error) {
    logger.warn({ err: error, sessionId }, "the trip a layover is in could not be read: it is not put into another one with its old flights");
    return { ok: false, message: String(error.message ?? "layover_sessions unreadable") };
  }
  const previous = (data as { trip_id?: string | null } | null)?.trip_id ?? null;
  const next = tripId?.toLowerCase() ?? null; // as the database writes it: a uuid in capitals is the same trip
  if (!data || previous === next) return { ok: true, patch: {} };
  return { ok: true, patch: { ...ON_NO_FLIGHT }, history: onNoFlight(next, previous) };
}

/**
 * THE layover of a traveller who has several live ones, for whoever asks without naming one: the start page of the app, its
 * safe return, Compass. PURE. Two connections of one trip can both be started, and the traveller sits in one of them.
 *
 *   1. The one under way: it has begun and its flight has not left. Of several the one that began last, and of those the
 *      one that ends first. `currentLayover` (domain/trips/services/TripOperationalPhase.ts) decides so for Today, and the
 *      two must never name different ones.
 *   2. None is under way: the one that begins next.
 *   3. None is ahead either, and no sweep has ended them yet: the one that was started last.
 *
 * `newestFirst`: in the order they were started, the last one first. A row whose times cannot be read is not known to be
 * under way or ahead, so it is taken only when there is no other to take; its reader refuses it then.
 */
export function layoverOfNow<T extends { id: string; arrival_time: string; departure_time: string }>(newestFirst: readonly T[], nowMs: number): T | null {
  const timed = newestFirst.map((row) => ({ row, from: Date.parse(row.arrival_time), to: Date.parse(row.departure_time) }));
  type Timed = (typeof timed)[number];
  const endsFirst = (a: Timed, b: Timed): number => a.to - b.to || (a.row.id < b.row.id ? -1 : 1);
  const [underWay] = timed.filter((s) => s.from <= nowMs && nowMs < s.to).sort((a, b) => b.from - a.from || endsFirst(a, b));
  const [next] = timed.filter((s) => s.from > nowMs).sort((a, b) => a.from - b.from || endsFirst(a, b));
  return (underWay ?? next ?? timed[0])?.row ?? null;
}

// ── What holds a layover while two requests decide about it ──────────────────
// Appended at the tail, like the parts above.

/** The times an edit was checked against. */
export type SessionTimes = Pick<LayoverSession, "arrivalTime" | "departureTime" | "boardingTime">;

/** The write happens only while the layover still has these times. */
function whileTimesAre<Q extends { eq(column: string, value: any): any; is(column: string, value: null): any }>(q: Q, t: SessionTimes | undefined): Q {
  if (!t) return q;
  const timed = q.eq("arrival_time", t.arrivalTime).eq("departure_time", t.departureTime);
  return t.boardingTime ? timed.eq("boarding_time", t.boardingTime) : timed.is("boarding_time", null);
}

/** The write happens only while the layover is still in this trip. */
function whileTripIs<Q extends { eq(column: string, value: any): any; is(column: string, value: null): any }>(q: Q, trip: string | null | undefined): Q {
  if (trip === undefined) return q;
  return trip === null ? q.is("trip_id", null) : q.eq("trip_id", trip);
}

/** Why these times are not a layover; null when they are. The words the traveller reads. */
export function layoverWindowRefusal(t: SessionTimes, nowMs: number): string | null {
  const arrival = Date.parse(t.arrivalTime), departure = Date.parse(t.departureTime), boarding = t.boardingTime ? Date.parse(t.boardingTime) : null;
  if (departure <= arrival) return "Departure must be after arrival";
  if (departure <= nowMs) return "This layover has already departed — set a departure time in the future";
  if (departure - arrival > 48 * 3_600_000) return "A layover window cannot exceed 48 hours";
  if (boarding !== null && !(boarding > arrival && boarding <= departure)) return "Boarding time must fall between arrival and departure";
  return null;
}

const TIME_EDIT_TRIES = 4;
/**
 * updateSession for an edit that may move the times or the trip. The caller has checked the times against `read`. When another
 * edit was stored meanwhile, they are checked again against what is there now, so two edits that do not fit together cannot
 * both be kept. `before` is the layover this edit really changed, so its trip is the one the layover left. `session` null: it has ended, or it is not one this edit may change.
 */
export async function updateSessionTimes(
  db: SupabaseClient, read: LayoverSession, userId: string, updates: Partial<Omit<LayoverSessionInput, "userId">>, how: { live?: boolean } = {},
): Promise<{ ok: true; session: LayoverSession | null; before: LayoverSession; /** The new times do not make a layover any more. */ refusal?: string } | { ok: false; message: string }> {
  const timed = updates.arrivalTime !== undefined || updates.departureTime !== undefined || updates.boardingTime !== undefined, moves = updates.tripId !== undefined;
  let before = read;
  for (let tries = 0; tries < TIME_EDIT_TRIES; tries += 1) {
    const written = await updateSession(db, read.id, userId, updates, { ...how, ...(timed ? { times: before } : {}), ...(moves ? { trip: before.tripId } : {}) });
    if (!written.ok || written.session || !timed && !moves) return written.ok ? { ...written, before } : written;
    const now = await getSession(db, read.id, userId);
    if (!now.ok) return now;
    if (!now.session || !(now.session.status === "active" || how.live && now.session.status === "returning") || (!timed || sameTimes(now.session, before)) && (!moves || now.session.tripId === before.tripId)) return { ok: true, session: null, before };
    before = now.session;
    const refusal = timed && layoverWindowRefusal({
      arrivalTime: updates.arrivalTime ?? before.arrivalTime, departureTime: updates.departureTime ?? before.departureTime,
      boardingTime: updates.boardingTime === undefined ? before.boardingTime : updates.boardingTime,
    }, Date.now());
    if (refusal) return { ok: true, session: null, before, refusal };
  }
  return { ok: false, message: "this layover keeps changing" };
}

export function sameTimes(a: SessionTimes, b: SessionTimes): boolean {
  const at = (x: string | null) => (x ? Date.parse(x) : null);
  return at(a.arrivalTime) === at(b.arrivalTime) && at(a.departureTime) === at(b.departureTime) && at(a.boardingTime) === at(b.boardingTime);
}

/** PostgREST PGRST202 / Postgres 42883: this database has not got the function yet. */
export function isMissingFunction(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  return code === "PGRST202" || code === "42883";
}

/**
 * Starts a layover. The same one typed in again, by a second tap or after a lost reply, is the one that was started, as long
 * as it runs: `existed`. 4477's function decides that in one step; a database without it is looked at first. A layover that
 * was found from two flights has its own unique pair (3827), and its caller looks for that.
 */
export async function createSessionWrite(db: SupabaseClient, input: LayoverSessionInput): Promise<{ ok: true; session: LayoverSession | null; existed: boolean } | { ok: false; message: string }> {
  if (input.connection) { const made = await insertSession(db, input); return made.ok ? { ...made, existed: false } : made; }
  const started = await db.rpc("layover_session_start", {
    p_user: input.userId, p_session: typedColumns(input),
    p_event: { flightType: input.flightType ?? "domestic", layoverMinutes: Math.max(0, Math.round((Date.parse(input.departureTime) - Date.parse(input.arrivalTime)) / 60_000)), ...statedIn(input) },
  });
  if (started.error && !isMissingFunction(started.error)) {
    logger.warn({ err: started.error, userId: input.userId }, "layover session start failed — refusing rather than reporting an empty create");
    return { ok: false, message: String(started.error.message ?? "layover_sessions unwritable") };
  }
  if (started.error) return startWithoutTheFunction(db, input);
  const answer = started.data as { existed?: boolean; session?: any } | null;
  if (!answer?.session) return { ok: false, message: "layover_session_start answered nothing" };
  const session = await attachFlightTerminalContext(db, rowToSession(answer.session));
  return { ok: true, session, existed: answer.existed === true };
}

function typedColumns(input: LayoverSessionInput) {
  return {
    airport_id: input.airportId ?? null, trip_id: input.tripId ?? null, arrival_time: input.arrivalTime, departure_time: input.departureTime, boarding_time: input.boardingTime ?? null,
    flight_type: input.flightType ?? "domestic", immigration_required: input.immigrationRequired ?? false, checked_bags: input.checkedBags ?? false, lounge_access: input.loungeAccess ?? false,
    wants_to_leave: input.wantsToLeave ?? true, comfort_level: input.comfortLevel ?? "moderate", vibe_chips: input.vibeChips ?? [], manual_airport_name: input.manualAirportName ?? null,
    manual_city: input.manualCity ?? null, manual_country: input.manualCountry ?? null, manual_iata: input.manualIata ?? null, canonical_city_id: input.canonicalCityId ?? null,
  };
}

async function startWithoutTheFunction(db: SupabaseClient, input: LayoverSessionInput): ReturnType<typeof createSessionWrite> {
  const { data, error } = await db.from("layover_sessions").select("*").eq("user_id", input.userId).in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
    .eq("arrival_time", input.arrivalTime).eq("departure_time", input.departureTime).order("created_at", { ascending: false }).limit(20);
  // Not known whether it was started already: started anyway, as before. The other answer would keep a traveller from starting any.
  if (error) logger.warn({ err: error, userId: input.userId }, "layover start: the ones that run could not be read — a repeat would be a second one");
  const typed = typedColumns(input) as Record<string, any>;
  const alike = (data ?? []).filter((row: any) => Object.keys(typed).every((column) => {
    if (column === "canonical_city_id" || column === "checked_bags" && input.stated?.["checkedBags"] !== undefined) return true; // declared details rewrite the column; what was typed is compared below
    if (column === "airport_id") return !row[column] || !typed[column] || row[column] === typed[column];
    if (column.endsWith("_time")) return (row[column] ? Date.parse(row[column]) : null) === (typed[column] ? Date.parse(typed[column]) : null);
    return column === "vibe_chips" ? JSON.stringify(row[column] ?? []) === JSON.stringify(typed[column]) : (row[column] ?? null) === typed[column];
  }));
  const same = alike.length > 0 ? await startedWith(db, alike, input) : null;
  if (same) return { ok: true, session: await attachFlightTerminalContext(db, rowToSession(same)), existed: true };
  const made = await insertSession(db, input);
  return made.ok ? { ...made, existed: false } : made;
}

/** What was typed about bags and the connection, for the event of the start; nothing when nothing was. */
function statedIn(input: LayoverSessionInput): { stated?: Record<string, unknown> } {
  const stated = Object.entries(input.stated ?? {}).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return stated.length > 0 ? { stated: Object.fromEntries(stated) } : {};
}

/** The one of these layovers for which the same was typed about bags and the connection. Not known: none of them. */
async function startedWith(db: SupabaseClient, layovers: any[], input: LayoverSessionInput): Promise<any | null> {
  const { data, error } = await db.from("layover_events").select("session_id, metadata").eq("event_type", "session_created").eq("user_id", input.userId).in("session_id", layovers.map((l) => l.id)).order("created_at");
  if (error) { logger.warn({ err: error, userId: input.userId }, "layover start: what was typed for the ones that run could not be read — a repeat would be a second one"); return null; }
  const text = (stated: unknown) => JSON.stringify(statedIn({ stated } as LayoverSessionInput));
  const typed = text(input.stated);
  return layovers.find((l) => text((data ?? []).find((e: any) => e.session_id === l.id)?.metadata?.stated) === typed) ?? null;
}

/** Where the projection places a traveller who has not chosen a plan. */
const BEFORE_A_PLAN: readonly LayoverState[] = ["DETECTED", "NEEDS_INFO", "EVALUATING", "AIRPORT_ONLY", "LANDSIDE_AVAILABLE"];

/**
 * The plan the traveller chose can still be started, as GET /experiences/plan would say. Reading a screen does not take that
 * choice back; other stops, other times or its end do. Unreadable: it stands, and the state is left as it is.
 */
async function selectedPlanStands(db: SupabaseClient, sessionId: string): Promise<boolean> {
  const { data, error } = await db.from("layover_sessions").select("user_id").eq("id", sessionId).maybeSingle();
  if (error) { logger.warn({ err: error, sessionId }, "the owner of a layover could not be read — its state is left as it is"); return true; }
  const { readExperiencePlan } = await import("./LayoverExperiencePlans.js"); // it imports this file
  const read = await readExperiencePlan(db, String((data as { user_id?: unknown } | null)?.user_id ?? ""), sessionId);
  if (read.ok) return read.usable && read.plan?.phase === "selected";
  return read.reason !== "feature_disabled" && read.reason !== "not_found";
}

/**
 * Stores the new departure and the report of it in one step, on the times that are in `read` and on the last report that was
 * `seen`. `changed`: one of the two is another one by now, and nothing was written. `session` null: it has ended. Null: this
 * database has not got the function (4490).
 */
export async function storeDepartureWithReport(
  db: SupabaseClient, read: LayoverSession, seen: string | null, to: { departureTime: string; boardingTime?: string | null }, metadata: Record<string, unknown>,
): Promise<{ ok: true; changed: boolean; session: LayoverSession | null } | { ok: false; message: string } | null> {
  const { data, error } = await db.rpc("layover_disruption_move", {
    p_session: read.id, p_user: read.userId, p_seen: seen,
    p_times: { arrival_time: read.arrivalTime, departure_time: read.departureTime, boarding_time: read.boardingTime },
    p_new: { departure_time: to.departureTime, ...(to.boardingTime === undefined ? {} : { boarding_time: to.boardingTime }) },
    p_metadata: metadata,
  });
  if (error && isMissingFunction(error)) return null;
  const answer = data as { result?: string; session?: any } | null;
  if (error || !["recorded", "changed", "ended"].includes(String(answer?.result))) {
    logger.error({ err: error, sessionId: read.id }, "a new departure and its report were not stored");
    return { ok: false, message: String(error?.message ?? "layover_sessions unwritable") };
  }
  return { ok: true, changed: answer!.result === "changed", session: answer!.session ? await attachConstraintContext(db, rowToSession(answer!.session)) : null };
}
