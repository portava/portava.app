/**
 * DateTimePickerField — a pressable date/time-picker input for Expo / React Native.
 *
 * Renders a tappable button showing the selected date or time.
 * On press it surfaces the native @react-native-community/datetimepicker:
 *   iOS     → inline spinner below the button + "Done", which takes what the spinner shows
 *   Android → system dialog (auto-dismisses on selection or cancel)
 *
 * Props:
 *   value       — selected Date (null = nothing selected yet)
 *   onChange    — called with the newly selected Date
 *   onClear     — optional; when provided a × button appears to clear the value
 *   minimumDate — earliest selectable date (optional, date mode only)
 *   placeholder — string shown when value is null
 *   mode        — 'date' (default) | 'time'
 *
 * In time mode only the hour and the minute of these Dates count, never their day.
 */
import React, { useContext, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Platform } from 'react-native';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { CalendarClock, X } from 'lucide-react-native';
import { color, space, radius, type as t } from '../theme/tokens.ts';
import { BringInSight } from '../hooks/useFieldInSight.ts'; import { useKeyboardAway } from '../hooks/useKeyboardAway.ts'; import { formatDate as dateText, formatTime as timeText, pickerLocale, uses24HourClock, tr } from '../i18n/index.ts';

interface Props {
  value: Date | null;
  onChange: (date: Date) => void;
  /** When provided, a × button appears next to the field to reset the value to null. */
  onClear?: () => void;
  minimumDate?: Date;
  placeholder?: string;
  mode?: 'date' | 'time';
}

function formatDate(d: Date): string {
  return dateText(d, {
    weekday: 'short',
    month:   'short',
    day:     'numeric',
    year:    'numeric',
  });
}

/**
 * An hour has no zone, so it goes to the formatter and to the wheel in UTC, and both are told so. On the phone's own
 * clock it could change on the way: the engine counts with the zone as it is today, those two with what it was on the
 * day of the Date, and some day has no such hour because the clocks skip it.
 *
 * The day is a late one: an iPhone uses the wheel of one field again for the next, and an earliest day left on it
 * would move an earlier date up to it.
 */
function clockInUTC(d: Date): Date {
  return new Date(Date.UTC(2100, 0, 1, d.getHours(), d.getMinutes()));
}

function formatTime(d: Date): string {
  return timeText(clockInUTC(d), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
}

export function DatePickerField({
  value, onChange, onClear, minimumDate, placeholder = tr('ui.pickADate'), mode = 'date',
}: Props) {
  'use no memo'; const bringInSight = useContext(BringInSight), wheel = useRef<View>(null); const [show, setShow] = useState(false); useKeyboardAway(show); const [turnedBack, setTurnedBack] = useState(0);
  /** Where a wheel without a value starts. "Done" takes it when nobody turned the wheel: it is what the wheel shows. */
  const [opened, setOpened] = useState(() => new Date());
  const start = mode === 'time' ? new Date(2000, 0, 1, opened.getHours(), opened.getMinutes()) : (minimumDate ?? opened);

  function handleChange(event: DateTimePickerEvent, selectedDate?: Date) {
    const chosen = selectedDate && mode === 'time'
      ? new Date(2000, 0, 1, selectedDate.getUTCHours(), selectedDate.getUTCMinutes())
      : selectedDate;
    if (Platform.OS === 'android') {
      setShow(false);
      if (event.type === 'set' && chosen) onChange(chosen);
    } else if (chosen && mode === 'date' && minimumDate && chosen < minimumDate && chosen.toDateString() !== minimumDate.toDateString()) {
      onChange(minimumDate); setTurnedBack((n) => n + 1); // the wheel goes back to the earliest day, as with a limit of its own
    } else if (chosen) onChange(chosen);
  }

  return (
    <View>
      {/* Field row: picker button + optional clear */}
      <View style={s.row}>
        <Pressable
          style={[s.field, show && s.fieldOpen]}
          onPress={() => { setOpened(new Date()); setShow((v) => !v); }}
          accessibilityRole="button"
          accessibilityLabel={value
            ? (mode === 'time' ? tr('ui.time', { time: formatTime(value) }) : tr('ui.date', { date: formatDate(value) }))
            : placeholder}
        >
          <CalendarClock size={14} color={value ? color.signal : color.faint} />
          <Text style={[s.fieldText, !value && s.placeholder]}>
            {value ? (mode === 'time' ? formatTime(value) : formatDate(value)) : placeholder}
          </Text>
        </Pressable>

        {value && onClear ? (
          <Pressable
            hitSlop={8}
            onPress={() => { setShow(false); onClear(); }}
            accessibilityRole="button"
            accessibilityLabel={tr('common.clear')}
            style={s.clearBtn}
          >
            <X size={15} color={color.mute} />
          </Pressable>
        ) : null}
      </View>

      {/* Native picker (expands below field on iOS, dialog on Android) */}
      {show && (
        // The wheel opens below the field, at the end of a form below the edge of the screen, and it keeps every drag for itself.
        <View ref={wheel} collapsable={false} onLayout={() => { if (wheel.current && Platform.OS === 'ios') bringInSight?.(wheel.current); }}>
          <DateTimePicker
            mode={mode} locale={pickerLocale(mode)} is24Hour={uses24HourClock()}
            value={mode === 'time' ? clockInUTC(value ?? start) : new Date((value ?? start).getTime() + turnedBack % 2)}
            timeZoneName={mode === 'time' ? 'UTC' : undefined}
            // Not on an iPhone: its wheel would take the limit along to the next field, where a birth date then stood as today.
            minimumDate={mode === 'date' && Platform.OS === 'android' ? minimumDate : undefined}
            display={Platform.OS === 'ios' ? 'spinner' : 'default'}
            onChange={handleChange}
          />
          {Platform.OS === 'ios' && (
            <Pressable style={s.doneBtn} onPress={() => { setShow(false); if (!value) onChange(start); }}>
              <Text style={s.doneBtnText}>{tr('common.done')}</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.paper,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 2,
  },
  fieldOpen: {
    borderColor: color.signal,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  fieldText: {
    ...t.body,
    color: color.ink,
    flex: 1,
  },
  placeholder: {
    color: color.mute,
  },
  clearBtn: {
    padding: 4,
  },
  doneBtn: {
    alignItems: 'flex-end',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderWidth: 1,
    borderTopWidth: 0,
    borderColor: color.signal,
    borderBottomLeftRadius: radius.md,
    borderBottomRightRadius: radius.md,
    backgroundColor: color.paper,
  },
  doneBtnText: {
    ...t.bodyStrong,
    color: color.signalStrong,
    fontWeight: '700',
  },
});
