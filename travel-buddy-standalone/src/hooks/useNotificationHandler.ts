/**
 * useNotificationHandler — wires up two notification-response paths:
 *
 *  1. Cold-start: app was killed; user tapped a push banner → app launches.
 *     getLastNotificationResponseAsync() captures the tap and routes immediately.
 *
 *  2. Live: app is foregrounded or backgrounded; user taps a banner.
 *     addNotificationResponseReceivedListener fires and routes.
 *
 * Routing priority:
 *   a. `data.actionUrl` — the canonical field used by NotificationTemplateService
 *   b. Legacy `data.screen` shim (availability → /trip/:id, meetup → /meetup/:id)
 *
 * Call this hook once inside a component that is always mounted (e.g. PushSetup
 * in the root layout). It is a no-op on web.
 */
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import type { NotificationResponse } from 'expo-notifications';
import { router } from 'expo-router';
import {
  getLastNotificationResponseAsync,
  addNotificationResponseReceivedListener,
} from '../lib/safeNotifications.ts';
import { isProtectedTagNotice } from '../services/notificationTagPrivacy.ts';
import { normalizeNotificationRoute } from '../lib/notificationRoute.ts';

type NotifData = Record<string, unknown> | null | undefined;

function resolveRoute(data: NotifData, title?: string | null): string | null {
  if (!data) return null;
  // Previously delivered banners can contain a Memory or conversation link.
  // Only the signed-in Activity Center reopens a protected notice.
  if (isProtectedTagNotice(data) || (data.screen === 'memory' && title === 'You were tagged in a Memory')) return '/notifications';

  if (typeof data.actionUrl === 'string' && data.actionUrl.length > 0) {
    return normalizeNotificationRoute(data.actionUrl);
  }

  if (data.screen === 'availability' && typeof data.tripId === 'string') {
    return `/trip/${data.tripId}`;
  }
  if (data.screen === 'meetup' && typeof data.meetupId === 'string') {
    return `/meetup/${data.meetupId}`;
  }

  return null;
}

function handleResponse(response: NotificationResponse): void {
  const data = response.notification.request.content.data as NotifData;
  const route = resolveRoute(data, response.notification.request.content.title);
  if (route) {
    router.push(route as any);
  }
}

export function useNotificationHandler(): void {
  // Hooks must be called unconditionally — platform guard is inside each effect.
  const coldStartHandled = useRef(false);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    if (coldStartHandled.current) return;
    coldStartHandled.current = true;

    getLastNotificationResponseAsync()
      .then((response) => {
        if (response) handleResponse(response);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = addNotificationResponseReceivedListener(handleResponse);
    return () => sub.remove();
  }, []);
}
