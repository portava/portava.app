import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import { canReadMemoryTagNotices, hasMentionNoticeWithdrawal, MENTION_NOTICE_TYPES } from "./memoryTagNoticeVisibility.js";

export interface UnreadCounts {
  unreadCount: number;
  ordinaryUnreadCount: number;
  /** Revocable tag notices. The original wire name is retained for existing clients. */
  memoryTagUnreadCount: number;
}

export async function readUnreadNotificationCounts(db: SupabaseClient, userId: string, includeMemoryTags = true): Promise<UnreadCounts | null> {
  const now = new Date().toISOString();
  const countUnread = async (group: "ordinary" | "memory" | "mentions"): Promise<number | null> => {
    const rows = db.from('notifications').select('id', { count: 'exact', head: true })
      .eq('user_id', userId).is('read_at', null).is('dismissed_at', null)
      .or(`expires_at.is.null,expires_at.gt.${now}`);
    const filtered = group === "ordinary"
      ? rows.neq('event_type', 'trip.memory_tagged').neq('event_type', 'pulse.user_tagged').neq('event_type', 'telegraph.mention')
      : group === "memory" ? rows.eq('event_type', 'trip.memory_tagged') : rows.in('event_type', MENTION_NOTICE_TYPES);
    const { count, error } = await filtered;
    if (error || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      logger.error({ err: error, userId, group }, 'NotificationService.getUnreadCount: unread count unavailable');
      return null;
    }
    return count;
  };
  const [ordinaryUnreadCount, memory, mentions] = await Promise.all([
    countUnread("ordinary"), includeMemoryTags ? countUnread("memory") : 0, includeMemoryTags ? countUnread("mentions") : 0,
  ]);
  if (ordinaryUnreadCount === null) return null;
  let memoryTagUnreadCount = 0;
  if ((memory || mentions) && await canReadMemoryTagNotices(db, userId)) {
    memoryTagUnreadCount = memory ?? 0;
    if (mentions && await hasMentionNoticeWithdrawal(db, userId)) memoryTagUnreadCount += mentions;
  }
  return { unreadCount: ordinaryUnreadCount + memoryTagUnreadCount, ordinaryUnreadCount, memoryTagUnreadCount };
}
