/**
 * buddyDecisionNotice — a person hears what was decided about them as a Buddy, on whichever screen, by whom and however often it was pressed.
 *
 *   approved   is told when the last word that they heard is another one, and their page is open. That their wish for more was rejected while
 *              their page was open stays the last word until this press opens the page, or the application is approved
 *   rejected   is told whenever a press changed what they see: it closed their page, or it made the application a rejected one while the
 *              page was not rejected already. A press that changed nothing tells it only when it reached nobody the first time: their page
 *              was open when they heard the last word, or it was opened, looked at or applied for again between that word and this rejection
 *   no word    is what somebody has who was decided about before there were such notices. Only a new decision is news to them (`isNew`)
 *
 * Every notice names the decision it is about (`decided`): the latest time that was stored with the application and the page. A decision is
 * written later than every time that is stored with either of them, on whichever screen it is made and whatever the clock says (`decisionTime`,
 * and 4485). So a decision is only ever compared with a decision, never with the time at which a notice was stored.
 * The id of a notice is made from the one before it: two presses at the same moment store one.
 *
 * To be waited for before the press is answered: whoever reads "done" does not press again. What goes out after the notice is stored (the
 * push, and the people who wait for a Buddy) is not waited for. Best-effort, like buddyNotices: a failure is logged and never thrown.
 */
import { NotificationService } from "./NotificationService.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { notifyWaitlistedTravelers } from "./buddyNotices.js";
import { derivedUuid } from "../memory/memoryIdentity.js";
import { logger as rootLogger } from "../../lib/logger.js";

const logger = rootLogger.child({ service: "buddyDecisionNotice" });

const EVENT = { approved: "rent_buddy.application_approved", rejected: "rent_buddy.application_rejected" } as const;
export type BuddyDecision = keyof typeof EVENT;
/** `page_open`: no rejection had closed their page when they were told. They or an administrator may have paused it. */
type Notice = { id: string; event_type: string; created_at: string; metadata: { decided?: string; page_open?: boolean } | null };
/** The application and the page as they are stored now. `decided`: the latest time that is stored with them. */
type Standing = { app: any | null; page: any | null; decided: string };
type OnRecord = { action: string; at: number };
/** The records of administrators that open a page. */
const OPENED = ["approved", "reactivated", "unsuspended"];
/** The records that say so, about the page or the application. */
const ON_RECORD = { approved: [...OPENED, "status_changed_to_approved"], rejected: ["rejected", "status_changed_to_rejected"] };
const DAY_MS = 24 * 3600_000, time = (at?: string | null) => Date.parse(at ?? "") || 0;

async function lastNotice(sc: any, userId: string): Promise<Notice | null> {
  const { data, error } = await sc.from("notifications").select("id, event_type, created_at, metadata").eq("user_id", userId)
    .in("event_type", Object.values(EVENT)).order("created_at", { ascending: false }).limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}

/** There is one application and one page for each person. `policy_accepted_at` is written each time that they send it and wait for an answer again. */
async function readStanding(sc: any, userId: string): Promise<Standing> {
  const [app, page] = await Promise.all([
    sc.from("rent_buddy_applications").select("id, status, reviewed_at, policy_accepted_at").eq("user_id", userId).maybeSingle(),
    sc.from("rent_buddy_profiles").select("id, user_id, city, categories, status, admin_status, risk_hold, updated_at").eq("user_id", userId).maybeSingle(),
  ]);
  if (app.error ?? page.error) throw app.error ?? page.error;
  const latest = Math.max(time(app.data?.reviewed_at), time(app.data?.policy_accepted_at), time(page.data?.updated_at));
  return { app: app.data ?? null, page: page.data ?? null, decided: new Date(latest).toISOString() };
}

/** What administrators put on record about them, the newest first. */
async function readRecords(sc: any, { app, page }: Standing): Promise<OnRecord[]> {
  const { data, error } = await sc.from("rent_buddy_admin_actions").select("action, created_at").in("target_id", [page?.id, app?.id].filter(Boolean))
    .in("action", [...ON_RECORD.approved, ...ON_RECORD.rejected]).order("created_at", { ascending: false });
  if (error) throw error;
  return data.map((r: any) => ({ action: r.action, at: time(r.created_at) }));
}

const isOpen = (page: any): boolean => page?.status === "active" && page.admin_status === "active" && page.risk_hold !== true;
/** Rejected under Buddies. Then a decision about the application changes nothing that the person can see. */
const isShut = (page: any): boolean => page?.status === "rejected" && page.admin_status === "rejected";
/** And not applied for again since. When only the application was stored, the page still says so, but a decision about the application is news. */
const staysShut = ({ app, page }: Pick<Standing, "app" | "page">): boolean => isShut(page) && time(app?.policy_accepted_at) <= time(page.updated_at);

/**
 * Whether the rejection that stands is another one than whatever was decided until `since`: something in between ended that one. They
 * applied again, or their page was opened, or the application was decided again, which counts unless the page stayed rejected under
 * Buddies all the while. `reviewed`: when the application was decided, as this press found it.
 */
function isAnotherRejection({ app, page }: Standing, reviewed: number, records: OnRecord[], since: number): boolean {
  const shut = staysShut({ app, page }), until = shut ? time(page.updated_at) : reviewed;
  const ended = [time(app?.policy_accepted_at), ...records.filter((r) => OPENED.includes(r.action)).map((r) => r.at)];
  return ended.some((at) => at > since && at <= until)
    || (reviewed > since && (!shut || reviewed < until) && !records.some((r) => r.action === "rejected" && r.at >= since && r.at <= reviewed));
}

async function tell(sc: any, userId: string, word: BuddyDecision, sourceId: string, last: Notice | null, { page, decided }: Standing): Promise<void> {
  if (word === "approved" && !isOpen(page)) return; // closed again by now
  const { row } = await new NotificationService(sc).createDetailed({
    idempotentId: derivedUuid("rent_buddy_decision", `${userId}:${word}:${last?.id ?? "first"}`),
    userId, eventType: EVENT[word], sourceType: "rent_buddy_application", sourceId,
    metadata: { decided, page_open: ["active", "paused", "suspended"].includes(page?.status) },
    ...(last ? { dedupNotBefore: new Date(Date.parse(last.created_at) + 1).toISOString() } : {}), // whatever came before the last word is no repeat of this one
  });
  if (!row) return;
  const reach = (what: Promise<unknown>) => void what.catch((err: unknown) => logger.warn({ err, word, sourceId }, "the notice is stored, and not everybody was reached"));
  reach(new NotificationRouter(sc).route(row));
  // A colleague may have decided otherwise while this was stored, and the last word has to be the one that holds.
  if (word === "rejected") return tellReopened(sc, userId, sourceId, page?.status === "rejected");
  const now = await readStanding(sc, userId), since = now.app?.status === "rejected" && time(now.app.reviewed_at) > time(decided);
  if (now.page?.status === "rejected" || since) await tellDecision(sc, userId, "rejected", sourceId, { isNew: true, ...(since ? { found: { ...now.app, status: "approved" } } : {}) });
  else if (isOpen(now.page)) reach(notifyWaitlistedTravelers(sc, now.page));
}

/**
 * To be called when the decision is stored, and for a rejection under Buddies before it is on record.
 * `sourceId`: the application or the page it was decided on. `isNew`: this press decided it, or an earlier one whose answer may have
 * been lost. `moved`: this press itself opened the page, or rejected one that was open or waited. `found`: the application as this press
 * found it, when it is the application that was rejected.
 */
export async function tellDecision(
  sc: any, userId: string, word: BuddyDecision, sourceId: string, { isNew, moved = false, found }: { isNew: boolean; moved?: boolean; found?: { status: string; reviewed_at: string | null } },
): Promise<void> {
  if (!userId) return; // they deleted their account, and the page only stays for old bookings
  try {
    const last = await lastNotice(sc, userId), now = await readStanding(sc, userId), heard = last?.event_type === EVENT[word]; // in this order: a notice that is found names a decision that is found as well
    const wasOpen = last?.metadata?.page_open === true, changed = moved || (!!found && found.status !== "rejected" && !staysShut(now));
    if (word === "rejected" && moved && isOpen(now.page)) return; // a colleague opened by now what this press had closed, and tells that
    const news = async (): Promise<boolean> => {
      if (!last) return isNew;
      if (word === "approved") return !heard && (moved || !wasOpen || now.app?.status === "approved");
      if (now.page?.status === "rejected" && (!heard || wasOpen)) return true;
      if (changed) return !heard || last.metadata?.decided !== now.decided; // unless a colleague's press told this very decision already
      if (!last.metadata?.decided) return false; // from before the notices named their decision
      return isAnotherRejection(now, time((found ?? now.app)?.reviewed_at), await readRecords(sc, now), time(last.metadata.decided));
    };
    if (await news()) await tell(sc, userId, word, sourceId, last, now);
  } catch (err) {
    logger.warn({ err, word, sourceId }, "the person could not be told what was decided");
  }
}

/** The page was like this before the press. Since long, or only since a press whose answer was lost? Since long: a record or the application itself says so from before today, and nothing ended that since. */
export async function decidedLongAgo(sc: any, userId: string, word: BuddyDecision): Promise<boolean> {
  try {
    const now = await readStanding(sc, userId), records = await readRecords(sc, now), itself = now.app?.status === word && now.app.reviewed_at ? [{ action: ON_RECORD[word].at(-1)!, at: time(now.app.reviewed_at) }] : []; // the application names its own decision
    const old = [...records, ...itself].filter((r) => ON_RECORD[word].includes(r.action) && r.at < Date.now() - DAY_MS);
    if (word === "rejected") return old.some((r) => !isAnotherRejection(now, time(now.app?.reviewed_at), records, r.at));
    const since = Math.max(time(now.app?.policy_accepted_at), records.find((r) => ON_RECORD.rejected.includes(r.action))?.at ?? 0);
    return old.some((r) => r.at > since);
  } catch (err) {
    logger.warn({ err, word }, "it could not be read since when this is decided");
    return true;
  }
}

/**
 * An administrator opened the page again. That is news to somebody who is approved and heard last that they were rejected, and to
 * whoever has just heard that their page is closed (`closed`).
 */
export async function tellReopened(sc: any, userId: string, sourceId: string, closed = false): Promise<void> {
  if (!userId) return;
  try {
    const last = await lastNotice(sc, userId), now = await readStanding(sc, userId);
    if (last?.event_type === EVENT.rejected && (closed || now.app?.status === "approved")) await tell(sc, userId, "approved", sourceId, last, now);
  } catch (err) {
    logger.warn({ err, sourceId }, "the person could not be told that their page is open again");
  }
}
