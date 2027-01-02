/**
 * The stub of the ticket that the top of an event's page is: the photograph with the name is the body, then the tear
 * line, and here stands what decides. When, on the clock of the place, how many go, what it costs.
 *
 * The paper is the state, as on every ticket of an event: ink for one to come, orange while it is on, pale once it is over.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { eventClock, eventDay, eventWhen } from '../../lib/eventDateTime.ts';
import { TicketTear } from '../ui/Ticket.tsx';
import { PAGE_EDGE } from './EventKit.tsx';
import { EventClock } from './EventClock.tsx';
import { liveWords, untilWords, zoneWords } from './eventWords.ts';

/** Each pair of words and ground is above 4.5:1. */
export const STUB = {
  ahead: { ground: brand.ink, words: brand.paper, quiet: brand.onInk, tear: '#5A5A62', line: brand.inkLine, taken: brand.orange, free: '#4A4A52' },
  now: { ground: brand.orange, words: brand.ink, quiet: brand.ink, tear: '#7E2414', line: 'rgba(20,20,22,0.24)', taken: brand.ink, free: 'rgba(20,20,22,0.24)' },
  past: { ground: brand.soft, words: brand.ink, quiet: '#5D5D64', tear: '#A9A9B1', line: '#DADAE0', taken: brand.ink, free: '#C9C9D0' },
} as const;
export type StubPaper = (typeof STUB)[keyof typeof STUB];

interface EventStubProps {
  startsAt: string | null;
  endsAt: string | null;
  timezone?: string | null;
  now: number;
  /** Not over, and not called off. */
  open: boolean;
  paper: StubPaper;
  badge?: { label: string; bg: string; fg: string } | null;
  /** Beside the badge. */
  kind?: string | null;
  note?: string | null;
  going: number;
  most: number | null;
  waiting: number;
  /** What it costs, or the way to the tickets. */
  price?: React.ReactNode;
  /** The row with the place. */
  children?: React.ReactNode;
}

/** One small mark for each seat, up to this many. Above it they would be too fine to count, and one line says it. */
const SEATS = 24;

function Seats({ going, most, paper }: { going: number; most: number; paper: StubPaper }) {
  const taken = Math.min(going, most);
  if (most > SEATS) {
    return <View style={[s.seat, { flex: 0, alignSelf: 'stretch', backgroundColor: paper.free }]} aria-hidden><View style={[s.fill, { width: `${(taken / most) * 100}%`, backgroundColor: paper.taken }]} /></View>;
  }
  return (
    <View style={s.seats} aria-hidden>
      {Array.from({ length: most }, (_, at) => <View key={at} style={[s.seat, { backgroundColor: at < taken ? paper.taken : paper.free }]} />)}
    </View>
  );
}

export function EventStub({ startsAt, endsAt, timezone, now, open, paper, badge, kind, note, going, most, waiting, price, children }: EventStubProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [room, setRoom] = useState(Math.min(windowWidth, 720) - 2 * PAGE_EDGE);
  const { line, progress } = liveWords({ startsAt, endsAt, timezone }, open, now);
  const day = eventDay(startsAt, timezone, { day: 'numeric' }), clock = eventClock(startsAt, timezone, false);
  const until = untilWords(startsAt, endsAt, timezone), zone = zoneWords(startsAt, timezone);
  // The day and the hour share one line, as large as it allows. "PM" is printed at 0.44 of the figures (EventClock).
  const figures = clock.replace(/[^\d:.]/g, ''), rest = clock.replace(/[\d:.]/g, '');
  const size = Math.max(30, Math.min(62, Math.floor((room - 34) / (displayWidth(day) + displayWidth(figures) + (rest ? displayWidth(rest) * 0.48 : 0))))) / Math.max(1, fontScale);
  return (
    <View style={[s.stub, { backgroundColor: paper.ground }]}>
      <TicketTear ground={brand.paper} line={paper.tear} />
      <View style={s.body}>
        <View onLayout={event => setRoom(event.nativeEvent.layout.width)} style={s.state}>
          {badge ? <View style={[s.badge, { backgroundColor: badge.bg }]}><Text style={[s.badgeText, { color: badge.fg }]}>{badge.label}</Text></View> : null}
          {kind ? <Text style={[s.kind, { color: paper.quiet }]}>{kind}</Text> : null}
        </View>
        {line ? <Text style={[s.live, { color: paper.words }]}>{line}</Text> : null}
        {progress !== null ? <View style={[s.track, { backgroundColor: paper.free }]} aria-hidden><View style={[s.fill, { width: `${progress * 100}%`, backgroundColor: paper.taken }]} /></View> : null}
        {note ? <Text style={[s.note, { color: paper.words }]}>{note}</Text> : null}

        {day ? (
          <View style={s.when} accessible accessibilityLabel={[eventWhen(startsAt, timezone), until].filter(Boolean).join('. ')}>
            <View>
              <Text style={[displayText(size), { color: paper.words }]}>{day}</Text>
              <Text style={[s.print, { color: paper.quiet }]}>{eventDay(startsAt, timezone, { weekday: 'short' })}, {eventDay(startsAt, timezone, { month: 'short' })}</Text>
            </View>
            <View style={s.hour}>
              {/* The small "PM" makes this line taller than the one of the day. In a box as high as that one, what stands below stays level. */}
              <View style={{ height: displayText(size * Math.max(1, fontScale)).lineHeight }}><EventClock iso={startsAt} zone={timezone} size={size} color={paper.words} named={false} /></View>
              {until || zone ? <Text style={[s.print, { color: paper.quiet }]}>{[until, zone].filter(Boolean).join(' · ')}</Text> : null}
            </View>
          </View>
        ) : <Text style={[displayText(38 / Math.max(1, fontScale)), { color: paper.words }]}>Date TBD</Text>}

        <View style={[s.line, { backgroundColor: paper.line }]} />
        <View style={s.counts}>
          <View style={s.going} accessible accessibilityLabel={`${going} going${most ? `, ${most} places` : ''}${waiting > 0 ? `, ${waiting} on the waitlist` : ''}`}>
            <Text style={[voice.code, { color: paper.words }]}>{going}</Text>
            <View style={s.goingWords}>
              <Text style={[s.of, { color: paper.words }]}>{most ? `of ${most} going` : 'going'}</Text>
              {waiting > 0 ? <Text style={[s.print, { color: paper.quiet }]}>{waiting} on the waitlist</Text> : null}
            </View>
          </View>
          {price}
        </View>
        {most ? <Seats going={going} most={most} paper={paper} /> : null}
        {children}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  stub: { overflow: 'hidden', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  body: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 6, paddingBottom: 24, gap: 14 },
  state: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  badge: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 6 },
  badgeText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25 },
  kind: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25 },
  live: { ...voice.section, marginBottom: -4 },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4 },
  note: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25 },
  when: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 26, rowGap: 8, marginTop: 4 },
  hour: { flexShrink: 1 },
  print: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  line: { height: 1.5, borderRadius: 1 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  going: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  goingWords: { flexShrink: 1 },
  of: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4 },
  seats: { flexDirection: 'row', gap: 4 },
  seat: { flex: 1, height: 8, borderRadius: 4 },
});
