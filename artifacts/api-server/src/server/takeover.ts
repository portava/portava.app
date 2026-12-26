/**
 * What the takeover of a trip (routes/tripTakeover.ts) and of an event (routes/eventTakeover.ts) have in common: an
 * administrator asks somebody who is part of it, on record and with a reason, and only that person can say yes.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sendError } from "../lib/http.js";
import { logger } from "../lib/logger.js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { NotificationService, type CreateNotificationInput } from "../services/notifications/NotificationService.js";

export const id = z.string().uuid();
export const reason = z.string().trim().min(3).max(500);
/** `command` is the id of the question, so that the same request sent twice asks once. */
export const ask = z.object({ successor: id, reason, command: id }).strict();
/** The lists are read fifty at a time. The database gives one more when there are others. */
export const PAGE = 50;

/** The database does not have this yet. Nothing was written. */
const NOT_INSTALLED = new Set(["SCHEMA_MISSING", "PGRST202", "42883"]);
export const notInstalled = (error: { code?: string } | null): boolean => NOT_INSTALLED.has(String(error?.code ?? ""));
export const unread = (res: Response): void => sendError(res, "degraded_unavailable", "This could not be read right now. Please try again shortly.");

/** On record first. False: it could not be, it has been answered, and nothing may be carried out. */
export async function onRecord(sc: SupabaseClient, res: Response, adminId: string, about: { type: "trip" | "event"; id: string }, what: string): Promise<boolean> {
  const { error } = await sc.from("admin_access_log").insert({
    admin_id: adminId, record_type: about.type, record_id: about.id, action_taken: "expand", reason: what, timestamp: new Date().toISOString(),
  });
  if (!error) return true;
  logger.error({ err: error, about }, "takeover: not carried out, because it could not be put on record");
  sendError(res, "degraded_unavailable", "This could not be put on record, so nothing was changed. Please try again shortly.");
  return false;
}

/** Stored together with its push, where the database has that, so a push that fails is tried again. The question stands also without the notice, and the answer says that nobody was told. */
export async function tell(sc: SupabaseClient, notice: CreateNotificationInput): Promise<boolean> {
  const about = { eventType: notice.eventType, sourceId: notice.sourceId };
  try {
    const made = await new NotificationService(sc).createDetailed(notice, "send");
    if (made.row) { if (made.dispatchQueued) await dispatchStoredNotice(sc, made.row, {}); return true; }
    if (made.refusal === "duplicate") return true;
    logger.warn({ ...about, refusal: made.refusal }, "takeover: the person who is asked was not told");
  } catch (err) { logger.warn({ err, ...about }, "takeover: the person who is asked was not told"); }
  return false;
}
