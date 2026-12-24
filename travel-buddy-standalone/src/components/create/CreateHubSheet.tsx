/**
 * CreateHubSheet — centralized creation hub bottom sheet.
 *
 * Three sections:
 *   Share   — Post, Story, Memory, Add a Gem
 *   Plan    — Event, Trip
 *   Contribute — Review Place, Recommend Hidden Gem
 *
 * Every row opens a live screen after closing the sheet. Plan and Add Place
 * were "Soon" rows with nothing behind them and were removed (2026-11-04):
 * a day-by-day plan lives inside a trip (TripPlanSection), and a new spot on
 * the map goes in as a gem, which has moderation. Review Place opens place
 * search; a place's page carries its reviews and the Write a review button.
 * A row without a route still renders as a disabled "Soon" row, so a future
 * entry can never crash.
 */
import React from 'react';
import {
  View,
  Text,
  Pressable,
  Modal,
  StyleSheet,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  PenLine,
  Camera,
  BookImage,
  CalendarDays,
  MapPin,
  Gem,
  Star,
  X,
} from 'lucide-react-native';
import { color, space, radius, type as t, shadow, avatar } from '../../theme/tokens.ts';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { useIsDesktop } from '../../hooks/useBreakpoint.ts'; import { tr } from '../../i18n/index.ts';

// ── Entry definitions ──────────────────────────────────────────────────────────

interface HubEntry {
  id: string;
  label: string;
  sublabel: string;
  icon: React.ComponentType<{ size: number; color: string; strokeWidth?: number }>;
  iconColor: string;
  /** Navigate to this route on tap. Omit or leave undefined for "coming soon". */
  route?: string;
}

const SHARE_ENTRIES: HubEntry[] = [
  {
    id: 'post',
    label: tr('posts.post'),
    sublabel: tr('posts.shareTextUpdatePhotoMoment'),
    icon: PenLine,
    iconColor: color.signal,
    route: '/create',
  },
  {
    id: 'story',
    label: tr('posts.story'),
    sublabel: tr('posts.disappearingPhotoShortVideo'),
    icon: Camera,
    iconColor: color.warn,
    route: '/stories', // testing mode WP-06 (PLAT-F32/F33): the viewer + composer live there
  },
  {
    id: 'memory',
    label: tr('posts.memory'),
    sublabel: tr('posts.aPhotoGalleryFromTrip'),
    icon: BookImage,
    iconColor: '#8B5CF6',
    route: '/memory/new',
  },
  {
    id: 'gem',
    label: tr('posts.addAGem'),
    sublabel: tr('posts.shareHiddenGemCommunity'),
    icon: Gem,
    iconColor: '#10B981',
    route: '/gems/submit',
  },
];

const PLAN_ENTRIES: HubEntry[] = [
  {
    id: 'event',
    label: tr('posts.event'),
    sublabel: tr('posts.inviteTravelersMeetUp'),
    icon: CalendarDays,
    iconColor: '#0891B2',
    route: '/events/create',
  },
  {
    id: 'trip',
    label: tr('posts.trip'),
    sublabel: tr('posts.planShareJourney'),
    icon: MapPin,
    iconColor: '#059669',
    route: '/trip/new',
  },
];

const CONTRIBUTE_ENTRIES: HubEntry[] = [
  {
    id: 'review_place',
    label: tr('posts.reviewPlace'),
    sublabel: tr('posts.findSomewhereYouveBeenRate'),
    icon: Star,
    iconColor: '#F59E0B',
    route: '/search?type=places',
  },
  {
    id: 'hidden_gem',
    label: tr('posts.recommendHiddenGem'),
    sublabel: tr('posts.nominateHiddenSpotOthersShouldKnow'),
    icon: Gem,
    iconColor: '#10B981',
    route: '/gems/submit',
  },
];

/**
 * The hub's route for an entry id — undefined when the hub shows that entry as
 * "Soon" or has no such entry. MediaQuickCreateSheet (the Media tab's create
 * menu) resolves its rows through this: on the owner's iPhone (2026-10-22) its
 * own copy sent every row to /create, so the table now lives in one place.
 */
export function createHubRouteFor(id: string): string | undefined {
  return [...SHARE_ENTRIES, ...PLAN_ENTRIES, ...CONTRIBUTE_ENTRIES].find((e) => e.id === id)?.route;
}

// ── Props ──────────────────────────────────────────────────────────────────────

export interface CreateHubSheetProps {
  visible: boolean;
  onClose: () => void;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function CreateHubSheet({ visible, onClose }: CreateHubSheetProps) {
  const insets = useSafeAreaInsets();
  const isDesktop = useIsDesktop();

  function handleEntry(entry: HubEntry) {
    if (!entry.route) return; // coming soon — row is not tappable
    closeThenNavigate(onClose, entry.route);
  }

  const content = (
    <ScrollView
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
    >
      {/* ── Share ── */}
      <Text style={styles.sectionLabel}>{tr('common.share')}</Text>
      {SHARE_ENTRIES.map((entry) => (
        <EntryRow key={entry.id} entry={entry} onPress={() => handleEntry(entry)} />
      ))}

      {/* ── Plan ── */}
      <Text style={styles.sectionLabel}>{tr('posts.plan')}</Text>
      {PLAN_ENTRIES.map((entry) => (
        <EntryRow key={entry.id} entry={entry} onPress={() => handleEntry(entry)} />
      ))}

      {/* ── Contribute ── */}
      <Text style={styles.sectionLabel}>{tr('posts.contribute')}</Text>
      {CONTRIBUTE_ENTRIES.map((entry) => (
        <EntryRow key={entry.id} entry={entry} onPress={() => handleEntry(entry)} />
      ))}
    </ScrollView>
  );

  if (isDesktop) {
    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={onClose}
      >
        <Pressable accessible={false} style={styles.dialogBackdrop} onPress={onClose} />

        <View style={styles.dialogWrapper} pointerEvents="box-none">
          <View style={styles.dialog}>
            {/* Header */}
            <View style={styles.header}>
              <Text style={styles.headerTitle}>{tr('common.create')}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.closeCreateMenu')} onPress={onClose} hitSlop={8} style={styles.closeBtn}>
                <X size={18} color={color.ink} />
              </Pressable>
            </View>

            {content}
          </View>
        </View>
      </Modal>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={styles.backdrop} onPress={onClose} />

      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        {/* Grab bar */}
        <View style={styles.grab} />

        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>{tr('common.create')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.closeCreateMenu')} onPress={onClose} hitSlop={8} style={styles.closeBtn}>
            <X size={18} color={color.ink} />
          </Pressable>
        </View>

        {content}
      </View>
    </Modal>
  );
}

// ── EntryRow ──────────────────────────────────────────────────────────────────

interface EntryRowProps {
  entry: HubEntry;
  onPress: () => void;
}

function EntryRow({ entry, onPress }: EntryRowProps) {
  const IconComponent = entry.icon;
  const comingSoon = !entry.route;
  return (
    <Pressable
      style={({ pressed }) => [
        styles.row,
        comingSoon && styles.rowDisabled,
        !comingSoon && pressed && styles.rowPressed,
      ]}
      onPress={comingSoon ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={entry.label}
      accessibilityState={{ disabled: comingSoon }}
    >
      <View
        style={[
          styles.iconWrap,
          { backgroundColor: `${entry.iconColor}18` },
          comingSoon && styles.iconWrapDisabled,
        ]}
      >
        <IconComponent size={20} color={entry.iconColor} strokeWidth={1.8} />
      </View>
      <View style={styles.rowText}>
        <View style={styles.rowLabelRow}>
          <Text style={[styles.rowLabel, comingSoon && styles.rowLabelMuted]}>
            {entry.label}
          </Text>
          {comingSoon && (
            <View style={styles.soonBadge}>
              <Text style={styles.soonText}>{tr('posts.soon')}</Text>
            </View>
          )}
        </View>
        <Text style={styles.rowSub} numberOfLines={2}>{entry.sublabel}</Text>
      </View>
    </Pressable>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Mobile: flex:1 backdrop participates in layout so the sheet sibling is pushed to the bottom
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(17,17,15,0.45)',
  },
  // ── Desktop centered dialog ───────────────────────────────────────────────
  // Desktop: absolute fill backdrop sits behind the centered dialog wrapper
  dialogBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(17,17,15,0.45)',
  },
  dialogWrapper: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dialog: {
    backgroundColor: color.paper,
    borderRadius: 16,
    width: '100%',
    maxWidth: 480,
    maxHeight: '80%',
    ...shadow.float,
  },
  // ── Mobile bottom sheet ───────────────────────────────────────────────────
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '82%',
    ...shadow.float,
  },
  grab: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    marginTop: 10,
    marginBottom: 4,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: 10,
  },
  headerTitle: {
    ...t.heading,
    color: color.ink,
    flex: 1,
  },
  closeBtn: {
    width: avatar.s32, height: avatar.s32,
    borderRadius: avatar.s32 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  list: {
    paddingHorizontal: space.lg,
    paddingBottom: space.lg,
    gap: 2,
  },
  sectionLabel: {
    ...t.stamp,
    color: color.mute,
    fontWeight: '700',
    fontSize: 11,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 14,
    marginBottom: 4,
    paddingHorizontal: space.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm + 2,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
  },
  rowDisabled: {
    opacity: 0.55,
  },
  rowPressed: {
    backgroundColor: color.haze,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrapDisabled: {
    opacity: 0.7,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowLabel: {
    ...t.bodyStrong,
    color: color.ink,
  },
  rowLabelMuted: {
    color: color.mute,
  },
  rowSub: {
    ...t.small,
    color: color.mute,
  },
  soonBadge: {
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  soonText: {
    fontSize: 9,
    fontWeight: '700',
    color: color.mute,
    letterSpacing: 0.3,
  },
});
