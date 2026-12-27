import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Platform,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { Calendar, X } from 'lucide-react-native';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { formatISODay, toISODate } from '../lib/dateTime/formatters.ts'; import { useKeyboardAway } from '../hooks/useKeyboardAway.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts';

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
      <View style={[dp.field, style]}>
        <Pressable
          style={dp.inner}
          disabled={disabled}
          onPress={handleOpen}
          accessibilityRole="button"
          accessibilityLabel={!value && placeholder === label ? label : `${label}: ${value ? fmtDate(value) : placeholder}`}
        >
          <Calendar size={15} color={value ? color.ink : color.mute} />
          <Text style={[dp.fieldText, !value && dp.placeholder]} numberOfLines={1}>
            {value ? fmtDate(value) : placeholder}
          </Text>
        </Pressable>
        {value ? (
          <Pressable accessibilityRole="button" hitSlop={8} disabled={disabled} onPress={() => onChange('')} accessibilityLabel={`Clear ${label}`}>
            <X size={14} color={color.mute} />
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
          <Pressable accessible={false} style={dp.overlay} onPress={handleIOSCancel} />
          <View style={dp.iosSheet}>
            <View style={dp.iosBar}>
              <Pressable accessibilityRole="button" onPress={handleIOSCancel} hitSlop={8}>
                <Text style={dp.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={handleIOSConfirm} hitSlop={8}>
                <Text style={dp.doneText}>Done</Text>
              </Pressable>
            </View>
            <DateTimePicker
              value={tempDate}
              timeZoneName="UTC"
              mode="date"
              display="spinner"
              onChange={handleIOSChange}
              style={{ height: 200 }}
            />
          </View>
        </Modal>
      )}
    </>
  );
}

const dp = StyleSheet.create({
  field: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.sm,
    backgroundColor: color.paperRaised,
  },
  inner: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  fieldText: { ...t.body, color: color.ink, flex: 1 },
  placeholder: { color: color.mute },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  iosSheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    paddingBottom: 34,
  },
  iosBar: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  cancelText: { ...t.body, color: color.mute },
  doneText: { ...t.bodyStrong, color: color.signal },
});
