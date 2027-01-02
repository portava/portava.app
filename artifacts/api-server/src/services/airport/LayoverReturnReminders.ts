/**
 * LayoverReturnReminders — the two timed layover return reminders that the
 * SERVER sends (owner decision of 27 December 2026, roadmap line 342).
 *
 * Two reminders, the same two that the app sets on the phone, with the same
 * meaning and words: "head back soon" 30 minutes before the certified return
 * time and "head back now" at it. There is no third one: a timed "your
 * connection is at risk" is never sent, whatever the state says by then.
 *
 * THE PHONE KEEPS ITS OWN ALERTS AS A BACKUP, because a push cannot reach a
 * phone without a connection. So that the backup need not ring after it, the
 * server's reminder goes out up to REMINDER_LEAD_MIN minutes before the
 * instant: an app that is open then takes its own alert back. When the app is
 * not open nothing on the phone can do that, and both are heard, a minute or
 * two apart; they carry one identifier, by which the phone's system shows the
 * later one in place of the earlier. An app that does not know this (it never
 * reported `layover_return_reminders_capable`, 4462) gets no timed push at all
 * and keeps warning by itself.
 *
 * WHAT IS NEVER SENT: anything for a layover that is over or whose flight has
 * left, or whose traveler reported being back at the airport; a reminder whose instant had passed when this server started to send;
 * one that is more than REMINDER_WINDOW_MIN minutes late (the push's own
 * lifetime); one whose return time cannot be certified now. None is made up
 * for later: the phone's backup is there for that.
 *
 * ONCE, OVER ANY NUMBER OF SERVERS AND RESTARTS: the notice's id is derived
 * from the layover, the action and how many timed notices of that action exist,
 * so two servers that reach the same instant write the same primary key. It is
 * sent again only when the return time moved later by at least
 * REMINDER_MATERIAL_DRIFT_MIN minutes. A server that dies between the notice
 * and its push does not send it twice; it is then the phone's alert that warns.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { derivedUuid } from "../memory/memoryIdentity.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import { formatLocalTime } from "./AirportTime.js";
import { certifySessionFeasibility } from "./LayoverFeasibility.js";
import { layoverAirportCountry, resolveLayoverEntry } from "./layoverEntryGate.js";
import {
  REMINDER_MATERIAL_DRIFT_MIN, RETURN_ESCALATION_LADDER, TIMED_REMINDER_SOURCE_TYPE,
  returnReminderReplaceId, returnWarningEventType, returnWarningSourceId,
} from "./LayoverReturnEscalation.js";
import { RETURN_SOON_LEAD_MIN } from "./LayoverSafetyEngine.js";
import { getSession, LAYOVER_LIVE_SESSION_STATUSES } from "./LayoverSessionService.js";
import { consumerLayoverRecord, resolveSessionAirport } from "./LayoverSnapshot.js"; import { landsideSuppressionFor } from "../layover/LayoverCheckpointStore.js";

const logger = rootLogger.child({ service: "LayoverReturnReminders" });
const MIN = 60_000;

/** The server's reminder goes out at most this long before its instant, so that an open app can take its own alert back. */
export const REMINDER_LEAD_MIN = 2;
/** And at most this long after it: the lifetime of a `layover.return.*` push. */
export const REMINDER_WINDOW_MIN = 10;
/** Only layovers whose flight leaves within this time are looked at; no return time lies further before the departure. */
export const REMINDER_HORIZON_MS = 24 * 60 * MIN;
const PAGE = 200;
/** ponytail: every layover in the horizon is certified each minute, this many at a time; remember far-off return times if there are thousands. */
const AT_ONCE = 8;

export type TimedReminderAction = "start_heading_back" | "leave_now";
export interface DueReminder { action: TimedReminderAction; rung: "RETURN_SOON" | "RETURN_NOW"; at: number }

/** The reminder that is due now for this return time, or null. `sinceMs`: since when this server sends. */
export function dueReturnReminder(deadlineMs: number, nowMs: number, sinceMs: number): DueReminder | null {
  for (const r of [
    { action: "leave_now", rung: "RETURN_NOW", at: deadlineMs },
    { action: "start_heading_back", rung: "RETURN_SOON", at: deadlineMs - RETURN_SOON_LEAD_MIN * MIN },
  ] as const) {
    if (nowMs >= r.at - REMINDER_LEAD_MIN * MIN && nowMs < r.at + REMINDER_WINDOW_MIN * MIN) return r.at > sinceMs ? r : null;
  }
  return null;
}

/** The words of the phone's own alert (the app's planReturnAlerts), so that one can stand for the other. */
export function returnReminderWords(rung: DueReminder["rung"], airportCode: string | null, hour: string): { title: string; body: string } {
  const where = airportCode || "the airport";
  return rung === "RETURN_SOON"
    ? { title: `Head back to ${where} soon`, body: `Start back now to be at the airport by ${hour} for your flight.` }
    : { title: `Head back to ${where} now`, body: `It is your return time (${hour}). Go to the airport now to make your flight.` };
}

export type Certified = { state: "live"; deadlineMs: number; airportCode: string | null; hour: string } | { state: "over" } | { state: "unknown" };

/** The return time as the layover's own page certifies it, read now. */
export async function certifiedReturn(db: SupabaseClient, layoverId: string, userId: string, nowMs: number): Promise<Certified> {
  try {
    const owned = await getSession(db, layoverId, userId);
    if (!owned.ok) return { state: "unknown" };
    const session = owned.session;
    if (!session || !(LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(session.status)
      || Date.parse(session.departureTime) <= nowMs) return { state: "over" };
    const found = await resolveSessionAirport(db, session);
    if (!found.ok) return { state: "unknown" };
    const airport = found.airport;
    const record = (await consumerLayoverRecord(db, airport, session, nowMs))
      ?? certifySessionFeasibility(airport, session, { nowMs, entry: await resolveLayoverEntry(db, userId, layoverAirportCountry(airport)) });
    const deadline = record.deadline.hardReturnTime;
    if (!Number.isFinite(deadline.getTime())) return { state: "unknown" };
    return { state: "live", deadlineMs: deadline.getTime(), airportCode: airport.iataCode || null, hour: formatLocalTime(airport.timezone ?? "UTC", deadline) };
  } catch (err) {
    logger.warn({ err, layoverId }, "layover return reminder: the return time could not be certified; nothing is sent");
    return { state: "unknown" };
  }
}

interface Said { source_type: string; created_at: string; metadata: { layoverReminder?: { deadline?: unknown } } | null }

/** Null: the reminder is owed. Otherwise why not. `timed`: how many timed notices of this action there are. */
async function alreadySaid(db: SupabaseClient, userId: string, sourceId: string, due: DueReminder, deadlineMs: number): Promise<{ timed: Said[]; said: boolean } | null> {
  const { data, error } = await db.from("notifications")
    .select("source_type, created_at, metadata")
    .eq("user_id", userId).eq("source_id", sourceId)
    .in("source_type", ["layover_return", TIMED_REMINDER_SOURCE_TYPE])
    .order("created_at", { ascending: false }).limit(50);
  if (error || !Array.isArray(data)) {
    logger.warn({ err: error, sourceId }, "layover return reminder: what was sent before could not be read; nothing is sent");
    return null;
  }
  const timed = (data as Said[]).filter((r) => r.source_type === TIMED_REMINDER_SOURCE_TYPE);
  const drift = REMINDER_MATERIAL_DRIFT_MIN * MIN;
  // A timed notice names the return time it was for. A warning after a change of the flight does not; but it goes out
  // only from the action's instant on, so one from before this instant was about an earlier return time.
  const said = timed.some((r) => { const at = Date.parse(String(r.metadata?.layoverReminder?.deadline)); return !Number.isFinite(at) || deadlineMs - at < drift; })
    || (data as Said[]).some((r) => r.source_type === "layover_return" && Date.parse(r.created_at) >= due.at - drift);
  return { timed, said };
}

export type ReminderOutcome = "sent" | "not_due" | "over" | "already_said" | "phone_only" | "withdrawn" | "refused" | "failed";

/** One layover, now. Never throws. */
export async function sendDueReturnReminder(
  db: SupabaseClient, layover: { id: string; userId: string }, sinceMs: number, clock: () => number = Date.now,
): Promise<ReminderOutcome> {
  try {
    const nowMs = clock();
    const certified = await certifiedReturn(db, layover.id, layover.userId, nowMs);
    if (certified.state !== "live") return certified.state === "over" ? "over" : "failed";
    const due = dueReturnReminder(certified.deadlineMs, nowMs, sinceMs);
    if (!due) return "not_due";
    if (await backAtTheAirport(db, layover.id, nowMs)) return "over";

    const sourceId = returnWarningSourceId(layover.id, due.action);
    const before = await alreadySaid(db, layover.userId, sourceId, due, certified.deadlineMs);
    if (!before) return "failed";
    if (before.said) return "already_said";

    // A person whose every phone runs an app from before this change is warned by the phone alone, as until now.
    const phones = await db.from("notification_devices").select("layover_return_reminders_capable").eq("user_id", layover.userId);
    if (phones.error || !Array.isArray(phones.data)) {
      logger.warn({ err: phones.error, layoverId: layover.id }, "layover return reminder: the phones could not be read; nothing is sent");
      return "failed";
    }
    if (phones.data.length > 0 && !phones.data.some((p: { layover_return_reminders_capable?: unknown }) => p.layover_return_reminders_capable === true)) return "phone_only";

    const rung = RETURN_ESCALATION_LADDER.find((r) => r.state === due.rung)!;
    const id = derivedUuid("layover_return_reminder", `${sourceId}:${before.timed.length}`);
    const last = before.timed[0]?.created_at;
    const { row, refusal } = await new NotificationService(db).createDetailed({
      idempotentId: id,
      userId: layover.userId,
      eventType: returnWarningEventType(due.action),
      ...returnReminderWords(due.rung, certified.airportCode, certified.hour),
      category: "airport",
      priority: rung.priority,
      actionUrl: `/airport/sessions/${layover.id}`,
      sourceType: TIMED_REMINDER_SOURCE_TYPE,
      sourceId,
      // The rule above decides about the earlier ones; the ledger's own window then counts only what came after them.
      ...(last ? { dedupNotBefore: new Date(Date.parse(last) + 1).toISOString() } : {}),
      metadata: { layoverReminder: {
        layoverId: layover.id, rung: due.rung, deadline: new Date(certified.deadlineMs).toISOString(),
        replaceId: returnReminderReplaceId(layover.id, due.rung),
      } },
    });
    if (!row) {
      if (refusal === "duplicate") return "already_said";
      if (refusal !== "insert_failed") return "refused";
      // Another server may have written the same id in this very moment.
      const other = await db.from("notifications").select("id").eq("id", id).maybeSingle();
      return !other.error && other.data ? "already_said" : "failed";
    }

    let withdrawn = false;
    await new NotificationRouter(db).route(row, async () => {
      withdrawn = !await stillDue(db, layover, due, certified.deadlineMs, sinceMs, clock);
      return !withdrawn;
    });
    if (!withdrawn) return "sent";
    // Nothing went out, and what the notice says is no longer so. Without it the next pass decides afresh.
    const gone = await db.from("notifications").delete().eq("id", row.id).eq("user_id", layover.userId).select("id");
    if (gone.error) logger.warn({ err: gone.error, layoverId: layover.id }, "layover return reminder: a withdrawn notice could not be removed");
    return "withdrawn";
  } catch (err) {
    logger.warn({ err, layoverId: layover.id }, "layover return reminder failed");
    return "failed";
  }
}

/** The traveler's newest report counts, as on the overview. When it cannot be read the reminder, or the warning after a changed flight, goes out. */
export async function backAtTheAirport(db: SupabaseClient, layoverId: string, nowMs: number): Promise<boolean> {
  try { return (await landsideSuppressionFor(db, layoverId, nowMs)).state === "suppressed"; } catch { return false; }
}

/** Asked at the last moment before the push: is the sender still on, does the layover still run, is the return time still this one, is the traveler still out? */
async function stillDue(
  db: SupabaseClient, layover: { id: string; userId: string }, due: DueReminder, deadlineMs: number, sinceMs: number, clock: () => number,
): Promise<boolean> {
  if (!await serverSendsReturnReminders(db)) return false;
  const nowMs = clock();
  const again = await certifiedReturn(db, layover.id, layover.userId, nowMs);
  return again.state === "live" && Math.abs(again.deadlineMs - deadlineMs) < REMINDER_MATERIAL_DRIFT_MIN * MIN
    && dueReturnReminder(again.deadlineMs, nowMs, sinceMs)?.action === due.action
    && !await backAtTheAirport(db, layover.id, nowMs);
}

/** Off until somebody switches it on (4462 seeds it off). A switch that cannot be read is off. */
export async function serverSendsReturnReminders(db: SupabaseClient): Promise<boolean> {
  return await isFlagEnabled(db, "layover_server_return_reminders_enabled") && await isFlagEnabled(db, "airport_mode_enabled");
}

export interface ReminderPass { examined: number; sent: number; failed: number }

/** Every running layover whose flight has not left, in pages. Throws when the layovers themselves cannot be read. */
export async function sendDueReturnReminders(db: SupabaseClient, sinceMs: number, clock: () => number = Date.now): Promise<ReminderPass> {
  const pass: ReminderPass = { examined: 0, sent: 0, failed: 0 };
  for (let after = "";;) {
    const nowMs = clock();
    let read = db.from("layover_sessions").select("id, user_id")
      .in("status", [...LAYOVER_LIVE_SESSION_STATUSES])
      .gt("departure_time", new Date(nowMs).toISOString())
      .lt("departure_time", new Date(nowMs + REMINDER_HORIZON_MS).toISOString());
    if (after) read = read.gt("id", after);
    const { data, error } = await read.order("id", { ascending: true }).limit(PAGE);
    if (error || !Array.isArray(data)) throw new Error("layover return reminders: the running layovers could not be read");
    const rows = data as Array<{ id: string; user_id: string }>;
    for (let i = 0; i < rows.length; i += AT_ONCE) {
      const outcomes = await Promise.all(rows.slice(i, i + AT_ONCE).map((r) => sendDueReturnReminder(db, { id: r.id, userId: r.user_id }, sinceMs, clock)));
      pass.examined += outcomes.length;
      pass.sent += outcomes.filter((o) => o === "sent").length;
      pass.failed += outcomes.filter((o) => o === "failed").length;
    }
    if (rows.length < PAGE) return pass;
    after = rows[rows.length - 1]!.id;
  }
}
