import type { AppNotification } from './notifications.ts';

export const ACTIVITY_UPDATE_NOTICE = 'activity.inbox_update';
const PROTECTED_TYPES = new Set(['trip.memory_tagged', 'pulse.user_tagged', 'telegraph.mention']);

export function protectedTagEventType(value: { eventType?: string; event_type?: string }): string | null {
  for (const type of [value.eventType, value.event_type]) {
    if (type && PROTECTED_TYPES.has(type)) return type;
  }
  return null;
}

export const isProtectedTagNotice = (value: { eventType?: string; event_type?: string }) => protectedTagEventType(value) !== null;

export function tagNoticeViewer(value: { userId?: string; user_id?: string }): string | null {
  if (value.userId && value.user_id && value.userId !== value.user_id) return null;
  return value.userId || value.user_id || null;
}

/** A confirmed arrival may prompt the viewer to open Activity. Nothing from
 * the tag (source, actor, text or route) is copied to the toast. */
export function activityUpdate(viewer: string): AppNotification {
  return {
    id: 'activity-update', userId: viewer, category: 'trips', eventType: ACTIVITY_UPDATE_NOTICE,
    priority: 'normal', title: 'New activity', body: 'Open Activity Center to see your updates.',
    actionUrl: '/notifications', imageUrl: null, sourceType: null, sourceId: null, actorId: null,
    metadata: {}, privacyLevel: 'private', readAt: null, dismissedAt: null, expiresAt: null, createdAt: new Date().toISOString(),
  };
}
