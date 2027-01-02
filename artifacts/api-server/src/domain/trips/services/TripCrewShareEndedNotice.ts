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
import { sendTripPush } from "../policies/tripPush.js";

const logger = rootLogger.child({ service: "TripCrewShareEndedNotice" });

export type ShareEnd = "trip_over" | "nobody_left" | "list_not_changed" | "not_in_standing" | "late_stop";
/** Only the share is spoken of: the area that somebody lets the crew see without one is another matter. Who left is not said. */
const BODY: Record<ShareEnd, (trip: string) => string> = {
  trip_over: (trip) => `${trip} has ended, so your location share with the crew stopped early.`,
  nobody_left: (trip) => `Nobody you chose is on ${trip} any more, so your location share stopped early.`,
  list_not_changed: (trip) => `Somebody is no longer on ${trip} and your location share could not be updated, so it was stopped. You can share again.`,
  not_in_standing: (trip) => `Your location share with the crew of ${trip} stopped early.`,
  late_stop: (trip) => `A Stop that you pressed earlier arrived late and ended your location share with the crew of ${trip}. You can share again.`,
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
    const { data: trips, error } = await db.from("trips").select("id, title").in("id", [...new Set(rows.map((row) => row.trip_id))]);
    if (error) logger.warn({ err: error }, "share ended: the title of the trip could not be read; the notice goes without it");
    const titles = new Map(((trips as any[]) ?? []).map((trip) => [trip.id, trip.title])), notices = new NotificationService(db);
    const push = (await Promise.all(rows.map(async (row) => {
      const said = { title: "Your location sharing has ended", body: BODY[why](titles.get(row.trip_id) || "your trip"), actionUrl: `/trip/${row.trip_id}` };
      // The source is the share and not the trip: a notice about a trip is withheld from somebody whose place on it ended.
      const stored = await notices.createDetailed({ userId: row.user_id, eventType: "trip.live_share_ended", category: "trips", priority: "important",
        channels: ["in_app", "push"], ...said, sourceType: "trip_crew_share", sourceId: row.id, essential: true }).catch((err: unknown) => ({ row: null, refusal: "insert_failed" as const, err }));
      if (!stored.row && stored.refusal !== "duplicate") logger.error({ ...stored, tripId: row.trip_id }, "share ended: the notice was not stored");
      return stored.row || stored.refusal !== "duplicate" ? [{ row, said, noticeId: stored.row?.id }] : []; // the push goes also without the notice
    }))).flat();
    void pushAll(db, push);
  } catch (err) {
    logger.error({ err }, "share ended: the sharers could not be told");
  }
}

async function pushAll(db: SupabaseClient, push: Array<{ row: { user_id: string; trip_id: string }; said: { title: string; body: string; actionUrl: string }; noticeId?: string }>): Promise<void> {
  if (push.length === 0) return;
  try {
    const { data, error } = await db.from("profiles").select("id, expo_push_token").in("id", push.map(({ row }) => row.user_id));
    if (error) throw error;
    const tokens = new Map(((data as any[]) ?? []).map((profile) => [profile.id, profile.expo_push_token]));
    await Promise.all(push.map(({ row, said, noticeId }) => sendTripPush(db, { userId: row.user_id, tokens: [tokens.get(row.user_id)] }, {
      title: said.title, body: said.body, data: { type: "trip_share_ended", tripId: row.trip_id, actionUrl: said.actionUrl, ...(noticeId ? { notificationId: noticeId } : {}) },
    })));
  } catch (err) {
    logger.warn({ err }, "share ended: the push was not sent");
  }
}
