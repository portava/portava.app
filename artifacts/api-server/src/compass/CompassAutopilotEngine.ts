/**
 * CompassAutopilotEngine — Phase 13: Trip Autopilot.
 *
 * Keeps a trip healthy without ever taking the wheel:
 *   - Monitors: timing conflicts between plan items (including travel-time
 *     shortfalls between located items), weather clashes against outdoor
 *     items, social changes (a meetup-sourced item's meetup was cancelled),
 *     and injected disruptions (cancellation, transport delay, closure) so
 *     recovery paths are testable and demoable end-to-end.
 *   - Partial re-planner: proposes minimal adjustments that touch ONLY the
 *     affected items — never full regeneration. Fixed items are never moved.
 *     Flexible / Optional items are only touched within the user-granted
 *     autopilot permissions.
 *   - Propose, never auto-execute: every suggested change becomes a durable
 *     pending row in trip_autopilot_proposals with before/after per item;
 *     the user must explicitly confirm, and permissions + lock types are
 *     re-verified at confirm time.
 *   - Trip Heartbeat: an at-a-glance health view (status, active issues,
 *     upcoming risks, pending proposals, item-type counts).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { getWeatherContext, type DailyWeather } from "../lib/weatherCache.js";
import { tripKernelClient, executeTripCommand, planCommandTypeForPatch } from "../domain/trips/commands/tripKernel.js";
import { COMPASS_AUTOPILOT_ALGORITHM_VERSION } from "./CompassAlgorithmVersion.js";
import { recordOpportunityCompletion } from "../domain/trips/services/tripOpportunityMetrics.js";
import { buildTripCompassPlanProjection } from "../domain/trips/projections/TripCompassPlanProjection.js"; import { planTimesForShift } from "../server/trips/planItemTimes.js"; import { privateItemEditRefusal } from "../server/trips/privateAnchorShares.js"; import { isSomebodyElsesPrivatePlan } from "../domain/trips/policies/privateAnchorAccess.js"; import { comparable, comparesAsStored, exactly, type ItemTime } from "../domain/trips/services/PlanItemTime.js"; import { LAYOVER_PLAN_SOURCE, liesInside, type Span } from "../domain/trips/policies/layoverInPlan.js"; import { buildTripCompassTripSummaryProjection, type TripCompassTripSummary } from "../domain/trips/projections/TripCompassTripSummaryProjection.js"; import { acceptTripProjection, TRIP_PROJECTION_SCHEMA_VERSION } from "../domain/trips/contracts/TripProjectionEnvelope.js"; // CT-02

// ── Types ─────────────────────────────────────────────────────────────────────

export type LockType = "fixed" | "flexible" | "optional";
export type IssueSeverity = "watch" | "attention" | "high";

export interface AutopilotSettings {
  enabled: boolean;
  allowMoveFlexible: boolean;
  allowMoveOptional: boolean;
  allowRemoveOptional: boolean;
}

export interface PlanItem {
  id: string;
  title: string;
  category: string;
  status: string;
  lockType: LockType;
  dayDate: string | null;
  startsAt: string | null;
  endsAt: string | null; /** What the two mean; null when nobody can compare them with others. */ time?: ItemTime | null; /** What would tell it could not be read just now. */ timeUnread?: true;
  locationName: string | null;
  lat: number | null;
  lng: number | null;
  sourceType: string;
  sourceId: string | null;
  sortOrder: number; /** Somebody else's private plan: nobody but its creator changes it. */ notTheirs?: true;
}

export interface TripIssue {
  type:
    | "timing_conflict"
    | "weather_clash"
    | "social_change"
    | "transport_delay"
    | "closure"
    | "item_cancelled";
  severity: IssueSeverity;
  itemIds: string[];
  reason: string;
  dedupeKey: string;
  /** extra machine context used by the re-planner */
  meta?: Record<string, unknown>;
}

export interface ItemChange {
  itemId: string;
  title: string;
  lockType: LockType;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /**
   * Trips §18 (census-compass CT-13) — the versioned algorithm that produced
   * this change, stored WITH it. `trip_autopilot_proposals` has no envelope
   * column and this pass wrote no migration, so the stamp rides on every entry
   * of the `changes` JSONB: a proposal stays explainable as long as any one
   * change survives. Optional on the type so a row written before the stamp
   * existed still parses.
   */
  algorithmVersion?: string;
}

export interface RepairProposal {
  issueType: TripIssue["type"] | "disruption_recovery";
  severity: IssueSeverity;
  reason: string;
  changes: ItemChange[];
  dedupeKey: string;
}

export interface SimulatedDisruption {
  kind: "item_cancelled" | "transport_delay" | "closure";
  itemId: string;
  delayMinutes?: number;
  note?: string;
}

export interface HeartbeatRisk {
  type: string;
  label: string;
  detail: string;
}

export interface TripHeartbeat {
  /**
   * `unknown` is a FIFTH state and the reason this interface changed.
   *
   * census-compass CT-02 / the master read rule. `computeHeartbeat` read the
   * plan with `const { data } = …; return data ?? []`, so an unreadable
   * `trip_plan_items` produced zero items, zero issues, zero risks and
   * `status: "healthy"` — the Trip Heartbeat telling a traveller their trip is
   * fine because the table that would have said otherwise could not be read.
   * A health view that cannot distinguish "nothing is wrong" from "I could not
   * look" is worse than no health view, because the first is reassuring.
   */
  status: "healthy" | "attention" | "at_risk" | "unknown";
  issues: TripIssue[];
  risks: HeartbeatRisk[];
  /** `null` when the pending-proposal read failed — never 0, which means none. */
  pendingProposals: number | null;
  itemCounts: { fixed: number; flexible: number; optional: number; total: number } | null;
  nextItem: { id: string; title: string; startsAt: string | null; dayDate: string | null } | null;
  /** The sources that could not be read, named. Empty on a complete reading. */
  unreadSources: string[];
}

// ── Constants ─────────────────────────────────────────────────────────────────

/** Minimum turnaround between back-to-back items with no location data. */
const MIN_GAP_MIN = 10;
/** Assumed on-foot speed for travel-time estimation between located items. */
const WALK_KMH = 4.5;

// ── Helpers ───────────────────────────────────────────────────────────────────

export function toPlanItem(r: Record<string, any>): PlanItem {
  return {
    id: String(r.id),
    title: String(r.title ?? ""),
    category: String(r.category ?? "activity"),
    status: String(r.status ?? "tentative"),
    lockType: (["fixed", "flexible", "optional"].includes(r.lock_type) ? r.lock_type : "flexible") as LockType,
    dayDate: ((r.plan_time?.day ?? r.day_date) as string | null) ?? null,
    startsAt: (r.starts_at as string | null) ?? null,
    endsAt: (r.ends_at as string | null) ?? null, ...(r.plan_time ? { time: comparesAsStored(r) ? r.plan_time : null, ...(r.plan_time.unread && { timeUnread: true as const }) } : {}),
    locationName: (r.location_name as string | null) ?? null,
    lat: typeof r.lat === "number" ? r.lat : null,
    lng: typeof r.lng === "number" ? r.lng : null,
    sourceType: String(r.source_type ?? "manual"),
    sourceId: (r.source_id as string | null) ?? null,
    sortOrder: typeof r.sort_order === "number" ? r.sort_order : 0,
  };
}

function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Estimated minutes needed between two items (travel + turnaround). */
export function estimatedTransitMinutes(a: PlanItem, b: PlanItem): number {
  if (a.lat != null && a.lng != null && b.lat != null && b.lng != null) {
    const km = haversineKm(a.lat, a.lng, b.lat, b.lng);
    return Math.max(MIN_GAP_MIN, Math.round((km / WALK_KMH) * 60));
  }
  return MIN_GAP_MIN;
}

function hhmm(iso: string | null): string {
  if (!iso) return "?";
  const d = new Date(/T\d\d:\d\d:\d\d$/.test(iso) ? `${iso}Z` : iso); // an hour as it is shown has no offset
  if (Number.isNaN(d.getTime())) return "?";
  return d.toISOString().slice(11, 16);
}

function isMovable(item: PlanItem, settings: AutopilotSettings): boolean {
  if (item.lockType === "fixed" || item.sourceType === LAYOVER_PLAN_SOURCE || item.notTheirs) return false; // never, regardless of settings; a layover moves with its flights (server/trips/layoverPlanRow.ts), and a private plan is its creator's
  if (item.lockType === "flexible") return settings.allowMoveFlexible;
  return settings.allowMoveOptional;
}

/** Categories treated as weather-exposed when a rainy day is forecast. */
const OUTDOOR_CATEGORIES = new Set(["activity", "free_time", "meeting_point"]);

// ── Settings ──────────────────────────────────────────────────────────────────

export function defaultAutopilotSettings(): AutopilotSettings {
  return { enabled: true, allowMoveFlexible: true, allowMoveOptional: true, allowRemoveOptional: false };
}

/**
 * Three-valued, because these four booleans are PERMISSIONS.
 *
 * ── THE DEFECT THIS SHAPE EXISTS TO STOP ────────────────────────────────────
 * This function bound no `error`:
 *
 *     const { data } = await sc.from("trip_autopilot_settings")…maybeSingle();
 *     if (!data) return defaultAutopilotSettings();
 *
 * supabase-js RESOLVES `{ data: null, error }` on a database error, so an
 * unreadable settings row was indistinguishable from an absent one and both
 * took `defaultAutopilotSettings()` — which is
 * `enabled: true, allowMoveFlexible: true, allowMoveOptional: true`. A user who
 * had turned Autopilot OFF, or revoked permission to move their flexible
 * items, got every one of those permissions back for the duration of a
 * transient read failure, and `applyProposal` re-reads this at CONFIRM time
 * precisely to honour a revocation. A failed read was granting the permission
 * it was called to check.
 *
 * `unread` is therefore not a nicety: it is the difference between "this user
 * has not configured Autopilot" (defaults apply, by design) and "this user's
 * configuration could not be read" (nothing may be moved).
 */
export type AutopilotSettingsRead =
  | { status: "ok"; settings: AutopilotSettings; configured: boolean }
  | { status: "unread"; reason: string };

export async function getAutopilotSettings(
  sc: SupabaseClient,
  tripId: string,
  userId: string,
): Promise<AutopilotSettingsRead> {
  let data: unknown = null;
  try {
    const res = await sc
      .from("trip_autopilot_settings")
      .select("enabled, allow_move_flexible, allow_move_optional, allow_remove_optional")
      .eq("trip_id", tripId)
      .eq("user_id", userId)
      .maybeSingle();
    if (res.error) return { status: "unread", reason: "trip_autopilot_settings could not be read" };
    data = res.data;
  } catch {
    return { status: "unread", reason: "trip_autopilot_settings could not be read" };
  }
  if (!data) return { status: "ok", settings: defaultAutopilotSettings(), configured: false };
  const d = data as any;
  return {
    status: "ok",
    configured: true,
    settings: {
      enabled: d.enabled !== false,
      allowMoveFlexible: d.allow_move_flexible !== false,
      allowMoveOptional: d.allow_move_optional !== false,
      allowRemoveOptional: d.allow_remove_optional === true,
    },
  };
}

export async function upsertAutopilotSettings(
  sc: SupabaseClient,
  tripId: string,
  userId: string,
  patch: Partial<AutopilotSettings>,
): Promise<AutopilotSettingsRead> {
  // A FAILED READ MUST NOT BECOME A WRITE.
  //
  // This wrote all four columns, and the read it merged onto used to answer an
  // unreadable row with `defaultAutopilotSettings()`: toggling ONE switch gave
  // back a revoked `allowMoveFlexible`, and nothing anywhere said so. Only the
  // switches that were sent are written now. So a permission that is taken back
  // between this read and the write stays taken back as well. A new row gets
  // the rest from the column defaults, the same as `defaultAutopilotSettings()`.
  const current = await getAutopilotSettings(sc, tripId, userId);
  if (current.status === "unread") return current;
  const next: AutopilotSettings = { ...current.settings, ...patch };
  const { error } = await sc.from("trip_autopilot_settings").upsert(
    {
      trip_id: tripId,
      user_id: userId,
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(patch.allowMoveFlexible === undefined ? {} : { allow_move_flexible: patch.allowMoveFlexible }),
      ...(patch.allowMoveOptional === undefined ? {} : { allow_move_optional: patch.allowMoveOptional }),
      ...(patch.allowRemoveOptional === undefined ? {} : { allow_remove_optional: patch.allowRemoveOptional }),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "trip_id,user_id" },
  );
  // The write's own error was discarded too, so a refused upsert returned the
  // settings the caller asked for and the client rendered them as saved.
  if (error) return { status: "unread", reason: "autopilot settings could not be saved" };
  return { status: "ok", settings: next, configured: true };
}

// ── Data loading ──────────────────────────────────────────────────────────────

/**
 * Three-valued for the reason `TripCompassProjection.planItems` is: an
 * unreadable plan and an empty plan lead to opposite answers, and every
 * consumer in this file derived a reassuring one from the empty case —
 * `status: "healthy"`, `itemCounts.total: 0`, "no issues", and in
 * `applyProposal` the per-item reason "item no longer exists".
 */
export type PlanItemsRead =
  | { status: "ok"; items: PlanItem[] }
  | { status: "unread"; reason: string };

export async function fetchPlanItems(sc: SupabaseClient, tripId: string, viewerId: string): Promise<PlanItemsRead> {
  // CT-02: Trips' whole-plan projection (live: not removed, not cancelled), not a
  // raw `trip_plan_items` read. OD-TRIP-3 is applied there, through the one
  // grant-aware loader: another member's private item keeps its slot (id, time,
  // lock type) and loses its place and name — so no conflict, travel time or
  // proposal text can be derived from where it is.
  const built = await buildTripCompassPlanProjection(sc, tripId, viewerId);
  // Unread, never empty: an errored or non-array read, or a refused §19.1
  // envelope, ends every detector's universe; it is not a healthy plan.
  if (!built.ok || !acceptTripProjection(built.projection, {
    acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassPlanProjection",
  }).accepted) {
    return { status: "unread", reason: "trip_plan_items could not be read" };
  } if (built.projection.accessStatus !== "ok") return { status: "unread", reason: "who may see this plan could not be read" };
  return { status: "ok", items: built.projection.rows.map((row) => ({ ...toPlanItem(row), ...(isSomebodyElsesPrivatePlan(row, viewerId) && { notTheirs: true as const }) })) };
  // (No try/catch: the projection settles its own read failures into `ok: false`,
  // which the branch above reports as unread.)
}

// ── Monitors / conflict detection ─────────────────────────────────────────────

/**
 * Detect timing conflicts: for each day, sort timed items and flag pairs where
 * the gap between one item's end and the next item's start is less than the
 * estimated transit time between them (or where they plainly overlap). What lies inside a layover of theirs is no conflict with it: neighbours().
 */
export function detectTimingConflicts(items: PlanItem[]): TripIssue[] {
  const issues: TripIssue[] = [];
  const byDay = new Map<string, PlanItem[]>();
  for (const it of items) {
    if (!it.startsAt || it.time === null) continue;
    const day = it.time?.day ?? it.dayDate ?? it.startsAt.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(it);
  }
  for (const dayItems of [...byDay.values()].flatMap(neighbours)) {
    const sorted = [...dayItems].sort((a, b) => (a.time?.order ?? Date.parse(a.startsAt!)) - (b.time?.order ?? Date.parse(b.startsAt!)));
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const aStart = a.time?.shownStart ?? a.startsAt, bStart = b.time?.shownStart ?? b.startsAt, aEnd = a.endsAt ? a.time?.shownEnd ?? a.endsAt : aStart;
      const spans = spansOf(a, b);
      const aEndMs = spans?.[0].end ?? spans?.[0].start, bStartMs = spans?.[1].start;
      if (aEndMs === undefined || bStartMs === undefined || (a.endsAt && aEndMs === spans![0].start + 60_000 && bStartMs >= aEndMs)) continue; // no hour, not on one scale, or an end nobody can place
      const gapMin = Math.round((bStartMs - aEndMs) / 60_000);
      const neededMin = estimatedTransitMinutes(a, b);
      if (gapMin < neededMin) {
        const overlap = gapMin < 0;
        const reason = overlap
          ? `"${a.title}" (${hhmm(aStart)}–${hhmm(aEnd)}) overlaps "${b.title}" at ${hhmm(bStart)}.`
          : `"${a.title}" ends ${hhmm(aEnd)}, "${b.title}" starts ${hhmm(bStart)} — only ${gapMin} min gap but getting there takes about ${neededMin} min.`;
        issues.push({
          type: "timing_conflict",
          severity: overlap ? "high" : "attention",
          itemIds: [a.id, b.id],
          reason,
          dedupeKey: `timing:${a.id}:${b.id}`,
          meta: { shortfallMin: neededMin - gapMin, laterItemId: b.id, earlierItemId: a.id },
        });
      }
    }
  }
  return issues;
}

/** Weather clash: rainy forecast day with weather-exposed items scheduled. */
export async function detectWeatherClashes(
  items: PlanItem[],
  destinationCity: string | null,
  tripStart: string | null,
  tripEnd: string | null,
): Promise<{ issues: TripIssue[]; forecasts: DailyWeather[] }> {
  if (!destinationCity) return { issues: [], forecasts: [] };
  const wx = await getWeatherContext(destinationCity, tripStart ?? undefined, tripEnd ?? undefined).catch(() => null);
  const forecasts = wx?.forecasts ?? [];
  if (forecasts.length === 0) return { issues: [], forecasts: [] };

  const rainyDays = new Set(
    forecasts.filter((f) => f.precipMm > 2 || f.weatherCode >= 51).map((f) => f.date),
  );
  const issues: TripIssue[] = [];
  for (const it of items) {
    const day = dayOfItem(it);
    if (!day || !rainyDays.has(day) || !OUTDOOR_CATEGORIES.has(it.category)) continue;
    const f = forecasts.find((x) => x.date === day);
    issues.push({
      type: "weather_clash",
      severity: "watch",
      itemIds: [it.id],
      reason: `"${it.title}" on ${day} clashes with the forecast (${f?.summary ?? "rain"}, ${f?.precipMm ?? "?"} mm) — it's an outdoor plan.`,
      dedupeKey: `weather:${it.id}:${day}`,
      meta: { day, itemId: it.id },
    });
  }
  return { issues, forecasts };
}

/** Social change: meetup-sourced items whose meetup was cancelled. */
export async function detectSocialChanges(sc: SupabaseClient, items: PlanItem[], unreadSources: string[]): Promise<TripIssue[]> {
  const meetupItems = items.filter((i) => i.sourceType === "meetup" && i.sourceId);
  if (meetupItems.length === 0) return [];
  const { data: meetups, error } = await sc
    .from("meetups")
    .select("id, status")
    .in("id", meetupItems.map((i) => String(i.sourceId))); if (error) unreadSources.push("meetups");
  const cancelled = new Set(
    ((meetups ?? []) as any[]).filter((m) => m.status === "cancelled").map((m) => String(m.id)),
  );
  return meetupItems
    .filter((i) => cancelled.has(String(i.sourceId)))
    .map((i) => ({
      type: "social_change" as const,
      severity: "high" as const,
      itemIds: [i.id],
      reason: `"${i.title}" is linked to a meetup that was cancelled.`,
      dedupeKey: `social:${i.id}:cancelled`,
      meta: { itemId: i.id },
    }));
}

/** Injected disruptions (simulation / external signals) mapped onto items. */
export function detectSimulatedDisruptions(
  items: PlanItem[],
  disruptions: SimulatedDisruption[],
): TripIssue[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const issues: TripIssue[] = [];
  for (const d of disruptions) {
    const item = byId.get(d.itemId);
    if (!item) continue;
    if (d.kind === "item_cancelled") {
      issues.push({
        type: "item_cancelled",
        severity: "high",
        itemIds: [item.id],
        reason: `"${item.title}" was cancelled${d.note ? ` — ${d.note}` : ""}.`,
        dedupeKey: `cancelled:${item.id}`,
        meta: { itemId: item.id },
      });
    } else if (d.kind === "transport_delay") {
      const delay = Math.max(5, Math.min(24 * 60, d.delayMinutes ?? 30));
      issues.push({
        type: "transport_delay",
        severity: "attention",
        itemIds: [item.id],
        reason: `Transport for "${item.title}" is delayed about ${delay} min${d.note ? ` — ${d.note}` : ""}.`,
        dedupeKey: `delay:${item.id}:${delay}`,
        meta: { itemId: item.id, delayMinutes: delay },
      });
    } else if (d.kind === "closure") {
      issues.push({
        type: "closure",
        severity: "attention",
        itemIds: [item.id],
        reason: `"${item.title}" may be closed at the planned time${d.note ? ` — ${d.note}` : ""}.`,
        dedupeKey: `closure:${item.id}`,
        meta: { itemId: item.id },
      });
    }
  }
  return issues;
}

// ── Partial re-planner ────────────────────────────────────────────────────────

function shiftIso(iso: string | null, minutes: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + minutes * 60_000).toISOString();
}

/**
 * Build minimal repair proposals for the detected issues. Touches only the
 * affected items; Fixed items are never included in a change; Flexible /
 * Optional items are only included when the user's permissions allow it.
 * Returns proposals — nothing is written or applied here.
 */
export function buildRepairProposals(
  items: PlanItem[],
  issues: TripIssue[],
  settings: AutopilotSettings,
): RepairProposal[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const proposals: RepairProposal[] = [];

  for (const issue of issues) {
    if (issue.type === "timing_conflict") {
      const later = byId.get(String(issue.meta?.laterItemId ?? ""));
      const earlier = byId.get(String(issue.meta?.earlierItemId ?? ""));
      const shortfall = Number(issue.meta?.shortfallMin ?? 0) || MIN_GAP_MIN;
      // Prefer pushing the later item back; fall back to pulling the earlier
      // item forward. If neither is movable, no proposal — the conflict stays
      // flagged for the user to resolve manually.
      if (later && isMovable(later, settings)) {
        proposals.push({
          issueType: "timing_conflict",
          severity: issue.severity,
          reason: `${issue.reason} Suggest starting "${later.title}" ${shortfall} min later.`,
          dedupeKey: `fix:${issue.dedupeKey}`,
          changes: [{
            itemId: later.id,
            title: later.title,
            lockType: later.lockType,
            before: { startsAt: later.startsAt, endsAt: later.endsAt },
            after: { startsAt: shiftIso(later.startsAt, shortfall), endsAt: shiftIso(later.endsAt, shortfall) },
          }],
        });
      } else if (earlier && isMovable(earlier, settings)) {
        proposals.push({
          issueType: "timing_conflict",
          severity: issue.severity,
          reason: `${issue.reason} Suggest starting "${earlier.title}" ${shortfall} min earlier to free up the gap.`,
          dedupeKey: `fix:${issue.dedupeKey}`,
          changes: [{
            itemId: earlier.id,
            title: earlier.title,
            lockType: earlier.lockType,
            before: { startsAt: earlier.startsAt, endsAt: earlier.endsAt },
            after: { startsAt: shiftIso(earlier.startsAt, -shortfall), endsAt: shiftIso(earlier.endsAt, -shortfall) },
          }],
        });
      }
    } else if (issue.type === "transport_delay") {
      const item = byId.get(String(issue.meta?.itemId ?? ""));
      const delay = Number(issue.meta?.delayMinutes ?? 30);
      if (item && item.startsAt && isMovable(item, settings)) {
        proposals.push({
          issueType: "transport_delay",
          severity: issue.severity,
          reason: `${issue.reason} Suggest shifting it ${delay} min later.`,
          dedupeKey: `fix:${issue.dedupeKey}`,
          changes: [{
            itemId: item.id,
            title: item.title,
            lockType: item.lockType,
            before: { startsAt: item.startsAt, endsAt: item.endsAt },
            after: { startsAt: shiftIso(item.startsAt, delay), endsAt: shiftIso(item.endsAt, delay) },
          }],
        });
      }
    } else if (issue.type === "item_cancelled" || issue.type === "social_change") {
      // Disruption recovery: mark the broken item cancelled, and — if permitted —
      // pull the same day's next movable item earlier into the freed slot.
      // Everything else on the trip is untouched (partial re-plan, never full).
      const broken = byId.get(String(issue.meta?.itemId ?? issue.itemIds[0] ?? ""));
      if (!broken || broken.notTheirs) continue;
      const changes: ItemChange[] = [{
        itemId: broken.id,
        title: broken.title,
        lockType: broken.lockType,
        before: { status: broken.status },
        after: { status: "cancelled" },
      }];
      if (broken.startsAt && broken.dayDate) {
        const sameDay = items
          .filter((i) => i.id !== broken.id && i.dayDate === broken.dayDate && i.startsAt)
          .map((i) => { const spans = broken.time === null || i.time === null ? null : spansOf(broken, i); return { item: i, gapMs: spans && spans[1].start - spans[0].start }; }) // null: nobody can say how far apart they are
          .filter((i) => i.gapMs !== null && i.gapMs > 0)
          .sort((a, b) => a.gapMs! - b.gapMs!);
        const next = sameDay.find((i) => isMovable(i.item, settings));
        const successor = next?.item;
        if (successor) {
          const pullMin = Math.round(next!.gapMs! / 60_000);
          if (pullMin > 15) {
            changes.push({
              itemId: successor.id,
              title: successor.title,
              lockType: successor.lockType,
              before: { startsAt: successor.startsAt, endsAt: successor.endsAt },
              after: {
                startsAt: shiftIso(successor.startsAt, -Math.min(pullMin, 120)),
                endsAt: shiftIso(successor.endsAt, -Math.min(pullMin, 120)),
              },
            });
          }
        }
      }
      proposals.push({
        issueType: "disruption_recovery",
        severity: "high",
        reason: `${issue.reason} Suggest marking it cancelled${changes.length > 1 ? ` and moving "${changes[1].title}" up to use the freed time` : ""}. Everything else stays as planned.`,
        dedupeKey: `fix:${issue.dedupeKey}`,
        changes,
      });
    } else if (issue.type === "weather_clash") {
      // Weather is a soft risk: surface it in the Heartbeat; only propose a
      // move when the item is movable AND there is timing info to move.
      const item = byId.get(String(issue.meta?.itemId ?? ""));
      if (item && isMovable(item, settings) && item.dayDate) {
        proposals.push({
          issueType: "weather_clash",
          severity: "watch",
          reason: `${issue.reason} Consider an indoor alternative or a different day.`,
          dedupeKey: `fix:${issue.dedupeKey}`,
          changes: [{
            itemId: item.id,
            title: item.title,
            lockType: item.lockType,
            before: { status: item.status },
            after: { status: "tentative" },
          }],
        });
      }
    } else if (issue.type === "closure") {
      const item = byId.get(String(issue.meta?.itemId ?? ""));
      if (item && isMovable(item, settings)) {
        proposals.push({
          issueType: "closure",
          severity: issue.severity,
          reason: `${issue.reason} Suggest marking it tentative until hours are confirmed.`,
          dedupeKey: `fix:${issue.dedupeKey}`,
          changes: [{
            itemId: item.id,
            title: item.title,
            lockType: item.lockType,
            before: { status: item.status },
            after: { status: "tentative" },
          }],
        });
      }
    }
  }

  // Safety net: a proposal must never contain a change to a fixed item.
  //
  // Trips §18 — and, on the way out, STAMP every surviving change with the
  // algorithm version. Stamping here rather than at each of the eight
  // construction sites is the point: a ninth repair rule added later cannot
  // forget to stamp itself, because nothing reaches a caller except through
  // this return.
  return proposals
    .filter((p) => p.changes.every((c) => c.lockType !== "fixed"))
    .map((p) => ({
      ...p,
      changes: p.changes.map((c) => ({ ...c, algorithmVersion: COMPASS_AUTOPILOT_ALGORITHM_VERSION })),
    }));
}

// ── Run: detect + propose (durable, deduped, never auto-executed) ─────────────

export interface AutopilotRunResult {
  issues: TripIssue[];
  proposalsCreated: RepairProposal[];
  proposalsSkipped: number; // deduped against existing pending proposals
  /**
   * The sources this run could not read, named. Non-empty means `issues` is an
   * INCOMPLETE reading and must not be presented as "nothing is wrong", and
   * that no proposal was created — proposing a repair from a plan that could
   * not be read is inventing the problem as well as the fix.
   */
  unreadSources: string[];
}

export async function runAutopilotCheck(
  sc: SupabaseClient,
  tripId: string,
  userId: string,
  opts: { simulate?: SimulatedDisruption[] } = {},
): Promise<AutopilotRunResult> {
  const unreadSources: string[] = [];
  const settingsRead = await getAutopilotSettings(sc, tripId, userId);
  const itemsRead = await fetchPlanItems(sc, tripId, userId);
  // CT-02: the trip row is Trips' typed projection (readAutopilotTrip, at the end
  // of this file), not a raw `trips` read. An unavailable projection or a refused
  // §19.1 envelope is "could not be read", exactly as a returned error was.
  const { trip, tripErr } = await readAutopilotTrip(sc, tripId);
  // (A trip that does not exist is `trip: null` with no error, as before.)
  if (tripErr) unreadSources.push("trips");
  if (settingsRead.status === "unread") unreadSources.push("trip_autopilot_settings");

  // An unreadable plan is the end of the run. Every detector below takes the
  // item list as its whole universe, so `[]` makes all of them answer "nothing
  // is wrong" — and `buildRepairProposals` would then propose nothing while
  // the route reported a clean check.
  if (itemsRead.status === "unread") {
    return { issues: [], proposalsCreated: [], proposalsSkipped: 0, unreadSources: [...unreadSources, "trip_plan_items"] };
  }
  const items = itemsRead.items; nameUnreadTimes(items, unreadSources);

  const issues: TripIssue[] = [
    ...detectTimingConflicts(items),
    ...(await detectSocialChanges(sc, items, unreadSources)),
    ...detectSimulatedDisruptions(items, opts.simulate ?? []),
  ];
  const weather = await detectWeatherClashes(
    items,
    trip?.destinationCity ?? null,
    trip?.startDate ?? null,
    trip?.endDate ?? null,
  );
  issues.push(...weather.issues);

  // Settings unreadable: report the issues that WERE found — the detectors ran
  // on a plan that was read — and create nothing. The old code took
  // `enabled: true` from the defaults here and proposed on a permission it had
  // not observed.
  if (settingsRead.status === "unread") {
    return { issues, proposalsCreated: [], proposalsSkipped: 0, unreadSources };
  }
  const settings = settingsRead.settings;

  if (!settings.enabled) {
    // Autopilot off: still report issues (the Heartbeat stays honest) but
    // never create proposals.
    return { issues, proposalsCreated: [], proposalsSkipped: 0, unreadSources };
  }

  const proposals = buildRepairProposals(items, issues, settings);

  // Dedupe against existing pending proposals for this user+trip.
  //
  // AN UNREADABLE DEDUPE SET IS NOT AN EMPTY ONE. `existing ?? []` made every
  // key look new, so a failed read did not skip the insert — it performed one,
  // once per run, duplicating every pending proposal the user already had. A
  // failed read becoming a WRITE is the worst shape in this class, and it was
  // here.
  const { data: existing, error: existingErr } = await sc
    .from("trip_autopilot_proposals")
    .select("dedupe_key")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .eq("status", "pending");
  if (existingErr) {
    return { issues, proposalsCreated: [], proposalsSkipped: 0, unreadSources: [...unreadSources, "trip_autopilot_proposals"] };
  }
  const existingKeys = new Set(((existing ?? []) as any[]).map((r) => String(r.dedupe_key)));

  const created: RepairProposal[] = [];
  let skipped = 0;
  for (const p of proposals) {
    if (existingKeys.has(p.dedupeKey)) { skipped++; continue; }
    const { error } = await sc.from("trip_autopilot_proposals").insert({
      trip_id: tripId,
      user_id: userId,
      issue_type: p.issueType,
      severity: p.severity,
      reason: p.reason,
      changes: p.changes,
      dedupe_key: p.dedupeKey,
      status: "pending",
    });
    if (!error) created.push(p);
  }
  return { issues, proposalsCreated: created, proposalsSkipped: skipped, unreadSources };
}

// ── Confirm / decline ─────────────────────────────────────────────────────────

/** Fields Autopilot is ever allowed to change on a plan item. */
const APPLYABLE_FIELDS: Record<string, string> = {
  startsAt: "starts_at",
  endsAt: "ends_at",
  dayDate: "day_date",
  status: "status",
};

/**
 * CCL-13 — what became of the EVIDENCE behind a proposal by the time it is
 * confirmed. `holds`: the issue was recomputed from live inputs and is still
 * there. `expired`: it was recomputed and is gone, so nothing executes.
 * `not_revalidated`: it has no live source to recompute from (a simulated
 * disruption, or a row written before proposals carried their key) — the
 * change executes on the trip-state checks alone, and SAYS so.
 */
export type ProposalEvidence = "holds" | "expired" | "not_revalidated";

/** The issues whose evidence has a live source this engine can re-read, by the first word of their key. */
const REVALIDATABLE_ISSUES = new Map<string, TripIssue["type"]>([["timing", "timing_conflict"], ["weather", "weather_clash"], ["social", "social_change"]]);

/**
 * Recompute the issue a proposal repairs, from the same detectors that raised
 * it, and answer whether it is still present. The proposal's `dedupe_key` is
 * the identity of the issue (`timing:A:B`, `weather:item:day`,
 * `social:item:cancelled`), so presence is a set lookup and not a judgement.
 *
 * What cannot be re-read (the trip, the meetup, the forecast) never `holds`:
 * executing a repair because the evidence for it could not be checked is the
 * exact thing this rule forbids. Nor has it gone: `unread` says so, nothing
 * executes, and the proposal can be confirmed later.
 */
export async function revalidateProposalEvidence(
  sc: SupabaseClient,
  proposal: { trip_id: string; issue_type?: string | null; dedupe_key?: string | null },
  items: PlanItem[],
): Promise<{ evidence: ProposalEvidence; reason: string | null; unread?: true }> {
  // `buildRepairProposals` keys a proposal as `fix:<issue key>`; the issue's
  // own key is what the detectors emit, so the prefix is dropped here. The key
  // says what to look at again, and not the type of the repair: that of a
  // cancelled meetup is stored as `disruption_recovery`, like a simulated one.
  const raw = proposal.dedupe_key ?? null;
  const key = raw && raw.startsWith("fix:") ? raw.slice(4) : raw;
  const [issue, id, other] = (key ?? "").split(":"), type = REVALIDATABLE_ISSUES.get(issue!);
  if (!key || !type) {
    return { evidence: "not_revalidated", reason: key ? `${proposal.issue_type ?? "it"} has no live source to re-read` : "proposal carries no issue key" };
  }
  const unread = (what: string, evidence: string) => ({
    evidence: "not_revalidated" as const, unread: true as const, reason: `${what} could not be read, so ${evidence} could not be re-checked — nothing was changed`,
  });
  const item = items.find((i) => i.id === id);
  let present = false;
  if (type === "timing_conflict") {
    present = detectTimingConflicts(items).some((i) => i.dedupeKey === key);
    // Two hours can only be compared when it is known what both of them mean.
    const pair = [item, items.find((i) => i.id === other)];
    if (!present && pair.every((i) => i?.startsAt) && pair.some((i) => i!.timeUnread)) return unread("what tells the hours of these plans", "the clash this proposal repairs");
  } else if (type === "social_change") {
    // Gone from the plan already, perhaps by an earlier try that did only a part: what is left can still be done.
    if (!item) return { evidence: "not_revalidated", reason: "the plan of the cancelled meetup is gone already" };
    const sources: string[] = [];
    present = (await detectSocialChanges(sc, items, sources)).some((i) => i.dedupeKey === key);
    if (sources.length > 0) return unread("the meetup", "its cancellation");
  } else if (item && OUTDOOR_CATEGORIES.has(item.category) && (dayOfItem(item) === other || item.timeUnread)) {
    // Only for a plan that still stands on that day: without it no forecast is needed, and none may ever come.
    if (dayOfItem(item) !== other) return unread("what tells the day of this plan", "the weather clash this proposal repairs");
    // CT-02: Trips' typed trip projection, as at the other two trip reads here;
    // unavailable or refused is `tripErr`. A trip that does not exist is `trip: null`: no
    // destination, no forecast, so the clash cannot hold — as before. A source that could
    // not be read is said to be that and never that the clash "no longer holds": the reason
    // reaches a screen, and a false one teaches the user the wrong thing about their trip.
    const { trip, tripErr } = await readAutopilotTrip(sc, proposal.trip_id);
    if (tripErr) return unread("the trip", "the weather clash this proposal repairs");
    const weather = await detectWeatherClashes(items, trip?.destinationCity ?? null, trip?.startDate ?? null, trip?.endDate ?? null);
    present = weather.issues.some((i) => i.dedupeKey === key);
    if (trip?.destinationCity && weather.forecasts.length === 0) return unread("the forecast", "the weather clash this proposal repairs");
  }
  return present
    ? { evidence: "holds", reason: null }
    : { evidence: "expired", reason: `the ${type.replace("_", " ")} this proposal repairs no longer holds at confirm time` };
}

/**
 * The reason a change did not execute because the Trip Kernel was not
 * available. Its own constant because it is the load-bearing sentence of
 * census-compass CT-01: what used to happen here instead was a direct write.
 */
export const KERNEL_UNAVAILABLE_REASON =
  "the Trip Kernel is unavailable, so this change was not made — Autopilot never writes trip plans itself";

export interface ApplyProposalResult {
  applied: number;
  blocked: string[];
  evidence: ProposalEvidence;
  /**
   * Whether the Trip Kernel was reachable for this proposal. FALSE means every
   * change was refused for that reason alone and NOTHING was written anywhere;
   * the caller must not record the confirm as having happened.
   */
  kernelAvailable: boolean; /** Something could not be read just now, or the kernel gave no answer: `blocked` says what was left undone for it. The same confirm can still do that later, and what is done is not done twice. */ unread?: true;
}

export async function applyProposal(
  sc: SupabaseClient,
  proposal: { id: string; trip_id: string; user_id: string; changes: any; issue_type?: string | null; dedupe_key?: string | null },
): Promise<ApplyProposalResult> {
  // Re-verify at confirm time: permissions may have changed and items may
  // have been re-typed since the proposal was created.
  //
  // THIS IS THE READ THE WHOLE RE-VERIFICATION RESTS ON. It answered an
  // unreadable `trip_autopilot_settings` with `enabled/allowMoveFlexible/
  // allowMoveOptional: true`, so a user who had REVOKED permission to move
  // their flexible items had that permission handed back by the failure of the
  // read whose entire purpose was to honour the revocation — and
  // `isMovable(live, settings)` then let a Trip Kernel command through. A
  // permission check may not supply its own answer.
  const settingsRead = await getAutopilotSettings(sc, proposal.trip_id, proposal.user_id);
  if (settingsRead.status === "unread") {
    return {
      applied: 0,
      blocked: ["your autopilot permissions could not be read, so nothing was changed — this is temporary"],
      evidence: "not_revalidated",
      kernelAvailable: true, unread: true,
    };
  }
  const settings = settingsRead.settings;
  const changes: ItemChange[] = Array.isArray(proposal.changes) ? proposal.changes : [];
  const itemsRead = await fetchPlanItems(sc, proposal.trip_id, proposal.user_id);
  // An unreadable plan made `byId` empty, and every change was then refused
  // with "item no longer exists" — a statement about the TRIP, made from a
  // fact about the database, that invites the user to delete a proposal whose
  // items are all still there.
  if (itemsRead.status === "unread") {
    return {
      applied: 0,
      blocked: ["the trip's plan could not be read, so nothing was changed — this is temporary, and the items still exist"],
      evidence: "not_revalidated",
      kernelAvailable: true, unread: true,
    };
  }
  const items = itemsRead.items;
  const byId = new Map(items.map((i) => [i.id, i]));

  // CCL-13 — the EVIDENCE is re-verified too, before any change is looked at.
  // Re-checking permissions and lock types answers "may this still be done";
  // it never asked "is the reason for doing it still true".
  const revalidated = await revalidateProposalEvidence(sc, proposal, items); if (revalidated.unread) return { applied: 0, blocked: [String(revalidated.reason)], evidence: "not_revalidated", kernelAvailable: true, unread: true };
  if (revalidated.evidence === "expired") {
    return { applied: 0, blocked: [`evidence no longer holds: ${revalidated.reason}`], evidence: "expired", kernelAvailable: true };
  }
  const evidence = revalidated.evidence;

  // Trip Kernel gate, read once per proposal (Trips spec §4.1; domain/trips/commands/tripKernel.ts).
  // routes/compassAutopilot.ts authorized the actor (own pending proposal,
  // accepted member, canEditPlan) before calling; the kernel re-checks crew.
  //
  // census-compass CT-01 — "No Compass component may independently invent
  // canonical trip state; consequential changes pass through the Trip Kernel."
  // `trip_plan_items` is a canonical Trip aggregate table and this was the one
  // place Compass wrote it directly. `trip_autopilot_settings` and
  // `trip_autopilot_proposals` are Compass's OWN tables and are not that.
  //
  // NULL here means the kernel is unavailable — the flag is off (its seeded
  // value, and its value on production and CI), or no service client is
  // configured. There is deliberately NO flag-off twin below any more: a
  // direct `trip_plan_items` update as the fallback IS the violation the row
  // names, and with the flag off that fallback was not a fallback at all — it
  // was the only path anything ever took. So the confirm refuses, says why,
  // and leaves the proposal for a retry.
  //
  // Safe to ship refusing: the census records "Production: 0 rows in both
  // autopilot tables", so no live user is mid-flight on this path and no
  // confirm that works today begins to fail.
  const kernel = await tripKernelClient(sc);

  let applied = 0, unread = false;
  const blocked: string[] = [];
  for (const c of changes) {
    const live = byId.get(c.itemId), { refusal } = await privateItemEditRefusal(sc, proposal.trip_id, c.itemId, proposal.user_id, Object.keys(c.after ?? {}).map((k) => APPLYABLE_FIELDS[k] ?? k)); if (refusal) { blocked.push(`${c.title}: ${refusal.message}`); unread ||= refusal.code !== "forbidden"; continue; }
    if (!live) { if (c.after?.status !== "cancelled") blocked.push(`${c.title}: item no longer exists`); continue; } // one that was to be cancelled is gone already, perhaps by an earlier try
    if (live.lockType === "fixed") { blocked.push(`${c.title}: item is Fixed — never auto-moved`); continue; } if (live.sourceType === LAYOVER_PLAN_SOURCE) { blocked.push(`${c.title}: it follows your layover. Open the layover to change it.`); continue; }
    if (!isMovable({ ...live, notTheirs: undefined }, settings)) { blocked.push(`${c.title}: not permitted by your autopilot settings`); continue; }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const [k, col] of Object.entries(APPLYABLE_FIELDS)) {
      if (c.after && Object.prototype.hasOwnProperty.call(c.after, k)) patch[col] = (c.after as any)[k];
    }
    if (Object.keys(patch).length === 1) continue;

    // CT-01: checked AFTER the lock-type and permission re-verification above,
    // so a Fixed or unpermitted item is still refused by NAME with the flag off
    // — the path CI runs. A kernel gate that short-circuited those checks would
    // make them untestable on the only path anyone exercises.
    if (!kernel) { blocked.push(`${c.title}: ${KERNEL_UNAVAILABLE_REASON}`); continue; }
    const seen = await asProposed(kernel, proposal, c, live); if (seen.refusal) { blocked.push(`${c.title}: ${seen.refusal}`); unread ||= seen.unread === true; continue; } if (typeof c.after?.startsAt === "string") { const time = await planTimesForShift(kernel, proposal.trip_id, c.itemId, (Date.parse(c.after.startsAt) - Date.parse(String(c.before?.startsAt ?? live.startsAt))) / 60_000); if (!time.ok) { blocked.push(`${c.title}: ${time.message}`); unread ||= time.code === "degraded_unavailable"; continue; } for (const k of ["startsAt", "endsAt", "dayDate"] as const) { delete patch[APPLYABLE_FIELDS[k]!]; if (k in time.patch) patch[APPLYABLE_FIELDS[k]!] = time.patch[k]; } } // by how much it moves: the stored value moved alone would lose what the hour means
    // Trip Kernel path: one command per changed item — MOVE_PLAN for a time /
    // day change, CONFIRM_PLAN / CANCEL_PLAN / COMPLETE_ACTIVITY / UPDATE_PLAN
    // for a status change (§3.3 names). The actor is the proposal's owner (the
    // user who confirmed it). Key (proposal, item) is deterministic: a retry of
    // the same confirm replays the receipt and moves nothing twice. The kernel
    // refuses a done/cancelled item changing status where the direct update did
    // not; that lands in `blocked` with the reason, never as a silent skip.
    const { updated_at, ...columns } = patch;
    const commandType = planCommandTypeForPatch({
      status: columns.status as string | undefined,
      dayDate: columns.day_date as string | null | undefined,
      startsAt: columns.starts_at as string | null | undefined,
      endsAt: columns.ends_at as string | null | undefined,
    });
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId: proposal.trip_id,
      actorUserId: proposal.user_id,
      expectedTripVersion: null,
      // The census pins this key at CompassAutopilotEngine.ts#autopilot:... and
      // the receipt at tripKernel.ts#cmd.idempotencyKey. It is handed to the
      // KERNEL rather than re-implemented beside it, so duplicate-execution
      // protection is the kernel's one scheme and not a second, weaker twin.
      idempotencyKey: `autopilot:${proposal.id}:${c.itemId}`,
      type: commandType,
      payload: { item_id: c.itemId, patch: columns, updated_at, ...(seen.version !== undefined && { expected_plan_version: seen.version }) },
    });
    if (r.ok) { applied++; recordOpportunityCompletion(commandType, r.result, proposal.trip_id, r.duplicate); }
    else { blocked.push(`${c.title}: ${r.reason === "TRIP_PLAN_VERSION_CONFLICT" ? CHANGED_SINCE : r.reason}`); unread ||= r.reason === "TRIP_KERNEL_UNAVAILABLE"; }
  }
  return { applied, blocked, evidence, kernelAvailable: kernel !== null, ...(unread && { unread }) };
}

// ── Trip Heartbeat ────────────────────────────────────────────────────────────

export async function computeHeartbeat(
  sc: SupabaseClient,
  tripId: string,
  userId: string,
  opts: { nowMs?: number } = {},
): Promise<TripHeartbeat> {
  const nowMs = opts.nowMs ?? Date.now();
  const unreadSources: string[] = [];
  // CT-02: Trips' typed trip projection (readAutopilotTrip, at the end of this
  // file), not a raw `trips` read; unavailable or refused is "could not be read".
  const { trip, tripErr } = await readAutopilotTrip(sc, tripId);
  // (A trip that does not exist is `trip: null` with no error, as before; the
  // Heartbeat then reasons without a destination.)
  if (tripErr) unreadSources.push("trips");
  const itemsRead = await fetchPlanItems(sc, tripId, userId);

  // `status: "unknown"` rather than `"healthy"`. The plan is the Heartbeat's
  // whole subject: with no items every detector is silent, every count is 0 and
  // the old code published "healthy" — the single most misleading value this
  // view can carry, because it is the one the traveller acts on by doing
  // nothing.
  if (itemsRead.status === "unread") {
    return {
      status: "unknown",
      issues: [],
      risks: [],
      pendingProposals: null,
      itemCounts: null,
      nextItem: null,
      unreadSources: [...unreadSources, "trip_plan_items"],
    };
  }
  const items = itemsRead.items; nameUnreadTimes(items, unreadSources);

  const issues: TripIssue[] = [
    ...detectTimingConflicts(items),
    ...(await detectSocialChanges(sc, items, unreadSources)),
  ];
  const weather = await detectWeatherClashes(
    items,
    trip?.destinationCity ?? null,
    trip?.startDate ?? null,
    trip?.endDate ?? null,
  );
  issues.push(...weather.issues);

  const risks: HeartbeatRisk[] = weather.forecasts
    .filter((f) => f.precipMm > 2 || f.weatherCode >= 51)
    .slice(0, 3)
    .map((f) => ({
      type: "weather",
      label: `Rain on ${f.date}`,
      detail: `${f.summary}, ${f.precipMm} mm — plans that day may need an indoor backup.`,
    }));

  const { data: pendingRows, error: pendingErr } = await sc
    .from("trip_autopilot_proposals")
    .select("id")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .eq("status", "pending");
  if (pendingErr) unreadSources.push("trip_autopilot_proposals");
  // `null`, not 0: "you have no proposals waiting" and "I could not check" are
  // different sentences, and only the first should make a badge disappear.
  const pendingProposals = pendingErr ? null : ((pendingRows ?? []) as any[]).length;

  const itemCounts = {
    fixed: items.filter((i) => i.lockType === "fixed").length,
    flexible: items.filter((i) => i.lockType === "flexible").length,
    optional: items.filter((i) => i.lockType === "optional").length,
    total: items.length,
  };

  const startOf = (i: PlanItem) => exactly(i.time?.start ?? null); // stored digits are no moment: they can be hours away
  const upcoming = items.filter((i) => (startOf(i) ?? 0) > nowMs)
    .sort((a, b) => startOf(a)! - startOf(b)!)[0] ?? null;

  // "healthy" is only ever claimed over a COMPLETE reading. With a source
  // missing the honest answer is `unknown`, even when everything that WAS read
  // came back clean — the whole point is that a clean partial reading is
  // indistinguishable from a clean complete one.
  const status: TripHeartbeat["status"] = issues.some((i) => i.severity === "high")
    ? "at_risk"
    : issues.length > 0 || risks.length > 0
    ? "attention"
    : unreadSources.length > 0
    ? "unknown"
    : "healthy";

  return {
    status,
    issues,
    risks,
    pendingProposals,
    itemCounts,
    nextItem: upcoming
      ? { id: upcoming.id, title: upcoming.title, startsAt: upcoming.startsAt, dayDate: upcoming.dayDate }
      : null,
    unreadSources,
  };
}

/**
 * The trip row the Autopilot reasons about (destination and dates for the weather
 * detector), from Trips' typed trip projection — census-compass CT-02. `tripErr`
 * is true when the projection was unavailable OR its §19.1 envelope was refused:
 * the same "the trip could not be read" every caller here already handles. A trip
 * that does not exist is `trip: null` with `tripErr: false`, as a raw read's
 * `maybeSingle()` answered before.
 */
async function readAutopilotTrip(
  sc: SupabaseClient,
  tripId: string,
): Promise<{ trip: TripCompassTripSummary | null; tripErr: boolean }> {
  const built = await buildTripCompassTripSummaryProjection(sc, tripId);
  if (!built.ok || !acceptTripProjection(built.projection, {
    acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassTripSummaryProjection",
  }).accepted) return { trip: null, tripErr: true };
  return { trip: built.projection.trip, tripErr: false };
}

/** The two items on one scale (PlanItemTime.ts), or null: then nothing is said of the minutes between them. */
const spansOf = (a: PlanItem, b: PlanItem) => comparable({ starts_at: a.startsAt, ends_at: a.endsAt, plan_time: a.time ?? undefined }, { starts_at: b.startsAt, ends_at: b.endsAt, plan_time: b.time ?? undefined });

/** The day it stands on, or that of its hour as it is stored. */
const dayOfItem = (item: PlanItem): string | null => item.dayDate ?? item.startsAt?.slice(0, 10) ?? null;

/** Without this a plan whose hours cannot be compared just now would count as one without a clash. */
function nameUnreadTimes(items: PlanItem[], unreadSources: string[]): void {
  if (items.some((i) => i.startsAt && i.timeUnread)) unreadSources.push("trip_plan_item_times");
}

/**
 * The lists of one day in which each item is compared with the next. A layover of the person's own holds the plans inside
 * it (domain/trips/policies/layoverInPlan.ts), and a long one stands between two others. So the plans are compared without
 * it, and then it is compared with the last one that begins before it and the first one after that, of those that do not
 * lie inside. A second layover of theirs is one of these, unless one of the two holds the other. A layover of somebody
 * else is not among the items (TripCompassPlanProjection).
 */
function neighbours(items: PlanItem[]): PlanItem[][] {
  const plans = items.filter((i) => i.sourceType !== LAYOVER_PLAN_SOURCE), layovers = items.filter((i) => i.sourceType === LAYOVER_PLAN_SOURCE);
  const span = ({ start, end }: { start: number; end: number | null }): Span => ({ startMs: start, endMs: end ?? start });
  return [plans, ...layovers.map((layover, n) => {
    const beside = [...plans, ...layovers.slice(n + 1)].flatMap((item) => {
      const [own, its] = (spansOf(layover, item) ?? []).map(span);
      return !own || !its || liesInside(its, own) || (item.sourceType === LAYOVER_PLAN_SOURCE && liesInside(own, its)) ? [] : [{ item, after: its.startMs - own.startMs }];
    }).sort((a, b) => a.after - b.after);
    const [before, after] = [beside.filter((b) => b.after < 0).slice(-1), beside.filter((b) => b.after >= 0).slice(0, 1)];
    return [...before.map((b) => b.item), layover, ...after.map((b) => b.item)]; // in this order: of two that begin together the layover comes first
  })];
}

const CHANGED_SINCE = "it was changed after this was suggested, so it stays as it is";
const OVER: Readonly<Record<string, string>> = { done: "it is done already", skipped: "it was skipped", cancelled: "it was cancelled" };

/**
 * Is the plan still as the suggestion found it? A time or a status that somebody has given it since is the newer decision,
 * and a plan that is over is not moved. Times are compared as moments, because they are written down in more than one form.
 *
 * `version` goes with the command: a change that comes after this look makes the kernel refuse. A change that an earlier
 * confirmation has carried out is not compared, because its own effect would be in the way: its receipt answers.
 */
async function asProposed(sc: any, proposal: Record<string, any>, c: ItemChange, live: PlanItem): Promise<{ version?: number; refusal?: string; unread?: true }> {
  const unread = { refusal: "whether it was changed since could not be read just now", unread: true } as const;
  const carriedOut = await acceptedCommands(sc, proposal.trip_id, [`autopilot:${proposal.id}:${c.itemId}`]);
  if (carriedOut === null) return unread;
  if (carriedOut > 0) return {};
  const { data: row, error } = await sc.from("trip_plan_items").select("id, version, status, starts_at, ends_at").eq("id", c.itemId).eq("trip_id", proposal.trip_id).is("removed_at", null).maybeSingle();
  if (error) return unread;
  if (!row) return { refusal: "item no longer exists" };
  if (OVER[row.status]) return { refusal: OVER[row.status] };
  const was = c.before ?? {}, moment = (value: unknown) => (value == null ? null : Date.parse(String(value)));
  const moves = ["startsAt", "endsAt", "dayDate"].some((k) => k in (c.after ?? {})); // who cancels a plan does not mind its hour
  const same = (!("status" in was) || was.status === row.status) && (!moves || ((!("startsAt" in was) || moment(was.startsAt) === moment(row.starts_at))
    && (!("endsAt" in was) || moment(was.endsAt) === moment(row.ends_at)) && (!("dayDate" in was) || was.dayDate === live.dayDate)));
  return same ? { version: typeof row.version === "number" ? row.version : undefined } : { refusal: CHANGED_SINCE };
}
import { acceptedCommands } from "../domain/trips/commands/tripKernel.js";
