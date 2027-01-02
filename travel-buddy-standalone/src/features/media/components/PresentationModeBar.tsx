/**
 * PresentationModeBar — per-lens presentation-mode selector (spec §5).
 *
 * Overview · Visual · Map · Time · Grid · Timeline — the modes vary per lens
 * (§5 table), so it offers only the modes the active lens supports and
 * hides itself when a lens has just one mode (e.g. PEOPLE = Visual only).
 *
 * One button that names the view, and under it, while it is open, the others.
 */
import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import type { PresentationMode } from '../types/mediaContext.ts';
import { MODE_LABELS } from '../state/lens.ts';
import { COLUMN, WorldChip, kit } from './worldKit.tsx';
import { webState } from '../../../lib/spokenOnWeb.ts';

export interface PresentationModeButtonProps {
  modes: PresentationMode[];
  active: PresentationMode;
  expanded: boolean;
  onToggle: () => void;
  onPhoto?: boolean;
}

export function PresentationModeButton({ modes, active, expanded, onToggle, onPhoto = false }: PresentationModeButtonProps) {
  if (modes.length <= 1) return null;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Change view, currently ${MODE_LABELS[active]}`}
      accessibilityState={{ expanded }} {...webState({ expanded })} onPress={onToggle} hitSlop={4}
      style={({ pressed }) => [kit.chip, onPhoto && kit.glass, pressed && kit.pressed]}>
      <Text style={[kit.chipText, styles.word]}>{MODE_LABELS[active]}</Text>
      <Chevron size={17} color={color.onInk} strokeWidth={2.4} />
    </Pressable>
  );
}

export interface PresentationModeBarProps {
  modes: PresentationMode[];
  active: PresentationMode;
  onSelect: (mode: PresentationMode) => void;
  onPhoto?: boolean;
}

export function PresentationModeBar({ modes, active, onSelect, onPhoto = false }: PresentationModeBarProps) {
  if (modes.length <= 1) return null;
  return (
    <View style={styles.bar}>
      {modes.map((mode) => (
        <WorldChip key={mode} title={MODE_LABELS[mode]} selected={mode === active} onPhoto={onPhoto}
          onPress={() => onSelect(mode)} accessibilityLabel={MODE_LABELS[mode]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  word: { color: color.onInk },
  bar: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6 },
});
