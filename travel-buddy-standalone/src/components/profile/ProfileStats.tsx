/**
 * What a passport counts. The countries, the cities and the stamps are the large print of an ink ticket; postcards,
 * followers and following stand under it. A count that could not be read is a dash, never a zero.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { maxTextScale } from '../../theme/tokens.ts';
import { TicketTear } from '../ui/Ticket.tsx';

export interface ProfileStat {
  n: number | '—';
  label: string;
  singular: string;
  onPress?: () => void;
}

interface ProfileStatsProps {
  /** On the ticket, large. */
  lead: readonly ProfileStat[];
  /** Under it. */
  rest: readonly ProfileStat[];
  /** How many travelers they follow. Left out where there are none. */
  following?: { n: number; onPress?: () => void };
}

const TEAR = 20;
const EDGE = 6;
const PAD = 9;
/** "Countries" at the size of its label. */
const LONGEST_WORD = 67;

export function ProfileStats({ lead, rest, following }: ProfileStatsProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720) - 32);
  const room = width - EDGE * 2 - TEAR * (lead.length - 1);
  // The longest word under a figure stays whole. Where three of them do not fit side by side, the ticket stands up.
  const least = LONGEST_WORD * Math.min(fontScale, maxTextScale.control) + PAD * 2;
  const tall = room / lead.length < least;
  // What is left over goes to the longest number, so that all of them can stand large at one height.
  const digits = lead.map(item => Math.max(2, String(item.n).length));
  const most = Math.max(...digits), longest = digits.filter(count => count === most).length;
  const parts = digits.map(count => (longest === lead.length ? room / lead.length : least + (count === most ? (room - least * lead.length) / longest : 0)));
  const fitting = tall ? 56 : Math.min(...parts.map((part, at) => (part - PAD * 2) / (digits[at] * 0.74)));
  const figure = Math.round(Math.max(24, Math.min(64, fitting)) / Math.min(fontScale, 1.3));
  const word = (item: ProfileStat) => (item.n === 1 ? item.singular : item.label);
  const press = (item: ProfileStat) => ({
    onPress: item.onPress, disabled: !item.onPress,
    accessibilityRole: item.onPress ? 'button' as const : undefined,
    testID: item.onPress ? `stats-open-${item.label}` : undefined,
    // A dash is not a word: a count that is not there (hidden, on its way, not read) is said in words.
    accessibilityLabel: item.n === '—' ? `${word(item)}, not available` : `${item.n} ${word(item)}`,
  });

  return (
    <View style={s.section}>
      <View style={[s.ticket, tall && s.ticketTall]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        {lead.map((item, at) => (
          <React.Fragment key={item.label}>
            {at > 0 ? <TicketTear vertical={!tall} size={TEAR} ground={brand.paper} line={brand.onInk} /> : null}
            <Pressable {...press(item)} style={({ pressed }) => [s.lead, !tall && { width: parts[at] }, pressed && s.pressed]}>
              <Text style={[displayText(figure), s.leadN, item.n === '—' && s.unknown]} testID={`stats-n-${item.label}`} maxFontSizeMultiplier={maxTextScale.control}>{item.n}</Text>
              <Text style={s.leadWord} maxFontSizeMultiplier={maxTextScale.control}>{word(item)}</Text>
            </Pressable>
          </React.Fragment>
        ))}
      </View>
      <View style={s.rest}>
        {rest.map(item => (
          <Pressable key={item.label} {...press(item)} hitSlop={6} style={({ pressed }) => [s.stat, pressed && s.pressed]}>
            <Text style={s.statN} testID={`stats-n-${item.label}`}>{item.n}</Text>
            <Text style={s.statWord}>{word(item)}</Text>
          </Pressable>
        ))}
        {following ? (
          <Pressable onPress={following.onPress} disabled={!following.onPress} accessibilityRole={following.onPress ? 'button' : undefined}
            accessibilityLabel={`Following ${following.n} ${following.n === 1 ? 'traveler' : 'travelers'}`}
            hitSlop={6} testID="following-pill" style={({ pressed }) => [s.stat, pressed && s.pressed]}>
            <Text style={s.statN}>{following.n}</Text>
            <Text style={s.statWord}>Following</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  section: { marginHorizontal: 16, marginTop: 12 },
  ticket: { flexDirection: 'row', paddingHorizontal: EDGE, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  ticketTall: { flexDirection: 'column' },
  lead: { minHeight: 112, paddingHorizontal: PAD, paddingTop: 17, paddingBottom: 15 },
  leadN: { color: brand.paper, fontVariant: ['tabular-nums'] },
  // A dash as heavy as the figures would be a bar across the ticket.
  unknown: { fontSize: 30, fontWeight: '500' },
  leadWord: { fontSize: 14, lineHeight: 18, letterSpacing: -0.3, fontWeight: '700', color: brand.accent },
  rest: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 4 },
  stat: { flexGrow: 1, flexBasis: 76, minHeight: 48 },
  statN: { ...voice.section, color: brand.ink, fontVariant: ['tabular-nums'] },
  statWord: { fontSize: 15, lineHeight: 19, letterSpacing: -0.2, fontWeight: '600', color: brand.secondary },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
