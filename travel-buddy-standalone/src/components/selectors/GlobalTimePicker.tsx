/**
 * GlobalTimePicker — app-wide time picker with quick presets.
 *
 * Shows a bottom sheet with preset options (Now, Morning, Afternoon, Evening…)
 * and a "Custom" option that opens the native time picker.
 *
 * Props:
 *   visible    — sheet visibility
 *   value      — currently selected time as "HH:mm" (24h, local)
 *   onChange   — called with "HH:mm" string (or null to clear)
 *   onClose    — dismiss sheet
 *   title      — optional sheet title
 *   presets    — override preset list
 *   allowClear — show a "No time" option (default false)
 */
import React, { useState, useEffect } from 'react'; import { useKeyboardAway } from '../../hooks/useKeyboardAway.ts';
import {
  View, Text, Pressable, StyleSheet, ScrollView, Platform, useWindowDimensions,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { Clock } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space, maxTextScale } from '../../theme/tokens.ts';
import { brand, displayText } from '../../theme/brand.ts';
import { SheetHead, WEB_FACE, choice, sheet } from '../ui/formKit.tsx';
import { fromHHmm, toHHmm, formatDisplayTime } from '../../lib/dateTime/formatters.ts';

export interface TimePreset {
  label: string;
  value: string;
  sub?: string;
}

const DEFAULT_PRESETS: TimePreset[] = [
  { label: 'Morning', value: '08:00', sub: '8:00 AM' },
  { label: 'Noon', value: '12:00', sub: '12:00 PM' },
  { label: 'Afternoon', value: '14:00', sub: '2:00 PM' },
  { label: 'Evening', value: '18:00', sub: '6:00 PM' },
  { label: 'Tonight', value: '21:00', sub: '9:00 PM' },
  { label: 'Late Night', value: '23:00', sub: '11:00 PM' },
];

interface Props {
  visible: boolean;
  value?: string | null;
  onChange: (value: string | null) => void;
  onClose: () => void;
  title?: string;
  presets?: TimePreset[];
  allowClear?: boolean;
}

export function GlobalTimePicker({
  visible, value, onChange, onClose, title, presets, allowClear = false,
}: Props) {
  'use no memo'; const insets = useSafeAreaInsets(), { fontScale } = useWindowDimensions();
  const list = presets ?? DEFAULT_PRESETS;

  const [showNative, setShowNative] = useState(false);
  const [nativeDate, setNativeDate] = useState<Date>(new Date());
  const [pendingValue, setPendingValue] = useState<string | null>(value ?? null); const shown = useKeyboardAway(visible);

  useEffect(() => {
    if (visible) {
      setPendingValue(value ?? null);
      setShowNative(false);
      const d = value ? fromHHmm(value) : new Date();
      setNativeDate(d ?? new Date());
    }
  }, [visible]);

  function pickPreset(preset: TimePreset) {
    setPendingValue(preset.value);
    onChange(preset.value);
    onClose();
  }

  function pickNow() {
    const now = new Date();
    const hhmm = toHHmm(now);
    setPendingValue(hhmm);
    onChange(hhmm);
    onClose();
  }

  function openCustom() {
    const d = pendingValue ? fromHHmm(pendingValue) : new Date();
    setNativeDate(d ?? new Date());
    setShowNative(true);
  }

  function handleNativeChange(event: DateTimePickerEvent, selectedDate?: Date) {
    if (Platform.OS === 'android') {
      setShowNative(false);
      if (event.type === 'set' && selectedDate) {
        const hhmm = toHHmm(selectedDate);
        setPendingValue(hhmm);
        onChange(hhmm);
        onClose();
      }
    } else {
      if (selectedDate) {
        setNativeDate(selectedDate);
        const hhmm = toHHmm(selectedDate);
        setPendingValue(hhmm);
      }
    }
  }

  function confirmCustom() {
    const hhmm = toHHmm(nativeDate);
    onChange(hhmm);
    setShowNative(false);
    onClose();
  }

  const selectedLabel = pendingValue
    ? (() => { const d = fromHHmm(pendingValue); return d ? formatDisplayTime(d) : pendingValue; })()
    : null;

  /** One time to pick: the clock in large digits, and what people call that hour under it. */
  const tile = (key: string, words: string, clock: string | undefined, onPress: () => void, chosen?: boolean) => (
    <Pressable key={key} accessibilityRole="button" accessibilityState={chosen === undefined ? undefined : { selected: chosen }} aria-pressed={chosen}
      style={({ pressed }) => [choice.tile, s.tile, fontScale > 1.15 && s.half, chosen && choice.on, pressed && choice.pressed]} onPress={onPress}>
      {/* On one line: "12:00 PM" is the widest of them, and a tile is a third of a phone. */}
      {clock ? <Text style={[s.clock, chosen && choice.textOn]} maxFontSizeMultiplier={maxTextScale.tight} numberOfLines={1} adjustsFontSizeToFit>{clock.replace(' ', '\u00A0')}</Text> : null}
      <Text style={[clock ? s.words : s.clock, chosen && (clock ? choice.smallOn : choice.textOn)]} maxFontSizeMultiplier={maxTextScale.control}>{words}</Text>
    </Pressable>
  );

  return (
    <Modal visible={shown} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={sheet.room}>
        <Pressable accessible={false} style={sheet.shade} onPress={onClose} />
        <View style={[sheet.body, s.sheet, { paddingBottom: insets.bottom + 16 }]}>
          <SheetHead title={title ?? 'Select Time'} onClose={onClose} closeLabel="Close time picker" />

          {selectedLabel && !showNative && (
            <Text style={s.current} accessibilityLiveRegion="polite" maxFontSizeMultiplier={maxTextScale.tight}>{selectedLabel}</Text>
          )}

          <ScrollView style={s.scroll} contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
            {tile('now', 'Now', formatDisplayTime(new Date()), pickNow)}
            {list.map((p) => tile(p.value, p.label, p.sub, () => pickPreset(p), pendingValue === p.value))}
            <Pressable accessibilityRole="button" style={({ pressed }) => [choice.tile, s.wide, showNative && s.open, pressed && choice.pressed]} onPress={openCustom}>
              <Clock size={24} color={brand.ink} strokeWidth={2.2} />
              <View style={{ flex: 1 }}>
                <Text style={choice.text}>Custom…</Text>
                <Text style={s.words}>Choose any time</Text>
              </View>
            </Pressable>
            {allowClear && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, s.none, pressed && choice.pressed]} onPress={() => { onChange(null); onClose(); }}>
                <Text style={sheet.secondText}>No time</Text>
              </Pressable>
            )}
          </ScrollView>

          {/* Web fallback: browser-native time input for custom */}
          {showNative && Platform.OS === 'web' && (
            <View style={s.custom}>
              <input
                type="time"
                value={toHHmm(nativeDate)}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) return;
                  const d = fromHHmm(v);
                  if (d) setNativeDate(d);
                }}
                style={webInputStyle}
                aria-label="Select time"
              />
              <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, pressed && choice.pressed]} onPress={confirmCustom}>
                <Text style={sheet.mainText}>Done</Text>
              </Pressable>
            </View>
          )}

          {/* Native time picker for custom */}
          {showNative && Platform.OS !== 'web' && (
            <View style={s.custom}>
              <DateTimePicker
                mode="time"
                value={nativeDate}
                display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                onChange={handleNativeChange}
              />
              {Platform.OS === 'ios' && (
                <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, pressed && choice.pressed]} onPress={confirmCustom}>
                  <Text style={sheet.mainText}>Done</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const webInputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: `2px solid ${brand.ink}`,
  borderRadius: 20,
  outline: 'none',
  background: brand.paper,
  accentColor: brand.ink,
  fontFamily: WEB_FACE,
  fontSize: 44,
  fontWeight: 900,
  letterSpacing: -1.6,
  color: brand.ink,
  padding: '10px 18px',
  minWidth: 0,
};

const s = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  current: { ...displayText(56), color: brand.ink, paddingHorizontal: 20, paddingBottom: space.lg, fontVariant: ['tabular-nums'] },
  // Content-sized, shrinking only past the sheet's maxHeight. `flex: 1` (basis 0) inside this content-sized sheet laid
  // out to 0pt on iOS: the sheet opened as a bare title with no presets and no "Custom…" — no time could be picked.
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: 20, paddingBottom: space.sm },
  tile: { flexGrow: 1, flexBasis: '30%', minWidth: 98, paddingHorizontal: 11 },
  // With larger text "Afternoon" is wider than a third of a phone, and was broken inside the word.
  half: { flexBasis: '45%' },
  clock: { fontSize: 19, lineHeight: 25, fontWeight: '800', letterSpacing: -0.9, color: brand.ink, fontVariant: ['tabular-nums'] },
  words: { ...choice.small },
  wide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: space.md, width: '100%', minHeight: 64 },
  open: { backgroundColor: brand.tint },
  none: { width: '100%' },
  custom: { paddingHorizontal: 20, paddingTop: space.md, gap: space.md },
});
