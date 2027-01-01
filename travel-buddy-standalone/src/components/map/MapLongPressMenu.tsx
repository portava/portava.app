/**
 * MapLongPressMenu — the §25 long-press context menu.
 *
 *     "Long-press actions:
 *      Meet here. Save location. Add to Trip. Ask Compass about here.
 *      Share permitted location. Create checkpoint. Report what is here."
 *
 * WHAT THIS IS
 * ============
 * A dismissible menu anchored to the point the user pressed. It renders exactly
 * what `features/map/interaction/longPress.ts` resolved and nothing else: no
 * availability logic, no privacy decision, no I/O, no navigation. Selecting an
 * entry emits `onSelect(action, target)` and the map screen routes the slug to
 * its canonical flow — the same division of labour as `MapBottomActions`.
 *
 * IT ACTS ON A POINT, NOT ON A SELECTION
 * ======================================
 * Unlike the rail, this menu is frequently opened on EMPTY MAP: "Meet here" and
 * "Create checkpoint" are mostly pressed on a spot with no object. `target` is
 * therefore a `LongPressTarget` — either an object or a bare coordinate — and
 * the header line comes from `describeTarget`, which coarsens a coordinate and
 * refuses to name anyone at a §23 rung that forbids identity.
 *
 * NOTHING IS HIDDEN
 * =================
 * All seven rows always render, in §25's order. An unavailable row is dimmed
 * and states its reason below its name instead of vanishing — the reason
 * belongs next to the control. How tall that makes the menu depends on the
 * reasons and on the size of the text, so it is placed by its measured height,
 * and it scrolls where the screen is not tall enough for it.
 *
 * The second line of the SHARE row is the §37 bound the share would open with
 * ("Place-level · expires in 60 min"). That is not decoration: §37 forbids
 * permanent exact-location sharing, so the menu says out loud how coarse and
 * how short-lived the share is BEFORE the user taps it.
 *
 * LABELS
 * ======
 * The §25 wording lives once, in `MapBottomActions.LONG_PRESS_ACTIONS`. This
 * file reads it rather than restating it, and iterates it directly so the
 * rendered order is that list's order.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bookmark,
  CalendarPlus,
  Compass,
  Flag,
  Milestone,
  Share2,
  Users, type LucideIcon,
} from 'lucide-react-native';

import { avatar } from '../../theme/tokens.ts';
import { corner } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk } from './mapLook.ts';
import type { MapAction } from '../../types/mapObjects.ts';
import {
  describeTarget,
  longPressItemFor,
  resolveLongPressActions,
  type LongPressContext,
  type LongPressItem,
  type LongPressShareBound,
  type LongPressTarget,
} from '../../features/map/interaction/longPress.ts';
import { LONG_PRESS_ACTIONS } from './MapBottomActions.tsx';

// ── Geometry ──────────────────────────────────────────────────────────────────

const MENU_WIDTH = 288;
const ROW_MIN_HEIGHT = 52;
/** A row with a reason on two lines. */
const ROW_WITH_REASON = 72;
const HEADER_HEIGHT = 54;
const MENU_PADDING = 8;
/** Keep the card off the screen edges and clear of the finger. */
const EDGE_MARGIN = 12;
const ANCHOR_GAP = 14;
/** Matches `SHEET_CLOSE_MS` in lib/deferredNavigate.ts — see `handlePress`. */
const MENU_CLOSE_MS = 320;

/** Until it has been measured. */
const ESTIMATED_HEIGHT =
  HEADER_HEIGHT + ROW_WITH_REASON * LONG_PRESS_ACTIONS.length + MENU_PADDING * 2;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/** Where in the window the press happened, in screen px. */
export interface LongPressAnchor {
  x: number;
  y: number;
}

function placeMenu(
  anchor: LongPressAnchor | null | undefined,
  win: { width: number; height: number },
  safe: { top: number; bottom: number },
  measured: number,
): { left: number; top: number; maxHeight: number } {
  const first = safe.top + EDGE_MARGIN, last = win.height - safe.bottom - EDGE_MARGIN;
  const maxHeight = Math.max(ROW_MIN_HEIGHT, last - first), height = Math.min(measured, maxHeight);
  const maxLeft = Math.max(EDGE_MARGIN, win.width - MENU_WIDTH - EDGE_MARGIN);

  if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
    // No anchor supplied — centre it rather than guessing at a press point.
    return {
      left: clamp((win.width - MENU_WIDTH) / 2, EDGE_MARGIN, maxLeft),
      top: clamp((win.height - height) / 2, first, last - height),
      maxHeight,
    };
  }

  const left = clamp(anchor.x - MENU_WIDTH / 2, EDGE_MARGIN, maxLeft);
  const below = anchor.y + ANCHOR_GAP;
  // Prefer below the finger; flip above when it would run off the bottom.
  const top =
    below + height <= last
      ? below
      : anchor.y - ANCHOR_GAP - height;
  return { left, top: clamp(top, first, last - height), maxHeight };
}

// ── Row presentation ──────────────────────────────────────────────────────────

const ACTION_ICONS: Record<string, LucideIcon> = {
  meet_here: Users,
  save: Bookmark,
  add_to_trip: CalendarPlus,
  ask_compass: Compass,
  share: Share2,
  create_checkpoint: Milestone,
  report: Flag,
};

/** How the §23 rung a share is capped to reads to a human. */
const SHARE_RUNG_LABEL: Record<string, string> = {
  aggregate_only: 'Area only',
  approximate: 'Approximate',
  place_level: 'Place-level',
  precise_temporary: 'Exact, temporary',
};

/**
 * The share row's second line: what it shares, and for how long.
 *
 * Both halves are stated because both are the §37 bound — a rung with no expiry
 * is still permanent sharing, and an expiry with no rung still says nothing
 * about precision.
 */
export function shareBoundLabel(bound: LongPressShareBound): string {
  const rung = SHARE_RUNG_LABEL[bound.privacyClass] ?? 'Approximate';
  const minutes = Math.max(1, Math.round(bound.ttlMs / 60_000));
  return `${rung} · expires in ${minutes} min`;
}

/** The second line of a row: the §37 bound when enabled, the reason when not. */
function subtitleFor(item: LongPressItem | null): string | null {
  if (!item) return null;
  if (!item.enabled) return item.reason ?? 'Not available here';
  if (item.action === 'share' && item.shareBound) return shareBoundLabel(item.shareBound);
  return null;
}

// ── Component ─────────────────────────────────────────────────────────────────

export interface MapLongPressMenuProps {
  /** The press target — an object, or the bare coordinate that was pressed. */
  target: LongPressTarget | null;
  visible: boolean;
  /** Emitted for an ENABLED row only. The screen routes the slug to its flow. */
  onSelect: (action: MapAction, target: LongPressTarget) => void;
  onClose: () => void;
  /**
   * Screen coordinates of the press, so the menu opens under the finger.
   * Omitted ⇒ centred.
   */
  anchor?: LongPressAnchor | null;
  /**
   * Context the availability rules read: the group a checkpoint would go to,
   * the purpose/grant/TTL a share is opened under. Forwarded verbatim to
   * `resolveLongPressActions` — this component decides none of it.
   */
  context?: LongPressContext;
  /**
   * Optional hook for a disabled tap. When omitted the row simply does nothing
   * beyond the reason it already shows.
   */
  onUnavailable?: (action: MapAction, reason: string) => void;
}

export function MapLongPressMenu({
  target,
  visible,
  onSelect,
  onClose,
  anchor = null,
  context,
  onUnavailable,
}: MapLongPressMenuProps) {
  const win = useWindowDimensions();
  const { top: safeTop, bottom: safeBottom } = useSafeAreaInsets();
  const [height, setHeight] = useState(ESTIMATED_HEIGHT);

  const items = useMemo(
    () => (visible ? resolveLongPressActions(target, context) : []),
    [visible, target, context],
  );

  const position = useMemo(
    () => placeMenu(anchor, { width: win.width, height: win.height }, { top: safeTop, bottom: safeBottom }, height),
    [anchor, win.width, win.height, safeTop, safeBottom, height],
  );

  const handlePress = useCallback(
    (item: LongPressItem) => {
      if (!target) return;
      if (!item.enabled) {
        if (onUnavailable) onUnavailable(item.action, item.reason ?? 'Not available here');
        return;
      }
      // Close first, THEN hand the slug over after the dismissal animation.
      // The screen's handler may push a route or open a sheet, and doing that
      // in the same tick as the close is the BUG CC/CD dead-back-button race
      // (see lib/deferredNavigate.ts). Deferring here means every handler the
      // screen wires up is safe, whether or not it happens to navigate.
      onClose();
      setTimeout(() => onSelect(item.action, target), MENU_CLOSE_MS);
    },
    [onClose, onSelect, onUnavailable, target],
  );

  if (!visible || !target) return null;

  const heading = describeTarget(target);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable
        style={s.backdrop}
        onPress={onClose} onAccessibilityTap={onClose /* VoiceOver: the menu can lie over the middle */}
        accessibilityLabel="Dismiss menu"
        accessibilityRole="button"
        testID="map-long-press-backdrop"
      />

      <View
        style={[s.menu, position]}
        onLayout={(e) => setHeight(Math.ceil(e.nativeEvent.layout.height))}
        accessibilityRole="menu"
        accessibilityLabel={`Actions for ${heading}`}
        testID="map-long-press-menu"
      >
        <View style={s.header}>
          <Text style={s.heading} numberOfLines={2} testID="map-long-press-title">
            {heading}
          </Text>
        </View>

        <ScrollView testID="map-long-press-rows" style={s.rows} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">
        {LONG_PRESS_ACTIONS.map((spec) => {
          const item = longPressItemFor(items, spec.action);
          const enabled = item?.enabled === true;
          const subtitle = subtitleFor(item);
          const Icon = ACTION_ICONS[spec.action] ?? Compass;

          return (
            <Pressable
              key={spec.action}
              testID={`map-long-press-${spec.action}`}
              onPress={() => (item ? handlePress(item) : undefined)}
              style={({ pressed }) => [s.row, pressed && enabled && s.rowPressed]}
              accessibilityRole="menuitem"
              accessibilityLabel={spec.label}
              // The row stays tappable so a disabled action can explain itself;
              // `disabled` in the a11y state is what assistive tech announces.
              accessibilityState={{ disabled: !enabled }}
              accessibilityHint={subtitle ?? undefined}
            >
              <View style={[s.rowIcon, !enabled && s.dim]}>
                <Icon size={19} color={enabled ? mapInk.words : mapInk.quiet} strokeWidth={2.2} />
              </View>
              <View style={s.rowText}>
                <Text style={[s.rowLabel, !enabled && s.rowLabelDisabled]}>
                  {spec.label}
                </Text>
                {subtitle ? (
                  <Text style={s.rowSubtitle}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
        </ScrollView>
      </View>
    </Modal>
  );
}

export default MapLongPressMenu;

// ── Styles ────────────────────────────────────────────────────────────────────

// The dark ground of everything over the map (mapLook.ts): round, bold rows, the signs in wells of their own.
const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(4,6,8,0.40)',
  },
  menu: {
    position: 'absolute',
    width: MENU_WIDTH,
    backgroundColor: mapChrome.surface,
    borderRadius: corner.card,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    padding: MENU_PADDING,
    ...mapChrome.float,
    elevation: 12,
  },
  header: {
    minHeight: HEADER_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 4,
  },
  /** As tall as its rows, or less where the menu has reached its greatest height. */
  rows: { flexGrow: 0, flexShrink: 1 },
  heading: { fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.7, color: mapInk.words },
  row: {
    minHeight: ROW_MIN_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 18,
  },
  rowPressed: { backgroundColor: mapChrome.surfaceInset },
  rowIcon: { width: avatar.s38, height: avatar.s38, borderRadius: avatar.s38 / 2, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  dim: { backgroundColor: 'transparent' },
  rowText: { flex: 1 },
  rowLabel: { fontSize: 17, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: mapInk.words },
  rowLabelDisabled: { color: mapInk.quiet, fontWeight: '600' },
  rowSubtitle: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1, color: mapInk.quiet },
});
