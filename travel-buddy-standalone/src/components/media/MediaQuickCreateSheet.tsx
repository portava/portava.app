/**
 * MediaQuickCreateSheet — bottom sheet accessible from the Media page's create button.
 *
 * Shows all standard content-creation options plus "Add a Gem" when:
 *   - The viewer is in Gems mode, OR showGemEntry is explicitly passed as true
 *   - The MEDIA_HIDDEN_GEMS_CREATE_ENABLED feature flag is on
 *
 * A standard option opens the screen CreateHubSheet opens for it (none yet → "Soon").
 * Plan and Group activity were "Soon" rows with no screen and were removed
 * (2026-11-04): a plan lives inside a trip, and a group meetup is an Event.
 * Tapping "Add a Gem" routes to /media/add-gem.
 */
import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ScrollView,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import {
  PenLine,
  Camera,
  BookImage,
  CalendarDays,
  MapPin,
  Gem,
  X,
} from 'lucide-react-native';
import { color, space, shadow, avatar } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts'; import { TicketShape } from '../ui/Ticket.tsx';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx'; import { createHubRouteFor } from '../create/CreateHubSheet.tsx'; // the hub's route table — on this line so line 128 (cited) does not move

// ── Entry definitions ──────────────────────────────────────────────────────────

interface QuickEntry {
  id: string;
  label: string;
  sublabel: string;
  icon: React.ComponentType<{ size: number; color: string; strokeWidth?: number }>;
  /** Own route. When unset, the Create hub's route for this id; none → "Soon". */
  route?: string;
}

const STANDARD_ENTRIES: QuickEntry[] = [
  {
    id: 'post',
    label: 'Post',
    sublabel: 'Share a text update, photo or moment',
    icon: PenLine,
  },
  {
    id: 'story',
    label: 'Story',
    sublabel: 'Disappearing photo or short video',
    icon: Camera,
  },
  {
    id: 'memory',
    label: 'Memory',
    sublabel: 'A photo gallery from your trip',
    icon: BookImage,
  },
  {
    id: 'event',
    label: 'Event',
    sublabel: 'Invite travelers to meet up',
    icon: CalendarDays,
  },
  {
    id: 'trip',
    label: 'Trip',
    sublabel: 'Plan or share a journey',
    icon: MapPin,
  },
];

const GEM_ENTRY: QuickEntry = {
  id: 'add_gem',
  label: 'Add a Gem',
  sublabel: 'Share a photo and a verified place',
  icon: Gem,
  route: '/media/add-gem',
};

// ── Props ──────────────────────────────────────────────────────────────────────

export interface MediaQuickCreateSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Show the Add a Gem entry unconditionally (in addition to flag check). */
  showGemEntry?: boolean;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function MediaQuickCreateSheet({
  visible,
  onClose,
  showGemEntry = false,
}: MediaQuickCreateSheetProps) {
  const insets = useSafeAreaInsets();
  const { isEnabled } = useFeatureFlags();

  const gemEnabled = isEnabled('MEDIA_HIDDEN_GEMS_CREATE_ENABLED');
  const showGem = showGemEntry && gemEnabled;

  // On the owner's iPhone (2026-10-22) Story, Memory, Event, Trip, Plan and
  // Group activity all opened /create — the camera — because the standard
  // rows shared one handler that never looked at which row was tapped. Each
  // row now opens what the Create hub opens for the same id (routeFor), and a
  // row with no live screen is "Soon" there and here: it is disabled rather
  // than falling back to /create.
  function handleEntry(entry: QuickEntry) {
    const target = routeFor(entry);
    if (!target) return; // coming soon — row is not tappable
    onClose();
    // Small delay so the modal animation plays cleanly before navigating.
    setTimeout(() => router.push(target as any), 80);
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={styles.backdrop} onPress={onClose} />

      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        {/* Grab bar */}
        <View style={styles.grab} />

        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Create</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close create menu" onPress={onClose} hitSlop={8} style={styles.closeBtn}>
            <X size={20} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>

        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
        >
          {/* Add a Gem — shown first when active (priority placement) */}
          {showGem && (
            <EntryRow
              entry={GEM_ENTRY}
              onPress={() => handleEntry(GEM_ENTRY)}
              highlight
            />
          )}

          {/* Standard content types */}
          {STANDARD_ENTRIES.map((entry) => (
            <EntryRow
              key={entry.id}
              entry={entry}
              onPress={() => handleEntry(entry)}
              comingSoon={!routeFor(entry)}
            />
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Routing ───────────────────────────────────────────────────────────────────

/**
 * Where a row goes: its own route (Add a Gem → /media/add-gem), otherwise the
 * route CreateHubSheet gives the same id — the hub's table is the one source,
 * so the two create menus cannot send one label to two screens. Undefined
 * means no live screen yet (no row is in that state since Plan and Group
 * activity were removed; the guard stays so a new row cannot crash).
 */
function routeFor(entry: QuickEntry): string | undefined {
  return entry.route ?? createHubRouteFor(entry.id);
}

// ── EntryRow ──────────────────────────────────────────────────────────────────

interface EntryRowProps {
  entry: QuickEntry;
  onPress: () => void;
  highlight?: boolean;
  /** No live destination yet — rendered disabled with a "Soon" badge, as in CreateHubSheet. */
  comingSoon?: boolean;
}

function EntryRow({ entry, onPress, highlight, comingSoon = false }: EntryRowProps) {
  const IconComponent = entry.icon;
  return (
    <Pressable
      style={({ pressed }) => [
        styles.row,
        highlight && styles.rowHighlight,
        comingSoon && styles.rowDisabled,
        !comingSoon && pressed && styles.rowPressed,
      ]}
      onPress={comingSoon ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={entry.label} accessibilityValue={{ text: comingSoon ? `Soon, ${entry.sublabel}` : entry.sublabel }}
      accessibilityState={{ disabled: comingSoon }}
    >
      <View style={styles.iconWrap}>
        {highlight ? <View style={styles.ticket}><TicketShape width={50} height={36} tilted /></View> : null}
        {/* In a view of its own: on the web only that lies above the ticket. */}
        <View>
          <IconComponent size={highlight ? 20 : 25} color={brand.ink} strokeWidth={2.1} />
        </View>
      </View>
      <View style={styles.rowText}>
        <View style={styles.rowLabelRow}>
          <Text
            style={[
              styles.rowLabel,
              highlight && styles.rowLabelHighlight,
              comingSoon && styles.rowLabelMuted,
            ]}
          >
            {entry.label}
          </Text>
          {comingSoon && (
            <View style={styles.soonBadge}>
              <Text style={styles.soonText}>Soon</Text>
            </View>
          )}
        </View>
        <Text style={[styles.rowSub, highlight && styles.rowSubHighlight]} numberOfLines={2}>
          {entry.sublabel}
        </Text>
      </View>
    </Pressable>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(20,20,22,0.55)',
  },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: corner.card + 8,
    borderTopRightRadius: corner.card + 8,
    maxHeight: '75%',
    ...shadow.float,
  },
  grab: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    marginTop: 10,
    marginBottom: 6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 24, paddingRight: 16,
    paddingVertical: 10,
  },
  headerTitle: {
    ...voice.section,
    color: brand.ink,
    flex: 1,
  },
  closeBtn: {
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: brand.soft,
  },
  list: {
    paddingHorizontal: space.lg,
    paddingBottom: space.lg,
    gap: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 64,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: corner.ticket,
  },
  rowHighlight: {
    backgroundColor: brand.ink,
    paddingVertical: 20,
    marginBottom: 8,
  },
  rowDisabled: {
    opacity: 0.55,
  },
  rowPressed: {
    opacity: 0.92, transform: [{ scale: 0.975 }],
  },
  iconWrap: {
    width: 50,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ticket: { position: 'absolute', left: 0, top: 2 },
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
    ...voice.button, fontSize: 18, lineHeight: 23,
    color: brand.ink,
  },
  rowLabelHighlight: {
    color: brand.paper,
  },
  rowLabelMuted: {
    color: brand.secondary,
  },
  rowSub: {
    fontSize: 14, lineHeight: 19, letterSpacing: -0.15,
    color: brand.secondary,
  },
  rowSubHighlight: {
    color: brand.onInk,
  },
  // "Soon" badge: a not-yet-live entry reads the same here and in CreateHubSheet.
  soonBadge: {
    backgroundColor: brand.soft,
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  soonText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '700',
    color: brand.secondary,
  },
});
