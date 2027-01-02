/**
 * The five notice switches of the Compass Preferences page, asked when a
 * notice is stored (NotificationService) and again when it is pushed or a push
 * is retried (CompassNotificationEngine). A switch governs its own kind only.
 *
 * "unreadable" is its own answer: the callers send nothing for it, and a push
 * retry waits instead of ending.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CHOICE_COLUMNS, NOTICE_KINDS, parseCompassChoices, type CompassChoices, type NoticeKind } from "./compassChoices.js";
import { readFlagState } from "./featureFlags.js";

/** No row, off or unreadable: nobody gets a notice that did not exist before. */
export const COMPASS_NOTICES_FLAG = "compass_personal_notices_enabled";
export const compassNoticesState = (db: SupabaseClient) => readFlagState(db, COMPASS_NOTICES_FLAG);

const NEW_NOTICE = "compass.notice.";
export const noticeEventType = (kind: NoticeKind): string => NEW_NOTICE + kind;
export const isNewCompassNotice = (eventType: unknown): boolean => typeof eventType === "string" && eventType.startsWith(NEW_NOTICE);

/** Older notices of the same kinds. They need no flag. */
const OLDER: ReadonlyMap<string, NoticeKind> = new Map([
  ["compass.recommendation", "new_recommendation"],
  ["hidden_gems.nearby_gem", "new_recommendation"],
  ["location.nearby_traveler", "nearby_traveler"],
  ["airport.traveler_nearby", "nearby_traveler"],
]);

export function noticeKindOf(eventType: unknown): NoticeKind | null {
  if (typeof eventType !== "string") return null;
  return NOTICE_KINDS.find((kind) => eventType === noticeEventType(kind)) ?? OLDER.get(eventType) ?? null;
}

export type NoticePermission = { ok: true; choices: CompassChoices } | { ok: false; why: "off" | "unreadable" };

/** Whether this person wants Compass to notify them at all, and what they chose. Never throws. */
export async function readNoticePermission(db: SupabaseClient, userId: string): Promise<NoticePermission> {
  try {
    const [row, settings] = await Promise.all([
      db.from("compass_user_preferences").select(`${CHOICE_COLUMNS}, compass_enabled`).eq("user_id", userId).maybeSingle(),
      db.from("compass_settings").select("allow_smart_notifications").eq("user_id", userId).maybeSingle(),
    ]);
    if (row.error || settings.error) return { ok: false, why: "unreadable" };
    const stored = row.data as unknown as Record<string, unknown> | null;
    if (stored?.compass_enabled === false || settings.data?.allow_smart_notifications === false) return { ok: false, why: "off" };
    return { ok: true, choices: parseCompassChoices(stored) };
  } catch {
    return { ok: false, why: "unreadable" };
  }
}

/** May a notice of this type go to this person now? A type outside the five kinds is not asked about. */
export async function noticeSwitch(db: SupabaseClient, userId: string, eventType: unknown): Promise<"allowed" | "off" | "unreadable"> {
  const kind = noticeKindOf(eventType);
  if (!kind) return "allowed";
  if (isNewCompassNotice(eventType)) {
    const flag = await compassNoticesState(db);
    if (flag !== "on") return flag === "unknown" ? "unreadable" : "off";
  }
  const permission = await readNoticePermission(db, userId);
  if (!permission.ok) return permission.why;
  return permission.choices.notices[kind] ? "allowed" : "off";
}
