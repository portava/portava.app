/**
 * Tells somebody that their live share on a trip was ended by something other than their own Stop or its time: the trip
 * was ended, or nobody they had chosen is left. They may be on their way home and count on being seen until the end they
 * were told, so there is a notice that stays in the app, and a push.
 *
 * It never throws. What ended the share is done, whether or not this works.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { NotificationService } from "../../../services/notifications/NotificationService.js";
import { withAccountStanding } from "../../../services/airport/LayoverPrivacyGuard.js";
import { sendTripPush } from "../policies/tripPush.js"; import { noticeLocales, type LocalText } from "../../../services/notifications/noticeLanguage.js"; import { tr, type MessageKey, type ServerLocale } from "../../../i18n/index.js";

const logger = rootLogger.child({ service: "TripCrewShareEndedNotice" });

export type ShareEnd = "trip_over" | "nobody_left" | "list_not_changed" | "not_in_standing" | "late_stop";
/** Only the share is spoken of: the area that somebody lets the crew see without one is another matter. Who left is not said. */
const BODY: Record<ShareEnd, MessageKey> = {
  trip_over: "tripNotices.shareEnded_trip_over",
  nobody_left: "tripNotices.shareEnded_nobody_left",
  list_not_changed: "tripNotices.shareEnded_list_not_changed",
  not_in_standing: "tripNotices.shareEnded_not_in_standing",
  late_stop: "tripNotices.shareEnded_late_stop",
};

/** What a write that ends shares has to give back for this. */
export const ENDED_SHARE = "id, trip_id, user_id, expires_at";

/**
 * `ended`: the shares that ran and were really ended, so that a repeated ending tells nobody twice. One whose time was
 * over already did not stop early, and an account that has ended is told nothing. If that cannot be read, the person is told.
 */
export async function tellSharersOfEnd(db: SupabaseClient, ended: Array<{ id: string; trip_id: string; user_id: string; expires_at: string }>, why: ShareEnd, nowMs: number = Date.now()): Promise<void> {
  const early = ended.filter((row) => !(Date.parse(row.expires_at) <= nowMs));
  if (early.length === 0) return;
  try {
    const standing = await withAccountStanding(db, [...new Set(early.map((row) => row.user_id))], []);
    const rows = standing.kind === "degraded" ? early : early.filter((row) => standing.value.allowed.includes(row.user_id));
    const languages = noticeLocales(db, rows.map((row) => row.user_id)), { data: trips, error } = await db.from("trips").select("id, title").in("id", [...new Set(rows.map((row) => row.trip_id))]);
    if (error) logger.warn({ err: error }, "share ended: the title of the trip could not be read; the notice goes without it");
    const titles = new Map(((trips as any[]) ?? []).map((trip) => [trip.id, trip.title])), notices = new NotificationService(db), locales = await languages;
    const push = (await Promise.all(rows.map(async (row) => {
      const locale = locales.get(row.user_id), said: Said = { title: (l) => tr(l, "tripNotices.shareEndedTitle"), body: (l) => tr(l, BODY[why], { trip: titles.get(row.trip_id) || tr(l, "tripNotices.yourTrip") }), actionUrl: `/trip/${row.trip_id}` };
      // The source is the share and not the trip: a notice about a trip is withheld from somebody whose place on it ended.
      const stored = await notices.createDetailed({ userId: row.user_id, locale, eventType: "trip.live_share_ended", category: "trips", priority: "important",
        channels: ["in_app", "push"], ...said, sourceType: "trip_crew_share", sourceId: row.id, essential: true }).catch((err: unknown) => ({ row: null, refusal: "insert_failed" as const, err }));
      if (!stored.row && stored.refusal !== "duplicate") logger.error({ ...stored, tripId: row.trip_id }, "share ended: the notice was not stored");
      return stored.row || stored.refusal !== "duplicate" ? [{ row, said, locale, noticeId: stored.row?.id }] : []; // the push goes also without the notice
    }))).flat();
    void pushAll(db, push);
  } catch (err) {
    logger.error({ err }, "share ended: the sharers could not be told");
  }
}

type Said = { title: LocalText; body: LocalText; actionUrl: string }; async function pushAll(db: SupabaseClient, push: Array<{ row: { user_id: string; trip_id: string }; said: Said; locale?: ServerLocale; noticeId?: string }>): Promise<void> {
  if (push.length === 0) return;
  try {
    const { data, error } = await db.from("profiles").select("id, expo_push_token").in("id", push.map(({ row }) => row.user_id));
    if (error) throw error;
    const tokens = new Map(((data as any[]) ?? []).map((profile) => [profile.id, profile.expo_push_token]));
    await Promise.all(push.map(({ row, said, locale, noticeId }) => sendTripPush(db, { userId: row.user_id, tokens: [tokens.get(row.user_id)], locale }, {
      title: said.title, body: said.body, data: { type: "trip_share_ended", tripId: row.trip_id, actionUrl: said.actionUrl, ...(noticeId ? { notificationId: noticeId } : {}) },
    })));
  } catch (err) {
    logger.warn({ err }, "share ended: the push was not sent");
  }
}
