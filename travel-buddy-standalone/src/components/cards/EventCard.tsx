/**
 * EventCard — shared card for event discovery surfaces.
 * Cover image, title, date, location, RSVP count, primary CTA.
 *
 * Image priority (EventPhoto): coverUrl → the bundled picture of its kind
 * (concert, meetup, festival, food-event, sports-event, generic-event, …) →
 * a travel scene. The card is NEVER a blank grey rectangle.
 */
import { HideCardMenu } from '../compass/HideCardMenu.tsx';
import type { HideableCard } from '../../services/hiddenChoices.ts';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Bookmark } from 'lucide-react-native';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { brand } from '../../theme/brand.ts';
import { PillButton } from '../events/EventKit.tsx';
import { ANSWER_ICON, RowPhoto, RowState, rowText } from '../events/EventRow.tsx';
import { eventWhen } from '../../lib/eventDateTime.ts';

export interface EventCardProps {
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
  /** For a suggested event: its ⋯ menu hides the category or mutes a topic. */
  hideable?: HideableCard;
}

/** In words: the colour of a mark tells nobody who cannot see it that the event is off. */
const STATE_WORD: Record<string, string> = {
  full:      'Full',
  waitlist:  'Waitlist',
  started:   'Happening now',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function EventCard({
  title, startsAt, timezone, locationName, city, coverUrl, goingCount, maxAttendees,
  category, state, myRsvp, isSaved, hosting, coverDisclaimerRequired, coverDisclaimerText,
  onPress, onRsvp, onToggleSave, hideable,
}: EventCardProps) {
  const stateWord = state ? STATE_WORD[state] : undefined;
  const isOpen = state === 'open' || state === 'started';
  const location = locationName ?? city ?? null;
  const AnswerIcon = myRsvp === 'going' ? ANSWER_ICON.going : ANSWER_ICON.maybe;

  // Provenance metadata — drives ImageSourceBadge and disclaimer display.
  const coverPlaceImage = usePlaceImage({
    url: coverUrl ?? null,
    disclaimerRequired: coverDisclaimerRequired ?? null,
    disclaimerText: coverDisclaimerText ?? null,
  });

  return (
    <View style={styles.card}>
      <RowPhoto coverUrl={coverUrl} category={category} startsAt={startsAt} timezone={timezone} live={state === 'started'} onPress={onPress} source={
        <ImageSourceBadge
          sourceLabel={coverPlaceImage.sourceLabel}
          disclaimerRequired={coverPlaceImage.disclaimerRequired}
          disclaimerText={coverPlaceImage.disclaimerText}
          style={styles.source}
        />
      } />

      {/* Content */}
      <View style={styles.content}>
        <Pressable
          style={({ pressed }) => [styles.words, pressed && styles.pressed]}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={`${title}${location ? `, ${location}` : ''}`} accessibilityValue={{ text: [stateWord, category, eventWhen(startsAt, timezone), `${maxAttendees ? `${goingCount}/${maxAttendees}` : goingCount} going`].filter(Boolean).join(', ') }}
        >
          <RowState live={state === 'started'} state={stateWord} kind={category} />
          <Text style={rowText.title} numberOfLines={3}>{title}</Text>
          <Text style={rowText.when} numberOfLines={2}>{eventWhen(startsAt, timezone)}</Text>
          {location ? <Text style={rowText.quiet} numberOfLines={2}>{location}</Text> : null}
          <Text style={rowText.quiet}>{maxAttendees ? `${goingCount} of ${maxAttendees}` : goingCount} going</Text>
        </Pressable>
        <View style={styles.footer}>
          {hosting ? (
            <Text style={rowText.when}>You host this</Text>
          ) : isOpen && !myRsvp && onRsvp ? (
            <PillButton small tone="ink" label="RSVP" accessibilityLabel="RSVP to event" onPress={() => { onRsvp(); }} />
          ) : isOpen && myRsvp ? (
            <View style={styles.answer}>
              <AnswerIcon size={18} color={brand.ink} strokeWidth={2.6} />
              <Text style={rowText.when}>{myRsvp === 'going' ? 'Going' : 'Maybe'}</Text>
            </View>
          ) : null}
          <View style={styles.tools}>
            {hideable ? <HideCardMenu card={hideable} label={`Hide or mute from ${title}`} tint={brand.ink} /> : null}
            {onToggleSave ? (
              <Pressable
                style={({ pressed }) => [styles.saveBtn, pressed && styles.pressed]}
                onPress={() => { onToggleSave(); }}
                accessibilityRole="button"
                accessibilityLabel={isSaved ? 'Unsave event' : 'Save event'}
              >
                <Bookmark size={22} color={isSaved ? brand.orange : brand.ink} fill={isSaved ? brand.orange : 'transparent'} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', gap: 16 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.985 }] },
  source: { position: 'absolute', left: 6, bottom: 6 },
  content: { flex: 1, justifyContent: 'space-between', gap: 6 },
  words: { gap: 3 },
  footer: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 8 },
  answer: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tools: { flexDirection: 'row', marginLeft: 'auto', marginRight: -11 },
  saveBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
