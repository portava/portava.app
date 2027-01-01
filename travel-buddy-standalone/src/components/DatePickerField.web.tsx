/**
 * DatePickerField (web) — browser-native date/time picker fallback.
 *
 * Renders an HTML <input type="date"> (or type="time") so web users get the
 * browser's built-in picker instead of typing raw text. Value stays an ISO
 * string ("YYYY-MM-DD" or "HH:MM") so callers are unchanged from native.
 */
import React, { useState } from 'react';
import { View, Pressable } from 'react-native';
import { Calendar, Clock, X } from 'lucide-react-native';
import { brand } from '../theme/brand.ts';
import { WEB_PICKER, WebPickerStyle, field, webInput } from './ui/formKit.tsx';

export interface DatePickerFieldProps {
  value: string; /** What the date is for, as the form writes it above the field. */ label?: string;
  onChange: (dateStr: string) => void;
  placeholder?: string;
  style?: object;
  mode?: 'date' | 'time';
  disabled?: boolean;
}

export function DatePickerField({ value, label, onChange, style, mode = 'date', disabled }: DatePickerFieldProps) {
  const [on, setOn] = useState(false);
  const Icon = mode === 'time' ? Clock : Calendar;
  return (
    <View style={[field.box, field.row, disabled && field.off, style, on && field.on]}>
      <Icon size={20} color={value ? brand.ink : brand.secondary} strokeWidth={2.2} />
      <WebPickerStyle />
      <input
        className={WEB_PICKER}
        type={mode}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOn(true)}
        onBlur={() => setOn(false)}
        style={webInput(!!value)}
        aria-label={label ?? (mode === 'time' ? 'Select time' : 'Select date')}
      />
      {value ? (
        <Pressable accessibilityRole="button" hitSlop={8} style={field.clear} disabled={disabled} onPress={() => onChange('')} accessibilityLabel={label ? `Clear ${label}` : 'Clear'}>
          <X size={16} color={brand.ink} strokeWidth={2.4} />
        </Pressable>
      ) : null}
    </View>
  );
}
