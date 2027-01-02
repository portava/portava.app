/**
 * RentABuddyThreadHeader
 *
 * Shown at the top of a Telegraph thread when threadType === 'rent_buddy_booking'.
 * Displays booking status bar, start time, meetup location, and quick-action buttons.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { Shield, ExternalLink, Clock, MapPin, Plus, Languages } from 'lucide-react-native';
import { useTelegraphTheme, type TelegraphPalette } from '../../features/telegraph/theme/telegraphTheme.ts';
import { makeStripLook, pressedLook, say } from '../../features/telegraph/ui/look.ts';
import { StripChip } from '../../features/telegraph/ui/StripChip.tsx';
import { getBooking, type BuddyBooking } from '../../services/rentABuddy.ts';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { formatISODay } from '../../lib/dateTime/formatters.ts';
import { showClock } from '../../lib/meetupTime.ts';

// Ordered lifecycle stages used by the status progress bar
const STAGES: Array<{ key: string; label: string }> = [
  { key: 'requested',   label: 'Requested' },
  { key: 'scheduled',   label: 'Scheduled' },
  { key: 'in_progress', label: 'Active' },
  { key: 'completed',   label: 'Done' },
];

/** What needs a look now. Every other status says itself in words. */
const NEEDS_A_LOOK = new Set(['disputed', 'no_show_pending']);

const STATUS_LABELS: Record<string, string> = {
  requested:        'Requested',
  scheduled:        'Scheduled',
  in_progress:      'In Progress',
  completed:        'Completed',
  cancelled:        'Cancelled',
  disputed:         'Disputed',
  expired:          'Expired',
  no_show_pending:  'No-show Pending',
};

interface Props {
  bookingId: string;
  /** Current translation on/off state from the parent thread */
  autoTranslate?: boolean;
  /** Callback to flip the translation toggle */
  onTranslateToggle?: (value: boolean) => void;
}

export function RentABuddyThreadHeader({ bookingId, autoTranslate = true, onTranslateToggle }: Props) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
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
        <ActivityIndicator size="small" color={palette.mute} />
      </View>
    );
  }

  if (!booking && unread) {
    return (
      <Pressable accessibilityRole="button" style={({ pressed }) => [styles.wrap, pressed && pressedLook]} onPress={() => setTurn((n) => n + 1)}>
        <Text style={styles.metaText}>This booking could not be loaded. Try again</Text>
      </Pressable>
    );
  }
  if (!booking) return null;

  const stageOn = booking.status === 'completed' ? palette.success : palette.operational;
  const statusLabel = STATUS_LABELS[booking.status] ?? (booking.status.charAt(0).toUpperCase() + booking.status.slice(1)).replace(/_/g, ' ');
  const isActive = booking.status === 'in_progress';
  const showSafety = booking.status === 'scheduled' || isActive;

  // Determine which linear stage index the booking is at (−1 for out-of-band statuses)
  const currentStageIdx = STAGES.findIndex((s) => s.key === booking.status);
  const isLinearStatus = currentStageIdx !== -1;

  const where = booking.routePlan?.[0]?.location || booking.city;

  return (
    <View style={styles.wrap}>
      {/* ── Status + when and where ── */}
      <View style={styles.top}>
        <Text style={[styles.status, NEEDS_A_LOOK.has(booking.status) && styles.statusLook]}>{statusLabel}</Text>

        {booking.bookingDate && (
          <View style={styles.metaItem}>
            <Clock size={14} strokeWidth={2.2} color={palette.mute} />
            <Text style={styles.metaText}>
              {formatISODay(booking.bookingDate, undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
              {booking.startTime ? ` · ${showClock(booking.startTime, 'numeric')}` : ''}
            </Text>
          </View>
        )}

        {where && (
          <View style={styles.metaItem}>
            <MapPin size={14} strokeWidth={2.2} color={palette.mute} />
            <Text style={styles.metaText}>
              {where}
            </Text>
          </View>
        )}
      </View>

      {/* ── How far the booking is (only for the 4 linear stages) ── */}
      {isLinearStatus && (
        <View style={styles.progressRow}>
          {STAGES.map((stage, idx) => (
            <View key={stage.key} style={styles.stageCol}>
              <View style={[styles.stageBar, idx <= currentStageIdx && { backgroundColor: stageOn }]} />
              <Text style={[styles.stageLabel, idx === currentStageIdx && styles.stageLabelNow]} numberOfLines={1}>{stage.label}</Text>
            </View>
          ))}
        </View>
      )}

      {/* ── Action buttons ── */}
      <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={styles.actionsRow} contentContainerStyle={styles.actions}>
        {showSafety && (
          <Pressable accessibilityRole="button" hitSlop={4}
            style={({ pressed }) => [styles.safety, pressed && pressedLook]}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/active' as any, params: { bookingId } })}
          >
            <Shield size={16} strokeWidth={2.4} color={palette.attentionOn} />
            <Text style={styles.safetyText}>Safety</Text>
          </Pressable>
        )}

        <StripChip raised Icon={ExternalLink} label="View Booking"
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } })} />

        {showSafety && !booking.quoteVersion && (
          <StripChip raised Icon={Plus} label="Add Time"
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId, intent: 'add-time' } })} />
        )}

        {onTranslateToggle && (
          <StripChip raised={!autoTranslate} on={autoTranslate} Icon={Languages}
            label={autoTranslate ? 'Translating' : 'Translate'}
            onPress={() => onTranslateToggle(!autoTranslate)}
            accessibilityLabel={autoTranslate ? 'Turn off translation' : 'Turn on translation'} />
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: { ...makeStripLook(p).panel, paddingVertical: 13, gap: 10 },
  top: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 3 },
  status: { ...say.name, color: p.recvText },
  statusLook: { color: p.danger },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  metaText: { ...say.small, color: p.mute, flexShrink: 1 },
  progressRow: { flexDirection: 'row', gap: 6 },
  stageCol: { flex: 1, minWidth: 0, gap: 5 },
  stageBar: { height: 4, borderRadius: 2, backgroundColor: p.haze },
  stageLabel: { ...say.tiny, color: p.mute },
  stageLabelNow: { color: p.recvText, fontWeight: '700' },
  actionsRow: { flexGrow: 0, marginHorizontal: -14 },
  actions: { gap: 8, paddingHorizontal: 14 },
  // §11.1: the attention colour is RESERVED for safety. This is the way to the safety page of the running booking.
  safety: { minHeight: 40, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 15, paddingVertical: 9, backgroundColor: p.attention },
  safetyText: { ...say.button, fontSize: 14, lineHeight: 18, color: p.attentionOn },
});
