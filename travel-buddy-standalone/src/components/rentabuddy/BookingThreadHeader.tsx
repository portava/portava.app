/**
 * RentABuddyThreadHeader
 *
 * Shown at the top of a Telegraph thread when threadType === 'rent_buddy_booking'.
 * Displays booking status bar, start time, meetup location, and quick-action buttons.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { Shield, Clock, MapPin, Plus, Languages } from 'lucide-react-native'; import { ExternalLink } from '../icons/directional.tsx';
import { color, space, radius, type as t, dot} from '../../theme/tokens.ts';
import { getBooking, type BuddyBooking } from '../../services/rentABuddy.ts';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { formatISODay } from '../../lib/dateTime/formatters.ts';
import { showClock } from '../../lib/meetupTime.ts'; import { meetingPlaceText } from '../../lib/rentBuddyPublicZones.ts'; import { codeText, tr } from '../../i18n/index.ts';

// Ordered lifecycle stages used by the status progress bar
const STAGES: Array<{ key: string; label: string }> = [
  { key: 'requested',   label: tr('buddyBooking.requested') },
  { key: 'scheduled',   label: tr('buddyBooking.scheduled') },
  { key: 'in_progress', label: tr('buddyBooking.active') },
  { key: 'completed',   label: tr('common.done') },
];

// Statuses that fall outside the linear lifecycle get a special badge colour
const STATUS_COLORS: Record<string, string> = {
  requested:        '#F59E0B',
  scheduled:        '#3B82F6',
  in_progress:      '#8B5CF6',
  completed:        '#10B981',
  cancelled:        '#9CA3AF',
  disputed:         '#EF4444',
  expired:          '#9CA3AF',
  no_show_pending:  '#F59E0B',
};

const STATUS_LABELS: Record<string, string> = {
  requested:        tr('buddyBooking.requested'),
  scheduled:        tr('buddyBooking.scheduled'),
  in_progress:      tr('buddyBooking.inProgress'),
  completed:        tr('buddyBooking.completed'),
  cancelled:        tr('buddyBooking.cancelled'),
  disputed:         tr('buddyBooking.disputed'),
  expired:          tr('buddyBooking.expired'),
  no_show_pending:  tr('buddyBooking.noShowPending'),
};

interface Props {
  bookingId: string;
  /** Current translation on/off state from the parent thread */
  autoTranslate?: boolean;
  /** Callback to flip the translation toggle */
  onTranslateToggle?: (value: boolean) => void;
}

export function RentABuddyThreadHeader({ bookingId, autoTranslate = true, onTranslateToggle }: Props) {
  const [booking, setBooking] = useState<BuddyBooking | null>(null);
  const [loading, setLoading] = useState(true);
  const [unread, setUnread] = useState(false);
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true);
    getBooking(bookingId).then((res) => {
      if (!current) return;
      if (res.ok) setBooking(res.data.booking);
      setUnread(isTemporaryFailure(res));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [bookingId, turn]);

  if (loading) {
    return (
      <View style={styles.wrap}>
        <ActivityIndicator size="small" color={color.signal} />
      </View>
    );
  }

  if (!booking && unread) {
    return (
      <Pressable accessibilityRole="button" style={styles.wrap} onPress={() => setTurn((n) => n + 1)}>
        <Text style={styles.metaText}>{tr('buddyBooking.thisBookingCouldNotLoadedTryAgain')}</Text>
      </Pressable>
    );
  }
  if (!booking) return null;

  const statusColor = STATUS_COLORS[booking.status] ?? color.mute;
  const statusLabel = STATUS_LABELS[booking.status] ?? codeText(booking.status);
  const isActive = booking.status === 'in_progress';
  const showSafety = booking.status === 'scheduled' || isActive;

  // Determine which linear stage index the booking is at (−1 for out-of-band statuses)
  const currentStageIdx = STAGES.findIndex((s) => s.key === booking.status);
  const isLinearStatus = currentStageIdx !== -1;

  return (
    <View style={styles.wrap}>
      {/* ── Status badge + meta row ── */}
      <View style={styles.top}>
        <View style={[styles.statusBadge, { backgroundColor: statusColor + '22', borderColor: statusColor }]}>
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
        </View>

        {booking.bookingDate && (
          <View style={styles.metaItem}>
            <Clock size={11} color={color.mute} />
            <Text style={styles.metaText}>
              {formatISODay(booking.bookingDate, { weekday: 'short', month: 'short', day: 'numeric' })}
              {booking.startTime ? ` · ${showClock(booking.startTime, 'numeric')}` : ''}
            </Text>
          </View>
        )}

        {(booking.routePlan?.[0]?.location || booking.city) && (
          <View style={styles.metaItem}>
            <MapPin size={11} color={color.mute} />
            <Text style={styles.metaText}>
              {meetingPlaceText(booking.routePlan?.[0]?.location ?? booking.city)}
            </Text>
          </View>
        )}
      </View>

      {/* ── Milestone progress bar (only for the 4 linear stages) ── */}
      {isLinearStatus && (
        <View style={styles.progressRow}>
          {STAGES.map((stage, idx) => {
            const done = idx <= currentStageIdx;
            const isLast = idx === STAGES.length - 1;
            return (
              <React.Fragment key={stage.key}>
                {/* Stage dot */}
                <View style={styles.stageCol}>
                  <View style={[styles.stageDot, done && { backgroundColor: statusColor, borderColor: statusColor }]} />
                  <Text style={[styles.stageLabel, done && { color: statusColor }]}>{stage.label}</Text>
                </View>
                {/* Connector line between dots */}
                {!isLast && (
                  <View
                    style={[
                      styles.connector,
                      idx < currentStageIdx && { backgroundColor: statusColor },
                    ]}
                  />
                )}
              </React.Fragment>
            );
          })}
        </View>
      )}

      {/* ── Action buttons ── */}
      <View style={styles.actions}>
        {showSafety && (
          <Pressable
            style={[styles.btn, styles.btnSafety]}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/active' as any, params: { bookingId } })}
          >
            <Shield size={13} color={color.onInk} />
            <Text style={styles.btnSafetyText}>{tr('buddyBooking.safety')}</Text>
          </Pressable>
        )}

        <Pressable
          style={styles.btn}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } })}
        >
          <ExternalLink size={13} color={color.ink} />
          <Text style={styles.btnText}>{tr('buddyBooking.viewBooking2')}</Text>
        </Pressable>

        {showSafety && !booking.quoteVersion && (
          <Pressable
            style={styles.btn}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId, intent: 'add-time' } })}
          >
            <Plus size={13} color={color.ink} />
            <Text style={styles.btnText}>{tr('buddyBooking.addTime2')}</Text>
          </Pressable>
        )}

        {onTranslateToggle && (
          <Pressable
            style={[styles.btn, autoTranslate && styles.btnTranslateOn]}
            onPress={() => onTranslateToggle(!autoTranslate)}
            accessibilityLabel={autoTranslate ? tr('buddyBooking.turnOffTranslation') : tr('buddyBooking.turnOnTranslation')}
          >
            <Languages size={13} color={autoTranslate ? color.onInk : color.mute} />
            <Text style={[styles.btnText, autoTranslate && styles.btnTranslateOnText]}>
              {autoTranslate ? tr('buddyBooking.translating') : tr('buddyBooking.translate')}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: color.paperRaised,
    borderBottomWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    gap: space.sm,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusDot: {
    width: dot.s6,
    height: dot.s6,
    borderRadius: dot.s6 / 2,
  },
  statusText: {
    fontFamily: 'Courier',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  metaText: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },

  // ── Progress bar ──
  progressRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginVertical: 2,
  },
  stageCol: {
    alignItems: 'center',
    gap: 3,
  },
  stageDot: {
    width: dot.s10,
    height: dot.s10,
    borderRadius: dot.s10 / 2,
    borderWidth: 1.5,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  stageLabel: {
    fontFamily: 'Courier',
    fontSize: 8,
    fontWeight: '700',
    color: color.mute,
    letterSpacing: 0.3,
  },
  connector: {
    flex: 1,
    height: 1.5,
    backgroundColor: color.haze,
    marginTop: 4,
  },

  // ── Action buttons ──
  actions: {
    flexDirection: 'row',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: color.haze,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 5,
  },
  btnSafety: {
    backgroundColor: color.signal,
  },
  btnTranslateOn: {
    backgroundColor: '#3B82F6',
  },
  btnText: {
    ...t.small,
    fontWeight: '700',
    color: color.ink,
    fontSize: 12,
  },
  btnSafetyText: {
    ...t.small,
    fontWeight: '700',
    color: color.onInk,
    fontSize: 12,
  },
  btnTranslateOnText: {
    color: '#FFFFFF',
  },
});
