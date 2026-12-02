import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import { canReadMemoryTagNotices } from "./memoryTagNoticeVisibility.js";

export interface UnreadCounts {
  unreadCount: number;
  ordinaryUnreadCount: number;
  memoryTagUnreadCount: number;
}

export async function readUnreadNotificationCounts(db: SupabaseClient, userId: string, includeMemoryTags = true): Promise<UnreadCounts | null> {
  const now = new Date().toISOString();
  const countUnread = async (memoryTags: boolean): Promise<number | null> => {
    const rows = db.from('notifications').select('id', { count: 'exact', head: true })
      .eq('user_id', userId).is('read_at', null).is('dismissed_at', null)
      .or(`expires_at.is.null,expires_at.gt.${now}`);
    const { count, error } = await (memoryTags
      ? rows.eq('event_type', 'trip.memory_tagged')
      : rows.neq('event_type', 'trip.memory_tagged'));
    if (error || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      logger.error({ err: error, userId, memoryTags }, 'NotificationService.getUnreadCount: unread count unavailable');
      return null;
    }
    return count;
  };
  const [ordinaryUnreadCount, candidates] = await Promise.all([countUnread(false), includeMemoryTags ? countUnread(true) : 0]);
  if (ordinaryUnreadCount === null) return null;
  const memoryTagUnreadCount = candidates && await canReadMemoryTagNotices(db, userId) ? candidates : 0;
  return { unreadCount: ordinaryUnreadCount + memoryTagUnreadCount, ordinaryUnreadCount, memoryTagUnreadCount };
}
