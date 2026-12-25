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
 *   b. Existing local event, Layover and trip reminder payloads
 *   c. Legacy `data.screen` shim (availability → /trip/:id, meetup → /meetup/:id)
 *
 * Call this hook once inside a component that is always mounted (e.g. PushSetup
 * in the root layout). It is a no-op on web.
 */
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import type { NotificationResponse } from 'expo-notifications';
import { router } from 'expo-router';
import {
  ALERT_ACCOUNT,
  getLastNotificationResponseAsync,
  addNotificationResponseReceivedListener,
} from '../lib/safeNotifications.ts';
import { useSession } from '../context/SessionContext.tsx';
import { normalizeNotificationRoute } from '../lib/notificationRoute.ts';
import { featuredEntryRoute } from '../lib/featuredPermissionEntry.ts'; import { lastOpenedTap, noteOpenedTap } from '../i18n/ownRestart.ts';

type NotifData = Record<string, unknown> | null | undefined;

const safeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);

function resolveRoute(data: NotifData): string | null {
  if (!data) return null;
  // A Featured permission notice opens the viewer's decision card. Push data
  // names a notice; it never carries the authority to act on it.
  const featured = featuredEntryRoute({ eventType: data.eventType, notificationId: data.notificationId, actionUrl: data.actionUrl });
  if (featured) return featured;
  // A rejected canonical path must not fall through to an alternate destination.
  if (data.actionUrl != null) {
    if (typeof data.actionUrl !== 'string') return null;
    return normalizeNotificationRoute(data.actionUrl);
  }

  // Previously scheduled local alerts cannot be rewritten. Only the two
  // local schedulers below used "url", each with a single resource ID.
  if (typeof data.url === 'string' && /^\/(?:event|layover)\/[A-Za-z0-9_-]+$/.test(data.url)) {
    return normalizeNotificationRoute(data.url);
  }
  if (safeId(data.tripReminderId) && safeId(data.tripId)) return `/trip/${data.tripId}`;
  if (data.screen === 'availability' && safeId(data.tripId)) return `/trip/${data.tripId}`;
  if (data.screen === 'meetup' && safeId(data.meetupId)) return `/meetup/${data.meetupId}`;
  return null;
}

export function useNotificationHandler(): void {
  const { userId, sessionRevision, loading } = useSession();
  const startup = useRef<{ account: string; handled: boolean } | null>(null);
  // The opened tap (lastOpenedTap, below) outlives this hook, which unmounts while an account signs in.

  useEffect(() => {
    if (Platform.OS === 'web' || loading) return;
    const account = JSON.stringify([userId, sessionRevision]);
    let mounted = true;
    const initial = startup.current ??= { account, handled: false };
    function open(response: NotificationResponse) {
      if (!mounted) return;
      const { request, date } = response.notification;
      // An alert that somebody else had set on this phone, still lying among the phone's notifications.
      const owner = request.content.data?.[ALERT_ACCOUNT];
      if (userId && typeof owner === 'string' && owner !== userId) return;
      const route = resolveRoute(request.content.data);
      if (!route) return;
      // The native listener and launch lookup can deliver the same tap.
      // Repeating alerts reuse an identifier, so include the delivery time.
      const key = request.identifier ? JSON.stringify([request.identifier, date, response.actionIdentifier]) : null;
      const last = lastOpenedTap(); if (key && key === last?.key && (last.signedIn || !userId)) return;
      noteOpenedTap({ key, signedIn: Boolean(userId) });
      router.push(route as never);
    }
    const sub = addNotificationResponseReceivedListener(response => {
      if (!mounted) return;
      initial.handled = true;
      open(response);
    });
    if (initial.account !== account) initial.handled = true;
    if (!initial.handled) {
      void getLastNotificationResponseAsync().then(response => {
        if (!mounted || initial.handled) return;
        initial.handled = true;
        if (response) open(response);
      }).catch(() => {});
    }
    return () => { mounted = false; sub.remove(); };
  }, [loading, userId, sessionRevision]);
}

/**
 * lastOpenedTap: the tap opened last, and whether somebody was signed in. The native "last response" is
 * never cleared, so without this the next account would open it again. A tap
 * opened while signed out opens once more after sign-in. It is kept in
 * ownRestart.ts, because Android gives the tap once more after a restart for another language.
 */
