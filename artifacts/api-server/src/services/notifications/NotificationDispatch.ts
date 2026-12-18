import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveGateAccountRestriction } from "../../lib/accountStateGate.js";
import { readBlockExclusions, isExcluded } from "../../lib/exclusionSet.js";
import { readAcceptedTripIds } from "../../lib/http.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { NotificationPrivacyGuard } from "./NotificationPrivacyGuard.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { rowToDto, type CreateNotificationInput, type NotificationRow } from "./NotificationService.js";
import { RealtimeActivityService } from "./RealtimeActivityService.js";

const logger = rootLogger.child({ service: "NotificationDispatch" });
type Context = Pick<CreateNotificationInput, "senderId" | "tripId" | "isLiveShare">;

/** Sharing the same audience readers as the digest keeps delayed sends from
 * crossing a block or a withdrawn invitation. Unreadable facts defer the job. */
async function stillAllowed(db: SupabaseClient, notice: NotificationRow, context: Context): Promise<boolean> {
  const actors = new Set([notice.actorId, context.senderId].filter((id): id is string => !!id));
  const trips = new Set<string>();
  if (context.tripId && (notice.category === "trips" || notice.category === "plans")) trips.add(context.tripId);
  if (notice.sourceType === "trips") {
    if (!notice.sourceId) return false;
    trips.add(notice.sourceId);
  }
  const [account, blocks, membership] = await Promise.all([
    resolveGateAccountRestriction(db, notice.userId, new Date(), "current"),
    readBlockExclusions(db, notice.userId, { among: [...actors] }),
    readAcceptedTripIds(db, [...trips], notice.userId, { liveAudience: true }),
  ]);
  if (account.state !== "ok" || !blocks.ok || membership.unread.size) throw new Error("Audience unconfirmed");
  return account.restriction.kind === "none" && account.accountStatus === "active"
    && ![...actors].some(id => isExcluded(blocks, id))
    && [...trips].every(id => membership.accepted.has(id));
}

/** Internal /send only. Both immediate and recovered sends use the original
 * router and the same durable claim. A retry of a lost claim response is safe
 * only inside this invocation, before any delivery side effect. */
export async function dispatchStoredNotice(db: SupabaseClient, notice: NotificationRow, context: Context): Promise<void> {
  const claim = randomUUID();
  let started = false;
  try {
    await new NotificationRouter(db).route(notice, async () => {
      const allowed = await stillAllowed(db, notice, context);
      const safe = await new NotificationPrivacyGuard(db).sanitise(notice.title, notice.body, {
        recipientId: notice.userId, category: notice.category, eventType: notice.eventType,
        senderId: context.senderId, tripId: context.tripId, isLiveShare: context.isLiveShare, isPushPreview: true,
      });
      const args = {
        p_notification_id: notice.id, p_recipient_id: notice.userId, p_claim_id: claim, p_blocked: !allowed || safe.blocked,
      };
      // Only an unknown result permits one retry using the identical claim.
      // A negative acknowledgement is final, even on the first attempt.
      const claimOnce = async (): Promise<boolean | null> => {
        try {
          const { data, error } = await db.rpc("notification_dispatch_start", args);
          return !error && typeof data === "boolean" ? data : null;
        } catch {
          return null;
        }
      };
      const claimed = (await claimOnce()) ?? (await claimOnce());
      if (claimed === null) throw new Error("Unconfirmed dispatch claim");
      if (!claimed || !allowed || safe.blocked) return false;
      started = true;
      notice.title = safe.title;
      notice.body = safe.body;
      try { new RealtimeActivityService(db).emitCreated(notice); }
      catch { logger.warn("Activity stream emission failed"); }
      return true;
    });
    if (!started) return;
    // Channel-specific outcomes and transient push retries belong to the router.
    // A crash after claim leaves an uncertain row for reconciliation, never replay.
    const { error } = await db.from("notification_dispatch_pending").delete()
      .eq("notification_id", notice.id).eq("claim_id", claim);
    if (error) throw new Error("Unconfirmed dispatch cleanup");
  } catch {
    logger.warn({ started }, "Notification handoff unconfirmed");
  }
}

export async function recoverNotificationDispatches(db: SupabaseClient): Promise<void> {
  // One bounded join. In-flight sends can race this read without duplicating
  // a push. Never infer send intent from the absence of delivery receipts.
  const { data, error } = await db.from("notification_dispatch_pending")
    .select("notification_id,recipient_id,sender_id,trip_id,is_live_share,notice:notifications!inner(*)")
    .is("started_at", null).order("queued_at").order("notification_id").limit(20);
  if (error) throw new Error("Cannot read pending notification dispatches");
  await Promise.all((data ?? []).map(async (entry) => {
    const notice = rowToDto(entry.notice);
    if (notice.id !== entry.notification_id || notice.userId !== entry.recipient_id) {
      logger.warn("Notification recipient changed, withholding delivery");
      return;
    }
    await dispatchStoredNotice(db, notice, {
      senderId: entry.sender_id ?? undefined, tripId: entry.trip_id ?? undefined, isLiveShare: entry.is_live_share,
    });
  }));
}
