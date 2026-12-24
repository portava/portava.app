/**
 * CompassSenseEngine — Phase 11: Compass Sense.
 *
 * Proactive intelligence that stays quiet most of the time and speaks only
 * when genuinely useful. Every candidate nudge is grounded in verifiable data
 * already in the system — no scheduled spam, no fabricated triggers.
 *
 * Signal evaluators (all real-data only):
 *   - saved_event_starting — an event the user explicitly saved starts within
 *     the next 2 hours (events + event_saves).
 *   - leave_earlier        — a pending route stop has a planned arrival time
 *     the remaining walking/travel legs cannot meet (route_plans/stops/legs).
 *   - weather_change       — the user's in-progress trip has plan items today
 *     and the live Open-Meteo forecast says rain (or a clear window after a
 *     rainy stretch); weather nudges only fire when there are real plans they
 *     affect.
 *   - circle_plan_change   — a meetup the user RSVPed to was cancelled or
 *     confirmed within the last 2 hours (meetups + meetup_invites).
 *   - free_time_block      — the user is on an in-progress trip, it's daytime,
 *     and no plan item starts within the next 3 hours (trip_plan_items).
 *
 * Presence levels (user-controlled, enforced server-side):
 *   - passive — Sense is silent. Nothing is evaluated or sent.
 *   - aware   — only time-critical categories may deliver (timing, events,
 *               weather), capped at AWARE_DAILY_CAP per day.
 *   - active  — all categories may deliver, capped at ACTIVE_DAILY_CAP.
 *
 * Per-category permissions are honored server-side before anything is sent;
 * a category the user turned off never delivers regardless of presence level.
 *
 * Over-notification protections:
 *   - dedupe: each nudge carries a dedupe key; the same key never delivers
 *     twice within DEDUPE_WINDOW_MS (durable via compass_sense_nudges).
 *   - daily caps per presence level (see above).
 *   - quiet hours: the user's notification_preferences quiet window silences
 *     all Sense nudges (none of them are safety-critical).
 *
 * Confidence: every nudge carries a Phase 8 confidence label (makeConfidence)
 * reflecting its data source class.
 */
import { logger as rootLogger } from "../lib/logger.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { makeConfidence, type Confidence } from "../lib/liveIntelligence.js";
import { isQuietHours } from "./CompassNotificationEngine.js";
import { getWeatherContext } from "../lib/weatherCache.js";
import { NotificationService } from "../services/notifications/NotificationService.js"; import { planStatusEventId } from "../services/notifications/causalEvents.js"; // census-telegraph T397
import { freeGapFromPlan } from "../domain/trips/invariants/TripFreedomEngine.js"; import { buildTripCompassDayPlanProjection, buildTripCompassPlanProjection } from "../domain/trips/projections/TripCompassPlanProjection.js"; import { acceptTripProjection, TRIP_PROJECTION_SCHEMA_VERSION } from "../domain/trips/contracts/TripProjectionEnvelope.js"; import { exactly, upNext } from "../domain/trips/services/PlanItemTime.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js"; import { noticeDate, noticeLocale, noticeNumber } from "../services/notifications/noticeLanguage.js"; import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
import { fetchUserTimezone, localHourFor, nowUtcInstant } from "../lib/localTime.js";
import { resolveCurrentTrip } from "./CompassCurrentTrip.js"; import { closedGemStops } from "../server/trips/privateAnchorShares.js"; import { circleMeetupsClosedTo, readMeetupTripPeople } from "../lib/meetupTripAccess.js"; import { eventsStillOpenTo } from "./CompassEventAccess.js";
import { compassPolicyContract, type CompassPolicy } from "../lib/compassPolicy.js";

// ── Types ─────────────────────────────────────────────────────────────────────

export type PresenceLevel = "passive" | "aware" | "active";

export const SENSE_CATEGORIES = [
  "timing",
  "events",
  "weather",
  "circle",
  "free_time",
] as const;
export type SenseCategory = (typeof SENSE_CATEGORIES)[number];

/** Categories allowed at the "aware" presence level (time-critical only). */
export const AWARE_CATEGORIES: ReadonlySet<SenseCategory> = new Set([
  "timing",
  "events",
  "weather",
]);

/**
 * The shipped defaults, kept as literals because `census-compass.md` cites this
 * exact text as evidence for CCL-15. They are the SAME numbers the policy
 * contract defaults to, and a drift between the two is caught by a test rather
 * than prevented by a shared constant — `compassCensusClosure.test.ts` G7
 * asserts the equality, so a number changed in one place and not the other goes
 * red instead of shipping two truths.
 */
export const AWARE_DAILY_CAP = 3;
export const ACTIVE_DAILY_CAP = 6;

/**
 * The cap this presence level actually applies, resolved from configuration at
 * call time. `passive` never reaches here — it returns before any cap is read —
 * so the two levels that can deliver are the two this answers for.
 */
export function senseDailyCap(
  level: PresenceLevel,
  policy: CompassPolicy = compassPolicyContract(),
): number {
  return level === "active" ? policy.activeDailyCap : policy.awareDailyCap;
}
export const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1_000;

export interface SenseSettings {
  presenceLevel: PresenceLevel;
  categories: Record<SenseCategory, boolean>;
}

export interface CandidateNudge {
  type:
    | "saved_event_starting"
    | "leave_earlier"
    | "weather_change"
    | "circle_plan_change"
    | "free_time_block";
  category: SenseCategory;
  dedupeKey: string;
  title: string;
  body: string;
  /** Deep link into a real surface (event screen, route, trip plan, meetup). */
  actionUrl: string;
  confidence: Confidence; /** census-telegraph T397: the underlying CHANGE this nudge reports (services/notifications/causalEvents.ts), only when it reports one; another producer reporting it makes this nudge a duplicate. */ causalEventId?: string;
}

export interface SuppressedNudge {
  dedupeKey: string;
  type: string;
  reason:
    | "presence_passive"
    | "presence_aware_category"
    | "category_disabled"
    | "quiet_hours"
    | "duplicate"
    | "daily_cap" | "daily_cap_unread" | "permission_unread" // DV-83: the day's count / the permission could not be read, so nothing is sent
    /**
     * The traveller's permission changed BETWEEN the snapshot this run started
     * from and this candidate's delivery. `runSense` reads settings once and
     * then awaits an evaluation pass and a dedupe read per candidate, so the
     * snapshot is already stale by the time anything is sent; a presence switch
     * to `passive`, or a category turned off, must stop the send rather than
     * lose a race with it. Revalidating is what the upgrade specification asks
     * for in its own words — authorization is rechecked before a consequential
     * action, and a notification is a disclosure.
     */
    | "revoked_mid_run"
    /**
     * The live session was stopped between the tick reading it and this
     * candidate's delivery. Same race, different authority: a live nudge is
     * authorized by an OPEN session, so a closed one withdraws the authority
     * for every candidate still queued behind it.
     */
    | "session_ended";
}

export interface SenseRunResult {
  presenceLevel: PresenceLevel;
  evaluated: number; failedSources: SenseSource[]; // DV-83: unread sources, never folded into `evaluated`
  delivered: CandidateNudge[];
  suppressed: SuppressedNudge[];
}

// ── Settings ──────────────────────────────────────────────────────────────────

export function defaultSenseSettings(): SenseSettings {
  return {
    presenceLevel: "passive",
    categories: {
      timing: true,
      events: true,
      weather: true,
      circle: true,
      free_time: true,
    },
  };
}

export async function getSenseSettings(
  sc: SupabaseClient,
  userId: string, unread?: { settings: boolean }, // DV-83: set when the row could not be read; the answer stays passive
): Promise<SenseSettings> {
  try {
    const { data, error } = await sc
      .from("compass_sense_settings")
      .select("presence_level, categories")
      .eq("user_id", userId)
      .maybeSingle();
    const defaults = defaultSenseSettings(); if (error && unread) unread.settings = true;
    if (!data) return defaults;
    const row = data as any;
    const level = ["passive", "aware", "active"].includes(row.presence_level)
      ? (row.presence_level as PresenceLevel)
      : "passive";
    const cats = { ...defaults.categories };
    const stored = (row.categories ?? {}) as Record<string, unknown>;
    for (const c of SENSE_CATEGORIES) {
      if (typeof stored[c] === "boolean") cats[c] = stored[c] as boolean;
    }
    return { presenceLevel: level, categories: cats };
  } catch {
    if (unread) unread.settings = true; return defaultSenseSettings();
  }
}

export async function upsertSenseSettings(
  sc: SupabaseClient,
  userId: string,
  patch: { presenceLevel?: PresenceLevel; categories?: Partial<Record<SenseCategory, boolean>> },
): Promise<SenseSettings> {
  const read = { settings: false }; const current = await getSenseSettings(sc, userId, read); if (read.settings && !senseSettingsPatchComplete(patch)) throw new SenseSettingsUnavailable("read"); // DV-83: never merge a patch into defaults over an unread row
  const next: SenseSettings = {
    presenceLevel: patch.presenceLevel ?? current.presenceLevel,
    categories: { ...current.categories },
  };
  for (const c of SENSE_CATEGORIES) {
    const v = patch.categories?.[c];
    if (typeof v === "boolean") next.categories[c] = v;
  }
  const written = await sc.from("compass_sense_settings").upsert(
    {
      user_id: userId,
      presence_level: next.presenceLevel,
      categories: next.categories,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  ); if (written.error) throw new SenseSettingsUnavailable("write", written.error); // a failed write is not a saved setting
  return next;
}

// ── Signal evaluators ─────────────────────────────────────────────────────────

const SAVED_EVENT_WINDOW_MS = 2 * 60 * 60 * 1_000;
const LEAVE_EARLIER_HORIZON_MS = 3 * 60 * 60 * 1_000;
const LEAVE_EARLIER_BUFFER_MS = 10 * 60 * 1_000;
const CIRCLE_CHANGE_WINDOW_MS = 2 * 60 * 60 * 1_000;
const FREE_BLOCK_MIN_GAP_MS = 3 * 60 * 60 * 1_000;

function timeLabel(iso: string, locale: ServerLocale): string {
  try { if (locale !== SOURCE_LOCALE) return noticeDate(locale, iso, { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
    const d = new Date(iso);
    const h = d.getUTCHours();
    const m = d.getUTCMinutes();
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")} UTC`;
  } catch {
    return "soon";
  }
}

/** Saved events starting within the next 2 hours. */
async function evalSavedEventStarting(
  sc: SupabaseClient,
  userId: string,
  nowMs: number, locale: ServerLocale,
): Promise<CandidateNudge[]> {
  try {
    const { data: saves, error: savesErr } = await sc
      .from("event_saves")
      .select("event_id")
      .eq("user_id", userId);
    const ids = senseRows("event_saves", saves, savesErr).map((r) => String(r.event_id));
    if (ids.length === 0) return [];

    const fromIso = new Date(nowMs).toISOString();
    const toIso = new Date(nowMs + SAVED_EVENT_WINDOW_MS).toISOString();
    const { data: events, error: eventsErr } = await sc
      .from("events")
      .select("id, title, starts_at, state, host_id, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max")
      .in("id", ids)
      .gte("starts_at", fromIso)
      .lte("starts_at", toIso);

    const open = await eventsStillOpenTo(sc, senseRows("events", events, eventsErr).filter((e) => !["cancelled", "deleted", "banned"].includes(String(e.state ?? ""))), userId);
    if (!open) throw new SenseReadError("events", "whether the saved events are still open to this person could not be read"); // a save outlives a block, and a place in the circle
    return open.map((e) => ({
        type: "saved_event_starting" as const,
        category: "events" as const,
        dedupeKey: `event_start:${e.id}`,
        title: tr(locale, "nudges.savedEventTitle"),
        body: tr(locale, "nudges.savedEventBody", { event: String(e.title), time: timeLabel(String(e.starts_at), locale) }),
        actionUrl: `/event/${e.id}`,
        confidence: makeConfidence("verified_live", "Event time from the host's listing"),
      }));
  } catch (err) {
    throw err; // DV-83: never `return []` over a failed read — evaluateSenseSignals marks the source unread
  }
}

/** Pending route stops whose planned arrival the remaining legs can't meet. */
async function evalLeaveEarlier(
  sc: SupabaseClient,
  userId: string,
  nowMs: number, locale: ServerLocale,
): Promise<CandidateNudge[]> {
  try {
    const { data: plans, error: plansErr } = await sc
      .from("route_plans")
      .select("id, title")
      .eq("owner_user_id", userId);
    const out: CandidateNudge[] = [];

    for (const plan of senseRows("route_plans", plans, plansErr).slice(0, 5)) {
      const [{ data: stops, error: stopsErr }, { data: legs, error: legsErr }] = await Promise.all([
        sc
          .from("route_stops")
          .select("id, title, order_index, checkpoint_status, planned_arrival_time, source_type, source_id")
          .eq("route_plan_id", plan.id),
        sc
          .from("route_legs")
          .select("to_stop_id, duration_seconds")
          .eq("route_plan_id", plan.id),
      ]);
      const durByStop = new Map(
        senseRows("route_legs", legs, legsErr).map((l) => [String(l.to_stop_id), Number(l.duration_seconds ?? 0)]),
      );
      const pending = senseRows("route_stops", stops, stopsErr)
        .filter((s) => s.checkpoint_status === "pending" && s.planned_arrival_time)
        .sort((a, b) => Number(a.order_index ?? 0) - Number(b.order_index ?? 0));

      for (const stop of pending) {
        const arriveMs = new Date(String(stop.planned_arrival_time)).getTime();
        if (!Number.isFinite(arriveMs)) continue;
        if (arriveMs <= nowMs || arriveMs - nowMs > LEAVE_EARLIER_HORIZON_MS) continue;
        const travelMs = (durByStop.get(String(stop.id)) ?? 0) * 1_000;
        if (travelMs <= 0) continue;
        // Genuine signal only: travel time + buffer exceeds time remaining.
        if (travelMs + LEAVE_EARLIER_BUFFER_MS > arriveMs - nowMs) { const named = !(await closedGemStops(sc, [stop], null, () => userId)).closed.has(String(stop.id)); // Compass names no "My circle" gem, and none it could not check
          const shortMin = Math.ceil((travelMs + LEAVE_EARLIER_BUFFER_MS - (arriveMs - nowMs)) / 60_000);
          out.push({
            type: "leave_earlier",
            category: "timing",
            dedupeKey: `leave_earlier:${stop.id}`,
            title: tr(locale, "nudges.leaveEarlierTitle"),
            body: tr(locale, "nudges.leaveEarlierBody", { stop: named ? String(stop.title) : tr(locale, "nudges.yourNextStop"), count: shortMin }),
            actionUrl: `/route-plan/${plan.id}`,
            confidence: makeConfidence("verified_live", "Based on your route's planned times and travel legs"),
          });
          break; // one timing nudge per plan is enough
        }
      }
    }
    return out;
  } catch (err) {
    throw err; // DV-83: never `return []` over a failed read — evaluateSenseSignals marks the source unread
  }
}

/** Fetch the user's in-progress trip (accepted membership). */
async function fetchActiveTrip(
  sc: SupabaseClient,
  userId: string,
): Promise<{ id: string; city: string | null } | null> {
  // ONE current-trip rule for every Compass surface (CT-02). This was a
  // verbatim third/fourth copy of the owner ∪ accepted-member union, and it
  // ended in `.limit(1)` — whichever active trip the database returned first —
  // so Sense could ground its context on a different trip from the one
  // `get_current_trip` calls current, from the same rows. The seam orders by
  // earliest start, which is what the tool has always done.
  //
  // `unread` THROWS (DV-83): a null here would read as "no trip, nothing to
  // nudge"; the calling evaluator is reported unread by evaluateSenseSignals.
  const resolved = await resolveCurrentTrip(sc, userId, ["active"]);
  if (resolved.status === "unread") throw new SenseReadError("trips", resolved.reason); if (resolved.status !== "ok") return null;
  return { id: resolved.trip.id, city: resolved.trip.destinationCity };
}

/** Today's plan items for a trip (non-cancelled, not removed). */
async function fetchTodayPlanItems(
  sc: SupabaseClient,
  tripId: string,
  today: string, viewerId: string, // census-trips §96 (OD-1012-PRIV-5): whose read this is — a plan its scope keeps from them is not their plan, time included
): Promise<Array<{ id: string; starts_at: string | null }>> {
  // CT-02: Trips' uncapped day projection, not a raw `trip_plan_items` read. §96: a
  // plan its scope hides from this viewer is dropped; a crew plan at a private place
  const built = await buildTripCompassDayPlanProjection(sc, tripId, viewerId, today); // keeps its time (OD-TRIP-3)
  // DV-83: never `return []` over a failed read — throw, and evaluateSenseSignals
  // marks the source unread. A refused §19.1 envelope is the same failure.
  if (!built.ok || built.projection.accessStatus !== "ok" || !acceptTripProjection(built.projection, {
    acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassDayPlanProjection",
  }).accepted) throw new SenseReadError("trip_plan_items", built.ok ? "the day plan projection was refused" : built.reason);
  return built.projection.items // not cancelled, not removed: Trips filters exactly as this function did
    .map((i) => ({ id: i.id, starts_at: i.startsAt }));
  // (No try/catch: the projection settles its own read failures into `ok: false`,
  // which the line above turns into the throw DV-83 requires.)
}

/**
 * Weather change vs plans: only fires when the user has real plan items today
 * on an in-progress trip AND the live forecast is notable (rain incoming, or
 * clear after rain). No plans → silence; no forecast → silence.
 */
async function evalWeatherChange(
  sc: SupabaseClient,
  userId: string,
  nowMs: number, locale: ServerLocale,
): Promise<CandidateNudge[]> {
  const trip = await fetchActiveTrip(sc, userId);
  if (!trip || !trip.city) return [];
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const items = await fetchTodayPlanItems(sc, trip.id, today, userId);
  if (items.length === 0) return [];

  const wx = await getWeatherContext(trip.city, today, today).catch(() => null);
  const f = wx?.forecasts?.find((d) => d.date === today) ?? wx?.forecasts?.[0];
  if (!f) return [];

  const rainy = f.precipMm > 2 || f.weatherCode >= 51;
  const clear = f.weatherCode <= 3 && f.precipMm <= 0.5;
  if (rainy) {
    return [{
      type: "weather_change",
      category: "weather",
      dedupeKey: `weather:${trip.id}:${today}:rain`,
      title: tr(locale, "nudges.rainTitle", { city: trip.city }),
      body: tr(locale, "nudges.rainBody", { summary: weatherWord(locale, f), amount: locale === SOURCE_LOCALE ? f.precipMm : noticeNumber(locale, f.precipMm) }),
      actionUrl: `/trip/${trip.id}`,
      confidence: makeConfidence("verified_live", "Open-Meteo forecast for today"),
    }];
  }
  if (clear) {
    return [{
      type: "weather_change",
      category: "weather",
      dedupeKey: `weather:${trip.id}:${today}:clear`,
      title: tr(locale, "nudges.clearTitle", { city: trip.city }),
      body: tr(locale, "nudges.clearBody", { summary: weatherWord(locale, f), range: `${f.minTempC}–${f.maxTempC}` }),
      actionUrl: `/trip/${trip.id}`,
      confidence: makeConfidence("verified_live", "Open-Meteo forecast for today"),
    }];
  }
  return [];
}

/** Meetups the user RSVPed to that were cancelled/confirmed in the last 2h. */
async function evalCirclePlanChange(
  sc: SupabaseClient,
  userId: string,
  nowMs: number, locale: ServerLocale,
): Promise<CandidateNudge[]> {
  try {
    const { data: rsvps, error: rsvpsErr } = await sc
      .from("meetup_invites")
      .select("meetup_id, status")
      .eq("user_id", userId)
      .in("status", ["going", "maybe"]);
    const ids = senseRows("meetup_invites", rsvps, rsvpsErr).map((r) => String(r.meetup_id));
    if (ids.length === 0) return [];

    const sinceIso = new Date(nowMs - CIRCLE_CHANGE_WINDOW_MS).toISOString();
    const { data: meetups, error: meetupsErr } = await sc
      .from("meetups")
      .select("id, title, status, updated_at, starts_at, trip_id, circle_owner_id, creator_id") // starts_at: the confirmed time is the change's identity (T397)
      .in("id", ids)
      .gte("updated_at", sinceIso);

    const changed = senseRows("meetups", meetups, meetupsErr).filter((m) => ["cancelled", "confirmed"].includes(String(m.status ?? ""))); const people = await readMeetupTripPeople(sc, changed.map((m) => m.trip_id as string | null), [userId]); const closed = await circleMeetupsClosedTo(sc, changed.map((m) => [m, userId] as const)); if (!closed) throw new SenseReadError("blocks", "who a circle's meetup is open to could not be read");
    if (!people.readable) throw new SenseReadError("trip_members", "who is on the meetup's trip could not be read"); return changed.filter((m) => people.admits(m.trip_id as string | null, userId) && !closed(m, userId))
      .map((m) => ({
        type: "circle_plan_change" as const,
        category: "circle" as const,
        dedupeKey: `meetup:${m.id}:${m.status}`, causalEventId: planStatusEventId(String(m.id), String(m.status), m.starts_at), // T397: the Plan change the Plan producer (routes/meetups.ts) also reports
        title: tr(locale, m.status === "cancelled" ? "nudges.meetupCancelledTitle" : "nudges.meetupConfirmedTitle"),
        body: tr(locale, m.status === "cancelled" ? "nudges.meetupCancelledBody" : "nudges.meetupConfirmedBody", { meetup: String(m.title) }),
        actionUrl: `/meetup/${m.id}`,
        confidence: makeConfidence("verified_live", "Meetup status change from the organiser"),
      }));
  } catch (err) {
    throw err; // DV-83: never `return []` over a failed read — evaluateSenseSignals marks the source unread
  }
}

/**
 * Free time block: in-progress trip, daytime (09–22 local-ish via UTC hour
 * hook), and no plan item starting within the next 3 hours.
 */
async function evalFreeTimeBlock(
  sc: SupabaseClient,
  userId: string,
  nowMs: number,
  hourUtc: number, locale: ServerLocale,
): Promise<CandidateNudge[]> {
  if (hourUtc < 9 || hourUtc >= 22) return [];
  const trip = await fetchActiveTrip(sc, userId);
  if (!trip) return [];
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const items = await fetchTimedPlan(sc, trip.id, userId, nowMs, (Math.floor(nowMs / 3_600_000) + 24 - hourUtc) * 3_600_000); if (!items) return []; // an hour that nobody can place may fall into it
  // census-compass CT-03: the gap is the Temporal Freedom Engine's answer
  // (domain/trips/invariants/TripFreedomEngine `freeGapFromPlan`), not a
  // derivation of this engine's own. A day with no timed plan claims no gap —
  // an entirely unplanned day is normal, not a signal.
  const gap = freeGapFromPlan(items.map((i) => ({ id: i.id, startsAt: i.starts_at })), nowMs);
  if (gap.timedCount === 0) return [];
  const gapMs = gap.gapMinutes === null ? Infinity : gap.gapMinutes * 60_000;
  if (gapMs < FREE_BLOCK_MIN_GAP_MS) return [];
  const body = gap.gapMinutes === null
    ? tr(locale, "nudges.freeTimeBody")
    : tr(locale, "nudges.freeTimeBodyHours", { count: Math.floor(gap.gapMinutes / 60) });
  return [{
    type: "free_time_block",
    category: "free_time",
    dedupeKey: `free_time:${trip.id}:${today}`,
    title: tr(locale, "nudges.freeTimeTitle"),
    body,
    actionUrl: `/trip/${trip.id}`,
    confidence: makeConfidence("ai_inference", "Inferred from gaps in your trip plan"),
  }];
}

/** Run all evaluators over real data: candidates, written in `locale`, plus every source that could not be read (DV-83). */
export async function evaluateSenseSignals(
  sc: SupabaseClient,
  userId: string,
  opts: { nowMs?: number; hourUtc?: number; locale?: ServerLocale } = {},
): Promise<SenseEvaluation> {
  const nowMs = opts.nowMs ?? Date.now(), locale = opts.locale ?? SOURCE_LOCALE;
  const nowUtc = new Date(nowMs);
  const hourUtc = opts.hourUtc !== undefined
    ? opts.hourUtc
    : localHourFor(nowUtc, null, await fetchUserTimezone(sc, userId));
  const results = await Promise.allSettled([
    evalSavedEventStarting(sc, userId, nowMs, locale),
    evalLeaveEarlier(sc, userId, nowMs, locale),
    evalWeatherChange(sc, userId, nowMs, locale),
    evalCirclePlanChange(sc, userId, nowMs, locale),
    evalFreeTimeBlock(sc, userId, nowMs, hourUtc, locale),
  ]);
  return settleSenseSignals(userId, results);
}

// ── Delivery gate + throttling ────────────────────────────────────────────────

async function loadQuietWindow(
  sc: SupabaseClient,
  userId: string,
): Promise<{ start: string; end: string; timezone: string | null } | null> {
  try {
    const { data } = await sc
      .from("notification_preferences")
      .select("quiet_hours_enabled, quiet_start, quiet_end, timezone")
      .eq("user_id", userId)
      .maybeSingle();
    const row = data as any;
    if (!row || row.quiet_hours_enabled !== true) return null;
    if (typeof row.quiet_start !== "string" || typeof row.quiet_end !== "string") return null;
    return { start: row.quiet_start, end: row.quiet_end, timezone: row.timezone ?? null };
  } catch {
    return null;
  }
}

/**
 * Has this exact nudge already been delivered inside the dedupe window?
 *
 * Same rule, same reasoning as CompassLiveEngine.isDuplicate: supabase-js
 * RESOLVES on a DB error, so a dropped `.error` made "compass_sense_nudges
 * could not be read" indistinguishable from "no such nudge yet" — and the
 * latter means SEND. An unknown dedupe ledger answers "duplicate": the delivery
 * record is written to this same table, so a read failure would have been a
 * write failure too, and the nudge simply reappears on the next tick.
 */
async function isDuplicateNudge(
  sc: SupabaseClient,
  userId: string,
  dedupeKey: string,
  nowMs: number,
): Promise<boolean> {
  try {
    const sinceIso = new Date(nowMs - DEDUPE_WINDOW_MS).toISOString();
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

async function countDeliveredToday(
  sc: SupabaseClient,
  userId: string,
  nowMs: number,
): Promise<number | null> { // DV-83: null = the day's count could not be read; the cap then fails CLOSED
  try {
    const startOfDayIso = new Date(nowMs).toISOString().slice(0, 10) + "T00:00:00.000Z";
    const { data, error } = await sc
      .from("compass_sense_nudges")
      .select("id")
      .eq("user_id", userId)
      .gte("created_at", startOfDayIso);
    if (error) return null; return ((data ?? []) as any[]).length;
  } catch {
    return null;
  }
}

/**
 * Evaluate + gate + throttle + deliver for one user.
 *
 * Order of enforcement (server-side, before anything is sent):
 *   presence level → per-category permission → quiet hours → dedupe → daily cap.
 * Survivors are persisted to compass_sense_nudges and delivered through the
 * existing notification pathway (NotificationService + NotificationRouter).
 */
export async function runSense(
  sc: SupabaseClient,
  userId: string,
  opts: { nowMs?: number; hourUtc?: number; nowMinutes?: number; /** The language of `userId`; looked up when the caller does not know it. */ locale?: ServerLocale } = {},
): Promise<SenseRunResult> {
  const nowMs = opts.nowMs ?? Date.now();
  // Resolve the traveler's local hour (stored timezone → UTC fallback) when
  // the caller hasn't supplied an explicit override.
  const nowUtc = new Date(nowMs);
  const resolvedHourUtc = opts.hourUtc !== undefined
    ? opts.hourUtc
    : localHourFor(nowUtc, null, await fetchUserTimezone(sc, userId));
  const resolvedOpts = { ...opts, hourUtc: resolvedHourUtc };
  const settingsRead = { settings: false }; const settings = await getSenseSettings(sc, userId, settingsRead);

  // Passive = silent. Nothing is evaluated, nothing is sent.
  if (settings.presenceLevel === "passive") {
    return { presenceLevel: "passive", evaluated: 0, delivered: [], suppressed: [], failedSources: settingsRead.settings ? ["settings"] : [] };
  }

  const locale = opts.locale ?? await noticeLocale(sc, userId); const { candidates, failedSources } = await evaluateSenseSignals(sc, userId, { ...resolvedOpts, locale });
  const delivered: CandidateNudge[] = [];
  const suppressed: SuppressedNudge[] = [];

  const quiet = await loadQuietWindow(sc, userId);
  const cap = senseDailyCap(settings.presenceLevel);
  let deliveredToday = await countDeliveredToday(sc, userId, nowMs); const countUnread = deliveredToday === null; // DV-83: an unread count delivers nothing and is named

  const notifSvc = new NotificationService(sc);
  const notifRouter = new NotificationRouter(sc);

  for (const nudge of candidates) {
    if (settings.presenceLevel === "aware" && !AWARE_CATEGORIES.has(nudge.category)) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "presence_aware_category" });
      continue;
    }
    if (settings.categories[nudge.category] === false) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "category_disabled" });
      continue;
    }
    if (quiet && isQuietHours(quiet.start, quiet.end, opts.nowMinutes, quiet.timezone)) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "quiet_hours" });
      continue;
    }
    if (await isDuplicateNudge(sc, userId, nudge.dedupeKey, nowMs)) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "duplicate" });
      continue;
    }
    if (deliveredToday === null || deliveredToday >= cap) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: deliveredToday === null ? "daily_cap_unread" : "daily_cap" });
      continue;
    }

    // LAST GATE BEFORE DISCLOSURE. Everything above this line was decided from
    // `settings`, read once at the top of this run and now several awaits old —
    // an evaluation pass over the traveller's trips, events and plan items, a
    // quiet-window read, and one dedupe read per candidate. A traveller who
    // switches to `passive` or turns this category off during that window has
    // revoked the permission this send depends on, and the snapshot cannot know
    // it. So the permission is re-read here, immediately before the notification
    // exists, rather than inferred from state that predates the revocation.
    //
    // FAIL-CLOSED on an unreadable settings row: `getSenseSettings` already
    // resolves an unreadable row to the `passive` default (its own fail-closed
    // posture), so "could not check" arrives here as "do not send". That is the
    // correct direction for a disclosure — a nudge withheld during an outage is
    // recoverable, a nudge sent into a revoked permission is not.
    const nowSettings = await getSenseSettings(sc, userId);
    const stillPermitted =
      nowSettings.presenceLevel !== "passive" &&
      nowSettings.categories[nudge.category] !== false &&
      !(nowSettings.presenceLevel === "aware" && !AWARE_CATEGORIES.has(nudge.category));
    if (!stillPermitted) {
      suppressed.push({ dedupeKey: nudge.dedupeKey, type: nudge.type, reason: "revoked_mid_run" });
      continue;
    }

    // Persist the durable nudge record FIRST so dedupe/caps hold even if the
    // notification insert races or fails downstream.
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
    } catch { /* best-effort log; delivery still attempted */ }

    try {
      const row = await notifSvc.create({
        userId, locale,
        eventType: `compass.sense.${nudge.type}`,
        title: nudge.title,
        body: nudge.body,
        category: "compass",
        priority: "normal",
        actionUrl: nudge.actionUrl,
        sourceType: "compass_sense",
        sourceId: nudge.dedupeKey, ...(nudge.causalEventId ? { causalEventId: nudge.causalEventId } : {}), // census-T397: told once, whoever reports the change
        metadata: { confidence: nudge.confidence, senseType: nudge.type },
      });
      if (row) void notifRouter.route(row).catch(() => {});
    } catch { /* delivery is best-effort; the nudge log row already exists */ }

    delivered.push(nudge);
    deliveredToday += 1;
  }

  return {
    presenceLevel: settings.presenceLevel,
    evaluated: candidates.length, failedSources: countUnread ? [...failedSources, "nudge_log"] : failedSources,
    delivered,
    suppressed,
  };
}

// ── Failure honesty: an unread source is reported, never "no signal" ─────────
//
// census-discovery DV-83 (the rule lib/discoveryRefusal.ts states for
// Discovery): a failed read is never presented as empty or complete.
// supabase-js RESOLVES on a database error (`{ data: null, error }`), so every
// evaluator above used to fold an outage into `data ?? []`, and a `catch` that
// returned `[]` did the same for a rejected read. Either way "we could not
// look" left this module as "nothing worth a nudge", and the check route then
// answered `evaluated: 0`. Now each read goes through `senseRows`, which throws
// on a bound error, the evaluators' catches rethrow, and `evaluateSenseSignals`
// settles all five independently: a readable signal still fires, and every
// unreadable one is logged and named in `failedSources`.

const logger = rootLogger.child({ module: "CompassSenseEngine" });

/** One name per evaluator: the `type` of the nudge it can produce. */
export type SenseSignal = CandidateNudge["type"];

/** The evaluators, in the order `evaluateSenseSignals` runs them. */
export const SENSE_SIGNALS: readonly SenseSignal[] = [
  "saved_event_starting",
  "leave_earlier",
  "weather_change",
  "circle_plan_change",
  "free_time_block",
];

/**
 * Everything a Sense run reads that can leave it without an answer: the five
 * signals, plus the traveller's presence setting. An unreadable setting falls
 * back to `passive` (fail-closed: nothing is sent), but a passive answer over
 * an unread row would say "Sense is off, nothing evaluated" when the truth is
 * "we could not read whether it is on", so the run names it.
 */
export type SenseSource = SenseSignal | "settings" | "nudge_log"; // nudge_log: the day's delivered count (the daily cap) could not be read

export interface SenseEvaluation {
  candidates: CandidateNudge[];
  /** Evaluators whose reads failed, in evaluator order. Empty on a healthy pass. */
  failedSources: SenseSignal[];
}

/**
 * How much of the evaluation actually happened. `none` means no evaluator
 * could read its data, so there is no answer at all; `partial` means the
 * candidates are real but the absence of others is not evidence of anything.
 */
export type SenseCoverage = "complete" | "partial" | "none";

export function senseCoverage(failedSources: readonly SenseSource[]): SenseCoverage {
  if (failedSources.length === 0) return "complete";
  if (failedSources.includes("settings")) return "none";
  return failedSources.filter((s) => (SENSE_SIGNALS as readonly string[]).includes(s)).length >= SENSE_SIGNALS.length ? "none" : "partial";
}

/** A signal source could not be read. Carries the table for the log. */
export class SenseReadError extends Error {
  constructor(readonly table: string, readonly detail: unknown) {
    super(`Sense source unread: ${table}`);
    this.name = "SenseReadError";
  }
}

/** The rows of a supabase read, or a throw when the read reported an error. */
function senseRows(table: string, data: unknown, error: unknown): any[] {
  if (error) throw new SenseReadError(table, error);
  return (data ?? []) as any[];
}

function settleSenseSignals(
  userId: string,
  results: ReadonlyArray<PromiseSettledResult<CandidateNudge[]>>,
): SenseEvaluation {
  const candidates: CandidateNudge[] = [];
  const failedSources: SenseSignal[] = [];
  results.forEach((r, i) => {
    const source = SENSE_SIGNALS[i]!;
    if (r.status === "fulfilled") {
      candidates.push(...r.value);
      return;
    }
    failedSources.push(source);
    const err = r.reason;
    logger.warn(
      {
        userId,
        source,
        table: err instanceof SenseReadError ? err.table : null,
        err: err instanceof SenseReadError ? err.detail : err,
      },
      "CompassSense: signal source unread; reported in failedSources, not as no signal",
    );
  });
  return { candidates, failedSources };
}

// ── Settings: an unread row is never "passive", and is never overwritten ─────
//
// census-compass §32 (DV-83). `getSenseSettings` answers the `passive` default
// over a row it could not read, which is the right SEND posture (nothing goes
// out) but the wrong ANSWER to "what are my settings?", and the wrong base for
// a write: `upsertSenseSettings` used to merge the patch into those defaults
// and upsert the lot, turning every category the traveller had switched off
// back on. Now a write that needs the current row refuses when it cannot read
// it; a patch that names the level and every category needs nothing from the
// row, so it is written exactly as sent. A write the database reports as failed
// is refused too, instead of answering with settings that were never saved.

/** The settings could not be read (so nothing was written) or could not be saved. */
export class SenseSettingsUnavailable extends Error {
  constructor(readonly phase: "read" | "write", readonly detail?: unknown) {
    super(phase === "read" ? "Sense settings unread; nothing written" : "Sense settings write failed");
    this.name = "SenseSettingsUnavailable";
  }
}

/** True when the patch names the presence level and every category, so the stored row adds nothing. */
export function senseSettingsPatchComplete(
  patch: { presenceLevel?: PresenceLevel; categories?: Partial<Record<SenseCategory, boolean>> },
): boolean {
  return patch.presenceLevel !== undefined && SENSE_CATEGORIES.every((c) => typeof patch.categories?.[c] === "boolean");
}

/**
 * The items that begin today, with their exact starts, until `midnight` on the user's clock. Null when another item can
 * begin before the next one, or before midnight: then nobody knows that the time is free. The whole plan is read, since a
 * day of the trip is not a day in UTC and a copied event has none.
 */
async function fetchTimedPlan(sc: SupabaseClient, tripId: string, viewerId: string, nowMs: number, midnight: number): Promise<Array<{ id: string; starts_at: string | null }> | null> {
  const built = await buildTripCompassPlanProjection(sc, tripId, viewerId);
  if (!built.ok || !acceptTripProjection(built.projection, {
    acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassPlanProjection",
  }).accepted || built.projection.accessStatus !== "ok") throw new SenseReadError("trip_plan_items", built.ok ? "the plan projection was refused" : built.reason);
  const { rows } = built.projection;
  if (!upNext(rows, nowMs, midnight).sure) return null;
  return rows.map((r) => ({ id: r.id, at: exactly(r.plan_time?.start ?? null) }))
    .filter(({ at }) => at !== null && at < midnight && at >= midnight - 24 * 3_600_000)
    .map(({ id, at }) => ({ id, starts_at: new Date(at!).toISOString() }));
}

/** The forecast in a word: `summary` is the English one (weatherCache.ts wmoSummary, whose limits these are). */
function weatherWord(locale: ServerLocale, forecast: { summary: string; weatherCode: number }): string {
  if (locale === SOURCE_LOCALE) return forecast.summary;
  const word = WEATHER_WORDS.find(([upTo]) => forecast.weatherCode <= upTo)?.[1] ?? "nudges.weatherStorm";
  return tr(locale, word);
}
const WEATHER_WORDS: ReadonlyArray<readonly [upTo: number, word: MessageKey]> = [
  [0, "nudges.weatherClear"], [3, "nudges.weatherCloudy"], [48, "nudges.weatherFog"],
  [67, "nudges.weatherRain"], [77, "nudges.weatherSnow"], [82, "nudges.weatherShowers"],
];
