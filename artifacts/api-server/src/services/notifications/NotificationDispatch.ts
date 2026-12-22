import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { NotificationPrivacyGuard } from "./NotificationPrivacyGuard.js";
import { noticeAudienceAllowed } from "./noticeAudience.js";
import { DispatchNotStarted, NotificationRouter } from "./NotificationRouter.js";
import { rowToDto, type CreateNotificationInput, type NotificationRow } from "./NotificationService.js";
import { RealtimeActivityService } from "./RealtimeActivityService.js";
import type { StartedDispatch } from "../../lib/pushRetryQueue.js";

const logger = rootLogger.child({ service: "NotificationDispatch" });
type Context = Pick<CreateNotificationInput, "senderId" | "tripId" | "isLiveShare">;

/** Sharing the same audience readers as the digest keeps delayed sends from
 * crossing a block or a withdrawn invitation. Unreadable facts defer the job. */
async function stillAllowed(db: SupabaseClient, notice: NotificationRow, context: Context): Promise<boolean> {
  return noticeAudienceAllowed(db, notice, context);
}

/** Internal /send only. Both immediate and recovered sends use the original
 * router and the same durable claim. A retry of a lost claim response is safe
 * only inside this invocation, before any delivery side effect. */
export async function dispatchStoredNotice(db: SupabaseClient, notice: NotificationRow, context: Context, stopping: () => boolean = () => false, claimIn?: StartedDispatch): Promise<void> {
  const claim = randomUUID();
  let started = false;
  try {
    const router = new NotificationRouter(db);
    await router.route(notice, async () => {
      // Nothing has been started while these two are read: a failure here is "not started" for certain (N3).
      let allowed: boolean; let safe: Awaited<ReturnType<NotificationPrivacyGuard["sanitise"]>>;
      try {
        allowed = await stillAllowed(db, notice, context);
        safe = await new NotificationPrivacyGuard(db).sanitise(notice.title, notice.body, {
          recipientId: notice.userId, category: notice.category, eventType: notice.eventType,
          senderId: context.senderId, tripId: context.tripId, isLiveShare: context.isLiveShare, isPushPreview: true,
        });
      } catch (err) { throw new DispatchNotStarted("the audience or the text could not be checked", { cause: err }); }
      const args = {
        p_notification_id: notice.id, p_recipient_id: notice.userId, p_claim_id: claim, p_blocked: !allowed || safe.blocked,
      };
      // Only an unknown result permits one retry using the identical claim.
      // A negative acknowledgement is final, even on the first attempt.
      // "refused": the database answered with an error of its own (an SQLSTATE or a PostgREST code). The call is one
      // transaction, so nothing was started. No answer at all stays unknown: it may have been stored.
      const claimOnce = async (): Promise<boolean | null | "refused"> => {
        try {
          const { data, error } = await db.rpc("notification_dispatch_start", args);
          if (error) return typeof (error as { code?: unknown }).code === "string" && /^([0-9A-Z]{5}|PGRST\d+)$/.test((error as { code: string }).code) ? "refused" : null;
          return typeof data === "boolean" ? data : null;
        } catch {
          return null;
        }
      };
      // A worker told to stop makes no new claim: the row stays unstarted for the next worker.
      if (stopping()) return false;
      const claimed = (await claimOnce()) ?? (await claimOnce());
      if (claimed === "refused") throw new DispatchNotStarted("the start call was refused by the database");
      if (claimed === null) throw new Error("Unconfirmed dispatch claim");
      if (!allowed || safe.blocked) {
        await router.recordPushRefused(notice, !allowed ? "refused at dispatch: the recipient may no longer get it" : "refused at dispatch: blocked by the privacy guard");
        return false;
      }
      if (!claimed) return false;
      started = true;
      notice.title = safe.title;
      notice.body = safe.body;
      try { new RealtimeActivityService(db).emitCreated(notice); }
      catch { logger.warn("Activity stream emission failed"); }
      return true;
    }, claimIn);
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

/**
 * The dispatch of a safety notice whose process ended under an early claim, carried out by the
 * retry worker that took the claim (PushRetryQueue.resumeEarlyClaim; the worker has already ruled
 * out a recorded outcome and another live claim). A handoff nobody started goes through its own
 * claim, as in the recovery pass, so the two cannot both send. With no handoff, or one the dead
 * dispatch had started, the other channels may be done: only the push is carried out, and a
 * started handoff is removed afterwards. Throws when the handoff cannot be read: nothing is sent
 * blind, and the worker puts the claim back.
 */
export async function carryOutDispatch(db: SupabaseClient, notice: NotificationRow, claim: StartedDispatch, stopping: () => boolean = () => false, nowMs: number = Date.now()): Promise<void> {
  const handoff = await db.from("notification_dispatch_pending").select("notification_id, sender_id, trip_id, is_live_share, started_at").eq("notification_id", notice.id).limit(1);
  if (handoff.error || !Array.isArray(handoff.data)) throw new Error("Cannot read the handoff of an early claim");
  const handed = handoff.data[0] as { sender_id?: string | null; trip_id?: string | null; is_live_share?: boolean; started_at?: string | null } | undefined;
  const context = { senderId: handed?.sender_id ?? undefined, tripId: handed?.trip_id ?? undefined, isLiveShare: handed?.is_live_share ?? undefined };
  if (handed && !handed.started_at) { await dispatchStoredNotice(db, notice, context, stopping, claim); return; }
  // Independent tests of 2026-12-22, N4: a handoff started less than the stale-claim time ago is not a dead dispatch's.
  // A recovery dispatch that began after this worker read the other claims has it, and both used to send. Thrown: the
  // worker puts the claim back and looks again.
  if (handed?.started_at && nowMs - Date.parse(handed.started_at) < HANDOFF_LIVE_MS) throw new Error("The handoff of an early claim was started moments ago; its dispatch may be running");
  await new NotificationRouter(db).resumePush(notice, claim, handed ? context : null);
  if (handed) {
    const { error } = await db.from("notification_dispatch_pending").delete().eq("notification_id", notice.id).not("started_at", "is", null);
    if (error) logger.warn("A resumed dispatch could not remove its started handoff; it stays for reconciliation");
  }
}

/** A started handoff younger than this may belong to a running dispatch (the retry queue's stale-claim time). */
const HANDOFF_LIVE_MS = 2 * 60_000;

/** Notices one recovery pass hands to the router at most. The pass did this before; it is unchanged. */
export const RECOVERY_PASS_SENDS = 20;
/** Waiting rows one recovery pass reads at most while it looks past rows it may not send. */
export const RECOVERY_PASS_READS = 500;

export async function recoverNotificationDispatches(db: SupabaseClient, stopping: () => boolean = () => false): Promise<void> {
  // One bounded join per page. In-flight sends can race this read without duplicating
  // a push. Never infer send intent from the absence of delivery receipts.
  //
  // A row whose recipient no longer matches its notice is withheld and stays unstarted. The pass
  // used to read only the 20 oldest rows, so 20 such rows held back every notice behind them,
  // safety notices included, for good. It now reads on past withheld rows, in the same order and
  // by key (never by offset: rows leave this list while it is read), until it has handed over as
  // many notices as before or has read RECOVERY_PASS_READS rows. A page with no withheld row
  // ends the pass as before.
  let after: { queuedAt: string; id: string } | null = null;
  let handed = 0, read = 0, withheld = 0;
  while (handed < RECOVERY_PASS_SENDS && read < RECOVERY_PASS_READS && !stopping()) {
    let query = db.from("notification_dispatch_pending")
      .select("notification_id,recipient_id,sender_id,trip_id,is_live_share,queued_at,notice:notifications!inner(*)")
      .is("started_at", null);
    if (after) query = query.or(`queued_at.gt."${after.queuedAt}",and(queued_at.eq."${after.queuedAt}",notification_id.gt.${after.id})`);
    const { data, error } = await query.order("queued_at").order("notification_id").limit(RECOVERY_PASS_SENDS);
    if (error) throw new Error("Cannot read pending notification dispatches");
    const page = (data ?? []) as Array<Record<string, any>>;
    if (page.length === 0) break;
    read += page.length;
    const sendable: Array<{ entry: Record<string, any>; notice: NotificationRow }> = [];
    for (const entry of page) {
      const notice = rowToDto(entry.notice);
      if (notice.id !== entry.notification_id || notice.userId !== entry.recipient_id) {
        logger.warn("Notification recipient changed, withholding delivery");
        withheld++;
        continue;
      }
      sendable.push({ entry, notice });
    }
    const take = sendable.slice(0, RECOVERY_PASS_SENDS - handed);
    handed += take.length;
    await Promise.all(take.map(({ entry, notice }) => dispatchStoredNotice(db, notice, {
      senderId: entry.sender_id ?? undefined, tripId: entry.trip_id ?? undefined, isLiveShare: entry.is_live_share,
    }, stopping)));
    const last = page[page.length - 1]!;
    if (page.length < RECOVERY_PASS_SENDS || sendable.length === page.length
      || typeof last.queued_at !== "string" || typeof last.notification_id !== "string") break;
    after = { queuedAt: last.queued_at, id: last.notification_id };
  }
  if (withheld > 0 && read >= RECOVERY_PASS_READS && handed < RECOVERY_PASS_SENDS) {
    // More withheld rows than one pass reads: what waits behind them is not reached. Somebody must look.
    logger.error({ withheld, read }, "Notification recovery: ALARM — so many withheld handoff rows that the pass cannot read past them; notices behind them are not sent");
  }
}
