import React from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { brand, displayText } from '../../theme/brand.ts';
import { eventClock } from '../../lib/eventDateTime.ts';

interface EventClockProps {
  iso: string | null | undefined;
  /** The zone of the event's place. */
  zone?: string | null;
  size: number;
  color?: string;
  /** Says whose clock it is ("(Tokyo time)") when the phone's own shows another hour. */
  named?: boolean;
  style?: StyleProp<TextStyle>;
}

/** The start of an event, printed large like the departure on a ticket. One line of words for a screen reader: "8:00 PM (Tokyo time)". */
export function EventClock({ iso, zone, size, color = brand.ink, named = true, style }: EventClockProps) {
  const whole = eventClock(iso, zone, false);
  if (!whole) return null;
  const note = named ? eventClock(iso, zone).slice(whole.length) : '';
  // The digits are what a person looks for. "PM" and the name of the zone say the rest at the size of small print.
  const [, before = '', digits = whole, after = ''] = /^(\D*)([\d:.٠-٩۰-۹]+)(.*)$/.exec(whole) ?? [];
  const small: TextStyle = { fontSize: Math.max(13, Math.round(size * 0.44)), fontWeight: '800', letterSpacing: -0.3 };
  return (
    <Text style={[displayText(size), { color }, style]}>
      {before ? <Text style={small}>{before}</Text> : null}
      {digits}
      {after ? <Text style={small}>{after}</Text> : null}
      {note ? <Text style={{ fontSize: 12, fontWeight: '600', letterSpacing: -0.1 }}>{note}</Text> : null}
    </Text>
  );
}
