/**
 * A stored Rent-a-Buddy safety alert tells the administrators to look.
 *
 * The app answers the person "Our safety team will be notified immediately".
 * Before this, the alert was a row in a queue that nothing pointed at.
 *
 * WHO. Administrator accounts that are active and not restricted today
 * (lib/activeAdministrators.ts). Never a person of that booking, the reporter or
 * the person reported, even if they are an administrator. When either cannot be
 * read, nobody is told yet and the attempt is repeated: telling the person
 * reported is the worse error. Nobody left to tell is a loud error, and repeated.
 *
 * WHAT. "A Buddy safety alert is open." No name, city, words or kind of alert:
 * the text can stand on a lock screen. The row names the alert by id only.
 *
 * ONCE. The notice id is made from the alert and the administrator, and it is the
 * table's primary key, so the door, the repeat below and a second server instance
 * cannot tell one administrator twice about one alert. And a notice is held back
 * from an administrator who was told within five minutes of another alert that the
 * SAME person raised on this booking, that is at least as urgent and still open.
 * An alert of the other person is never held back, and neither is the emergency
 * phrase. What is held back is told as soon as the alert before it is no longer
 * open. Every alert is stored and listed all the same. (Two server instances in
 * the same second can still send two: there is no lock between them.)
 *
 * AGAIN. An open alert is told to an administrator who is appointed or reactivated
 * later. Put back into the open list (released, reopened), it is told once more to
 * everybody but the administrator who put it back.
 *
 * SAFETY CLASS. The event is P0_SAFETY (attentionLadder EVENT_BAND) and urgent: it
 * is never coalesced and passes quiet hours under the recipient's own safety
 * override. It is stored together with its pending dispatch ('send'), so a push
 * that a restart interrupts is recovered by the push retry worker.
 *
 * REPEATED. An alert whose notices could not all be stored is tried again at
 * 10 s, 30 s, 1, 2, 4, 8 and 15 minutes, and then every 15 minutes while it is
 * open; so is one whose administrators are all gone since. What is due is read from rent_buddy_safety_events, and each open alert is
 * checked once after a start, so neither a restart nor a server that was down for
 * hours loses one. Every attempt has a time limit, so one call that never answers
 * holds up nothing. The safety re-drive loop
 * (lib/safetySignalRedriveScheduler.ts) runs it; there is no job of its own.
 *
 * AN ALERT THAT COULD NOT BE STORED (`storeSafetyAlert`) is kept in memory and
 * tried again by the same loop. Every alert carries the time it was raised, so one
 * that is stored late, or whose first attempt arrives late, has it too. A restart forgets it: the person is told when their report is not
 * stored, and pressing again stores it.
 *
 * The person's request never waits for a notice and never fails because of it.
 */
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { activeAdministrators } from "../../lib/activeAdministrators.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { NOBODY_KNOWN, SafetyAlertReadError, putBackBy, readAlertHistory, readBookingPeople, tierOf } from "../../lib/rentBuddySafetyAlerts.js";
import { dispatchStoredNotice } from "./NotificationDispatch.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { NotificationService, type CreateNotificationInput } from "./NotificationService.js";

const logger = rootLogger.child({ service: "BuddySafetyAlertNotifier" });
type Log = { error?: (o: object, m: string) => void } | undefined;
type Row = Record<string, any>;

export const BUDDY_SAFETY_ALERT_EVENT = "rent_buddy.safety_alert_open";
export const BUDDY_SAFETY_ALERT_SOURCE = "rent_buddy_safety_event";
/** The alerts a person raises about themselves, on a screen that says the safety team is told. The other kinds wait in the queue. */
export const ALERTS_THAT_NOTIFY = ["emergency_phrase_triggered", "feel_unsafe", "end_early", "comfort_check_distress"] as const;
export const ALERT_REPEAT_MS: readonly number[] = [10_000, 30_000, 60_000, 120_000, 240_000, 480_000, 900_000];
const THEN_EVERY_MS = 900_000;
/** Older open alerts are in the list, but no longer worth a push. */
const LOOK_BACK_MS = 7 * 24 * 60 * 60_000;
const ONE_NOTICE_MS = 5 * 60_000;
let pageSize = 500;
const AT_ONCE = 4;
/** How long one attempt may take. An attempt given up goes on in the background; its notices have fixed ids, so nothing is sent twice. */
let attemptLimitMs = 20_000;
export const attemptLimit = (): number => attemptLimitMs;
/** Test seam. */
export function _setAlertLimits(limits: { attemptMs?: number; page?: number } = {}): void {
  attemptLimitMs = limits.attemptMs ?? 20_000;
  pageSize = limits.page ?? 500;
}

export function digestId(text: string): string {
  const h = createHash("sha256").update(text).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** One id for one alert and one administrator, in the shape of a (version 8) uuid. `putBack` is the step that opened it again. */
export function alertNoticeId(eventId: string, adminId: string, putBack?: string): string {
  return digestId(`${BUDDY_SAFETY_ALERT_EVENT}|${eventId}|${adminId}${putBack ? `|${putBack}` : ""}`);
}
/** One id for one person's safety exit from one booking, so that storing it again cannot make a second alert. */
export function exitAlertId(bookingId: string, actorId: string): string {
  return digestId(`end_early|${bookingId}|${actorId}`);
}

export const loudly = (log: Log) => (why: object, message: string) => (log?.error ? log : logger).error!(why, message);
/** A refused row is quoted in the database's answer, so only its code goes into the log. */
export const withoutWords = (err: unknown) => ((err as any)?.code ? { code: (err as any).code } : err instanceof Error ? { message: err.message } : { code: "unknown" });
export const causeOf = (err: unknown) => (err instanceof SafetyAlertReadError ? err.cause : err);

/** Rejects when `work` has not answered in time. */
export async function within<T>(ms: number, what: string, work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms} ms`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}
export async function rowsOf(what: string, read: PromiseLike<{ data: unknown; error: unknown }>): Promise<any[]> {
  const { data, error } = await read;
  if (error || !Array.isArray(data)) throw new SafetyAlertReadError(what, error ?? "not a row list");
  return data;
}

/** One alert of a booking at a time, so that the second sees what the first one told. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
  const mine = (turns.get(key) ?? Promise.resolve()).then(run, run);
  const done = mine.catch(() => {}).then(() => { if (turns.get(key) === done) turns.delete(key); });
  turns.set(key, done);
  return mine;
}

/**
 * Who was told within five minutes of another open alert that the same person
 * raised on this booking and that is at least as urgent: by administrator, the
 * alerts they know. Empty for the emergency phrase: it is always told at once.
 */
async function toldAlready(sc: SupabaseClient, event: Row, openSince: string): Promise<Map<string, string[]>> {
  const told = new Map<string, string[]>();
  if (!event.booking_id || event.event_type === "emergency_phrase_triggered") return told;
  const others = (await rowsOf("the other alerts of the booking", sc.from("rent_buddy_safety_events").select("id, event_type")
    .eq("booking_id", event.booking_id).eq("actor_user_id", event.actor_user_id).eq("event_status", "open").in("event_type", [...ALERTS_THAT_NOTIFY]).neq("id", event.id)
    .order("created_at", { ascending: false }).limit(500))).filter((o) => tierOf(o.event_type) <= tierOf(event.event_type)).map((o) => o.id as string);
  const since = new Date(Date.parse(openSince) - ONE_NOTICE_MS).toISOString();
  for (let n = 0; n < others.length; n += 100) {
    for (const notice of await rowsOf("the notices about the booking", sc.from("notifications").select("user_id, source_id")
      .eq("event_type", BUDDY_SAFETY_ALERT_EVENT).in("source_id", others.slice(n, n + 100)).gte("created_at", since))) {
      told.set(notice.user_id, [...(told.get(notice.user_id) ?? []), notice.source_id]);
    }
  }
  return told;
}

/**
 * What one attempt reached. `complete` is false while somebody who should be told
 * is not. `behind`: the open alerts because of which a notice was held back.
 * `reached`: the administrators who know of this alert or of the one before it.
 * `concerned`: the persons of the booking, who must not be told.
 */
export interface Telling { complete: boolean; told: string[]; behind: string[]; reached: string[]; concerned: string[] }
const NOT_YET: Telling = { complete: false, told: [], behind: [], reached: [], concerned: [] };

/** Tell every administrator who may know. Never throws, and answers in limited time. */
export async function tellAdministrators(sc: SupabaseClient, eventId: string, log: Log = logger): Promise<Telling> {
  const loud = (why: object, message: string) => loudly(log)({ eventId, ...why }, message);
  const read = async () => (await within(attemptLimitMs, "reading the alert", rowsOf("the alert",
    sc.from("rent_buddy_safety_events").select("id, booking_id, actor_user_id, target_user_id, event_type, event_status, created_at").eq("id", eventId))))[0];
  const waits = (event: Row | undefined) => event?.event_status === "open" && (ALERTS_THAT_NOTIFY as readonly string[]).includes(event.event_type);
  try {
    const event = await read();
    if (!waits(event)) return { ...NOT_YET, complete: true }; // deleted, taken or closed since: nothing waits for anybody
    return await inTurn(event!.booking_id ?? eventId, () => within(attemptLimitMs, "telling the administrators", tellAbout(sc, event!, loud)));
  } catch (err) {
    loud({ err: causeOf(err), message: String((err as Error)?.message ?? err) },
      "Buddy safety alert: NO administrator could be told — it is tried again while the alert is open");
    return NOT_YET;
  }
}

async function tellAbout(sc: SupabaseClient, event: Row, loud: (why: object, message: string) => void): Promise<Telling> {
  const eventId = event.id as string;
  const told: string[] = [];
  const people = (await readBookingPeople(sc, [event.booking_id])).get(event.booking_id) ?? NOBODY_KNOWN;
  const admins = await activeAdministrators(sc);
  const concerned = [event.actor_user_id, event.target_user_id, ...people.everyone];
  const reached = admins.active.filter((id) => !concerned.includes(id));
  if (reached.length === 0) {
    loud({ administrators: admins.withRole, active: admins.active.length }, "Buddy safety alert: there is NO administrator who may be told — the alert waits in the queue unseen");
    return { ...NOT_YET, concerned };
  }
  let history = true;
  const putBack = await readAlertHistory(sc, [eventId]).then((h) => putBackBy(h.get(eventId) ?? [])).catch((err) => {
    history = false;
    loud({ err: causeOf(err) }, "Buddy safety alert: it could not be read whether the alert was put back — it is told as a new one, and tried again");
    return null;
  });
  const already = await toldAlready(sc, event, putBack?.created_at ?? event.created_at).catch((err) => {
    loud({ err: causeOf(err) }, "Buddy safety alert: it could not be read who knows about this booking already — everybody is told");
    return new Map<string, string[]>();
  });
  const behind = [...new Set(reached.flatMap((id) => already.get(id) ?? []))];
  const noticeOf = new Map(reached.filter((id) => !already.has(id) && id !== putBack?.admin_id).map((id) => [alertNoticeId(eventId, id, putBack?.id), id]));
  if (noticeOf.size === 0) return { complete: history, told, behind, reached, concerned };
  const { told: now, missing } = await storeNotices(sc, "Buddy safety alert", noticeOf, { eventType: BUDDY_SAFETY_ALERT_EVENT, sourceType: BUDDY_SAFETY_ALERT_SOURCE, sourceId: eventId }, loud);
  told.push(...now);
  if (missing.length > 0) loud({ missing }, "Buddy safety alert: the notice was NOT STORED for these administrators — it is tried again while the alert is open");
  return { complete: history && missing.length === 0, told, behind, reached, concerned };
}

/**
 * Stores one notice for each administrator (`noticeOf`: the notice's fixed id, and
 * whose it is) and hands it on. A notice that is stored already is not made again.
 * `missing`: read back afterwards, the administrators who still have none.
 */
export async function storeNotices(sc: SupabaseClient, about: string, noticeOf: Map<string, string>, notice: Omit<CreateNotificationInput, "userId" | "idempotentId">, loud: (why: object, message: string) => void): Promise<{ told: string[]; missing: string[] }> {
  const told: string[] = [];
  const stored = async (ids: string[]) => new Set((await rowsOf("the stored notices",
    sc.from("notifications").select("id").in("id", ids))).map((n) => n.id as string));
  const before = await stored([...noticeOf.keys()]);
  const service = new NotificationService(sc);
  await Promise.all([...noticeOf].filter(([id]) => !before.has(id)).map(async ([id, userId]) => {
    try {
      const made = await service.createDetailed({ ...notice, idempotentId: id, userId }, "send");
      if (!made.row) return; // a lost answer or a second instance may have stored it: read back below
      told.push(userId);
      if (made.dispatchQueued) await dispatchStoredNotice(sc, made.row, {});
      else await new NotificationRouter(sc).route(made.row); // an adapter without the guarded writer
    } catch (err) {
      loud({ err, administrator: userId }, `${about}: telling one administrator failed`);
    }
  }));
  const after = await stored([...noticeOf.keys()]);
  return { told, missing: [...noticeOf].filter(([id]) => !after.has(id)).map(([, userId]) => userId) };
}

// ── Storing an alert ─────────────────────────────────────────────────────────

export interface NewSafetyAlert {
  id?: string;
  booking_id: string;
  actor_user_id: string;
  target_user_id?: string | null;
  event_type: (typeof ALERTS_THAT_NOTIFY)[number];
  metadata: Row;
}
type Kept = { sc: SupabaseClient; row: Row; sinceMs: number; next: number };
const unstored = new Map<string, Kept>();
const KEEP = 1_000;

async function insertAlert(sc: SupabaseClient, row: Row): Promise<"stored" | "already"> {
  const { error } = await sc.from("rent_buddy_safety_events").insert({
    id: row.id, booking_id: row.booking_id, actor_user_id: row.actor_user_id,
    target_user_id: row.target_user_id, event_type: row.event_type,
    event_status: row.event_status, metadata: row.metadata,
    created_at: row.created_at, // when it was raised, and not when it arrived
  });
  if (!error) return "stored";
  if ((error as any).code === "23505") return "already";
  throw error;
}

/**
 * Stores an alert and starts telling the administrators. "kept": the database
 * refused it or did not answer within `waitMs`; it is tried again from memory.
 * Never throws. The person's words are never written to the log.
 */
export async function storeSafetyAlert(sc: SupabaseClient, log: Log, alert: NewSafetyAlert, waitMs = 3_000): Promise<"stored" | "already" | "kept"> {
  const now = Date.now();
  const row: Row = { event_status: "open", ...alert, id: alert.id ?? randomUUID(), created_at: new Date(now).toISOString() }; // before the wait for a database that does not answer
  const about = { eventId: row.id, bookingId: row.booking_id, eventType: row.event_type };
  try {
    const outcome = await within(waitMs, "storing the alert", insertAlert(sc, row));
    if (outcome === "stored") tellAdministratorsLater(sc, log, row.id);
    return outcome;
  } catch (err) {
    const kept = unstored.size < KEEP;
    if (kept) unstored.set(row.id, { sc, row, sinceMs: now, next: 0 });
    loudly(log)({ err: withoutWords(err), ...about, waiting: unstored.size }, kept
      ? "Buddy safety alert: the alert was NOT STORED — it is tried again from memory until it is"
      : "Buddy safety alert: the alert was NOT STORED, and too many wait already to keep it");
    return "kept";
  }
}

async function storeWhatIsKept(nowMs: number, log: Log): Promise<void> {
  const due = [...unstored].filter(([, k]) => pointsPassed(nowMs - k.sinceMs) > k.next);
  await eachOf(due, async ([id, kept]) => {
    kept.next = pointsPassed(nowMs - kept.sinceMs);
    try {
      await within(attemptLimitMs, "storing the alert", insertAlert(kept.sc, kept.row));
      unstored.delete(id);
      tellAdministratorsLater(kept.sc, log, id);
    } catch (err) {
      const gone = (err as any)?.code === "23503"; // the booking or the person was deleted: no row can name them
      if (gone) unstored.delete(id);
      loudly(log)({ err: withoutWords(err), eventId: id, bookingId: kept.row.booking_id, waiting: unstored.size },
        gone ? "Buddy safety alert: the alert was NEVER STORED, its booking or person no longer exists" : "Buddy safety alert: the alert is STILL NOT STORED — it is tried again from memory");
    }
  });
}

// ── The repeat ───────────────────────────────────────────────────────────────

type Progress = { createdMs: number; next: number; busy: boolean; last: Telling };
const progress = new Map<string, Progress>();
function progressOf(eventId: string, createdMs: number): Progress {
  let p = progress.get(eventId);
  if (!p) progress.set(eventId, (p = { createdMs, next: 0, busy: false, last: NOT_YET }));
  return p;
}
/**
 * Nothing is missing at the moment. Never for good: what was held back is told when
 * the alert before it is gone, and who becomes an administrator later is told too.
 * `active` is null when it could not be read.
 */
function isSettled(p: Progress, open: Set<string>, active: string[] | null): boolean {
  const { complete, behind, reached, concerned } = p.last;
  return complete && behind.every((id) => open.has(id))
    && (active === null || (active.some((id) => reached.includes(id)) && active.every((id) => reached.includes(id) || concerned.includes(id))));
}
/** Test seam: what a restart forgets. */
export function _forgetAlertProgress(): void { progress.clear(); unstored.clear(); turns.clear(); }

export async function eachOf<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
  }));
}
async function attempt(sc: SupabaseClient, log: Log, eventId: string, p: Progress): Promise<void> {
  p.busy = true;
  try { p.last = await tellAdministrators(sc, eventId, log); } finally { p.busy = false; }
}

/** For a request handler: starts after the alert is stored, is not awaited and cannot reject. */
export function tellAdministratorsLater(sc: SupabaseClient, log: Log, eventId: string): void {
  void attempt(sc, log, eventId, progressOf(eventId, Date.now()));
}
/** An administrator put the alert back into the open list. */
export function alertIsOpenAgain(sc: SupabaseClient, log: Log, eventId: string): void {
  progress.delete(eventId);
  tellAdministratorsLater(sc, log, eventId);
}
/** The alert is in somebody's hands or closed: what was held back behind it is told now. */
export function alertLeftTheOpenList(sc: SupabaseClient, log: Log, eventId: string): void {
  progress.delete(eventId);
  for (const [id, p] of progress) if (!p.busy && p.last.behind.includes(eventId)) void attempt(sc, log, id, p);
}

/** How many of the repeat points this age has passed. */
export function pointsPassed(ageMs: number): number {
  const last = ALERT_REPEAT_MS.at(-1)!;
  return ageMs < last ? ALERT_REPEAT_MS.filter((ms) => ageMs >= ms).length : ALERT_REPEAT_MS.length + Math.floor((ageMs - last) / THEN_EVERY_MS);
}

/** Every open alert of the last seven days, page after page. */
async function openAlerts(sc: SupabaseClient): Promise<Array<{ id: string; created_at: string }>> {
  const since = new Date(Date.now() - LOOK_BACK_MS).toISOString();
  const all: Array<{ id: string; created_at: string }> = [];
  for (let last: { id: string; created_at: string } | null = null; ;) {
    let read = sc.from("rent_buddy_safety_events").select("id, created_at")
      .in("event_type", [...ALERTS_THAT_NOTIFY]).eq("event_status", "open").gte("created_at", since);
    if (last) read = read.or(`created_at.lt.${last.created_at},and(created_at.eq.${last.created_at},id.lt.${last.id})`);
    const page = await within(attemptLimitMs, "reading the open alerts", rowsOf("the open alerts",
      read.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(pageSize)));
    all.push(...page);
    if (page.length < pageSize) return all;
    last = page.at(-1)!;
  }
}

let running = false;
/** One pass over the alerts that are not stored or not told yet. Never throws; `false` when the open alerts could not be read. */
export async function repeatUntoldAlerts(sc: SupabaseClient | null, nowMs: number = Date.now(), log: Log = logger): Promise<boolean> {
  if (!sc || running) return true;
  running = true;
  try {
    await storeWhatIsKept(nowMs, log);
    const open = await openAlerts(sc);
    const ids = new Set(open.map((a) => a.id));
    // An alert that is no longer open is forgotten, so one that is put back starts anew.
    for (const [id, p] of progress) if (!ids.has(id) && !p.busy) progress.delete(id);
    const active = !open.some(({ id }) => progress.get(id)?.last.complete) ? null
      : await within(attemptLimitMs, "reading the administrators", activeAdministrators(sc)).then((a) => a.active, (err) => {
        loudly(log)({ err }, "Buddy safety alert: it could not be read whether there are new administrators to tell — the next pass looks again");
        return null;
      });
    const due = open.filter(({ id, created_at }) => {
      const p = progressOf(id, Date.parse(created_at));
      const passed = pointsPassed(nowMs - p.createdMs);
      if (p.busy || isSettled(p, ids, active) || (!p.last.complete && passed <= p.next)) return false;
      p.next = passed;
      return true;
    });
    await eachOf(due, ({ id }) => attempt(sc, log, id, progressOf(id, nowMs)));
    return true;
  } catch (err) {
    loudly(log)({ err: causeOf(err) }, "Buddy safety alert: the open alerts could not be read — nothing is repeated in this pass");
    return false;
  } finally { running = false; }
}
