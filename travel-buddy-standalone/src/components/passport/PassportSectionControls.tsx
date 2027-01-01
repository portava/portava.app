import React from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type PanResponderInstance } from 'react-native';
import { ChevronDown, ChevronUp, Eye, EyeOff, GripVertical } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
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
  // On the narrowest phones the buttons stand closer, or the row would push its handle over the edge. The room to press stays.
  const narrow = useWindowDimensions().width < 360;
  const button = narrow ? [styles.button, styles.buttonNarrow] : styles.button;
  const hitSlop = narrow ? { left: 4, right: 4 } : undefined;
  return (
    <>
      {NON_HIDEABLE_SECTIONS.includes(section) ? (
        <View style={button} />
      ) : (
        <Pressable
          style={button}
          hitSlop={hitSlop}
          disabled={locked || dragging}
          onPress={onToggle}
          accessibilityLabel={hidden ? `Show ${label}` : `Hide ${label}`}
          accessibilityRole="button"
        >
          <VisibilityIcon size={20} strokeWidth={2.1} color={hidden ? brand.secondary : brand.ink} />
        </Pressable>
      )}
      {([-1, 1] as const).map(direction => {
        const target = index + direction;
        const disabled = locked || dragging || target < 0 || target >= count;
        const Arrow = direction === -1 ? ChevronUp : ChevronDown;
        return (
          <Pressable
            key={direction}
            style={button}
            hitSlop={hitSlop}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`Move ${label} ${direction === -1 ? 'up' : 'down'}`}
            accessibilityValue={{ text: `${index + 1} of ${count}` }}
            onPress={() => onMove(direction)}
          >
            <Arrow size={20} strokeWidth={2.3} color={disabled ? brand.line : brand.ink} />
          </Pressable>
        );
      })}
      <View {...panHandlers} pointerEvents={locked ? 'none' : 'auto'} style={styles.grip} accessible={false}>
        <GripVertical size={20} color={brand.secondary} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  buttonNarrow: { width: 36 },
  grip: { paddingVertical: 14, paddingHorizontal: 4 },
});
