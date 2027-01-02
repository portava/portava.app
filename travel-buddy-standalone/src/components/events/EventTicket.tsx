/**
 * EventTicket: an event of the Events page as a ticket. Its picture and its name above the tear line; the day, the hour,
 * the place and what the viewer can do about it on the stub.
 *
 * Picture, in order: the cover of the host, the bundled picture of its kind, a travel scene (EventPhoto). Never blank.
 * The ground is the state: ink for one to come, orange for one that is on now, pale for one that is over or off.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Bookmark, MapPin, Users } from 'lucide-react-native';
import { HideCardMenu } from '../compass/HideCardMenu.tsx';
import type { HideableCard } from '../../services/hiddenChoices.ts';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { eventClock, eventDay, eventWhen } from '../../lib/eventDateTime.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { EventPhoto } from './EventPhoto.tsx';
import { ANSWER_ICON, ANSWER_WORD } from './EventRow.tsx';

export interface EventTicketProps {
  id: string;
  title: string;
  startsAt: string | null;
  /** The zone of the event's place. */
  timezone?: string | null;
  locationName?: string | null;
  city?: string | null;
  coverUrl?: string | null;
  goingCount: number;
  maxAttendees?: number | null;
  category?: string | null;
  state?: string;
  myRsvp?: string | null;
  isSaved?: boolean;
  /** The viewer hosts it: nobody answers their own invitation. */
  hosting?: boolean;
  /** Whether the cover image requires a provenance disclaimer (AI/illustrative) */
  coverDisclaimerRequired?: boolean | null;
  /** Disclaimer copy to show when coverDisclaimerRequired is true */
  coverDisclaimerText?: string | null;
  onPress: () => void;
  onRsvp?: () => void;
  onToggleSave?: () => void;
  /** For a suggested event: its menu hides the category or mutes a topic. */
  hideable?: HideableCard;
}

/** In words: the ground alone tells nobody who cannot see its colour that the event is off. */
const STATE_WORD: Record<string, string> = {
  full:      'Full',
  waitlist:  'Waitlist',
  started:   'Happening now',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** The papers a ticket is printed on. Each pair of words and ground is above 4.5:1. */
const PAPER = {
  ahead: { ground: brand.ink, words: brand.paper, quiet: brand.onInk, tear: '#5A5A62', button: brand.orange, onButton: brand.ink },
  now: { ground: brand.orange, words: brand.ink, quiet: brand.ink, tear: '#7E2414', button: brand.ink, onButton: brand.paper },
  past: { ground: brand.soft, words: brand.ink, quiet: '#5D5D64', tear: '#A9A9B1', button: brand.ink, onButton: brand.paper },
} as const;

interface WhenProps {
  startsAt: string | null | undefined;
  timezone: string | null | undefined;
  /** The colour of the words on this paper. */
  words: string;
}

/** The day in large figures. A screen reader hears it once, with the hour, from the value of the ticket. */
function DayOf({ startsAt, timezone, words, quiet }: WhenProps & { quiet: string }) {
  const day = eventDay(startsAt, timezone, { day: 'numeric' });
  if (!day) return null;
  return (
    <View style={s.date}>
      <Text style={[s.day, { color: words }]}>{day}</Text>
      <Text style={[s.month, { color: quiet }]}>{eventDay(startsAt, timezone, { month: 'short' })}</Text>
    </View>
  );
}

function HourOf({ startsAt, timezone, words }: WhenProps) {
  const weekday = eventDay(startsAt, timezone, { weekday: 'short' });
  const clock = eventClock(startsAt, timezone, false);
  /** "(Tokyo time)", where the phone's own clock shows another hour. */
  const whose = eventClock(startsAt, timezone).slice(clock.length);
  return (
    <Text style={[s.when, { color: words }]}>
      {weekday ? `${weekday}, ${clock}` : 'Date TBD'}
      {whose ? <Text style={s.whose}>{whose}</Text> : null}
    </Text>
  );
}

/** The width of a ticket in a rail. */
export const EVENT_TICKET = 288;

export function EventTicket({
  title, startsAt, timezone, locationName, city, coverUrl, goingCount, maxAttendees,
  category, state, myRsvp, isSaved, hosting, coverDisclaimerRequired, coverDisclaimerText,
  onPress, onRsvp, onToggleSave, hideable,
}: EventTicketProps) {
  const paper = PAPER[state === 'started' ? 'now' : state === 'completed' || state === 'cancelled' ? 'past' : 'ahead'];
  const stateWord = state ? STATE_WORD[state] : undefined;
  const isOpen = state === 'open' || state === 'started';
  const location = locationName ?? city ?? null;
  const going = `${maxAttendees ? `${goingCount}/${maxAttendees}` : goingCount} going`;

  // Provenance metadata: drives ImageSourceBadge and disclaimer display.
  const coverPlaceImage = usePlaceImage({
    url: coverUrl ?? null,
    disclaimerRequired: coverDisclaimerRequired ?? null,
    disclaimerText: coverDisclaimerText ?? null,
  });
  const answer = hosting ? 'You host this' : isOpen && myRsvp ? ANSWER_WORD[myRsvp] ?? 'Answered' : null;
  const AnswerIcon = !hosting && myRsvp ? ANSWER_ICON[myRsvp] : null;
  const canAnswer = !hosting && isOpen && !myRsvp && onRsvp;

  return (
    <View style={[s.ticket, { backgroundColor: paper.ground }]}>
      <Pressable
        style={({ pressed }) => [s.body, pressed && s.pressed]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${title}${location ? `, ${location}` : ''}`}
        accessibilityValue={{ text: [stateWord, category, eventWhen(startsAt, timezone), going].filter(Boolean).join(', ') }}
      >
        <EventPhoto coverUrl={coverUrl} category={category} width={EVENT_TICKET} style={s.photo}>
          {stateWord ? (
            <View style={[s.state, state === 'started' && s.stateNow, state === 'cancelled' && s.stateOff]}>
              <Text style={[s.stateText, state === 'cancelled' && s.light]}>{stateWord}</Text>
            </View>
          ) : null}
          <Text style={s.title} numberOfLines={3}>{title}</Text>
          {category ? <Text style={s.kind} numberOfLines={1}>{category[0].toUpperCase() + category.slice(1)}</Text> : null}
        </EventPhoto>
        <TicketTear ground={brand.paper} line={paper.tear} />
        <View style={s.facts}>
          <DayOf startsAt={startsAt} timezone={timezone} words={paper.words} quiet={paper.quiet} />
          <View style={s.words}>
            <HourOf startsAt={startsAt} timezone={timezone} words={paper.words} />
            {location ? (
              <View style={s.line}>
                <MapPin size={14} strokeWidth={2.2} color={paper.quiet} />
                <Text style={[s.quiet, { color: paper.quiet }]} numberOfLines={2}>{location}</Text>
              </View>
            ) : null}
            <View style={s.line}>
              <Users size={14} strokeWidth={2.2} color={paper.quiet} />
              <Text style={[s.quiet, { color: paper.quiet }]}>{going}</Text>
            </View>
          </View>
        </View>
      </Pressable>

      {/* Over the picture and not inside the button above: a button in a button is one that a screen reader cannot reach. */}
      <View style={s.source} pointerEvents="box-none">
        <ImageSourceBadge
          sourceLabel={coverPlaceImage.sourceLabel}
          disclaimerRequired={coverPlaceImage.disclaimerRequired}
          disclaimerText={coverPlaceImage.disclaimerText}
          style={s.sourcePill}
        />
      </View>
      {onToggleSave ? (
        <Pressable
          style={({ pressed }) => [s.save, pressed && s.pressed]}
          onPress={() => { onToggleSave(); }}
          accessibilityRole="button"
          accessibilityLabel={isSaved ? 'Unsave event' : 'Save event'}
        >
          <Bookmark size={20} strokeWidth={2.2} color={isSaved ? brand.orange : brand.paper} fill={isSaved ? brand.orange : 'transparent'} />
        </Pressable>
      ) : null}

      {canAnswer || answer || hideable ? (
        <View style={s.foot}>
          {canAnswer ? (
            <Pressable
              style={({ pressed }) => [s.answer, { backgroundColor: paper.button }, pressed && s.pressed]}
              onPress={() => { onRsvp(); }}
              accessibilityRole="button"
              accessibilityLabel="RSVP to event"
            >
              <Text style={[s.answerText, { color: paper.onButton }]}>RSVP</Text>
            </Pressable>
          ) : answer ? (
            <View style={s.given}>
              {AnswerIcon ? <AnswerIcon size={18} strokeWidth={2.4} color={paper.words} /> : null}
              <Text style={[s.answerText, { color: paper.words }]}>{answer}</Text>
            </View>
          ) : <View style={s.given} />}
          {hideable ? <HideCardMenu card={hideable} label={`Hide or mute from ${title}`} tint={paper.quiet} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** The shape of a rail of tickets while the events are on their way. */
export function EventTicketsWaiting() {
  return (
    <View style={s.waiting} aria-hidden>
      {[0, 1].map(at => (
        <View key={at} style={[s.ticket, s.waitingTicket]}>
          <ShimmerBox height={214} borderRadius={0} />
          <TicketTear ground={brand.paper} line="#A9A9B1" />
          <View style={[s.facts, s.waitingFacts]}>
            <ShimmerBox height={44} width={46} borderRadius={10} />
            <View style={s.waitingLines}><ShimmerBox height={16} width="80%" /><ShimmerBox height={13} width="58%" /></View>
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  // The tickets of a rail are as tall as its tallest, and the picture takes what is left: the tear lines stay level.
  ticket: { width: EVENT_TICKET, flexGrow: 1, borderRadius: corner.ticket, overflow: 'hidden' },
  body: { flexGrow: 1 },
  pressed: { opacity: 0.86 },
  photo: { minHeight: 214, flexGrow: 1, justifyContent: 'flex-end', alignItems: 'flex-start', gap: 3, paddingHorizontal: 18, paddingTop: 66, paddingBottom: 7 },
  state: { borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5, marginBottom: 5, backgroundColor: brand.paper },
  stateNow: { backgroundColor: brand.orange },
  stateOff: { backgroundColor: '#B3261E' },
  stateText: { ...voice.print, fontSize: 13, fontWeight: '700', color: brand.ink },
  light: { color: brand.paper },
  title: { ...voice.section, fontSize: 25, lineHeight: 28, color: brand.paper },
  kind: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },
  facts: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingHorizontal: 18, paddingBottom: 14, marginTop: -2 },
  date: { minWidth: 44 },
  day: { ...voice.code },
  month: { fontSize: 14, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2 },
  words: { flex: 1, gap: 3, paddingTop: 4 },
  when: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4 },
  whose: { fontSize: 13, fontWeight: '600', letterSpacing: -0.1 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  quiet: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.2, flexShrink: 1, marginTop: -2 },
  source: { position: 'absolute', top: 14, left: 14, right: 66 },
  sourcePill: { backgroundColor: brand.paper, borderColor: brand.paper },
  save: { position: 'absolute', top: 10, right: 10, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.62)' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 18, paddingRight: 10, paddingBottom: 16 },
  answer: { flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 11 },
  answerText: voice.button,
  given: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 7 },
  waiting: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, overflow: 'hidden' },
  waitingTicket: { flexGrow: 0, flexShrink: 0, backgroundColor: brand.soft },
  waitingFacts: { alignItems: 'center', paddingBottom: 26 },
  waitingLines: { flex: 1, gap: 9 },
});
