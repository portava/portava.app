import React from 'react';
import { Pressable, StyleSheet, View, type PanResponderInstance } from 'react-native';
import { ChevronDown, ChevronUp, Eye, EyeOff, GripVertical } from 'lucide-react-native';
import { PP } from '../../theme/passportTokens.ts';
import { NON_HIDEABLE_SECTIONS, SECTION_LABELS, type PassportSectionKey } from './passportSections.ts';

interface Props {
  section: PassportSectionKey;
  index: number;
  count: number;
  hidden: boolean;
  locked: boolean;
  dragging: boolean;
  onMove: (direction: -1 | 1) => void;
  onToggle: () => void;
  panHandlers: PanResponderInstance['panHandlers'];
}

/** Both Passport editors offer the same actions beside the existing drag handle. */
export function PassportSectionControls({
  section, index, count, hidden, locked, dragging, onMove, onToggle, panHandlers,
}: Props) {
  const label = SECTION_LABELS[section];
  const VisibilityIcon = hidden ? EyeOff : Eye;
  return (
    <>
      {NON_HIDEABLE_SECTIONS.includes(section) ? (
        <View style={styles.button} />
      ) : (
        <Pressable
          style={styles.button}
          disabled={locked || dragging}
          onPress={onToggle}
          accessibilityLabel={hidden ? `Show ${label}` : `Hide ${label}`}
          accessibilityRole="button"
        >
          <VisibilityIcon size={18} color={PP.inkMuted} />
        </Pressable>
      )}
      {([-1, 1] as const).map(direction => {
        const target = index + direction;
        const disabled = locked || dragging || target < 0 || target >= count;
        const Arrow = direction === -1 ? ChevronUp : ChevronDown;
        return (
          <Pressable
            key={direction}
            style={styles.button}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`Move ${label} ${direction === -1 ? 'up' : 'down'}`}
            accessibilityValue={{ text: `${index + 1} of ${count}` }}
            onPress={() => onMove(direction)}
          >
            <Arrow size={18} color={disabled ? PP.borderLight : PP.ink} />
          </Pressable>
        );
      })}
      <View {...panHandlers} pointerEvents={locked ? 'none' : 'auto'} style={styles.grip} accessible={false}>
        <GripVertical size={20} color={PP.inkMuted} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  grip: { paddingVertical: 14, paddingHorizontal: 4 },
});
