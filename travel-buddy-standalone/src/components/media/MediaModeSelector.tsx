/**
 * MediaModeSelector — horizontal Watch · Grid · Gems mode picker.
 *
 * Rendering rules:
 *   - It is the small sister of the tab bar: an ink pill with the chosen mode in orange.
 *   - Watch and Gems overlay full-screen media: there the ink is slightly translucent,
 *     over the shade that the tab draws behind its whole top.
 *   - Grid uses a solid surface (color.paper): there the ink is solid.
 *
 * Accessibility:
 *   - Each item has accessibilityRole="tab" and accessibilityState selected.
 *   - Minimum 44pt touch targets enforced. With large text the room beside the names gives way, so that the pill stays clear of its neighbors.
 *   - Web: keyboard-focusable via focusable prop.
 */

import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform, useWindowDimensions,
} from 'react-native';
import type { MediaMode } from '../../stores/mediaStore.ts';
import { brand, voice } from '../../theme/brand.ts';
import { barPad, barPrint, MODE_PADDING, modeRoom } from './roamBars.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ModeItem {
  key: MediaMode;
  label: string;
}

interface MediaModeSelectorProps {
  /** Which modes are currently enabled (controlled by MEDIA_VIEW_MODE_* flags). */
  modes: ModeItem[];
  /** Currently active mode. */
  selectedMode: MediaMode;
  /** Called when the user selects a different mode. */
  onSelect: (mode: MediaMode) => void;
}

// ── Backing surfaces ─────────────────────────────────────────────────────────
// Watch and Gems overlay full-screen media → translucent pill.
// Grid sits on a solid surface → opaque pill.

const IMMERSIVE_MODES: MediaMode[] = ['watch', 'gems', 'world']; // 'world' (census-media §34, F1): drawn under the World header, on ink

function isImmersive(mode: MediaMode): boolean {
  return IMMERSIVE_MODES.includes(mode);
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MediaModeSelector({ modes, selectedMode, onSelect }: MediaModeSelectorProps) {
  const immersive = isImmersive(selectedMode), { width, fontScale } = useWindowDimensions(), names = modes.map(({ label }) => label), pad = barPad(names, modeRoom(width), fontScale), print = { fontSize: barPrint(names, modeRoom(width), fontScale) };

  return (
    <View
      style={[styles.row, immersive ? styles.rowImmersive : styles.rowSolid]}
      accessibilityRole="tablist"
    >
      {modes.map(({ key, label }) => {
        const active = key === selectedMode;
        return (
          <Pressable
            key={key}
            testID={`mode-chip-${key}`}
            style={({ pressed }) => [
              styles.item, { paddingHorizontal: pad, minWidth: pad < 16 ? 44 : 64 },
              pressed && styles.itemPressed,
            ]}
            onPress={() => onSelect(key)}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }} {...webState({ selected: active }, 'tab')}
            // Web keyboard navigation
            {...(Platform.OS === 'web' ? { focusable: true } : {})}
          >
            {active ? <View style={styles.selected} /> : null}
            <Text style={[styles.label, print, active && styles.labelActive]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignSelf: 'center',
    borderRadius: 999,
    overflow: 'hidden',
    marginHorizontal: 12,
  },
  rowImmersive: {
    marginBottom: 8, // the World header goes on right below it
    borderWidth: 1,
    borderColor: brand.inkLine,
    backgroundColor: 'rgba(20,20,22,0.82)', // census-media §31.12: an ink backing at which the inactive label clears 4.5:1 over a white frame
  },
  rowSolid: {
    backgroundColor: brand.ink,
  },
  item: {
    // At least 44pt tall. What lies below counts on this height: see roamBars. The room beside the name: barPad.
    paddingVertical: MODE_PADDING,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 1,
    minHeight: 44,
  },
  /** Inside the edge of the pill all round, as in the tab bar. The whole height still takes the touch. */
  selected: {
    position: 'absolute', top: 4, bottom: 4, left: 4, right: 4, borderRadius: 999,
    backgroundColor: brand.orange,
  },
  itemPressed: {
    opacity: 0.75,
  },
  label: {
    ...voice.button, fontSize: 15,
    color: brand.onInk,
  },
  labelActive: {
    color: brand.ink,
    fontWeight: '800',
  },
});
