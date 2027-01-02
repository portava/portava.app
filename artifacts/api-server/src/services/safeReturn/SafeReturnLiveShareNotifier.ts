/**
 * SafeReturnLiveShareNotifier — tells a trusted contact that a live share to
 * them has started, and links the notice to the recipient screen
 * (`app/safe-return/[shareId].tsx` on the client, via the template's actionUrl).
 *
 * WHY IT EXISTS (WP-04, TRUST-F10). `location.live_share_started` had a
 * template and no emitter: a share started, and the person it was for was never
 * told. The answer this returns is reported back to the sharer, so a share
 * whose contact was NOT told is never presented as one they were.
 *
 * What it will not do:
 *   - notify a contact who is not a Portava account (`recipient_not_on_portava`);
 *   - notify across a block in either direction (`blocked`) — fail closed, an
 *     unreadable blocks table is a block (lib/blockGuard);
 *   - bypass the notification privacy guard: the notice goes through
 *     NotificationService.create with `isLiveShare` and the sharer as sender,
 *     so push previews never carry an area; a hidden sharer's chosen share is
 *     still told (owner 2026-12-22, N50/N51); a refusal answers `suppressed`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isBlockedBetween } from "../../lib/blockGuard.js";
import { nameVisibilitySet, presentedName } from "../../lib/publicIdentity.js";
import { NotificationService, rowToDto, type CreateNotificationInput, type NotificationRow } from "../notifications/NotificationService.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import { logger } from "../../lib/logger.js";

export const LIVE_SHARE_NOTICE_EVENT_TYPE = "location.live_share_started";
export const LIVE_SHARE_NOTICE_SOURCE_TYPE = "safe_return_live_share";

export type LiveShareNoticeReason =
  | "recipient_not_on_portava"
  | "blocked"
  | "suppressed" | "notice_failed" | /** An earlier attempt stored the notice, and nothing shows what became of its push. The start route answers "not known". */ "previous_delivery_unknown";

export interface LiveShareNoticeInput {
  shareId: string;
  sharerId: string;
  recipientUserId: string | null;
  expiresAt: string | null;
}

async function sharerLabel(db: SupabaseClient, sharerId: string): Promise<string> {
  const { data, error } = await db.from("profiles").select("id, handle, name").eq("id", sharerId).maybeSingle();
  if (error) logger.warn({ err: error, sharerId }, "live-share notice: sharer profile unreadable, label degrades to 'Someone'"); if (error || !data) return "Someone";
  const allowed = await nameVisibilitySet(db, [sharerId]);
  const name = presentedName(data as any, allowed.has(sharerId));
  if (name) return name;
  const handle = (data as any).handle as string | null;
  return handle ? `@${handle}` : "Someone";
}

export async function notifyLiveShareRecipient(
  db: SupabaseClient,
  input: LiveShareNoticeInput,
): Promise<{ notified: boolean; reason?: LiveShareNoticeReason }> {
  const { shareId, sharerId, recipientUserId, expiresAt } = input;
  if (!recipientUserId) return { notified: false, reason: "recipient_not_on_portava" };
  if (await isBlockedBetween(db, sharerId, recipientUserId) && (await fetchBlockedSet(db, sharerId))?.has(recipientUserId) !== false) return { notified: false, reason: "blocked" }; // an unreadable list also says "blocked", so ask once more

  const actor = await sharerLabel(db, sharerId), attempt = randomUUID();
  const row = await storeNotice(db, { idempotentId: digestId(JSON.stringify([LIVE_SHARE_NOTICE_EVENT_TYPE, shareId, recipientUserId])),
    userId: recipientUserId,
    eventType: LIVE_SHARE_NOTICE_EVENT_TYPE,
    params: { actor, shareId },
    sourceType: LIVE_SHARE_NOTICE_SOURCE_TYPE,
    sourceId: shareId,
    actorId: sharerId,
    senderId: sharerId,
    isLiveShare: true,
    metadata: { shareId, attempt },
    ...(expiresAt ? { expiresAt } : {}),
  });
  if (typeof row === "string") return { notified: false, reason: row };
  // A retry found the notice of an earlier attempt. That attempt owns the push, and may have stopped before it: this
  // one never sends a second push, and says that the contact was told only if the push was decided.
  if (row.metadata.attempt !== attempt) {
    return await pushDecided(db, row.id) ? { notified: true } : { notified: false, reason: "previous_delivery_unknown" };
  }

  // The in-app row exists from here on; push is best-effort and never unsays it.
  try {
    await new NotificationRouter(db).route(row);
  } catch (err) {
    logger.warn({ err, shareId }, "live-share notice: push routing failed (in-app notice stands)");
  }
  return { notified: true };
}

import { fetchBlockedSet } from "../../lib/blocks.js";
import { randomUUID } from "node:crypto";
import { digestId } from "../notifications/buddySafetyAlertNotifier.js";

/**
 * Whether the router recorded what it did with the push of this notice. It writes one record for each outcome: sent,
 * waiting for a retry, failed, or not sent by the contact's own settings. No record, or none that can be read, is no proof.
 */
async function pushDecided(db: SupabaseClient, noticeId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from("notification_delivery_attempts").select("id")
      .eq("notification_id", noticeId).eq("channel", "push").limit(1);
    if (error) logger.warn({ err: error, noticeId }, "live-share notice: the push record of an earlier attempt is unreadable");
    return !error && Array.isArray(data) && data.length > 0;
  } catch (err) {
    logger.warn({ err, noticeId }, "live-share notice: the push record of an earlier attempt is unreadable");
    return false;
  }
}

/**
 * Stores the notice, and tries again when nothing was stored or the answer was lost: a share that replaced another one
 * is the contact's only open share, and this notice names it. Every try has the same id, so there is never a second
 * notice. "Already told" is also what an unreadable list of notices answers, so only the stored row itself counts.
 */
async function storeNotice(
  db: SupabaseClient,
  notice: CreateNotificationInput & { idempotentId: string },
): Promise<NotificationRow | "suppressed" | "notice_failed"> {
  for (const wait of [0, 100, 300]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      const made = await new NotificationService(db).createDetailed(notice);
      if (made.row) return made.row;
      if (made.refusal === "privacy_blocked") return "suppressed";
      const { data, error } = await db.from("notifications").select("*")
        .eq("id", notice.idempotentId).eq("user_id", notice.userId).maybeSingle();
      if (data && !error) return rowToDto(data);
    } catch (err) {
      logger.warn({ err, shareId: notice.sourceId }, "live-share notice: storing it failed");
    }
  }
  logger.error({ shareId: notice.sourceId }, "live-share notice: NOT stored, the contact was not told");
  return "notice_failed";
}

import { LIVE_SHARE_TEXT } from "../notifications/NotificationPrivacyGuard.js";
import { readCurrentGrant } from "./SafeReturnLiveShareService.js";

/**
 * What the stored notices of live shares say in the person's own list. A notice stops saying that sharing is on once the
 * share is over for them (owner, 27 December 2026): stopped, replaced, past its end, closed with its session, or taken
 * from the contact. The view decides it, so the notice and the screen behind it never disagree. An earlier server
 * stored "Live location active"; that text is left only while it is true. When it cannot be read, the notice says
 * neither. It keeps its place, its title and its link, because the screen may lead to a newer share.
 */
export async function withEndedLiveShares<T extends { eventType: string; sourceType: string | null; sourceId: string | null; body: string }>(
  db: SupabaseClient, viewerId: string, notices: T[],
): Promise<T[]> {
  const shareOf = (n: T) => (n.eventType === LIVE_SHARE_NOTICE_EVENT_TYPE && n.sourceType === LIVE_SHARE_NOTICE_SOURCE_TYPE ? n.sourceId : null);
  const ids = [...new Set(notices.map(shareOf).filter((id): id is string => !!id))];
  if (ids.length === 0) return notices;
  const grants = new Map(await Promise.all(ids.map(async (id) =>
    [id, await readCurrentGrant(db, id, viewerId).catch(() => ({ error: "unavailable" as const }))] as const)));
  return notices.map((n) => {
    const grant = grants.get(shareOf(n) ?? "");
    if (!grant || !("error" in grant)) return n;
    return { ...n, body: grant.error === "unavailable" ? LIVE_SHARE_TEXT : "This location share has ended." };
  });
}
