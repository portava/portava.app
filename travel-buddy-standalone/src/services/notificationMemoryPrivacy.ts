import type { AppNotification } from './notifications.ts';

export const MEMORY_TAG_NOTICE = 'trip.memory_tagged';
export const ACTIVITY_UPDATE_NOTICE = 'activity.inbox_update';

export function isMemoryTagNotice(value: { eventType?: string; event_type?: string }) {
  return value.eventType === MEMORY_TAG_NOTICE || value.event_type === MEMORY_TAG_NOTICE;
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
