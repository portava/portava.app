/**
 * reportTargetAccess — a conversation report is filed only by someone who can
 * SEE what they are reporting.
 *
 * Three routes file reports against Telegraph content:
 *   POST /api/messages/:messageId/report   (routes/messaging.ts)
 *   POST /api/threads/:threadId/report     (routes/messaging.ts)
 *   POST /api/reports, target_type message | thread   (routes/reports.ts)
 *
 * None of them asked whether the reporter was in the conversation. The first
 * two then snapshot the reported content into restricted moderation storage
 * (services/telegraphReportEvidence.ts) when `telegraph_report_evidence_enabled`
 * is on, so any signed-in user holding an id could have another thread's
 * messages copied as "evidence" — and an upheld message report charges the
 * sender (`message_report_confirmed`, routes/admin.ts) for words the reporter
 * was never shown.
 *
 * THE RULE is the one the message read paths already apply (routes/messaging.ts
 * edit-history route): an ACTIVE membership row (`left_at IS NULL`) in the
 * thread, and — for a message — the message inside the reporter's §14.3 history
 * window while `telegraph_history_bound_enabled` is on, the reporter's own
 * messages always admitted (Q6). Nothing wider, nothing narrower.
 *
 * THE ANSWERS:
 *   - not visible  → 404 `not_found`, exactly what the thread read answers a
 *     non-member, so the refusal is not an oracle for whether the id exists.
 *   - unreadable   → 503 `degraded_unavailable` (retryable), logged at error. A
 *     failed read is never turned into "not found", and a report is never filed
 *     on an unchecked read.
 * A story, a highlight, a memory and a shared moment ask the rule of their own page (pageOf, below). Any other target passes through untouched.
 */
import { sendError } from "./http.js"; import { logger } from "./logger.js";
import { historyBoundEnabled, visibleFromOf, withinWindow } from "../services/groupChatHistoryBound.js"; import { withoutBlockedSeats } from "./circleSeat.js";

export type ReportTargetAccess =
  | { ok: true }
  | { ok: false; reason: "not_visible" }
  | { ok: false; reason: "unreadable"; table: string; err: unknown };

/** Active-membership read, bound-aware. Two literal select lists: check:write-path-columns reads them statically. */
async function readMembership(sc: any, threadId: string, userId: string, boundOn: boolean) {
  const q = boundOn
    ? sc.from("message_thread_members").select("user_id, left_at, visible_from_at")
    : sc.from("message_thread_members").select("user_id, left_at, trip_return_from_at");
  return withoutBlockedSeats(sc, { threadId, userId }, q.eq("thread_id", threadId).eq("user_id", userId).maybeSingle() as PromiseLike<{ data: unknown; error: unknown }>);
}

/** Is `userId` an active member of `threadId`? */
export async function reporterCanSeeThread(sc: any, userId: string, threadId: string): Promise<ReportTargetAccess> {
  const { data, error } = await readMembership(sc, threadId, userId, false);
  if (error) return { ok: false, reason: "unreadable", table: "message_thread_members", err: error };
  if (!data || (data as any).left_at != null) return { ok: false, reason: "not_visible" };
  return { ok: true };
}

/** Can `userId` see message `messageId` in its thread right now? */
export async function reporterCanSeeMessage(sc: any, userId: string, messageId: string): Promise<ReportTargetAccess> {
  const { data: msg, error: msgErr } = await sc
    .from("messages")
    .select("id, thread_id, sender_id, created_at")
    .eq("id", messageId)
    .maybeSingle();
  if (msgErr) return { ok: false, reason: "unreadable", table: "messages", err: msgErr };
  if (!msg || !(msg as any).thread_id) return { ok: false, reason: "not_visible" };

  const boundOn = await historyBoundEnabled(sc);
  const { data: member, error: memberErr } = await readMembership(sc, (msg as any).thread_id, userId, boundOn);
  if (memberErr) return { ok: false, reason: "unreadable", table: "message_thread_members", err: memberErr };
  if (!member || (member as any).left_at != null) return { ok: false, reason: "not_visible" };

  const visibleFrom = visibleFromOf(member as any, boundOn);
  if (!withinWindow((msg as any).created_at, visibleFrom, { senderId: (msg as any).sender_id, viewerId: userId })) {
    return { ok: false, reason: "not_visible" };
  }
  return { ok: true };
}

/**
 * Route guard. Returns true when the report may be filed; otherwise it has
 * already answered (404 or 503) and the caller just returns.
 */
export async function refuseUnlessReporterSees(
  sc: any,
  req: any,
  res: any,
  target: { type: string; id: string; userId: string },
): Promise<boolean> {
  let access: ReportTargetAccess;
  const page = pageOf(target.type);
  if (target.type === "message") access = await reporterCanSeeMessage(sc, target.userId, target.id);
  else if (target.type === "thread") access = await reporterCanSeeThread(sc, target.userId, target.id);
  else if (page) access = await page.sees(sc, target.userId, target.id);
  else return true;

  if (access.ok) return true;
  if (access.reason === "unreadable") {
    (req.log?.error ?? logger.error).call(
      req.log?.error ? req.log : logger,
      { err: access.err, table: access.table, targetType: target.type, targetId: target.id, userId: target.userId },
      `${access.table} read failed — refusing to file a report on an unchecked visibility read`,
    );
    sendError(res, "degraded_unavailable", `We could not check your access to this ${page?.name ?? "conversation"} right now. Please try again shortly.`);
    return false;
  }
  sendError(res, "not_found", page?.missing ?? (target.type === "message" ? "Message not found" : "Thread not found"));
  return false;
}

/**
 * What has a page of its own, with its own audience. Each asks the function that
 * its page asks, never a copy of the rule: whoever may open the thing may report
 * it, and for everybody else it is as missing as one that never was.
 *
 * The routes are read late: they import this file.
 */
interface ReportedPage {
  name: string;
  missing: string;
  sees: (sc: any, userId: string, id: string) => Promise<ReportTargetAccess>;
}

function pageOf(type: string): ReportedPage | null {
  switch (type) {
    case "story": return { name: "story", missing: "Story not found", sees: reporterCanSeeStory };
    case "highlight": return { name: "highlight", missing: "Highlight not found", sees: reporterCanSeeHighlight };
    case "memory": return { name: "memory", missing: "Memory not found", sees: reporterCanSeeMemory };
    case "shared_moment": return { name: "moment", missing: "Moment not found", sees: reporterCanSeeMoment };
    default: return null;
  }
}

const NOT_VISIBLE: ReportTargetAccess = { ok: false, reason: "not_visible" };
const unreadable = (table: string, err: unknown): ReportTargetAccess => ({ ok: false, reason: "unreadable", table, err });

/** GET /stories/:id. */
export async function reporterCanSeeStory(sc: any, userId: string, storyId: string): Promise<ReportTargetAccess> {
  const { readStoryFor } = await import("../routes/stories.js");
  const view = await readStoryFor(sc, userId, storyId);
  if (view.ok) return { ok: true };
  if (view.reason === "unreadable") return unreadable("stories", view.error);
  if (view.reason === "refused" && !view.access.allowed && view.access.reason === "undecidable") return unreadable("the audience of a story", view.access.error);
  return NOT_VISIBLE;
}

/** GET /highlights/:id. Its answer says which step refused, so a step that could not be read is told from a real no. */
export async function reporterCanSeeHighlight(sc: any, userId: string, highlightId: string): Promise<ReportTargetAccess> {
  const { decideHighlightViewAccess } = await import("../routes/highlights.js");
  const verdict = await decideHighlightViewAccess(sc, userId, highlightId);
  if (verdict.ok) return { ok: true };
  return verdict.reason.endsWith("unreadable") ? unreadable("highlights", `${verdict.reason}: ${verdict.message}`) : NOT_VISIBLE;
}

/** GET /memories/:id. A relationship that could not be read is a no there, logged by the rule itself, and so it is here. */
export async function reporterCanSeeMemory(sc: any, userId: string, memoryId: string): Promise<ReportTargetAccess> {
  const { canOpenMemory } = await import("../services/memory/memoryReadPolicy.js");
  const { data, error } = await sc.from("memories")
    .select("id, owner_id, state, visibility, allowed_user_ids, hidden_user_ids, trip_id")
    .eq("id", memoryId).neq("state", "deleted").maybeSingle();
  if (error) return unreadable("memories", error);
  return data && (await canOpenMemory(sc, data, userId)) ? { ok: true } : NOT_VISIBLE;
}

/** GET /shared-moments/:id and its preview. */
export async function reporterCanSeeMoment(sc: any, userId: string, momentId: string): Promise<ReportTargetAccess> {
  const { seesMoment } = await import("./places/sharedMoments.js");
  const seen = await seesMoment(sc, userId, momentId);
  if (seen.ok) return { ok: true };
  if (seen.reason === "missing") return NOT_VISIBLE;
  return seen.reason === "unreadable" ? unreadable(seen.table, seen.error) : unreadable("blocks", "the blocks could not be read");
}
