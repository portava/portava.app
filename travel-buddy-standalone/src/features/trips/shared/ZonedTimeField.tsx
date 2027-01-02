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
import { View, Text, Pressable, StyleSheet } from 'react-native';

import { FieldInput, choice, field } from '../../../components/ui/formKit.tsx';
import { space } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';
import { readTypedTime, typedTimeProblem, offsetWords, dateWords, type TypedTime } from './tripLocalTime.ts';

interface Props {
  label: string;
  zone: string | null;
  /** Whose zone it is, said after it: " (the stage's)", " (this phone's)". */
  zoneNote?: string;
  value: TypedTime;
  onChange: (v: TypedTime) => void;
  testID: string; /** The field stands on a soft card, where its own soft box would not be seen. */ onSoft?: boolean;
}

export function ZonedTimeField({ label, zone, zoneNote = '', value, onChange, testID, onSoft }: Props) {
  const r = readTypedTime(value, zone);
  const problem = typedTimeProblem(r, zone);
  const open = zone !== null;
  return (
    <View testID={testID} style={s.field}>
      <Text style={field.label}>{label}{zone ? <Text style={s.zone}>{`, ${zone}${zoneNote}`}</Text> : ''}</Text>
      <View style={s.row}>
        <FieldInput
          value={value.date} editable={open} onChangeText={(date) => onChange({ ...value, date, pick: null })}
          placeholder="YYYY-MM-DD" maxLength={10} autoCorrect={false}
          wrong={!!problem} style={[s.input, onSoft && s.paper, s.date, !open && field.off]} testID={`${testID}-date`} accessibilityLabel={`${label}: date, as year-month-day`}
        />
        <FieldInput
          value={value.time} editable={open} onChangeText={(time) => onChange({ ...value, time, pick: null })}
          placeholder="HH:MM" maxLength={5} autoCorrect={false}
          wrong={!!problem} style={[s.input, onSoft && s.paper, s.time, !open && field.off]} testID={`${testID}-time`} accessibilityLabel={`${label}: time, 24-hour`}
        />
        {value.date || value.time ? (
          <Pressable onPress={() => onChange({ date: '', time: '', pick: null })} style={({ pressed }) => [s.clear, pressed && choice.pressed]} testID={`${testID}-clear`} accessibilityRole="button" accessibilityLabel={`Clear ${label.toLowerCase()}`}>
            <Text style={choice.text}>Clear</Text>
          </Pressable>
        ) : null}
      </View>
      {r.kind === 'ok' ? (
        <Text style={s.reads} testID={`${testID}-reads`}>{dateWords(value.date.trim())}, {value.time.trim()} ({offsetWords(r.iso)})</Text>
      ) : problem ? (
        <Text style={field.error} testID={`${testID}-problem`}>{problem}</Text>
      ) : null}
      {r.kind === 'twice' ? (
        <View style={s.row}>
          {(['earlier', 'later'] as const).map((which) => (
            <Pressable
              key={which} onPress={() => onChange({ ...value, pick: which })} style={({ pressed }) => [choice.chip, pressed && choice.pressed]}
              testID={`${testID}-pick-${which}`} accessibilityRole="button"
              accessibilityLabel={`The ${which === 'earlier' ? 'first' : 'second'} ${value.time.trim()}, ${offsetWords(which === 'earlier' ? r.earlier : r.later)}`}
            >
              <Text style={choice.text}>{which === 'earlier' ? 'First' : 'Second'} ({offsetWords(which === 'earlier' ? r.earlier : r.later)})</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  field: { gap: space.sm, marginTop: space.sm },
  zone: { fontWeight: '500', color: brand.secondary },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  // The digits are the answer: larger than the words of a form, and all of one width.
  input: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] }, paper: { backgroundColor: brand.paper },
  date: { flexGrow: 2, flexBasis: 146, minWidth: 0 },
  time: { flexGrow: 1, flexBasis: 92, minWidth: 0 },
  reads: { fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  clear: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
});
