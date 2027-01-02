/**
 * Read-only shadow adapter for existing saved-event Sense candidates.
 * It reads current records and calls the existing Attention Engine through the
 * pure selector. It does not create notifications, reorder the delivery loop,
 * reserve budgets or expose selection identifiers in logs or API responses.
 */
import { RETURN_VISIT_POLICY_VERSION, RETURN_VISIT_EVIDENCE_MAX_AGE_MS, selectReturnVisits, summarizeReturnVisitShadow, type ReturnVisitCandidate } from "../lib/returnVisitSelector.js";
import { ATTENTION_BUDGET_PER_WINDOW, ATTENTION_WINDOW_MINUTES } from "../lib/attentionEngine.js";

export const RETURN_VISIT_SHADOW_FLAG = "compass_return_visit_shadow_enabled";
const MAX_SHADOW_EVENTS = 25;
export const MAX_RETURN_VISIT_SHADOW_INFLIGHT = 16;
const inflightShadowUsers = new Set<string>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ShadowInputNudge { type: string; dedupeKey: string; }
export interface ReturnVisitShadowDependencies {
  flagEnabled: () => Promise<boolean>;
  /** Adapter clock, injected for tests. The pure selector has no clock. */
  readNowMs: () => number;
  /** Existing canonical block/account authorization; unknown must be null. */
  hostAllowed: (hostId: string) => Promise<boolean | null>;
  /** Existing notification-row proxy, bounded strictly before this run. */
  deliveredInWindow: () => Promise<number | null>;
}

type Row = Record<string, unknown>;
type DbRead = { data?: unknown; error?: unknown; count?: unknown };

/** Observational count, not confirmation of successful device delivery. */
export async function readShadowInterruptionCount(db: any, userId: string, cutoffMs: number): Promise<number | null> {
  try {
    const { count, error } = await db.from("notifications").select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("created_at", new Date(cutoffMs - ATTENTION_WINDOW_MINUTES * 60_000).toISOString())
      .lt("created_at", new Date(cutoffMs).toISOString());
    return !error && Number.isInteger(count) && count >= 0 ? count : null;
  } catch { return null; }
}

function rows(read: DbRead): Row[] {
  if (read.error || !Array.isArray(read.data) || read.data.some((row) => row === null || typeof row !== "object" || Array.isArray(row))) throw new Error("shadow_read_unavailable");
  if (!Number.isInteger(read.count) || read.count !== read.data.length) throw new Error("shadow_read_incomplete");
  return read.data as Row[];
}
function row(read: DbRead): Row | null {
  if (read.error || read.data === undefined || (read.data !== null && (typeof read.data !== "object" || Array.isArray(read.data)))) throw new Error("shadow_read_unavailable");
  return read.data as Row | null;
}
function minuteOfDay(hhmm: unknown): number | null {
  if (typeof hhmm !== "string" || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [hours, minutes] = hhmm.split(":").map(Number);
  return hours! < 24 && minutes! < 60 ? hours! * 60 + minutes! : null;
}

/** Fail-closed timezone handling; never borrow the server's local timezone. */
export function shadowAvailableNow(preferences: Row | null, nowMs: number): boolean | null {
  if (!preferences || !Number.isFinite(nowMs) || preferences.push_enabled !== true) return null;
  if (preferences.quiet_hours_enabled === false) return true;
  if (preferences.quiet_hours_enabled !== true || typeof preferences.timezone !== "string" || !preferences.timezone) return null;
  const start = minuteOfDay(preferences.quiet_start);
  const end = minuteOfDay(preferences.quiet_end);
  if (start === null || end === null || start === end) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: preferences.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(nowMs));
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    const current = hour * 60 + minute;
    const quiet = start < end ? current >= start && current < end : current >= start || current < end;
    return !quiet;
  } catch { return null; }
}

export async function inspectSavedEventReturnVisits(
  db: any,
  userId: string,
  nudges: readonly ShadowInputNudge[],
  nowMs: number,
  dependencies: ReturnVisitShadowDependencies,
): Promise<ReturnType<typeof summarizeReturnVisitShadow> | null> {
  // Absent, false, unreadable or throwing flags preserve the existing path.
  try {
    if (await dependencies.flagEnabled() !== true) return null;
    if (!UUID.test(userId) || !Number.isFinite(nowMs)) return null;
    const ids = [...new Set(nudges.filter((nudge) => nudge.type === "saved_event_starting" && nudge.dedupeKey.startsWith("event_start:")).map((nudge) => nudge.dedupeKey.slice("event_start:".length)).filter((id) => UUID.test(id)))].sort().slice(0, MAX_SHADOW_EVENTS);
    if (ids.length === 0) return summarizeReturnVisitShadow(selectReturnVisits([], { enabled: true, nowMs, available: null, consent: null, deliveredInWindow: null, budgetPerWindow: ATTENTION_BUDGET_PER_WINDOW }));

    // Permission is resolved before personal source, history or host reads.
    const preferenceReads = await Promise.all([
      db.from("notification_preferences").select("push_enabled, quiet_hours_enabled, quiet_start, quiet_end, timezone").eq("user_id", userId).maybeSingle(),
      db.from("notification_category_preferences").select("push_enabled").eq("user_id", userId).eq("category", "compass").maybeSingle(),
      db.from("compass_sense_settings").select("presence_level, categories").eq("user_id", userId).maybeSingle(),
    ]);
    const preferences = row(preferenceReads[0]);
    const category = row(preferenceReads[1]);
    const settings = row(preferenceReads[2]);
    const categories = settings?.categories as Row | null;
    const consent = preferences?.push_enabled === true && category?.push_enabled === true && ["aware", "active"].includes(String(settings?.presence_level)) && categories?.events === true;
    const availableBeforeRead = shadowAvailableNow(preferences, dependencies.readNowMs());
    if (!consent || availableBeforeRead !== true) {
      return summarizeReturnVisitShadow({ policyVersion: RETURN_VISIT_POLICY_VERSION, mode: "shadow", selected: [], rejected: ids.map((id) => ({ id, reason: !consent ? "consent_unknown_or_off" as const : "unavailable" as const })) });
    }
    const sourceKeys = ids.map((id) => `event_start:${id}`);
    let eventReadAtMs = NaN;
    const reads = await Promise.all([
      db.from("event_saves").select("event_id", { count: "exact" }).eq("user_id", userId).in("event_id", ids),
      Promise.resolve(db.from("events").select("id, host_id, starts_at, state, visibility", { count: "exact" }).in("id", ids)).then((read) => { eventReadAtMs = dependencies.readNowMs(); return read; }),
      db.from("notifications").select("source_id, read_at", { count: "exact" }).eq("user_id", userId).eq("event_type", "compass.sense.saved_event_starting").in("source_id", sourceKeys).gte("created_at", new Date(nowMs - 24 * 60 * 60_000).toISOString()).lt("created_at", new Date(nowMs).toISOString()),
    ]);
    const saved = new Set(rows(reads[0]).map((save) => save.event_id));
    const events = rows(reads[1]);
    const previous = rows(reads[2]);
    const delivered = await dependencies.deliveredInWindow();
    const candidates: ReturnVisitCandidate[] = [];

    for (const event of events) {
      const eventId = String(event.id ?? "");
      const hostId = String(event.host_id ?? "");
      if (!ids.includes(eventId) || !UUID.test(hostId)) continue;
      // Initial adapter deliberately supports public/open listings only.
      // Private-event access requires an independently reviewed adapter.
      const publicOpen = event.visibility === "public" && event.state === "open";
      const hostAllowed = publicOpen ? await dependencies.hostAllowed(hostId) : false;
      const deadline = typeof event.starts_at === "string" ? Date.parse(event.starts_at) : NaN;
      const key = `event_start:${eventId}`;
      const history = previous.filter((notification) => notification.source_id === key);
      const viewed = history.some((notification) => typeof notification.read_at === "string" && Number.isFinite(Date.parse(notification.read_at)));
      candidates.push({
        id: key, intentKey: `review_saved_event_reminder:${eventId}`, category: "events", relation: "saved",
        evidence: "host_listing", recordReadAtMs: eventReadAtMs,
        validFromMs: Math.max(eventReadAtMs, deadline - 2 * 60 * 60_000), expiresAtMs: Math.min(deadline, eventReadAtMs + RETURN_VISIT_EVIDENCE_MAX_AGE_MS), deadlineMs: deadline,
        eligible: publicOpen && saved.has(eventId) && hostAllowed === true,
        permission: consent, completed: viewed, alreadySeen: viewed, alreadyNotified: history.length > 0,
        outcome: "review_saved_event_reminder",
      });
    }
    // Notification history describes this time-bound reminder only. It does
    // not assert that the person has never viewed the underlying event.
    const evaluatedAtMs = dependencies.readNowMs();
    const available = shadowAvailableNow(preferences, evaluatedAtMs);
    return summarizeReturnVisitShadow(selectReturnVisits(candidates, { enabled: true, nowMs: evaluatedAtMs, available, consent, deliveredInWindow: delivered, budgetPerWindow: ATTENTION_BUDGET_PER_WINDOW, maxSelected: 1 }));
  } catch { return null; }
}

/** A stalled shadow read never holds an existing notification delivery. */
export function observeSavedEventReturnVisits(
  db: any, userId: string, nudges: readonly ShadowInputNudge[], nowMs: number,
  dependencies: ReturnVisitShadowDependencies,
  onSummary: (summary: ReturnType<typeof summarizeReturnVisitShadow>) => void,
): void {
  // A stalled dependency cannot accumulate tasks on repeated scheduler ticks.
  // A fully stalled worker eventually stops new shadow work; real sends keep
  // using their original path. This in-memory limit is not a global send cap.
  if (inflightShadowUsers.has(userId) || inflightShadowUsers.size >= MAX_RETURN_VISIT_SHADOW_INFLIGHT) return;
  inflightShadowUsers.add(userId);
  void inspectSavedEventReturnVisits(db, userId, nudges, nowMs, dependencies)
    .then((summary) => { if (summary) onSummary(summary); })
    .catch(() => { /* An observational failure has no delivery consequence. */ })
    .finally(() => inflightShadowUsers.delete(userId));
}
