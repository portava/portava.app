/**
 * What the flights and layovers of a trip are drawn with, beside the panels of `planning/planKit`.
 *
 * An alarm is one orange band with ink words, on whatever ground it stands: a tight or missed connection looks the same
 * in the ticket of the connection and in the layover that is running. The sentences come from `tripLayoverConnections`.
 */
import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { brand, displayText, displayWidth } from '../../../theme/brand.ts';
import { field } from '../../../components/ui/formKit.tsx';

/** The largest print, up to `most`, at which these words stay on one line. The phone enlarges it by its own print size, so that is taken off first. */
export function figureSize(words: string, room: number, fontScale: number, most: number): number {
  return Math.min(most, Math.floor(room / displayWidth(words) / Math.max(1, fontScale)));
}

/**
 * "What it is — the rest of it" as a strong line and a second one under it, in place of the dash. It stays one text, so
 * that it is read out in one go. Words without a dash are one strong line.
 */
export function Said({ words, style, more, testID }: { words: string; style: StyleProp<TextStyle>; more: StyleProp<TextStyle>; testID?: string }) {
  const [first, ...rest] = words.split(' — '), second = rest.join(', ');
  return (
    <Text style={style} testID={testID}>
      {first}{second ? <Text style={more}>{`\n${second[0].toUpperCase()}${second.slice(1)}`}</Text> : null}
    </Text>
  );
}

/** The loudest thing in a ticket or a panel. `testID` is on its words. */
export function Alarm({ words, testID, style }: { words: string; testID?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.alarm, style]}>
      <AlertTriangle size={24} strokeWidth={2.4} color={brand.ink} style={s.alarmIcon} />
      <Said words={words} testID={testID} style={s.alarmText} more={s.alarmMore} />
    </View>
  );
}

/**
 * A time as a clock on the wall shows it: what it is, then the hour in the largest print, with its day before it and the
 * place of its clock behind it. `at` is the finished text of `airportClock`; only its print differs. One text for a screen reader.
 */
export function BigClock({ name, at, on = brand.ink, quiet = brand.secondary, size = 52, testID }: {
  name: string; at: string; on?: string; quiet?: string; size?: number; testID?: string;
}) {
  const { fontScale } = useWindowDimensions();
  const parts = /^(.*?)(\d{1,2}[:.]\d{2}(?:\s?[ap]\.?\s?m\b\.?)?)(.*)$/i.exec(at);
  // A phone that writes the hour in another way gets the whole of it in strong print.
  if (!parts) return <Text style={[s.clock, { color: quiet }]} testID={testID}>{`${name} `}<Text style={[s.strong, { color: on }]}>{at}</Text></Text>;
  const [, before, hour, after] = parts;
  return (
    <Text style={[s.clock, { color: quiet }]} testID={testID}>
      {`${name} ${before.trimEnd()}`}{'\n'}
      <Text style={[displayText(Math.round(size / Math.max(1, Math.min(fontScale, 1.5)))), { color: on }]}>{hour}</Text>
      {after.replace(/^ (?=\()/, '\n')}
    </Text>
  );
}

/** A finished time in strong print, with whose clock it is quietly behind it and never broken in two. */
export function PlainClock({ at, style, quiet = brand.secondary }: { at: string; style: StyleProp<TextStyle>; quiet?: string }) {
  const cut = at.lastIndexOf(' (');
  const time = (cut < 0 ? at : at.slice(0, cut)).replace(/(\d[:.]\d{2})\s(?=[ap])/i, '$1\u00a0'); // "5:20" and "PM" stay on one line
  return cut < 0 ? <Text style={style}>{time}</Text> : (
    <Text style={style}>{time} <Text style={{ fontWeight: '500', color: quiet }}>{at.slice(cut + 1).replace(/ /g, '\u00a0')}</Text></Text>
  );
}

/** A field with its name above it and how to write it below, where both stay while somebody is typing. `basis`: the width it needs; two that do not fit beside each other stand below each other. */
export function FlightField({ label, hint, basis, children }: { label: string; hint?: string; basis?: number; children: React.ReactNode }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={[s.field, basis ? { flexGrow: 1, flexBasis: basis * Math.max(1, fontScale) } : null]}>
      <Text style={field.label}>{label}</Text>
      {children}
      {hint ? <Text style={field.hint}>{hint}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  alarm: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, backgroundColor: brand.orange, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 14 },
  alarmIcon: { marginTop: 1 },
  alarmText: { flex: 1, fontSize: 20, lineHeight: 25, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  alarmMore: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25 },
  clock: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
  strong: { fontSize: 21, lineHeight: 27, fontWeight: '800', letterSpacing: -0.5 },
  field: { gap: 7 },
});
