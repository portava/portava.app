/**
 * ZonedTimeField — one date + time, typed as the wall clock reads in a NAMED
 * zone that the field states, and read back to the person before anything is
 * sent: "Fri 23 Oct 2026, 19:00 (GMT+7)".
 *
 * The date is year-month-day and the time is 24-hour, so nothing about it
 * depends on the phone's locale or its own zone. A time the clocks skip is
 * said and not moved; a time that happens twice offers both and sends neither
 * until one is chosen; with no zone known the field is closed and says so
 * (shared/tripLocalTime.ts holds the rules). Controlled: the parent keeps the
 * value and reads it with `readTypedTime`.
 */
import React from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';

import { color, space, radius, type as t } from '../../../theme/tokens.ts';
import { CLOCK_TEXT, readDateText, readTypedTime, typedTimeProblem, offsetWords, dateWords, type TypedTime } from './tripLocalTime.ts'; import { formatStoredClock, joinDateTime, latinDigits, tr, inBrackets } from '../../../i18n/index.ts'; import { ltrInput } from '../../../i18n/direction.ts';

interface Props {
  label: string;
  zone: string | null;
  /** Whose zone it is, said after it: " (the stage's)", " (this phone's)". */
  zoneNote?: string;
  value: TypedTime;
  onChange: (v: TypedTime) => void;
  testID: string;
}

export function ZonedTimeField({ label, zone, zoneNote = '', value, onChange, testID }: Props) {
  const r = readTypedTime(value, zone);
  const problem = typedTimeProblem(r, zone);
  const open = zone !== null; const clock = formatStoredClock(latinDigits(value.time).trim().replace(CLOCK_TEXT, '$1:$2'));
  return (
    <View testID={testID}>
      <Text style={s.detail}>{label}{zone ? ` — ${zone}${zoneNote}` : ''}</Text>
      <View style={s.row}>
        <TextInput
          value={value.date} editable={open} onChangeText={(date) => onChange({ ...value, date, pick: null })}
          placeholder={tr('time.dateHint')} placeholderTextColor={color.mute} maxLength={10} autoCorrect={false}
          style={[s.input, s.date, !open && s.closed, ltrInput()]} testID={`${testID}-date`} accessibilityLabel={tr('itinerary.dateYearMonthDay', { label })}
        />
        <TextInput
          value={value.time} editable={open} onChangeText={(time) => onChange({ ...value, time, pick: null })}
          placeholder="HH:MM" placeholderTextColor={color.mute} maxLength={5} autoCorrect={false}
          style={[s.input, s.time, !open && s.closed, ltrInput()]} testID={`${testID}-time`} accessibilityLabel={tr('itinerary.time24Hour', { label })}
        />
        {value.date || value.time ? (
          <Pressable onPress={() => onChange({ date: '', time: '', pick: null })} style={s.clear} testID={`${testID}-clear`} accessibilityRole="button" accessibilityLabel={tr('itinerary.clear', { label: label.toLowerCase() })}>
            <Text style={s.clearText}>{tr('common.clear')}</Text>
          </Pressable>
        ) : null}
      </View>
      {r.kind === 'ok' ? (
        <Text style={s.detail} testID={`${testID}-reads`}>{joinDateTime(dateWords(readDateText(value.date) ?? ''), `${clock}${inBrackets(offsetWords(r.iso))}`)}</Text>
      ) : problem ? (
        <Text style={[s.detail, { color: color.signalStrong }]} testID={`${testID}-problem`}>{problem}</Text>
      ) : null}
      {r.kind === 'twice' ? (
        <View style={s.row}>
          {(['earlier', 'later'] as const).map((which) => (
            <Pressable
              key={which} onPress={() => onChange({ ...value, pick: which })} style={s.chip}
              testID={`${testID}-pick-${which}`} accessibilityRole="button"
              accessibilityLabel={which === 'earlier' ? tr('itinerary.theFirst', { storedClock: clock, offsetWords: offsetWords(r.earlier) }) : tr('itinerary.theSecond', { storedClock: clock, offsetWords: offsetWords(r.later) })}
            >
              <Text style={s.chipText}>{which === 'earlier' ? tr('itinerary.first') : tr('itinerary.second')}{inBrackets(offsetWords(which === 'earlier' ? r.earlier : r.later))}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  detail: { ...t.stamp, color: color.mute, marginTop: space.xs },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.xs, marginTop: space.xs },
  input: { ...t.small, lineHeight: undefined, minHeight: 44, color: color.ink, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: space.xs },
  date: { minWidth: 112 },
  time: { minWidth: 64 },
  closed: { opacity: 0.5 },
  clear: { paddingHorizontal: space.sm, paddingVertical: space.xs },
  clearText: { ...t.small, color: color.mute },
  chip: { alignSelf: 'flex-start', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  chipText: { ...t.small, color: color.ink },
});
