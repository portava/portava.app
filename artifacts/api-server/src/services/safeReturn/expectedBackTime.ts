/**
 * The "expected back by" time in a Safe Return alert (review of 2026-12-19, repair 3).
 *
 * The four alerts used `toLocaleTimeString([])`: the SERVER's time zone, with no zone named.
 * A timer that ended at 22:30 in Da Nang read "expected back by 03:30 PM" from a server in
 * UTC, and the contact misjudged by seven hours how long the person had been missing.
 *
 * Now: the traveller's own stored time zone (notification_preferences.timezone, the one zone
 * this system stores for a person; an IANA name), with the zone named in the text. When none
 * is stored, cannot be read, or is not a zone the runtime knows, the time is written in UTC and
 * says so. The language is the reader's, so the text does not depend on the server's settings either.
 */
import { logger } from "../../lib/logger.js"; import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js"; import { noticeDate } from "../notifications/noticeLanguage.js";
import type { SupabaseClient } from "@supabase/supabase-js";

export const NO_TIMER_TIME = tr(SOURCE_LOCALE, "safety.aScheduledTime");

/** "10:30 PM GMT+7" in the given zone, or "03:30 PM UTC" when no usable zone is given, as the reader's language writes a time. */
export function expectedBackTime(timerEndAt: string | null | undefined, timeZone: string | null | undefined, locale: ServerLocale = SOURCE_LOCALE): string {
  if (!timerEndAt) return tr(locale, "safety.aScheduledTime");
  const at = new Date(timerEndAt);
  if (!Number.isFinite(at.getTime())) return tr(locale, "safety.aScheduledTime");
  const inZone = (zone: string): string => noticeDate(locale, at, { hour: "2-digit", minute: "2-digit", timeZone: zone, timeZoneName: "short" });
  if (typeof timeZone === "string" && timeZone.trim() !== "") {
    try { return inZone(timeZone.trim()); } catch { /* not a zone this runtime knows: UTC below */ }
  }
  return inZone("UTC");
}

/** The traveller's stored time zone, or null when there is none or it cannot be read (the text then says UTC). Never throws. */
export async function travellerTimeZone(db: SupabaseClient, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  try {
    const { data, error } = await db.from("notification_preferences").select("timezone").eq("user_id", userId).maybeSingle();
    if (error) {
      logger.warn({ code: error.code, fallback: "UTC" }, "Safe Return timezone lookup failed");
      return null;
    }
    const zone = (data as { timezone?: unknown } | null)?.timezone;
    return typeof zone === "string" && zone.trim() !== "" ? zone : null;
  } catch (err) {
    logger.warn({ reason: err instanceof Error ? err.name : "unknown", fallback: "UTC" }, "Safe Return timezone lookup rejected");
    return null;
  }
}
