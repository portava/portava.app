/**
 * notifications.ts — typed client over the notifications API.
 *
 * Covers:
 *   - List notifications (paginated, filterable)
 *   - Unread count
 *   - Mark read / dismiss
 *   - Notification preferences (read + update)
 *   - Device registration (push token)
 */
import { fetchOwnedApi } from './ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { denyNotifications, notificationAccess } from './notificationEvents.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { tr } from '../i18n/index.ts'; import { inOurWords } from '../lib/errorCopy.ts';

function apiBase(): string { return process.env.EXPO_PUBLIC_API_BASE_URL ?? ''; }

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

async function apiFetch<T>(
  path: string,
  opts?: RequestInit,
): Promise<{ ok: boolean; data: T | null; message?: string }> {
  const base = apiBase();
  if (!base) return { ok: false, data: null, message: tr('ui.apiNotConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, message: tr('ui.notAuthenticated') };

  try {
    const res = await fetch(`${base}${path}`, {
      ...opts,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(opts?.headers ?? {}),
      },
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, data: null, message: (json as any)?.message ?? tr('ui.couldNotCompleteRequest') };
    return { ok: true, data: json as T };
  } catch (err: any) {
    return { ok: false, data: null, message: inOurWords(err?.message ?? tr('common.networkError')) };
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export type NotificationCategory =
  | 'plans' | 'trips' | 'telegraph' | 'safe_return' | 'location' | 'trip_crew'
  | 'compass' | 'pulse' | 'passport' | 'hidden_gems' | 'trust' | 'airport' | 'admin'
  | 'rent_buddy';

export type NotificationPriority = 'urgent' | 'important' | 'normal' | 'low';

export interface AppNotification {
  id: string;
  userId: string;
  category: NotificationCategory;
  eventType: string;
  priority: NotificationPriority;
  title: string;
  body: string;
  actionUrl: string | null;
  imageUrl: string | null;
  sourceType: string | null;
  sourceId: string | null;
  actorId: string | null;
  metadata: Record<string, unknown>;
  privacyLevel: string;
  readAt: string | null;
  dismissedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface NotificationPreferences {
  userId: string;
  pushEnabled: boolean;
  emailEnabled: boolean;
  inAppEnabled: boolean;
  digestsEnabled: boolean;
  safetyOverride: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  /** IANA timezone used to evaluate quiet hours; null → server-time fallback. */
  timezone?: string | null;
  messagePreviews: boolean;
  locationPreviews: boolean;
}

export interface CategoryPreference {
  category: NotificationCategory;
  inAppEnabled: boolean;
  pushEnabled: boolean;
  emailEnabled: boolean;
  digestEnabled: boolean;
}

// ── API calls ─────────────────────────────────────────────────────────────────

export interface ListNotificationsParams {
  category?: NotificationCategory;
  priority?: NotificationPriority;
  unread?: boolean;
  limit?: number;
  offset?: number;
  since?: string;
}

export function visibleNotification(item: AppNotification, viewer: string): boolean {
  return item?.userId === viewer && typeof item.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(item.id)
    && typeof item.title === 'string' && typeof item.body === 'string' && !item.dismissedAt
    && (item.expiresAt == null || Date.parse(item.expiresAt) > Date.now());
}

// Registration runs during auth bootstrap. Inbox reads and actions always need the observed viewer.
async function inboxRequest<T>(path: string, options: { method?: string; body?: object; isCurrent?: () => boolean } = {}) {
  const owner = captureMessagingOwnerRequest();
  const access = notificationAccess();
  if (!owner || access.denied?.isCurrent()) return null;
  try {
    const res = await fetchOwnedApi(path, { ...options, owner, isCurrent: () => access === notificationAccess() && options.isCurrent?.() !== false });
    if (res.status === 401 || res.status === 403) denyNotifications(owner);
    return res.ok ? await res.json() as T : null;
  } catch { return null; }
}

export async function listNotifications(
  params: ListNotificationsParams & { cursor?: string } = {},
): Promise<{ ok: boolean; data: { notifications: AppNotification[]; total: number; nextCursor?: string | null } | null; message?: string }> {
  const qs = new URLSearchParams();
  if (params.category) qs.set('category', params.category);
  if (params.priority) qs.set('priority', params.priority);
  if (params.unread)   qs.set('unread', 'true');
  if (params.limit)    qs.set('limit', String(params.limit));
  if (params.cursor) qs.set('cursor', params.cursor);
  else if (params.offset) qs.set('offset', String(params.offset));
  if (params.since)    qs.set('since', params.since);
  const q = qs.toString();
  const owner = captureMessagingOwnerRequest();
  const data = await inboxRequest<{notifications: AppNotification[]; total: number; nextCursor?: string | null}>(`/api/me/notifications${q ? `?${q}` : ''}`);
  if (!owner?.isCurrent() || !Array.isArray(data?.notifications) || !Number.isSafeInteger(data.total) || data.total < 0
      || data.notifications.some(item => item?.userId !== owner.ownerId)
      // Older servers omit nextCursor. Once a walk uses it, a missing or
      // repeated continuation could silently append page one after failover.
      || (params.cursor && (data.nextCursor === undefined || data.nextCursor === params.cursor))
      || (data.nextCursor != null && (typeof data.nextCursor !== 'string'
          || !/^[A-Za-z0-9_-]{1,256}$/.test(data.nextCursor) || !data.notifications.length))) {
    return { ok: false, data: null, message: tr('ui.couldNotLoadNotificationsTryAgain') };
  }
  return { ok: true, data: { ...data, notifications: data.notifications.filter(item => visibleNotification(item, owner.ownerId)) } };
}

export async function getUnreadNotificationCount(): Promise<number | null> {
  const data = await inboxRequest<{ unreadCount: number }>('/api/me/notifications/unread-count');
  return data && Number.isSafeInteger(data.unreadCount) && data.unreadCount >= 0 ? data.unreadCount : null;
}

async function updateNotification(id: string, action: 'read' | 'dismiss', isCurrent?: () => boolean) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return false;
  const data = await inboxRequest<{ok: boolean}>(`/api/me/notifications/${id}/${action}`, { method: 'POST', isCurrent });
  return data?.ok === true;
}

export function markNotificationRead(notificationId: string, isCurrent?: () => boolean) {
  return updateNotification(notificationId, 'read', isCurrent);
}

export async function markAllNotificationsRead(category?: NotificationCategory, isCurrent?: () => boolean): Promise<boolean> {
  const data = await inboxRequest<{marked: number}>('/api/me/notifications/read-all', {
    method: 'POST', isCurrent, body: category ? { category } : {},
  });
  return !!data && Number.isSafeInteger(data.marked) && data.marked >= 0;
}

export function dismissNotification(notificationId: string, isCurrent?: () => boolean) {
  return updateNotification(notificationId, 'dismiss', isCurrent);
}

export async function getNotificationPreferences(): Promise<{
  ok: boolean;
  data: { preferences: NotificationPreferences; categoryPreferences: CategoryPreference[] } | null;
  message?: string;
}> {
  const data = await inboxRequest<{preferences: NotificationPreferences; categoryPreferences: CategoryPreference[]}>('/api/me/notification-preferences');
  return { ok: !!data, data };
}

export async function updateNotificationPreferences(
  prefs: Partial<Omit<NotificationPreferences, 'userId'>> & {
    categoryPreferences?: Array<{
      category: NotificationCategory;
      inAppEnabled?: boolean;
      pushEnabled?: boolean;
      emailEnabled?: boolean;
      digestEnabled?: boolean;
    }>;
  },
  isCurrent?: () => boolean,
): Promise<{ ok: boolean; data: {ok: boolean; preferences: NotificationPreferences} | null; message?: string }> {
  const data = await inboxRequest<{ok: boolean; preferences: NotificationPreferences}>('/api/me/notification-preferences', {
    method: 'PUT', body: prefs, isCurrent,
  });
  return { ok: data?.ok === true, data };
}

export async function registerDevice(pushToken: string, platform: 'expo' | 'apns' | 'fcm' = 'expo'): Promise<boolean> {
  const res = await apiFetch('/api/me/devices', {
    method: 'POST',
    body: JSON.stringify({ pushToken, platform }),
  });
  return res.ok;
}

export async function unregisterDevice(deviceId: string): Promise<boolean> {
  const res = await apiFetch(`/api/me/devices/${deviceId}`, { method: 'DELETE' });
  return res.ok;
}

/** Get up to 5 most recent notifications for the bell popover. */
export async function getRecentNotifications(): Promise<AppNotification[]> {
  const res = await listNotifications({ limit: 5 });
  return res.ok ? (res.data?.notifications ?? []) : [];
}
