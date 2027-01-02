import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { buddyServiceName } from '../../lib/buddyServices.ts';
import type { BuddyBooking } from '../../services/rentABuddy.ts';
import { TicketTear } from '../ui/Ticket.tsx';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { Big, DayBlock, lineSize, PAD } from '../rentabuddy/BookingKit.tsx';
import { answerTime, bookingFacts } from './WorkKit.tsx';

/**
 * A request that waits for this Buddy, on the front page of their work: how long an answer is still possible, what is
 * asked for, and the two answers. Both lead to the page of the requests, where the answer is checked and sent.
 */
export function AnswerPass({ booking: b, now, onOpen, onAnswer, onDecline }: { booking: BuddyBooking; now: number; onOpen: () => void; onAnswer: () => void; onDecline: () => void }) {
  const time = answerTime(b.answerBy, now), { width, fontScale } = useWindowDimensions(), inset = 2 * PAD + 40;
  return (
    <View style={s.pass}>
      <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [s.body, pressed && s.pressed]}>
        <View>
          <Big most={time ? lineSize([time], Math.min(width, 720) - inset, fontScale, 50, 26) : 36} inset={inset} style={s.time}>{time ?? 'Waiting for you'}</Big>
          {time ? <Text style={s.left}>left to answer</Text> : null}
        </View>
        <View style={s.what}>
          <DayBlock date={b.bookingDate} tone="ink" />
          <View style={s.words}>
            <Text style={s.service}>{buddyServiceName(b.category)}</Text>
            <Text style={s.facts}>{bookingFacts(b)}</Text>
            <Text style={s.facts}>{b.city}</Text>
            {b.notes ? <Text style={s.note} numberOfLines={2}>{b.notes}</Text> : null}
          </View>
        </View>
      </Pressable>
      <TicketTear ground={brand.paper} line="rgba(20,20,22,0.6)" />
      <View style={s.stub}>
        <SettingsButton tone="paper" label="Decline" onPress={onDecline} style={s.half} />
        <SettingsButton tone="ink" label="Answer request" onPress={onAnswer} style={s.main} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pass: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.orange },
  body: { padding: 20, paddingBottom: 12, gap: 18 },
  pressed: { opacity: 0.8 },
  time: { color: brand.ink, fontVariant: ['tabular-nums'] },
  left: { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  what: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  words: { flex: 1, gap: 1 },
  service: { ...voice.card, color: brand.ink },
  facts: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  note: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.ink },
  stub: { flexDirection: 'row', flexWrap: 'wrap-reverse', gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  half: { flexGrow: 1, flexBasis: 104 },
  main: { flexGrow: 3, flexBasis: 156 },
});
