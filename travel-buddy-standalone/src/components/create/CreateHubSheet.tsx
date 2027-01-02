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
 *
 * What a person makes most often is a tile, each on a ground of its own, so it is
 * found by its place; the two ways to contribute are rows.
 */
import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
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
import { avatar } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { useIsDesktop } from '../../hooks/useBreakpoint.ts';

// ── Entry definitions ──────────────────────────────────────────────────────────

interface HubEntry {
  id: string;
  label: string;
  sublabel: string;
  icon: React.ComponentType<{ size: number; color: string; strokeWidth?: number }>;
  /** What its tile is made of: a colour of the brand, or a photograph. Entries that are drawn as a row have none. */
  ground?: 'orange' | 'ink' | 'tint' | { scene: SceneName };
  /** Takes the larger part of its line. */
  wide?: boolean;
  /** Navigate to this route on tap. Omit or leave undefined for "coming soon". */
  route?: string;
}

const SHARE_ENTRIES: HubEntry[] = [
  {
    id: 'post',
    label: 'Post',
    sublabel: 'Share a text update, photo or moment',
    icon: PenLine,
    ground: 'orange',
    wide: true,
    route: '/create',
  },
  {
    id: 'story',
    label: 'Story',
    sublabel: 'Disappearing photo or short video',
    icon: Camera,
    ground: { scene: 'crowd' },
    route: '/stories', // testing mode WP-06 (PLAT-F32/F33): the viewer + composer live there
  },
  {
    id: 'memory',
    label: 'Memory',
    sublabel: 'A photo gallery from your trip',
    icon: BookImage,
    ground: { scene: 'coast' },
    route: '/memory/new',
  },
  {
    id: 'gem',
    label: 'Add a Gem',
    sublabel: 'Share a hidden gem with the community',
    icon: Gem,
    ground: 'ink',
    wide: true,
    route: '/gems/submit',
  },
];

const PLAN_ENTRIES: HubEntry[] = [
  {
    id: 'event',
    label: 'Event',
    sublabel: 'Invite travelers to meet up',
    icon: CalendarDays,
    ground: 'tint',
    route: '/events/create',
  },
  {
    id: 'trip',
    label: 'Trip',
    sublabel: 'Plan or share a journey',
    icon: MapPin,
    ground: { scene: 'wing' },
    wide: true,
    route: '/trip/new',
  },
];

const CONTRIBUTE_ENTRIES: HubEntry[] = [
  {
    id: 'review_place',
    label: 'Review Place',
    sublabel: "Find somewhere you've been and rate it",
    icon: Star,
    route: '/search?type=places',
  },
  {
    id: 'hidden_gem',
    label: 'Recommend Hidden Gem',
    sublabel: 'Nominate a hidden spot others should know',
    icon: Gem,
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

  const { fontScale } = useWindowDimensions();
  // Two tiles beside each other leave large words no room.
  const stacked = fontScale > 1.4;
  const line = [styles.line, stacked && styles.lineStacked];
  const tile = (entry: HubEntry) => <EntryTile key={entry.id} entry={entry} stacked={stacked} onPress={() => handleEntry(entry)} />;

  const content = (
    <ScrollView
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
    >
      {/* ── Share ── */}
      <Text accessibilityRole="header" style={[styles.sectionLabel, styles.sectionFirst]}>Share</Text>
      <View style={line}>{SHARE_ENTRIES.slice(0, 2).map(tile)}</View>
      <View style={line}>{SHARE_ENTRIES.slice(2).map(tile)}</View>

      {/* ── Plan ── */}
      <Text accessibilityRole="header" style={styles.sectionLabel}>Plan</Text>
      <View style={line}>{PLAN_ENTRIES.map(tile)}</View>

      {/* ── Contribute ── */}
      <Text accessibilityRole="header" style={styles.sectionLabel}>Contribute</Text>
      {CONTRIBUTE_ENTRIES.map((entry) => (
        <EntryRow key={entry.id} entry={entry} onPress={() => handleEntry(entry)} />
      ))}
    </ScrollView>
  );

  const header = (
    <View style={styles.header}>
      <TiltHeading accent="Create" size={Math.round(54 / Math.max(1, Math.min(fontScale, 1.4)))} accentColor={brand.ink} style={styles.headerTitle} />
      <Pressable accessibilityRole="button" accessibilityLabel="Close create menu" onPress={onClose} style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
        <X size={21} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
    </View>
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
            {header}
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

      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        {header}
        {content}
      </View>
    </Modal>
  );
}

// ── Entries ───────────────────────────────────────────────────────────────────

interface EntryProps {
  entry: HubEntry;
  onPress: () => void;
}

/** What every entry says and does, whether it is drawn as a tile or as a row. */
function entryButton({ entry, onPress }: EntryProps) {
  const comingSoon = !entry.route;
  return {
    onPress: comingSoon ? undefined : onPress,
    accessibilityRole: 'button',
    accessibilityLabel: entry.label, accessibilityValue: { text: comingSoon ? `Soon, ${entry.sublabel}` : entry.sublabel },
    accessibilityState: { disabled: comingSoon },
  } as const;
}

const SoonBadge = () => <View style={styles.soonBadge}><Text style={styles.soonText}>Soon</Text></View>;

function EntryTile({ entry, onPress, stacked }: EntryProps & { stacked: boolean }) {
  const IconComponent = entry.icon;
  const comingSoon = !entry.route;
  const { ground = 'tint' } = entry;
  const light = ground === 'ink' || typeof ground === 'object';
  const words = light ? styles.wordsLight : null;
  return (
    <Pressable {...entryButton({ entry, onPress })}
      style={({ pressed }) => [styles.tile, entry.wide && styles.tileWide, stacked && styles.tileStacked, typeof ground === 'string' && styles[ground], comingSoon && styles.soon, !comingSoon && pressed && styles.pressed]}
    >
      {typeof ground === 'object' && <CityPhoto scene={ground.scene} shade="even" width={600} height={420} style={StyleSheet.absoluteFill} />}
      <View style={styles.tileTop}>
        <IconComponent size={28} strokeWidth={2.1} color={light ? brand.paper : brand.ink} />
        {comingSoon && <SoonBadge />}
      </View>
      <View style={styles.tileWords}>
        <Text style={[styles.tileLabel, words]}>{entry.label}</Text>
        <Text style={[styles.tileSub, words]}>{entry.sublabel}</Text>
      </View>
    </Pressable>
  );
}

function EntryRow({ entry, onPress }: EntryProps) {
  const IconComponent = entry.icon;
  const comingSoon = !entry.route;
  return (
    <Pressable {...entryButton({ entry, onPress })}
      style={({ pressed }) => [styles.row, comingSoon && styles.soon, !comingSoon && pressed && styles.pressed]}
    >
      <View style={styles.rowIcon}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={50} height={36} tilted /></View>
        <View><IconComponent size={20} color={brand.ink} strokeWidth={2.2} /></View>
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{entry.label}</Text>
        <Text style={styles.rowSub}>{entry.sublabel}</Text>
      </View>
      {comingSoon && <SoonBadge />}
    </Pressable>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Mobile: flex:1 backdrop participates in layout so the sheet sibling is pushed to the bottom
  backdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.62)' },
  // ── Desktop centered dialog ───────────────────────────────────────────────
  // Desktop: absolute fill backdrop sits behind the centered dialog wrapper
  dialogBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.62)' },
  dialogWrapper: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 24 },
  dialog: { width: '100%', maxWidth: 560, maxHeight: '92%', overflow: 'hidden', borderRadius: corner.card + 8, backgroundColor: brand.paper },
  // ── Mobile bottom sheet ───────────────────────────────────────────────────
  sheet: { maxHeight: '92%', overflow: 'hidden', borderTopLeftRadius: corner.card + 8, borderTopRightRadius: corner.card + 8, backgroundColor: brand.paper },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, paddingLeft: 24, paddingRight: 16, paddingTop: 20 },
  headerTitle: { flexShrink: 1 },
  closeBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
  soon: { opacity: 0.55 },

  list: { gap: 10, paddingHorizontal: 16, paddingBottom: 24 },
  sectionLabel: { ...voice.card, color: brand.ink, marginTop: 20, marginHorizontal: 8 },
  sectionFirst: { marginTop: 4 },
  line: { flexDirection: 'row', gap: 10 },
  lineStacked: { flexDirection: 'column' },

  tile: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 148, justifyContent: 'space-between', gap: 18, padding: 15, borderRadius: corner.tile, overflow: 'hidden' },
  tileWide: { flexGrow: 1.22 },
  tileStacked: { flexGrow: 0, flexBasis: 'auto' },
  orange: { backgroundColor: brand.orange },
  ink: { backgroundColor: brand.ink },
  tint: { backgroundColor: brand.tint },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tileWords: { gap: 3 },
  tileLabel: { ...voice.card, color: brand.ink },
  tileSub: { fontSize: 13.5, lineHeight: 18, fontWeight: '500', letterSpacing: -0.2, color: brand.ink },
  wordsLight: { color: brand.paper },

  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 78, paddingHorizontal: 18, paddingVertical: 14, borderRadius: corner.tile, backgroundColor: brand.soft },
  rowIcon: { width: 50, height: 36, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, gap: 2 },
  rowLabel: { ...voice.card, fontSize: 18, lineHeight: 22, letterSpacing: -0.4, color: brand.ink },
  rowSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: '#5D5D64' },
  soonBadge: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: brand.paper },
  soonText: { ...voice.print, color: brand.ink },
});
