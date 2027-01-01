import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Platform,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { Calendar, X } from 'lucide-react-native';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { formatISODay, toISODate } from '../lib/dateTime/formatters.ts'; import { useKeyboardAway } from '../hooks/useKeyboardAway.ts';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { SheetHead, choice, field, sheet } from './ui/formKit.tsx';

export interface DatePickerFieldProps {
  value: string; /** What the date is for, as the form writes it above the field. */ label: string;
  onChange: (dateStr: string) => void;
  placeholder?: string;
  style?: object;
  disabled?: boolean;
}

/**
 * A day has no zone, so it goes to the wheel and back as noon in UTC, and the wheel is told to go by UTC. On the
 * phone's own clock it could change on the way: the engine counts with the zone as it is today, the wheel with what it
 * was in that year, and midnight of a birth date can still be the day before. Without a day yet: the person's today.
 */
function toDate(dateStr: string): Date {
  const d = new Date((dateStr || toISODate(new Date())) + 'T12:00:00Z');
  return isNaN(d.getTime()) ? toDate('') : d;
}

function fmtDate(dateStr: string): string {
  return formatISODay(dateStr, undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function toYMD(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function DatePickerField({ value, label, onChange, placeholder = 'Select date', style, disabled }: DatePickerFieldProps) {
  const [showPicker, setShowPicker] = useState(false); const shown = useKeyboardAway(showPicker);
  const [tempDate, setTempDate] = useState<Date>(toDate(value));

  const handleOpen = () => {
    setTempDate(toDate(value));
    setShowPicker(true);
  };

  const handleAndroidChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
    setShowPicker(false);
    if (event.type === 'dismissed' || !selectedDate) return;
    onChange(toYMD(selectedDate));
  };

  const handleIOSChange = (_event: DateTimePickerEvent, selectedDate?: Date) => {
    if (selectedDate) setTempDate(selectedDate);
  };

  const handleIOSConfirm = () => {
    setShowPicker(false);
    onChange(toYMD(tempDate));
  };

  const handleIOSCancel = () => {
    setShowPicker(false);
  };

  return (
    <>
      <View style={[field.box, field.row, disabled && field.off, style, showPicker && field.on]}>
        <Pressable
          style={[field.row, dp.inner]}
          disabled={disabled}
          onPress={handleOpen}
          accessibilityRole="button"
          accessibilityLabel={!value && placeholder === label ? label : `${label}: ${value ? fmtDate(value) : placeholder}`}
        >
          <Calendar size={20} color={value ? brand.ink : brand.secondary} strokeWidth={2.2} />
          <Text style={[field.text, dp.fieldText, !value && field.empty]} numberOfLines={1}>
            {value ? fmtDate(value) : placeholder}
          </Text>
        </Pressable>
        {value ? (
          <Pressable accessibilityRole="button" hitSlop={8} style={field.clear} disabled={disabled} onPress={() => onChange('')} accessibilityLabel={`Clear ${label}`}>
            <X size={16} color={brand.ink} strokeWidth={2.4} />
          </Pressable>
        ) : null}
      </View>

      {showPicker && Platform.OS === 'android' && (
        <DateTimePicker
          value={toDate(value)}
          timeZoneName="UTC"
          mode="date"
          display="default"
          onChange={handleAndroidChange}
        />
      )}

      {shown && Platform.OS === 'ios' && (
        <Modal transparent animationType="slide" onRequestClose={handleIOSCancel}>
          <Pressable accessible={false} tabIndex={-1} style={dp.overlay} onPress={handleIOSCancel} />
          <View style={[sheet.body, dp.iosSheet]}>
            <SheetHead title={label} onClose={handleIOSCancel} closeLabel="Cancel" />
            <DateTimePicker
              value={tempDate}
              timeZoneName="UTC"
              mode="date"
              display="spinner"
              onChange={handleIOSChange}
              style={{ height: 210 }}
            />
            <Pressable accessibilityRole="button" onPress={handleIOSConfirm} style={({ pressed }) => [sheet.main, dp.done, pressed && choice.pressed]}>
              <Text style={sheet.mainText}>Done</Text>
            </Pressable>
          </View>
        </Modal>
      )}
    </>
  );
}

const dp = StyleSheet.create({
  inner: { flex: 1 },
  fieldText: { flex: 1 },
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  iosSheet: { paddingBottom: 34 },
  done: { marginHorizontal: 20, marginTop: space.md },
});
