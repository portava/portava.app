/** The top of a meetup's page: the meetup as the ticket it is. Its name, when, where and who asks above the tear line, your answer on the stub. */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, MapPin } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { meetupWallUtc, showMeetupDay, showMeetupDayTime } from '../../lib/meetupTime.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { EventClock } from '../events/EventClock.tsx';
import { HangingName } from '../events/EventHero.tsx';
import { PAGE_EDGE, PillButton } from '../events/EventKit.tsx';
import { STUB } from '../events/EventStub.tsx';

/** "Evening (17 to 22)" stands as the word, with its hours under it. */
const blockParts = (label: string) => /^(.+?) \((.+)\)$/.exec(label)?.slice(1) ?? [label];

export interface WhenProps {
  startsAt: string | null;
  approximateDate: string | null;
  /** The part of the day in words: "Evening (17 to 22)". */
  block: string | null;
}

/** The day, and the hour or the part of the day, in one line for a screen reader. Null when neither is set. */
export function whenLine({ startsAt, approximateDate, block }: WhenProps): string | null {
  if (startsAt) return showMeetupDayTime(startsAt);
  if (approximateDate) return [showMeetupDay(approximateDate), block].filter(Boolean).join(' · ');
  // A part of the day was chosen but no day: say so, and not "No date set".
  return block ? `${block} · date TBD` : null;
}

function When({ words, quiet, room, ...when }: WhenProps & { words: string; quiet: string; room: number }) {
  const { fontScale } = useWindowDimensions();
  const at = meetupWallUtc(when.startsAt) ?? meetupWallUtc(when.approximateDate);
  const part = (options: Intl.DateTimeFormatOptions) => at?.toLocaleDateString(undefined, { ...options, timeZone: 'UTC' }) ?? '';
  const [block, hours] = when.startsAt || !when.block ? [] : blockParts(when.block);
  const day = part({ day: 'numeric' });
  // The day and what stands beside it share one line, as large as it allows.
  const beside = block ? displayWidth(block) : when.startsAt ? 3.5 : 0;
  const size = Math.max(28, Math.min(60, Math.floor((room - 34) / Math.max(1, displayWidth(day) + beside)))) / Math.max(1, fontScale);
  return (
    <View style={s.when} accessible accessibilityLabel={whenLine(when) ?? undefined}>
      {at ? (
        <View>
          <Text style={[displayText(size), { color: words }]}>{day}</Text>
          <Text style={[s.print, { color: quiet }]}>{part({ weekday: 'short' })}, {part({ month: 'short' })}</Text>
        </View>
      ) : null}
      {when.startsAt && at ? (
        // The hour carries no zone (see lib/meetupTime.ts): it is printed as it was chosen.
        <View style={{ height: displayText(size * Math.max(1, fontScale)).lineHeight }}><EventClock iso={at.toISOString()} zone="UTC" named={false} size={size} color={words} /></View>
      ) : block ? (
        <View style={s.block}>
          <Text style={[displayText(size), { color: words }]}>{block}</Text>
          {hours || !at ? <Text style={[s.print, { color: quiet }]}>{[hours, at ? null : 'date TBD'].filter(Boolean).join(' · ')}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

interface MeetupTicketProps extends WhenProps {
  title: string;
  /** The round buttons, under the clock. */
  bar: React.ReactNode;
  state: { label: string; bg: string; fg: string };
  /** What else there is to say beside the state: a trip's, a circle's, an age limit. */
  kind: string | null;
  cancelled: boolean;
  organizer: { line: string; name: string | null; avatarUrl: string | null; onPress?: () => void; /** Nobody is named: no face either. */ unknown: boolean };
  place: string | null;
  /** Said where no place is set. */
  noPlace: string | null;
  /** The way to set what is missing, for somebody who may. */
  onAddPlace?: () => void;
  onAddDay?: () => void;
  /** Your answer. */
  children?: React.ReactNode;
}

export function MeetupTicket({ title, bar, state, kind, cancelled, organizer, place, noPlace, onAddPlace, onAddDay, children, ...when }: MeetupTicketProps) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(windowWidth);
  const paper = cancelled ? STUB.past : STUB.ahead;
  const room = Math.min(width, 720) - 2 * PAGE_EDGE;
  const hasWhen = whenLine(when) !== null;
  return (
    <View style={[s.ticket, { backgroundColor: paper.ground }]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <FrontStatusBar style={cancelled ? 'dark' : 'light'} />
      <View style={[s.bar, { paddingTop: insets.top + 10 }]}>{bar}</View>
      <View style={s.body}>
        <View style={s.state}>
          <View style={[s.badge, { backgroundColor: state.bg }]}><Text style={[s.badgeText, { color: state.fg }]}>{state.label}</Text></View>
          {kind ? <Text style={[s.kind, { color: paper.quiet }]}>{kind}</Text> : null}
        </View>
        <HangingName name={title} room={room} most={width > 500 ? 76 : 60} color={paper.words} accentColor={cancelled ? brand.strong : brand.accent} />
        <Pressable accessibilityRole="button" onPress={organizer.onPress} disabled={!organizer.onPress} style={({ pressed }) => [s.organizer, pressed && s.pressed]}>
          {organizer.unknown ? null : <Avatar uri={organizer.avatarUrl} name={organizer.name} size={avatar.s44} />}
          <Text style={[s.organizerText, { color: paper.words }]}>{organizer.line}</Text>
        </Pressable>
      </View>
      <TicketTear ground={brand.paper} line={paper.tear} />
      <View style={[s.body, s.stub]}>
        {hasWhen ? <When {...when} words={paper.words} quiet={paper.quiet} room={room} /> : null}
        {!hasWhen && onAddDay ? (
          <View style={s.missing}>
            <Text style={[s.missingText, { color: paper.words }]}>No date set</Text>
            <PillButton small tone="light" label="Add" onPress={onAddDay} />
          </View>
        ) : null}
        {place || noPlace ? (
          <View style={s.missing}>
            <MapPin size={22} color={paper.words} strokeWidth={2.2} />
            <Text style={[s.missingText, { color: place ? paper.words : paper.quiet }]}>{place ?? noPlace}</Text>
            {!place && onAddPlace ? <PillButton small tone="light" label="Add one?" onPress={onAddPlace} /> : null}
          </View>
        ) : null}
        {children ? <View style={[s.line, { backgroundColor: paper.line }]} /> : null}
        {children}
      </View>
    </View>
  );
}

/** One of your answers, on ink. The chosen one is white and ticked. Before there is one, Going stands out. */
export function AnswerButton({ label, chosen, first, busy, ...rest }: {
  label: string; chosen: boolean; first: boolean; busy: boolean; onPress: () => void; disabled: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  return (
    <PillButton
      label={label}
      accessibilityLabel={label}
      tone={chosen ? 'light' : first ? 'orange' : 'raised'}
      icon={chosen ? Check : undefined}
      busy={busy}
      accessibilityState={{ selected: chosen, busy }}
      style={[s.answer, { flexBasis: 90 * Math.max(1, fontScale) }]}
      {...rest}
    />
  );
}

const s = StyleSheet.create({
  ticket: { overflow: 'hidden', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  bar: { width: '100%', maxWidth: 720, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16 },
  body: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 28, paddingBottom: 14, gap: 16 },
  stub: { paddingTop: 8, paddingBottom: 26, gap: 18 },
  state: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  badge: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 6 },
  badgeText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25 },
  kind: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, flexShrink: 1 },
  organizer: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  organizerText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25 },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.88 },
  when: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 26, rowGap: 8 },
  block: { flexShrink: 1 },
  print: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  missing: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 30 },
  missingText: { flex: 1, ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '700' },
  line: { height: 1.5, borderRadius: 1 },
  answer: { flexGrow: 1, paddingHorizontal: 10 },
});
