/**
 * Working a Rent-a-Buddy safety alert to its end.
 *
 * GET  /rent-a-buddy/admin/safety/events (rentABuddy.ts) lists the alerts. Here:
 * GET  /rent-a-buddy/admin/safety/events/count     open, urgent, being handled, held for more than an hour — numbers only
 * PATCH /rent-a-buddy/admin/safety/events/:eventId { action, note }
 *        take · release · resolve (needs a note) · reopen
 *
 * Two administrators at once. Every step stores FIRST who does it, when and why
 * (a row of rent_buddy_admin_actions), then writes the status, conditional on the
 * status it starts in (lib/rentBuddySafetyAlerts.ts SAFETY_ALERT_ACTIONS). So
 *  - of two people only one succeeds. The row of the other is removed; and because
 *    that can fail, a row counts only once it is marked after the status changed;
 *  - an alert that reads as taken always has the row of who took it, and closing
 *    one can check AFTER its own write whether a colleague took it in between.
 *    If so the close is undone: nobody closes an alert a colleague is working on.
 *
 * An administrator on the booking is told that the alert does not exist
 * (lib/adminOwnCases.ts).
 */
import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { isOwnCase, ownCasesOr500 } from "../lib/adminOwnCases.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { sendError } from "../lib/http.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import {
  ALERT_PEOPLE, SAFETY_ALERT_ACTIONS, SAFETY_ALERT_TARGET, SAFETY_ALERT_TIERS, SafetyAlertReadError,
  countAlertsHeldLong, countSafetyAlerts, holderOf, isContested, logSafetyAlertAccess, readAlertHistory, type SafetyAlertAction,
} from "../lib/rentBuddySafetyAlerts.js";
import { alertIsOpenAgain, alertLeftTheOpenList } from "../services/notifications/buddySafetyAlertNotifier.js";

const router: IRouter = Router();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NOTE_MAX = 2000;
const EVENTS = "rent_buddy_safety_events";
const CHANGED = "Another administrator changed this alert first. Refresh the list to see it as it is now.";
const HELD = "Another administrator is handling this alert. Put it back in the open list first if you want to take it over.";

function readFailed(req: any, res: any, err: unknown): void {
  if (!(err instanceof SafetyAlertReadError)) throw err;
  req.log?.error?.({ err: err.cause }, `safety alerts: ${err.message}`);
  sendError(res, "db_error", "The safety alerts could not be read. Nothing was changed.", { exposeDetail: true });
}

router.get("/rent-a-buddy/admin/safety/events/count", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const own = await ownCasesOr500(req, res, admin.sc, admin.userId, EVENTS, (q) => q.in("event_status", ["open", "reviewing"]));
  if (!own) return;
  try {
    const [open, urgent, reviewing, held_long] = await Promise.all([
      countSafetyAlerts(admin.sc, own, "open"), countSafetyAlerts(admin.sc, own, "open", SAFETY_ALERT_TIERS[0]),
      countSafetyAlerts(admin.sc, own, "reviewing"), countAlertsHeldLong(admin.sc, own),
    ]);
    res.json({ open, urgent, reviewing, held_long });
  } catch (err) { readFailed(req, res, err); }
}));

/** Several took it and nobody can say who did: no administrator is this holder. */
const CONTESTED = { id: "contested", admin_id: null };

/** Moves the status when it is still `from`: true, false when it is not, "unknown" when no answer says which. */
async function moveStatus(sc: any, eventId: string, from: string, to: string): Promise<{ moved: boolean | "unknown"; now?: unknown; error?: unknown }> {
  const { data, error } = await sc.from("rent_buddy_safety_events").update({ event_status: to }).eq("id", eventId).eq("event_status", from).select("id");
  if (!error && Array.isArray(data)) return { moved: data.length > 0 };
  const { data: now, error: readError } = await sc.from("rent_buddy_safety_events").select("event_status").eq("id", eventId).maybeSingle();
  return { moved: !readError && now?.event_status === from ? false : "unknown", now: now?.event_status, error: error ?? "not a row list" };
}

router.patch("/rent-a-buddy/admin/safety/events/:eventId", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc, userId: adminId } = admin;
  const { eventId } = req.params;
  const action = req.body?.action as SafetyAlertAction;
  const rawNote: unknown = req.body?.note;
  const note = typeof rawNote === "string" ? rawNote.trim() : "";
  if (!UUID.test(eventId)) return sendError(res, "not_found", "This alert does not exist.");
  if (typeof action !== "string" || !Object.hasOwn(SAFETY_ALERT_ACTIONS, action)) {
    return sendError(res, "invalid_payload", `action must be one of: ${Object.keys(SAFETY_ALERT_ACTIONS).join(", ")}.`);
  }
  if ((rawNote != null && typeof rawNote !== "string") || note.length > NOTE_MAX) {
    return sendError(res, "invalid_payload", `The note must be text of at most ${NOTE_MAX} characters.`);
  }
  if (action === "resolve" && !note) return sendError(res, "invalid_payload", "Say what was done before you close the alert.");
  const step = SAFETY_ALERT_ACTIONS[action];
  const loud = (why: object, message: string) => req.log?.error?.({ eventId, adminId, action, ...why }, `safety alert: ${message}`);
  const notChanged = () => sendError(res, "db_error", "The alert was not changed. Please try again.", { exposeDetail: true });

  const own = await ownCasesOr500(req, res, sc, adminId, EVENTS, (q) => q.eq("id", eventId)); // whatever its status is
  if (!own) return;
  try {
    const { data: event, error } = await sc.from("rent_buddy_safety_events")
      .select("id, booking_id, actor_user_id, target_user_id, event_status").eq("id", eventId).maybeSingle();
    if (error) throw new SafetyAlertReadError("the alert", error);
    if (!event || isOwnCase(event, own, ALERT_PEOPLE)) return sendError(res, "not_found", "This alert does not exist.");
    if (event.event_status !== step.from) return sendError(res, "conflict", CHANGED);
    const holder = async () => {
      const steps = (await readAlertHistory(sc, [eventId])).get(eventId) ?? [];
      return isContested(steps) ? CONTESTED : holderOf(steps);
    };
    const before = action === "resolve" ? await holder() : null;
    if (before && before.admin_id !== adminId) return sendError(res, "conflict", HELD);

    // 1. Who does it.
    const logId = randomUUID();
    const { error: logError } = await sc.from("rent_buddy_admin_actions").insert({
      id: logId, admin_id: adminId, target_type: SAFETY_ALERT_TARGET, target_id: eventId, action: step.logged, notes: note || null, details: { confirmed: false },
    });
    const twice = async (write: () => PromiseLike<{ error: unknown }>) => (await write()).error ? (await write()).error : null;
    const forgetRow = async () => {
      const deleteError = await twice(() => sc.from("rent_buddy_admin_actions").delete().eq("id", logId));
      if (deleteError) loud({ err: deleteError, logId }, "the log row of a step that did not happen could not be removed — it is not marked, so it does not count");
    };
    if (logError) {
      loud({ err: logError }, "the action could not be logged, so it was not done");
      await forgetRow(); // a lost answer can have stored it
      return notChanged();
    }

    // 2. The status.
    const first = await moveStatus(sc, eventId, step.from, step.to);
    if (first.error) loud({ err: first.error, moved: first.moved }, "the status could not be written");
    if (first.moved === "unknown") { // the log row stays: an alert that reads as taken must say by whom
      return sendError(res, "db_error", "It is not known whether the alert was changed. Refresh the list.", { exposeDetail: true });
    }
    if (!first.moved) {
      await forgetRow();
      return first.error ? notChanged() : sendError(res, "conflict", CHANGED);
    }

    // 3. Closing: did a colleague take it between the reading above and the write?
    if (action === "resolve") {
      let after: Awaited<ReturnType<typeof holder>> | "unknown" = "unknown";
      try { after = await holder(); } catch (err) { loud({ err: (err as any)?.cause ?? err }, "after closing, it could not be read who holds the alert"); }
      if (after === "unknown" || after?.id !== before?.id) {
        let undone = await moveStatus(sc, eventId, step.to, step.from);
        if (undone.error && undone.now !== step.from) undone = await moveStatus(sc, eventId, step.to, step.from);
        if (undone.moved === true || undone.now === step.from) {
          await forgetRow();
          return after === "unknown" ? notChanged() : sendError(res, "conflict", HELD);
        }
        if (undone.moved === false && !undone.error) return sendError(res, "conflict", CHANGED); // moved on already
        loud({ err: undone.error }, "the close could NOT BE UNDONE — the alert reads as closed although a colleague may be working on it");
        return sendError(res, "db_error", "The alert reads as closed, but another administrator may be handling it. Refresh the list and reopen it.", { exposeDetail: true });
      }
    }
    const unmarked = await twice(() => sc.from("rent_buddy_admin_actions").update({ details: { confirmed: true } }).eq("id", logId));
    if (unmarked) loud({ err: unmarked, logId }, "the step happened, but its log row could not be marked");
    if (step.to === "open") alertIsOpenAgain(sc, req.log, eventId);
    else if (step.from === "open") alertLeftTheOpenList(sc, req.log, eventId);
    await logSafetyAlertAccess(sc, req.log, adminId, [eventId], action);
    return res.json({ ok: true, event_status: step.to });
  } catch (err) { return readFailed(req, res, err); }
}));

export default router;
