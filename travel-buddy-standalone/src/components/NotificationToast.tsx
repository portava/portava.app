/**
 * NotificationToast
 *
 * In-app toast banner that fires when a new notification arrives via the
 * polling refresh. Priority determines display duration and style.
 *
 * Safety-priority toasts use a distinct but non-alarming style.
 * Banner text always uses the privacy-guarded title/body from the notification
 * record — never raw metadata.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated, Platform, Pressable, StyleSheet, Text, View,
} from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import {
  Bell, BookOpen, CalendarDays, CircleAlert, Compass, Gem, Globe, MapPin, MessageCircle, Mountain, Plane, ShieldCheck, Star, Users, X,
  type LucideIcon,
} from 'lucide-react-native';
import { space } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { TicketShape } from './ui/Ticket.tsx';
import { useReducedMotionSetting } from '../features/wall/hooks/useReducedMotionSetting.ts';
import { useNotificationScope, useNotificationState } from '../hooks/useNotificationScope.ts';
import { subscribeNotificationChanges } from '../services/notificationEvents.ts';
import { normalizeNotificationRoute } from '../lib/notificationRoute.ts';
import { featuredEntryRoute } from '../lib/featuredPermissionEntry.ts';
import { visibleNotification, type AppNotification } from '../services/notifications.ts';

const DISPLAY_DURATIONS: Record<string, number> = {
  urgent:    8000,
  important: 6000,
  normal:    4000,
  low:       3000,
};

/** An urgent one stands on ink: it is told apart at a glance, and does not shout. */
const PRIORITY_STYLES: Record<string, { bg: string; title: string; body: string }> = {
  urgent:    { bg: brand.ink, title: brand.paper, body: brand.onInk },
  important: { bg: brand.tint, title: brand.ink, body: brand.ink },
  normal:    { bg: brand.paper, title: brand.ink, body: brand.secondary },
  low:       { bg: brand.paper, title: brand.ink, body: brand.secondary },
};

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  plans:       CalendarDays,
  trips:       Plane,
  telegraph:   MessageCircle,
  safe_return: ShieldCheck,
  location:    MapPin,
  trip_crew:   Users,
  compass:     Compass,
  pulse:       Globe,
  passport:    BookOpen,
  hidden_gems: Gem,
  trust:       Star,
  airport:     Mountain,
  admin:       CircleAlert,
};

interface ToastItem {
  id: string;
  notification: AppNotification;
}

function SingleToast({
  notification,
  onDismiss, isCurrent,
}: { notification: AppNotification; onDismiss: () => void; isCurrent: () => boolean }) {
  const insets = useSafeAreaInsets();
  const translateY = useRef(new Animated.Value(-120)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null), still = useReducedMotionSetting();

  const dismiss = useCallback(() => {
    Animated.parallel([
      Animated.timing(translateY, { toValue: -120, duration: 250, useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 0, duration: 250, useNativeDriver: true }),
    ]).start(onDismiss);
  }, [translateY, opacity, onDismiss]);

  useEffect(() => {
    Animated.parallel([
      Animated.spring(translateY, { toValue: 0, tension: 120, friction: 10, useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
    ]).start();

    const duration = DISPLAY_DURATIONS[notification.priority] ?? 4000;
    const untilExpiry = notification.expiresAt ? Date.parse(notification.expiresAt) - Date.now() : Infinity;
    timerRef.current = untilExpiry <= duration ? setTimeout(onDismiss, untilExpiry) : setTimeout(dismiss, duration);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, []);

  const style = PRIORITY_STYLES[notification.priority] ?? PRIORITY_STYLES.normal;
  const Icon = CATEGORY_ICONS[notification.category] ?? Bell;

  const handlePress = useCallback(() => {
    if (!isCurrent()) return;
    dismiss();
    const target = featuredEntryRoute(notification) ?? normalizeNotificationRoute(notification.actionUrl);
    if (target) router.push(target as never);
  }, [notification, dismiss, isCurrent]);

  return (
    <Animated.View
      style={[
        styles.toast,
        {
          top: insets.top + space.md,
          backgroundColor: style.bg,
          // With less motion asked for it only fades.
          transform: still ? undefined : [{ translateY }],
          opacity,
        },
      ]}
    >
      <View style={styles.toastInner}>
        <Pressable accessible style={styles.content} accessibilityRole="button" onPress={handlePress}>
          <View style={styles.mark}>
            <View style={StyleSheet.absoluteFill}><TicketShape width={50} height={36} tilted /></View>
            <View><Icon size={21} color={brand.ink} strokeWidth={2.2} /></View>
          </View>
          <View style={styles.words}>
            <Text style={[styles.toastTitle, { color: style.title }]} numberOfLines={1}>
              {notification.title}
            </Text>
            <Text style={[styles.toastBody, { color: style.body }]} numberOfLines={2}>{notification.body}</Text>
          </View>
        </Pressable>
        <Pressable accessible accessibilityRole="button" accessibilityLabel={`Dismiss notification: ${notification.title}`} style={styles.closeBtn} onPress={dismiss}>
          <X size={18} color={style.title} strokeWidth={2.3} />
        </Pressable>
      </View>
    </Animated.View>
  );
}

// ── ToastQueue: manages up to 2 concurrent toasts ─────────────────────────────

const EMPTY_TOASTS: ToastItem[] = [];
let globalShowToast: ((notification: AppNotification) => void) | null = null;

export function showNotificationToast(notification: AppNotification) {
  // The provider lives at the root. Do not keep a private banner alive between mounts.
  globalShowToast?.(notification);
}

export function NotificationToastProvider({ children }: { children: React.ReactNode }) {
  const scope = useNotificationScope();
  const [toasts, update] = useNotificationState(scope, EMPTY_TOASTS);
  const active = useRef(toasts);
  active.current = toasts;
  const show = useCallback((notification: AppNotification) => {
    if (!scope.isCurrent() || !visibleNotification(notification, scope.owner!.ownerId)) return;
    const id = notification.id;
    update(prev => [...prev.filter(t => t.id !== id).slice(-1), { id, notification }]);
  }, [scope, update]);
  const dismiss = useCallback((id: string) => {
    update(prev => prev.filter(t => t.id !== id));
  }, [update]);
  useEffect(() => {
    globalShowToast = show;
    const stop = subscribeNotificationChanges(change => {
      if (change.id && change.kind !== 'refresh') dismiss(change.id);
    });
    return () => { stop(); if (globalShowToast === show) globalShowToast = null; };
  }, [show, dismiss]);

  const banners = toasts.map(item => (
    <SingleToast
      key={item.id}
      notification={item.notification}
      isCurrent={() => scope.isCurrent() && active.current.includes(item)
        && visibleNotification(item.notification, scope.owner!.ownerId)}
      onDismiss={() => dismiss(item.id)}
    />
  ));
  // A root view sits behind an iOS sheet. Keep typing and VoiceOver on
  // the page available while the temporary banner is in the window.
  return (
    <>
      {children}
      {Platform.OS === 'ios' && banners.length > 0 ? (
        <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
          {banners}
        </FullWindowOverlay>
      ) : banners}
    </>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    maxWidth: 520,
    borderRadius: corner.tile,
    zIndex: 9999,
    shadowColor: brand.ink,
    shadowOpacity: 0.2,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 20,
  },
  toastInner: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, padding: 14 },
  content: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14 },
  mark: { width: 50, height: 36, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
  toastTitle: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4 },
  toastBody: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15 },
  // 44 by 44 as a box, for the browser knows no hitSlop. It reaches into the padding of the toast.
  closeBtn: { width: 44, height: 44, margin: -9, alignItems: 'center', justifyContent: 'center' },
});
