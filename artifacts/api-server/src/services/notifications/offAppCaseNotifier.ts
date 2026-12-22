/**
 * Opens the case about a Buddy who keeps writing words like "my whatsapp" in a
 * booking's chat, and tells the administrators (owner, 2026-12-19: an administrator
 * is alerted and decides; the server suspends nobody). What the case is and where
 * it is read: lib/rentBuddyOffAppCases.ts.
 *
 * Called with every message at or above the threshold (routes/messaging.ts), and
 * does only what is missing:
 *
 * ONE OPEN CASE for one Buddy. Its id is made from the Buddy and the case before it,
 * and it is the table's primary key, so two messages at the same moment, also on two
 * server instances, open one. While it is open (or escalated), a later message is
 * counted in it and nobody is told again. After an administrator closed it, the next
 * message opens a new one, with the number of all messages until then.
 *
 * ONE NOTICE for one case and administrator, by the same kind of id. Active
 * administrators only; never the Buddy, and never a person of a booking on which
 * such a message was written. When that cannot be read, nobody is told yet.
 *
 * AGAIN. An open case of which an administrator does not know is told to them by the
 * safety re-drive (lib/safetySignalRedriveScheduler.ts), at the same points as a safety
 * alert: `tellUntoldOffAppCases`. So a case that was stored after its attempt was given
 * up is told, a notice that failed is made up for, and somebody who becomes an
 * administrator while the case is open learns of it. A case that the database refused
 * is an error in the log, and the Buddy's next such message opens it.
 *
 * NOT AN EMERGENCY. The event is not in the safety band, is `important` and not
 * `urgent`, and is filed under `rent_buddy` and not `admin` (which overrides quiet
 * hours and a push that is switched off). So it waits for the administrator in the
 * notice list and in the queue when a push is not wanted. The notice names nobody:
 * the text can stand on a lock screen.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { activeAdministrators } from "../../lib/activeAdministrators.js";
import { CLOSED_FLAG_STATUSES, OFF_APP_CASE, OFF_APP_WARNING } from "../../lib/rentBuddyOffAppCases.js";
import { readBookingPeople } from "../../lib/rentBuddySafetyAlerts.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { ALERT_REPEAT_MS, attemptLimit, causeOf, digestId, eachOf, loudly, pointsPassed, rowsOf, storeNotices, within, withoutWords } from "./buddySafetyAlertNotifier.js";

export const OFF_APP_CASE_EVENT = "rent_buddy.off_app_case_open";
export const OFF_APP_CASE_SOURCE = "rent_buddy_policy_flag";
const PAGE = 100;
const logger = rootLogger.child({ service: "OffAppCaseNotifier" });
type Log = Parameters<typeof loudly>[0];

export interface OffAppHit {
  buddyUserId: string;
  bookingId: string;
  messageId: string;
  /** Already cut to the length the warning keeps. */
  excerpt: string;
  /** All messages of this Buddy with such words, this one included. */
  offenceCount: number;
}

export const offAppCaseId = (buddyUserId: string, before?: string): string => digestId(`${OFF_APP_CASE}|${buddyUserId}|${before ?? ""}`);
/** One warning for one message, so that it counts once however often it is edited. */
export const offAppWarningId = (messageId: string): string => digestId(`${OFF_APP_WARNING}|${messageId}`);
export const offAppNoticeId = (caseId: string, adminId: string): string => digestId(`${OFF_APP_CASE_EVENT}|${caseId}|${adminId}`);

/** The open case about this Buddy, opened now when there is none. Throws when that cannot be read or stored. */
async function openCase(sc: SupabaseClient, hit: OffAppHit): Promise<string> {
  // A case can be closed between the read and the insert, and then the insert finds its row: look again.
  for (let turn = 0; turn < 5; turn++) {
    const [newest] = await rowsOf("the cases about the Buddy", sc.from("rent_buddy_policy_flags").select("id, status")
      .eq("flagged_user_id", hit.buddyUserId).eq("category", OFF_APP_CASE).order("created_at", { ascending: false }).order("id").limit(1));
    if (newest && !CLOSED_FLAG_STATUSES.includes(newest.status)) return newest.id;
    const id = offAppCaseId(hit.buddyUserId, newest?.id);
    const { error } = await sc.from("rent_buddy_policy_flags").insert({
      id, booking_id: hit.bookingId, flagged_user_id: hit.buddyUserId, source_type: "message", source_id: hit.messageId,
      category: OFF_APP_CASE, severity: "high", matched_text_excerpt: hit.excerpt, status: "open",
    });
    if (!error) return id;
    if ((error as any).code !== "23505") throw error;
  }
  throw new Error("each new case about this Buddy was closed at once");
}

interface CaseToTell { caseId: string; buddyUserId: string; bookingId: string | null }

/** The Buddy, and everybody on a booking on which the Buddy wrote such a message. */
async function peopleConcerned(sc: SupabaseClient, hit: CaseToTell): Promise<string[]> {
  const bookings = new Set(hit.bookingId ? [hit.bookingId] : []);
  for (let last: string | null = null; ;) {
    let read = sc.from("buddy_booking_events").select("id, booking_id").eq("event", OFF_APP_WARNING).eq("actor_user_id", hit.buddyUserId);
    if (last) read = read.gt("id", last);
    const page = await rowsOf("the bookings with such a message", read.order("id").limit(PAGE));
    for (const warning of page) bookings.add(warning.booking_id);
    if (page.length < PAGE) break;
    last = page.at(-1)!.id;
  }
  const people = [hit.buddyUserId];
  const ids = [...bookings];
  for (let n = 0; n < ids.length; n += PAGE) {
    for (const on of (await readBookingPeople(sc, ids.slice(n, n + PAGE))).values()) people.push(...on.everyone);
  }
  return people;
}

/** By case, up to which repeat point nothing more is to be done. */
const doneUntil = new Map<string, number>();
/** Test seam: what a restart forgets. */
export function _forgetOffAppProgress(): void { doneUntil.clear(); }

/** Tells every administrator who may know and has no notice yet. False while somebody is missing. Never throws, and answers in limited time. */
async function tell(sc: SupabaseClient, log: Log, about: CaseToTell, countOf: () => Promise<number>): Promise<boolean> {
  const AGAIN = "it is tried again while the case is open";
  const loud = (why: object, message: string) => loudly(log)({ ...about, ...why }, message);
  try {
    return await within(attemptLimit(), "telling the administrators", (async () => {
      const [concerned, admins, count] = await Promise.all([peopleConcerned(sc, about), activeAdministrators(sc), countOf()]);
      const reached = admins.active.filter((id) => !concerned.includes(id));
      if (reached.length === 0) {
        loud({ administrators: admins.withRole, active: admins.active.length }, `off-app case: there is NO administrator who may be told — the case waits in the queue unseen, and ${AGAIN}`);
        return false;
      }
      const { missing } = await storeNotices(sc, "off-app case", new Map(reached.map((id) => [offAppNoticeId(about.caseId, id), id])),
        { eventType: OFF_APP_CASE_EVENT, sourceType: OFF_APP_CASE_SOURCE, sourceId: about.caseId, params: { count: String(count) } }, loud);
      if (missing.length > 0) loud({ missing }, `off-app case: the notice was NOT STORED for these administrators — ${AGAIN}`);
      return missing.length === 0;
    })());
  } catch (err) {
    loud({ err: withoutWords(causeOf(err)) }, `off-app case: it is NOT CONFIRMED that the administrators were told — ${AGAIN}`);
    return false;
  }
}

/** For a message at or above the threshold. Never throws; the sender's request does not wait for it. */
export async function alertOffAppCase(sc: SupabaseClient, log: Log, hit: OffAppHit): Promise<void> {
  const { buddyUserId, bookingId, offenceCount } = hit;
  let caseId: string;
  try {
    caseId = await within(attemptLimit(), "opening the off-app case", openCase(sc, hit));
  } catch (err) {
    // An attempt without an answer can still be stored later, so this does not say that it was not.
    loudly(log)({ err: withoutWords(causeOf(err)), buddyUserId, bookingId, offenceCount },
      "off-app case: it is NOT CONFIRMED that the case is stored, and this message told no administrator — a stored case is told by the safety re-drive; else the Buddy's next such message opens it");
    return;
  }
  if (await tell(sc, log, { caseId, buddyUserId, bookingId }, async () => offenceCount)) doneUntil.set(caseId, ALERT_REPEAT_MS.length);
}

// ── The repeat ───────────────────────────────────────────────────────────────

/** Every open case, however old, page after page. An escalated one is in somebody's hands already. */
async function openCases(sc: SupabaseClient): Promise<Array<{ id: string; booking_id: string | null; flagged_user_id: string | null; created_at: string }>> {
  const all: any[] = [];
  for (let last: string | null = null; ;) {
    let read = sc.from("rent_buddy_policy_flags").select("id, booking_id, flagged_user_id, created_at")
      .eq("category", OFF_APP_CASE).eq("status", "open");
    if (last) read = read.gt("id", last);
    const page = await within(attemptLimit(), "reading the open cases", rowsOf("the open cases", read.order("id").limit(PAGE)));
    all.push(...page);
    if (page.length < PAGE) return all;
    last = page.at(-1)!.id;
  }
}
/** The messages of this Buddy with such words, as the queue counts them. */
async function messagesOf(sc: SupabaseClient, buddyUserId: string): Promise<number> {
  const { count, error } = await sc.from("buddy_booking_events").select("id", { count: "exact", head: true }).eq("event", OFF_APP_WARNING).eq("actor_user_id", buddyUserId);
  if (error || typeof count !== "number") throw error ?? new Error("the messages: not counted");
  return count;
}

let running = false;
/** One pass over the open cases of which an administrator may not know yet. Never throws; `false` when they could not be read. */
export async function tellUntoldOffAppCases(sc: SupabaseClient | null, nowMs: number = Date.now(), log: Log = logger): Promise<boolean> {
  if (!sc || running) return true;
  running = true;
  try {
    const open = await openCases(sc);
    const ids = new Set(open.map((c) => c.id));
    for (const id of doneUntil.keys()) if (!ids.has(id)) doneUntil.delete(id);
    await eachOf(open, async ({ id: caseId, flagged_user_id: buddyUserId, booking_id: bookingId, created_at }) => {
      const passed = pointsPassed(nowMs - Date.parse(created_at));
      if (!buddyUserId || passed <= (doneUntil.get(caseId) ?? 0)) return;
      doneUntil.set(caseId, passed);
      // Once everybody knows, it is looked at every 15 minutes, for who becomes an administrator meanwhile.
      if (await tell(sc, log, { caseId, buddyUserId, bookingId }, () => messagesOf(sc, buddyUserId))) doneUntil.set(caseId, Math.max(passed, ALERT_REPEAT_MS.length));
    });
    return true;
  } catch (err) {
    loudly(log)({ err: withoutWords(causeOf(err)) }, "off-app case: the open cases could not be read — nobody is told by this pass");
    return false;
  } finally { running = false; }
}
