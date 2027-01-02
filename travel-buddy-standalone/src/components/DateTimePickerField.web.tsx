/**
 * DateTimePickerField (web) — browser-native fallback for the Date-based
 * DatePickerField. Renders an HTML <input type="date"> / <input type="time">
 * so web users get a real picker instead of the native module (which is
 * unavailable on web). onChange still emits a Date, matching the native API.
 */
import React, { useState } from 'react';
import { View, Pressable, StyleSheet } from 'react-native';
import { Calendar, Clock, X } from 'lucide-react-native';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { WEB_PICKER, WebPickerStyle, field, webInput } from './ui/formKit.tsx';

interface Props {
  value: Date | null; /** What the date or the hour is for, as the form writes it above the field. */ label?: string;
  onChange: (date: Date) => void;
  onClear?: () => void;
  minimumDate?: Date;
  placeholder?: string;
  mode?: 'date' | 'time';
}

function toYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toHHMM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function DatePickerField({
  value, label, onChange, onClear, minimumDate, mode = 'date',
}: Props) {
  const [on, setOn] = useState(false);
  const str = value ? (mode === 'time' ? toHHMM(value) : toYMD(value)) : '', Icon = mode === 'time' ? Clock : Calendar;
  return (
    <View style={s.row}>
      <View style={[field.box, field.row, s.field, on && field.on]}>
        <Icon size={20} color={value ? brand.ink : brand.secondary} strokeWidth={2.2} />
        <WebPickerStyle />
        <input
          className={WEB_PICKER}
          type={mode}
          value={str}
          min={mode === 'date' && minimumDate ? toYMD(minimumDate) : undefined}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            const d = mode === 'time'
              ? new Date(`1970-01-01T${v}:00`)
              : new Date(`${v}T00:00:00`);
            if (!isNaN(d.getTime())) onChange(d);
          }}
          onFocus={() => setOn(true)}
          onBlur={() => setOn(false)}
          style={webInput(!!value)}
          aria-label={label ?? (mode === 'time' ? 'Select time' : 'Select date')}
        />
      </View>
      {value && onClear ? (
        <Pressable hitSlop={8} onPress={onClear} accessibilityRole="button" accessibilityLabel={label ? `Clear ${label}` : 'Clear'} style={field.clear}>
          <X size={16} color={brand.ink} strokeWidth={2.4} />
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  field: { flex: 1 },
});
