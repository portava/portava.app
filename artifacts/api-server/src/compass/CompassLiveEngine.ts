/**
 * CompassLiveEngine — Phase 12: Compass Live.
 *
 * A persistent live travel session the user EXPLICITLY starts and stops.
 * While a session is active, Compass maintains rolling context (current stop,
 * next plan item, timing) against the day's plan and evaluates the Phase 11
 * Sense signals at higher frequency plus live-only session-aware signals:
 *
 *   - live_next_up        — the next plan item starts within 30 minutes.
 *   - live_arriving_early — the user is ahead of schedule: a comfortable gap
 *                           (45 min – 3 h) before the next plan item.
 *   - live_ride_home      — late night (22:00–04:00 via the UTC-hour hook):
 *                           a gentle prompt about getting back safely.
 *
 * Companion, not surveillance:
 *   - NOTHING runs when no session is active — runLiveCheck returns
 *     immediately with zero evaluation and zero writes.
 *   - Context is city-level / plan-item-level only. No coordinates are read,
 *     inferred, or stored (same guarantees as CompassLocationContext).
 *   - Rolling context lives on the session row and is deleted from relevance
 *     the moment the session ends (retained only inside the ended row the
 *     user owns, for their own end-of-session summary).
 *
 * Gating during a live session: starting a session is an explicit opt-in to
 * live nudges, so the Sense presence level does NOT silence live checks.
 * Per-category permissions ARE still honored (a category the user turned off
 * never delivers), dedupe uses the same durable compass_sense_nudges log, and
 * a per-session cap bounds total nudges.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { makeConfidence } from "../lib/liveIntelligence.js";
import { wrapUgc } from "./CompassStructuredContext.js";
import {
  evaluateSenseSignals,
  getSenseSettings,
  type CandidateNudge, type SenseSource,
  type SuppressedNudge,
} from "./CompassSenseEngine.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js"; import { noticeLocale } from "../services/notifications/noticeLanguage.js"; import { nudgeForReader } from "./readerTexts.js"; import type { ServerLocale } from "../i18n/index.js";
import { RealtimeActivityService } from "../services/notifications/RealtimeActivityService.js";
import { fetchUserTimezone, localHourFor, nowUtcInstant } from "../lib/localTime.js";
import { resolveCurrentTrip } from "./CompassCurrentTrip.js";
import { buildTripCompassPlanProjection, type TripCompassPlanRow } from "../domain/trips/projections/TripCompassPlanProjection.js"; import { digits, isUnderWay, onUntil, storedMs, upNext } from "../domain/trips/services/PlanItemTime.js"; import { acceptTripProjection, TRIP_PROJECTION_SCHEMA_VERSION } from "../domain/trips/contracts/TripProjectionEnvelope.js"; // CT-02: the plan read is Trips'

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * Where a live-nudge push tap lands. The AI tab hosts the CompassLive
 * surface (active session, nudges, summary), so a tap always opens the
 * screen where the live session and the nudge itself are visible.
 * Route exists in the mobile app as app/(tabs)/ai.tsx and matches the
 * in-app convention router.push('/(tabs)/ai').
 */
export const LIVE_SURFACE_URL = "/(tabs)/ai";

export const LIVE_SESSION_NUDGE_CAP = 12;
export const LIVE_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const NEXT_UP_WINDOW_MS = 30 * 60 * 1_000;
const EARLY_MIN_GAP_MS = 45 * 60 * 1_000;
const EARLY_MAX_GAP_MS = 3 * 60 * 60 * 1_000;
const RECENT_EVENTS_CAP = 20;

export interface LivePlanItem {
  id: string;
  title: string;
  startsAt: string | null; /** startsAt is its exact start: an item without one is neither the current stop nor the next. The hour as the plan shows it, with whose clock it is on. */ hour?: string; /** Until when it is on; null when that is not known. */ until?: string | null;
}

export interface LiveSessionEvent {
  at: string;
  kind: string;
  detail: string;
}

export interface LiveRollingContext {
  city: string | null;
  tripId: string | null;
  currentStop: LivePlanItem | null;
  nextItem: LivePlanItem | null;
  minutesToNext: number | null;
  recentEvents: LiveSessionEvent[];
  updatedAt: string;
  /**
   * TRUE when today's plan could not be READ on the tick that produced this
   * context — census-compass CT-02 / the master read rule.
   *
   * This context is PERSISTED into `compass_live_sessions.context`, so a failed
   * read here was not merely a degraded answer: `fetchTodayPlan` bound no
   * `error` and answered `[]`, which made `currentStop` and `nextItem` null,
   * and the tick then WROTE those nulls over the real context — erasing where
   * the traveller was in their day because one query failed. It also looked
   * like a transition, so the trail gained a bogus event, and the live card
   * went on to say there was nothing next.
   *
   * On an unread plan the previous stop/next item are carried forward
   * unchanged, no transition event is recorded, and this flag says the reading
   * was incomplete. `CompassSenseEngine.fetchTodayPlanItems` was given this
   * treatment by DV-83 (it rethrows and the source is marked unread); its Live
   * twin, four hundred lines away, was not.
   */
  planUnread?: boolean; /** The plan holds an hour that nobody can place and that can come before the next item: the time until then is not known to be free. */ nextUnsure?: boolean;
}

export interface LiveSession {
  id: string;
  userId: string;
  tripId: string | null;
  status: "active" | "ended";
  context: LiveRollingContext;
  checksRun: number;
  nudgesDelivered: number;
  summary: Record<string, unknown> | null;
  startedAt: string;
  lastCheckAt: string | null;
  endedAt: string | null;
}

export interface LiveCheckResult {
  active: boolean;
  session: LiveSession | null;
  evaluated: number; failedSources: SenseSource[]; // DV-83: Sense sources this tick could not read (and "settings")
  delivered: CandidateNudge[];
  suppressed: SuppressedNudge[];
}

export interface LiveSessionSummary {
  durationMinutes: number;
  checksRun: number;
  nudgesDelivered: number;
  eventsRecorded: number;
  stopsReached: number;
  city: string | null;
  startedAt: string;
  endedAt: string;
}

// ── Row mapping ───────────────────────────────────────────────────────────────

function emptyContext(nowIso: string): LiveRollingContext {
  return {
    city: null,
    tripId: null,
    currentStop: null,
    nextItem: null,
    minutesToNext: null,
    recentEvents: [],
    updatedAt: nowIso,
    planUnread: false,
  };
}

function mapRow(row: any): LiveSession {
  const ctx = (row.context ?? {}) as Partial<LiveRollingContext>;
  return {
    id: String(row.id),
    userId: String(row.user_id),
    tripId: (row.trip_id as string | null) ?? null,
    status: row.status === "ended" ? "ended" : "active",
    context: {
      city: ctx.city ?? null,
      tripId: ctx.tripId ?? null,
      currentStop: ctx.currentStop ?? null,
      nextItem: ctx.nextItem ?? null,
      minutesToNext: ctx.minutesToNext ?? null,
      recentEvents: Array.isArray(ctx.recentEvents) ? ctx.recentEvents : [],
      updatedAt: ctx.updatedAt ?? String(row.started_at ?? new Date(0).toISOString()),
      // Absent on every row written before this field existed, which is the
      // right default: those contexts were read, not un-read.
      planUnread: ctx.planUnread === true,
    },
    checksRun: Number(row.checks_run ?? 0),
    nudgesDelivered: Number(row.nudges_delivered ?? 0),
    summary: (row.summary as Record<string, unknown> | null) ?? null,
    startedAt: String(row.started_at),
    lastCheckAt: (row.last_check_at as string | null) ?? null,
    endedAt: (row.ended_at as string | null) ?? null,
  };
}

// ── Session lookup ────────────────────────────────────────────────────────────

export async function getActiveLiveSession(
  sc: SupabaseClient,
  userId: string,
): Promise<LiveSession | null> {
  try {
    const { data } = await sc
      .from("compass_live_sessions")
      .select("*")
      .eq("user_id", userId)
      .eq("status", "active")
      .limit(1);
    const row = ((data ?? []) as any[])[0];
    return row ? mapRow(row) : null;
  } catch {
    return null;
  }
}

/**
 * Is THIS session still open, right now?
 *
 * `runLiveCheck` reads the session once and then performs a rolling-context
 * rebuild, a full Sense evaluation, a settings read and a dedupe read per
 * candidate before it delivers anything. Every one of those is an await, and
 * the traveller can press Stop during any of them. The session row read at the
 * top of the tick is therefore a claim about the past, and a live nudge is
 * authorized by an OPEN session — so the authority is re-read immediately
 * before each delivery rather than assumed to have survived.
 *
 * FAIL-CLOSED, and that direction is deliberate: this answers "may I disclose
 * something to this person", and a read that could not be performed is not a
 * yes. The cost of failing closed is a nudge that does not fire during a
 * database outage; the cost of failing open is a nudge fired into a session the
 * traveller has already closed, which is the behaviour this function exists to
 * prevent. An outage is also exactly when a stop-write is most likely to have
 * been lost, so "could not check" and "should not send" coincide.
 */
export async function liveSessionStillOpen(
  sc: SupabaseClient,
  sessionId: string,
  userId: string,
): Promise<boolean> {
  try {
    const { data, error } = await sc
      .from("compass_live_sessions")
      .select("status")
      .eq("id", sessionId)
      .eq("user_id", userId)
      .limit(1);
    if (error) return false;
    const row = ((data ?? []) as any[])[0];
    return row?.status === "active";
  } catch {
    return false;
  }
}

// ── Rolling context ───────────────────────────────────────────────────────────

async function fetchInProgressTrip(
  sc: SupabaseClient,
  userId: string,
): Promise<{ id: string; city: string | null } | null> {
  // ONE current-trip rule for every Compass surface (CT-02). This was a
  // verbatim third/fourth copy of the owner ∪ accepted-member union, and it
  // ended in `.limit(1)` — whichever active trip the database returned first —
  // so Live could ground its context on a different trip from the one
  // `get_current_trip` calls current, from the same rows. The seam orders by
  // earliest start, which is what the tool has always done.
  //
  // `unread` returns null, preserving this function's existing contract: no
  // trip grounding rather than grounding on a union we know is incomplete.
  const resolved = await resolveCurrentTrip(sc, userId, ["active"]);
  if (resolved.status !== "ok") return null;
  return { id: resolved.trip.id, city: resolved.trip.destinationCity };
}

type PlanRead = { status: "ok"; rows: TripCompassPlanRow[] } | { status: "unread" };

async function fetchPlan(
  sc: SupabaseClient,
  tripId: string,
  viewerId: string,
): Promise<PlanRead> {
  // CT-02: the plan is Trips' uncapped projection, not a raw read of `trip_plan_items`.
  // All of it: "today" is another day in the trip's zone than in UTC, and a copied event
  // has no day. It applies OD-TRIP-3 through the one grant-aware loader —
  // another member's private item is "Private plan" here, so the live context
  // still knows the slot is taken — and drops cancelled and removed items, as
  // this function did itself before.
  const built = await buildTripCompassPlanProjection(sc, tripId, viewerId);
  // An unreadable plan is `unread`, never an empty day (the defect this function
  // once had: an unbound `error` and a `catch` that could never fire). The
  // projection refuses an errored or non-array read; its envelope must pass the
  // §19.1 consumer rule before a single item is used.
  if (!built.ok || built.projection.accessStatus !== "ok" || !acceptTripProjection(built.projection, {
    acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassPlanProjection",
  }).accepted) {
    return { status: "unread" };
  }
  return { status: "ok", rows: built.projection.rows };
  // (No try/catch: the projection settles every read failure into `ok: false`.)
}

/** A plan item with an exact start, as the live context keeps it. */
function liveItem(row: TripCompassPlanRow, startMs: number): LivePlanItem {
  const { zone, shownStart } = row.plan_time!, until = onUntil(row);
  return {
    id: row.id, title: row.title ?? "Plan item", startsAt: new Date(startMs).toISOString(),
    hour: zone && shownStart ? `${shownStart.slice(11, 16)} (${zone} time)` : `${digits(startMs).slice(11, 16)} UTC`,
    until: until === null ? null : new Date(until).toISOString(),
  };
}

/**
 * Recompute the rolling context against the day's plan. City-level only —
 * the city comes from the trip destination or the user's stored city, never
 * from coordinates.
 */
export async function buildLiveRollingContext(
  sc: SupabaseClient,
  userId: string,
  previous: LiveRollingContext | null,
  nowMs: number,
): Promise<LiveRollingContext> {
  const nowIso = new Date(nowMs).toISOString();
  const trip = await fetchInProgressTrip(sc, userId);

  let city: string | null = trip?.city ?? null;
  if (!city) {
    try {
      const { data: locState } = await sc
        .from("user_location_state")
        .select("city, manual_city")
        .eq("user_id", userId)
        .maybeSingle();
      city = ((locState as any)?.manual_city ?? (locState as any)?.city ?? null) as string | null;
    } catch { /* non-fatal */ }
  }

  let currentStop: LivePlanItem | null = null;
  let nextItem: LivePlanItem | null = null;
  let planUnread = false, nextUnsure = false;
  if (trip) {
    const read = await fetchPlan(sc, trip.id, userId);
    if (read.status === "unread") {
      // CARRY FORWARD, DO NOT OVERWRITE. This context is written back to the
      // session row; replacing a real stop with null because a query failed
      // erases the traveller's position in their own day, and the live card
      // then tells them nothing is next. What is over or has begun since is not
      // carried: nobody read what came after it.
      planUnread = nextUnsure = true;
      currentStop = ahead(previous?.currentStop?.until, nowMs) ? previous!.currentStop : null;
      nextItem = ahead(previous?.nextItem?.startsAt, nowMs) ? previous!.nextItem : null;
    } else {
      // By exact times alone (PlanItemTime.ts): stored digits can be hours away from the moment they mean.
      currentStop = read.rows.filter((r) => isUnderWay(r, nowMs)).map((r) => liveItem(r, r.plan_time!.start!.earliest))
        .sort((a, b) => b.startsAt!.localeCompare(a.startsAt!))[0] ?? null;
      const { next, startMs, sure } = upNext(read.rows, nowMs, nowMs + 24 * 60 * 60_000);
      nextItem = next && liveItem(next, startMs!); nextUnsure = !sure;
    }
  }

  const minutesToNext = nextItem?.startsAt
    ? Math.max(0, Math.round((new Date(nextItem.startsAt).getTime() - nowMs) / 60_000))
    : null;

  // Carry the event trail forward and record real transitions as events so
  // context provably accumulates across a sequence of checks.
  const events: LiveSessionEvent[] = [...(previous?.recentEvents ?? [])];
  // A transition is a fact about the PLAN, so it may only be recorded from a
  // plan that was read. With `planUnread` the stop and next item are the
  // previous ones by construction, so no comparison here could be true — the
  // guard is explicit anyway, because an edit that stopped carrying them
  // forward would otherwise start writing transitions out of a failed read.
  if (previous && !planUnread) {
    if (currentStop && currentStop.id !== previous.currentStop?.id) {
      events.push({ at: nowIso, kind: "reached_stop", detail: currentStop.title });
    }
    if (nextItem && nextItem.id !== previous.nextItem?.id) {
      events.push({ at: nowIso, kind: "next_item_changed", detail: nextItem.title });
    }
  }

  return {
    city,
    tripId: trip?.id ?? null,
    currentStop,
    nextItem,
    minutesToNext,
    recentEvents: events.slice(-RECENT_EVENTS_CAP),
    updatedAt: nowIso,
    planUnread, nextUnsure,
  };
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

export async function startLiveSession(
  sc: SupabaseClient,
  userId: string,
  nowMs: number = Date.now(),
): Promise<{ session: LiveSession; alreadyActive: boolean }> {
  const existing = await getActiveLiveSession(sc, userId);
  if (existing) return { session: existing, alreadyActive: true };

  const nowIso = new Date(nowMs).toISOString();
  const context = await buildLiveRollingContext(sc, userId, null, nowMs);
  context.recentEvents = [{ at: nowIso, kind: "session_started", detail: context.city ?? "unknown city" }];

  const { data, error } = await sc
    .from("compass_live_sessions")
    .insert({
      user_id: userId,
      trip_id: context.tripId,
      status: "active",
      context,
      checks_run: 0,
      nudges_delivered: 0,
      started_at: nowIso,
    })
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message ?? "live session insert failed");
  return { session: mapRow(data), alreadyActive: false };
}

export async function stopLiveSession(
  sc: SupabaseClient,
  userId: string,
  nowMs: number = Date.now(),
): Promise<{ stopped: boolean; summary: LiveSessionSummary | null }> {
  const session = await getActiveLiveSession(sc, userId);
  if (!session) return { stopped: false, summary: null };

  const nowIso = new Date(nowMs).toISOString();
  const startedMs = new Date(session.startedAt).getTime();
  const summary: LiveSessionSummary = {
    durationMinutes: Math.max(0, Math.round((nowMs - startedMs) / 60_000)),
    checksRun: session.checksRun,
    nudgesDelivered: session.nudgesDelivered,
    eventsRecorded: session.context.recentEvents.length,
    stopsReached: session.context.recentEvents.filter((e) => e.kind === "reached_stop").length,
    city: session.context.city,
    startedAt: session.startedAt,
    endedAt: nowIso,
  };

  await sc
    .from("compass_live_sessions")
    .update({ status: "ended", ended_at: nowIso, summary })
    .eq("id", session.id)
    .eq("user_id", userId);

  return { stopped: true, summary };
}

// ── Live-only signal evaluators ───────────────────────────────────────────────

function liveOnlyCandidates(
  context: LiveRollingContext,
  nowMs: number,
  hourUtc: number,
): CandidateNudge[] {
  const out: CandidateNudge[] = [];
  const today = new Date(nowMs).toISOString().slice(0, 10);

  if (context.nextItem?.startsAt) {
    const gapMs = new Date(context.nextItem.startsAt).getTime() - nowMs;
    if (gapMs > 0 && gapMs <= NEXT_UP_WINDOW_MS) {
      out.push({
        type: "live_next_up" as any,
        category: "timing",
        dedupeKey: `live_next_up:${context.nextItem.id}`,
        title: "Next up on your plan",
        body: `${context.nextItem.title} starts in about ${Math.max(1, Math.round(gapMs / 60_000))} min.`,
        actionUrl: LIVE_SURFACE_URL,
        confidence: makeConfidence("verified_live", "From your trip plan's scheduled times"),
      });
    } else if (gapMs >= EARLY_MIN_GAP_MS && gapMs <= EARLY_MAX_GAP_MS && !context.nextUnsure) {
      out.push({
        type: "live_arriving_early" as any,
        category: "timing",
        dedupeKey: `live_early:${context.nextItem.id}`,
        title: "You're ahead of schedule",
        body: `About ${Math.round(gapMs / 60_000)} min until ${context.nextItem.title} — room for a detour nearby.`,
        actionUrl: LIVE_SURFACE_URL,
        confidence: makeConfidence("verified_live", "From your trip plan's scheduled times"),
      });
    }
  }

  if (hourUtc >= 22 || hourUtc < 4) {
    out.push({
      type: "live_ride_home" as any,
      category: "timing",
      dedupeKey: `live_ride_home:${today}`,
      title: "Heading back soon?",
      body: "It's getting late — want a hand planning a safe way back?",
      actionUrl: LIVE_SURFACE_URL,
      confidence: makeConfidence("verified_live", "Based on the current time during your live session"),
    });
  }

  return out;
}

// ── Live check loop ───────────────────────────────────────────────────────────

/**
 * Has this exact nudge already been delivered inside the dedupe window?
 *
 * ── AN UNREADABLE DEDUPE LEDGER IS A DUPLICATE ──────────────────────────────
 * supabase-js RESOLVES on a DB error, so `const { data } = await …` yielded the
 * same empty array for "this nudge has not been sent" and for
 * "compass_sense_nudges could not be read" — and the empty array means SEND,
 * which is how a user gets the same nudge over and over for as long as the
 * table is unreadable. Repeat pushes to a phone are the visible half; the
 * durable half is a duplicate row per tick.
 *
 * An unknown ledger therefore answers "duplicate" and the nudge is skipped. The
 * cost of that direction is bounded and self-correcting: the delivery path
 * writes its record into this very same table, so if the read failed the write
 * was almost certainly going to fail too and nothing durable is lost — a
 * skipped nudge simply reappears on the next tick once the table recovers.
 */
async function isDuplicate(
  sc: SupabaseClient,
  userId: string,
  dedupeKey: string,
  nowMs: number,
): Promise<boolean> {
  try {
    const sinceIso = new Date(nowMs - LIVE_DEDUPE_WINDOW_MS).toISOString();
    const { data, error } = await sc
      .from("compass_sense_nudges")
      .select("id")
      .eq("user_id", userId)
      .eq("dedupe_key", dedupeKey)
      .gte("created_at", sinceIso)
      .limit(1);
    if (error) return true; // dedupe state unknown — assume already sent
    return ((data ?? []) as any[]).length > 0;
  } catch {
    return true;
  }
}

/**
 * One live check tick. STRICTLY scoped to an active session:
 * no active session → zero evaluation, zero DB writes, immediate return.
 */
export async function runLiveCheck(
  sc: SupabaseClient,
  userId: string,
  opts: { nowMs?: number; hourUtc?: number; /** The language of `userId`; looked up when the caller does not know it. */ locale?: ServerLocale } = {},
): Promise<LiveCheckResult> {
  const session = await getActiveLiveSession(sc, userId);
  if (!session) {
    return { active: false, session: null, evaluated: 0, delivered: [], suppressed: [], failedSources: [] };
  }

  const nowMs = opts.nowMs ?? Date.now();
  // Resolve the traveler's local hour via stored timezone (background job: no
  // client tz offset available). Falls through to UTC when timezone is unknown.
  const nowUtcDate = new Date(nowMs);
  const hourUtc = opts.hourUtc !== undefined
    ? opts.hourUtc
    : localHourFor(nowUtcDate, null, await fetchUserTimezone(sc, userId));

  // Refresh rolling context (records transition events against the previous
  // context so a sequence of checks provably carries context forward).
  const context = await buildLiveRollingContext(sc, userId, session.context, nowMs);

  // Phase 11 evaluators at live frequency + live-only session-aware signals.
  const { candidates: senseCandidates, failedSources } = await evaluateSenseSignals(sc, userId, { nowMs, hourUtc }); const locale = opts.locale ?? await noticeLocale(sc, userId);
  // Every nudge delivered during a live session taps through to the live
  // surface (AI tab) where the session and the nudge itself are visible —
  // including Sense-derived candidates that carry other deep links outside
  // live mode.
  const candidates = [...senseCandidates, ...liveOnlyCandidates(context, nowMs, hourUtc)].map(
    (n) => ({ ...n, actionUrl: LIVE_SURFACE_URL }),
  );

  // Explicit opt-in: presence level does not gate live checks, but per-category
  // permissions, durable dedupe, and the per-session cap all do.
  const settingsRead = { settings: false }; const settings = await getSenseSettings(sc, userId, settingsRead); // DV-83: an unread row is not "every category on"; nothing is sent
  const delivered: CandidateNudge[] = [];
  const suppressed: SuppressedNudge[] = [];
  let sessionDelivered = session.nudgesDelivered;

  const notifSvc = new NotificationService(sc);
  const notifRouter = new NotificationRouter(sc);
  const realtimeSvc = new RealtimeActivityService(sc);

  // Once the session is found closed, every remaining candidate is suppressed
  // for the same reason without re-reading the row per candidate: the authority
  // does not come back inside one tick.
  let sessionClosed = false;

  for (const nudge of candidates) {
    if (settingsRead.settings || settings.categories[nudge.category] === false) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: settingsRead.settings ? "permission_unread" : "category_disabled" });
      continue;
    }
    if (await isDuplicate(sc, userId, nudge.dedupeKey, nowMs)) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "duplicate" });
      continue;
    }
    if (sessionDelivered >= LIVE_SESSION_NUDGE_CAP) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "daily_cap" });
      continue;
    }

    // LAST GATE BEFORE DISCLOSURE: re-read the session's authority. Everything
    // above this line was decided from state read before several awaits.
    if (sessionClosed || !(await liveSessionStillOpen(sc, session.id, userId))) {
      sessionClosed = true;
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "session_ended" });
      continue;
    }

    // Durable log first so dedupe/caps hold even if delivery fails downstream.
    try {
      await sc.from("compass_sense_nudges").insert({
        user_id: userId,
        nudge_type: nudge.type,
        category: nudge.category,
        dedupe_key: nudge.dedupeKey,
        title: nudge.title,
        body: nudge.body,
        action_url: nudge.actionUrl,
        confidence: nudge.confidence,
        created_at: new Date(nowMs).toISOString(),
      });
    } catch { /* best-effort */ }

    try {
      const { title, body } = nudgeForReader(locale, nudge); const row = await notifSvc.create({
        userId, locale,
        eventType: `compass.live.${nudge.type}`,
        title,
        body,
        category: "compass",
        priority: "normal",
        actionUrl: nudge.actionUrl,
        sourceType: "compass_live",
        sourceId: nudge.dedupeKey, ...(nudge.causalEventId ? { causalEventId: nudge.causalEventId } : {}), // census-telegraph T397: a Sense-derived nudge keeps the change it reports
        metadata: { confidence: nudge.confidence, liveSessionId: session.id, nudgeType: nudge.type },
      });
      if (row) {
        // Push etc. via the existing router, plus an immediate SSE emit so the
        // in-app live surface refreshes the moment the nudge exists — no wait
        // for the next poll tick.
        void notifRouter.route(row).catch(() => {});
        realtimeSvc.emitCreated(row);
      }
    } catch { /* delivery best-effort; log row exists */ }

    delivered.push(nudge);
    sessionDelivered += 1;
  }

  for (const d of delivered) {
    context.recentEvents.push({
      at: new Date(nowMs).toISOString(),
      kind: "nudge_delivered",
      detail: d.title,
    });
  }
  context.recentEvents = context.recentEvents.slice(-RECENT_EVENTS_CAP);

  const nowIso = new Date(nowMs).toISOString();
  // `.eq("status", "active")` is the whole point of this filter and not
  // defensive decoration. Without it a tick still in flight when the traveller
  // presses Stop writes fresh rolling context, a bumped check count and a new
  // last_check_at onto the row it just ended — resurrecting a session the user
  // closed, and leaving an ended row that looks like it is still being watched.
  // The write is scoped to a row that is still open; a stopped session absorbs
  // nothing from the tick that outlived it.
  await sc
    .from("compass_live_sessions")
    .update({
      context,
      checks_run: session.checksRun + 1,
      nudges_delivered: sessionDelivered,
      last_check_at: nowIso,
    })
    .eq("id", session.id)
    .eq("user_id", userId)
    .eq("status", "active");

  return {
    active: true,
    session: { ...session, context, checksRun: session.checksRun + 1, nudgesDelivered: sessionDelivered, lastCheckAt: nowIso },
    evaluated: candidates.length, failedSources: settingsRead.settings ? [...failedSources, "settings"] : failedSources,
    delivered,
    suppressed,
  };
}

// ── Chat grounding ────────────────────────────────────────────────────────────

/**
 * Context lines for /compass/ask while a live session is active.
 * Empty array when no session — chat is unchanged outside live mode.
 */
export async function buildLiveChatContextLines(
  sc: SupabaseClient,
  userId: string,
  nowMs: number = Date.now(),
): Promise<string[]> {
  const session = await getActiveLiveSession(sc, userId);
  if (!session) return [];
  const ctx = session.context;
  const lines: string[] = ["Live session: ACTIVE — the user is out right now; keep answers timely and practical."];
  if (ctx.city) lines.push(`Live session city: ${ctx.city}`);
  // Stop/next-item titles and event details are UGC (a trip co-member can set
  // them), so wrap them in <portava:ugc> before they enter the /ask prompt.
  if (ctx.currentStop && ahead(ctx.currentStop.until, nowMs)) lines.push(`Current stop: ${wrapUgc(String(ctx.currentStop.title ?? ""))}`);
  if (ctx.nextItem && ahead(ctx.nextItem.startsAt, nowMs)) {
    // The minutes are counted from now: the context is as old as its last check.
    const startMs = storedMs(ctx.nextItem.startsAt)!;
    const when = ` at ${ctx.nextItem.hour ?? `${digits(startMs).slice(11, 16)} UTC`} (~${Math.round((startMs - nowMs) / 60_000)} min from now)`;
    lines.push(`Next planned stop: ${wrapUgc(String(ctx.nextItem.title ?? ""))}${when}`);
  }
  const recent = ctx.recentEvents.slice(-3).map((e) => `${e.kind}: ${wrapUgc(String(e.detail ?? ""))}`);
  if (recent.length > 0) lines.push(`Recent session events: ${recent.join("; ")}`);
  return lines;
}

/** Is that moment of the stored context still ahead? The context can be older than now. */
function ahead(at: string | null | undefined, nowMs: number): boolean {
  return (storedMs(at) ?? 0) > nowMs;
}
