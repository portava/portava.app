/**
 * DurationPicker — bottom-sheet duration/timer selector.
 *
 * Used for: highlight expiration, countdown timers, activity length,
 * session windows, and any "how long" field.
 *
 * value / onChange work in SECONDS.
 *
 * Props:
 *   visible     — sheet visibility
 *   value       — selected duration in seconds (null = none)
 *   onChange    — called with seconds (or null)
 *   onClose     — dismiss
 *   title       — sheet title
 *   options     — override the default chip list
 *   allowClear  — show "No duration" option
 */
import React, { useState, useEffect } from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space, maxTextScale } from '../../theme/tokens.ts';
import { brand, displayText } from '../../theme/brand.ts';
import { SheetHead, choice, sheet } from '../ui/formKit.tsx';
import { formatDuration } from '../../lib/dateTime/formatters.ts';

export interface DurationOption {
  label: string;
  seconds: number;
  sub?: string;
}

const HOURS = 3600;

export const HIGHLIGHT_EXPIRY_OPTIONS: DurationOption[] = [
  { label: '3 h', seconds: 3 * HOURS, sub: 'Short story' },
  { label: '6 h', seconds: 6 * HOURS, sub: 'Half day' },
  { label: '12 h', seconds: 12 * HOURS },
  { label: '24 h', seconds: 24 * HOURS, sub: 'Default' },
  { label: '48 h', seconds: 48 * HOURS },
];

export const DEFAULT_DURATION_OPTIONS: DurationOption[] = [
  { label: '15 min', seconds: 15 * 60 },
  { label: '30 min', seconds: 30 * 60 },
  { label: '1 h', seconds: HOURS },
  { label: '2 h', seconds: 2 * HOURS },
  { label: '3 h', seconds: 3 * HOURS },
  { label: '6 h', seconds: 6 * HOURS },
  { label: '12 h', seconds: 12 * HOURS },
  { label: '24 h', seconds: 24 * HOURS },
  { label: '48 h', seconds: 48 * HOURS },
];

interface Props {
  visible: boolean;
  value?: number | null;
  onChange: (seconds: number | null) => void;
  onClose: () => void;
  title?: string;
  options?: DurationOption[];
  allowClear?: boolean;
  showChips?: boolean;
}

export function DurationPicker({
  visible, value, onChange, onClose, title, options, allowClear = false, showChips = false,
}: Props) {
  const insets = useSafeAreaInsets();
  const list = options ?? DEFAULT_DURATION_OPTIONS;
  const [selected, setSelected] = useState<number | null>(value ?? null);

  useEffect(() => {
    if (visible) setSelected(value ?? null);
  }, [visible]);

  function pick(s: number) {
    setSelected(s);
    onChange(s);
    onClose();
  }

  if (showChips) {
    return (
      <View style={choice.row}>
        {list.map((o) => (
          <Pressable accessibilityRole="button" accessibilityState={{ selected: selected === o.seconds }} aria-pressed={selected === o.seconds}
            key={o.seconds}
            style={({ pressed }) => [choice.chip, o.sub ? s.twoLines : null, selected === o.seconds && choice.on, pressed && choice.pressed]}
            onPress={() => pick(o.seconds)}
          >
            <Text style={[choice.text, selected === o.seconds && choice.textOn]}>
              {o.label}
            </Text>
            {o.sub && (
              <Text style={[choice.small, selected === o.seconds && choice.smallOn]}>
                {o.sub}
              </Text>
            )}
          </Pressable>
        ))}
        {allowClear && selected !== null && (
          <Pressable accessibilityRole="button" style={({ pressed }) => [choice.chip, pressed && choice.pressed]} onPress={() => { setSelected(null); onChange(null); onClose(); }}>
            <Text style={choice.text}>Clear</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={sheet.room}>
        <Pressable accessible={false} style={sheet.shade} onPress={onClose} />
        <View style={[sheet.body, s.sheet, { paddingBottom: insets.bottom + 16 }]}>
          <SheetHead title={title ?? 'Select Duration'} onClose={onClose} />

          {selected !== null && (
            <Text style={s.current} accessibilityLabel={`${formatDuration(selected)} selected`} maxFontSizeMultiplier={maxTextScale.tight}>{formatDuration(selected)}</Text>
          )}

          <ScrollView style={s.scroll} contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
            {list.map((o) => (
              <Pressable accessibilityRole="button" accessibilityState={{ selected: selected === o.seconds }} aria-pressed={selected === o.seconds}
                key={o.seconds}
                style={({ pressed }) => [choice.tile, s.tile, selected === o.seconds && choice.on, pressed && choice.pressed]}
                onPress={() => pick(o.seconds)}
              >
                <Text style={[s.length, selected === o.seconds && choice.textOn]} maxFontSizeMultiplier={maxTextScale.control}>
                  {o.label}
                </Text>
                {o.sub && (
                  <Text style={[choice.small, selected === o.seconds && choice.smallOn]}>
                    {o.sub}
                  </Text>
                )}
              </Pressable>
            ))}

            {allowClear && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, s.none, pressed && choice.pressed]} onPress={() => { onChange(null); onClose(); }}>
                <Text style={sheet.secondText}>No duration</Text>
              </Pressable>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '80%' },
  current: { ...displayText(56), color: brand.ink, paddingHorizontal: 20, paddingBottom: space.lg },
  // Content-sized, shrinking only past the sheet's maxHeight — `flex: 1` laid the list out to 0pt (see GlobalTimePicker).
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: 20, paddingBottom: space.sm },
  tile: { flexGrow: 1, flexBasis: '30%', minWidth: 92 },
  length: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.7, color: brand.ink },
  twoLines: { flexDirection: 'column', gap: 0, borderRadius: 20, paddingVertical: 8 },
  none: { width: '100%' },
});
