/**
 * NotificationCard — one piece of news.
 * The picture it is about, or the ticket of its category; text, timestamp, action. A ticket that hangs has not been read.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Activity, Bell, CalendarDays, Compass, Gem, Handshake, MapPin, MessageCircle, Megaphone, Plane, ShieldCheck, Stamp, Star, Users, type LucideIcon } from 'lucide-react-native';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { avatarImageUri } from '../../lib/avatarImageUri.ts';
import { webName } from '../../lib/spokenOnWeb.ts';
import { brand, voice } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';
import type { AppNotification } from '../../services/notifications.ts';

export interface NotificationCardProps {
  notification: AppNotification;
  onPress?: () => void;
  actionLabel?: string;
  onAction?: () => void;
}

const MARKS: Partial<Record<string, LucideIcon>> = {
  plans: CalendarDays, trips: Plane, airport: Plane, telegraph: MessageCircle, safe_return: ShieldCheck, location: MapPin,
  trip_crew: Users, compass: Compass, pulse: Activity, passport: Stamp, hidden_gems: Gem, trust: Star, admin: Megaphone, rent_buddy: Handshake,
};

function formatTimeAgo(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function NotificationCard({ notification, onPress, actionLabel, onAction }: NotificationCardProps) {
  'use no memo'; const isUnread = !notification.readAt;
  const Mark = MARKS[notification.category] ?? Bell;
  // Safety is never the colour of the rest.
  const serious = notification.category === 'safe_return';
  const ticket = (
    <View style={styles.ticket}>
      <View style={StyleSheet.absoluteFill}>
        <TicketShape width={MARK} height={42} fill={serious ? brand.ink : isUnread ? brand.orange : brand.soft} tilted={isUnread} />
      </View>
      {/* In a box of its own: on web a bare drawing lies under the ticket. */}
      <View><Mark size={23} color={serious ? brand.accent : brand.ink} strokeWidth={2.2} /></View>
    </View>
  );

  return (
    <View style={styles.card}>
      <Pressable
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : 'text'}
        accessibilityLabel={notification.title} accessibilityValue={{ text: `${isUnread ? 'Unread, ' : ''}${formatTimeAgo(notification.createdAt)}` }}
        accessibilityHint={notification.body}
        {...webName(notification.title, `${isUnread ? 'Unread, ' : ''}${notification.body ? `${notification.body}, ` : ''}${formatTimeAgo(notification.createdAt)}`)}
      >
        <View style={styles.mark}>
          {notification.imageUrl ? (
            <DisplayMediaImage uri={avatarImageUri(notification.imageUrl)} width={MARK} height={MARK} style={styles.picture} resizeMode="cover" fallback={ticket} />
          ) : ticket}
        </View>

        <View style={styles.content}>
          <Text style={[styles.title, !isUnread && styles.titleRead]} numberOfLines={3}>{notification.title}</Text>
          {notification.body ? <Text style={styles.body} numberOfLines={2}>{notification.body}</Text> : null}
          <View style={styles.when}>
            {isUnread ? <View style={styles.unreadDot} /> : null}
            <Text style={styles.timestamp}>{formatTimeAgo(notification.createdAt)}</Text>
          </View>
        </View>
      </Pressable>
      {/* Optional action, under the room of the dismiss button that the list lays over the corner. */}
      {onAction && actionLabel ? (
        <Pressable
          style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
          onPress={onAction}
          accessibilityRole="button"
          accessibilityLabel={actionLabel} {...webName(actionLabel, notification.title)}
        >
          <Text style={styles.actionBtnText}>{actionLabel}</Text>
        </Pressable>
      ) : <View style={styles.noAction} />}
    </View>
  );
}

const MARK = 56;

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'stretch', paddingLeft: 20, paddingRight: 12 },
  main: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 14 },
  mark: { width: MARK, minHeight: MARK, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  ticket: { width: MARK, height: 42, alignItems: 'center', justifyContent: 'center' },
  picture: { width: MARK, height: MARK, borderRadius: 18, backgroundColor: brand.soft },
  content: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  titleRead: { fontWeight: '600', letterSpacing: -0.3 },
  body: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  when: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 3 },
  unreadDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.orange },
  timestamp: { ...voice.print, fontSize: 13, color: brand.secondary, fontVariant: ['tabular-nums'] },
  actionBtn: { alignSelf: 'flex-end', minHeight: 44, minWidth: 60, marginLeft: 6, marginBottom: 2, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  actionBtnText: { ...voice.button, fontSize: 15, color: brand.strong },
  // The corner belongs to the dismiss button also where there is no action.
  noAction: { width: 38 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
