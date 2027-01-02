/**
 * EventDiscoveryCard — card shown in Events discovery list.
 *
 * A row: the photo with the day on it (the picture of its kind where the host
 * chose none), and beside it the state, category, privacy, age and identity
 * rules, the name, the time and place, the host (tappable), how many go of how
 * many, what it costs, and the join/save/hide CTA matrix.
 */
import { HideCardMenu } from './compass/HideCardMenu.tsx';
import { fromEvent } from '../services/hiddenChoices.ts';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx';
import { Bookmark } from 'lucide-react-native';
import { Avatar } from './ui.tsx';
import { brand } from '../theme/brand.ts';
import { useWordGrowth } from '../theme/textRoom.ts';
import { avatar } from '../theme/tokens.ts';
import { PillButton } from './events/EventKit.tsx';
import { AnswerPill, DayBlock, RowPhoto, RowState, rowText } from './events/EventRow.tsx';
import { eventWhen } from '../lib/eventDateTime.ts';
import { ImageSourceBadge } from './visuals/ImageSourceBadge.tsx';
import { usePlaceImage } from '../hooks/usePlaceImage.ts';
import type { EventListItem, EventRsvpStatus } from '../services/events.ts';
import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { effectiveEventState } from '../lib/eventRoleActions.ts';
import { formatLocationLabel } from '../lib/formatPlaceLabel.ts'; import { spokenValue } from '../lib/spokenValue.ts';

/**
 * Formats "[locationName], [city]" without repeating the city when the
 * location name already ends with it (e.g. locationName "Cebu, Philippines"
 * + city "Cebu" previously rendered as "Cebu, Philippines, Cebu").
 */
// formatEventLocation now delegates to the shared formatLocationLabel util
// (src/lib/formatPlaceLabel.ts) so every "name + city" display in the app
// dedupes the same way — see BUG CB for the Roam video chip that duplicated
// this logic and drifted out of sync.
const formatEventLocation = (locationName: string | null | undefined, city: string | null | undefined) =>
  formatLocationLabel(locationName, city, ', ');

interface Props {
  event: EventListItem;
  onPress: () => void;
  onHostPress?: (hostId: string) => void;
  onRsvp?: (status: EventRsvpStatus) => void;
  isSaved?: boolean;
  onToggleSave?: () => void;
}

const STATE_LABEL: Record<string, string> = {
  open:      'Open',
  full:      'Full',
  waitlist:  'Waitlist',
  started:   'Happening now',
  completed: 'Completed',
  cancelled: 'Cancelled',
  draft:     'Draft',
};

const RSVP_LABELS: Record<EventRsvpStatus, string> = {
  going:     'Going',
  maybe:     'Maybe',
  interested:'Interested',
  cant_go:   "Can't go",
};

export function EventDiscoveryCard({ event, onPress, onHostPress, onRsvp, isSaved, onToggleSave }: Props) {
  'use no memo'; const growth = useWordGrowth(), displayState = effectiveEventState(event.state, event.startsAt, event.endsAt);
  const stateLabel = STATE_LABEL[displayState] ?? displayState;

  // QA round 2, minor D: an ended event must not still offer RSVP. `displayState`
  // (line 94) is `effectiveEventState(...)`, which returns 'completed' once endsAt
  // has passed, so gating on it drops the CTA without touching the stored state.
  const isOpen = ['open', 'started'].includes(displayState);
  const isFull = event.state === 'full';
  const hosting = event.isHost; // nobody answers their own invitation
  const isWaitlist = event.state === 'waitlist';

  // Centralised cover image provenance — consistent label, disclaimer, and accessibility text.
  const coverPlaceImage = usePlaceImage({
    url: event.coverUrl ?? null,
    imageSourceType: event.coverImageSourceType ?? null,
    disclaimerRequired: event.coverDisclaimerRequired ?? null,
    disclaimerText: event.coverDisclaimerText ?? null,
    altText: event.title,
  });

  const live = displayState === 'started';
  /** What kind of event it is and whom it is for. */
  const kind = [
    event.category && event.category.charAt(0).toUpperCase() + event.category.slice(1).replace(/_/g, ' '),
    event.visibility === 'invite_only' && 'Invite only',
    event.visibility === 'friends_only' && 'Friends only',
    event.ageMin != null && event.ageMin > 0 && `${event.ageMin}+`,
    event.verifiedOnly && 'Verified',
  ].filter(Boolean).join(' · ');

  return (
    <Pressable style={({ pressed }) => [styles.card, pressed && styles.pressed]} onPress={onPress} accessible={false}>
      {/* The photo */}
      {event.coverUrl && event.coverMediaType === 'video' ? (
        <View style={styles.video}>
          <VideoThumbnail
            posterUri={event.coverUrl}
            thumbnailWidth={600}
            style={styles.thumb}
            onPress={onPress}
          />
          <DayBlock iso={event.startsAt} zone={event.timezone} live={live} style={styles.day} />
        </View>
      ) : (
        <RowPhoto coverUrl={event.coverUrl} category={event.category} startsAt={event.startsAt} timezone={event.timezone} live={live} source={
          <View style={styles.source} accessibilityLabel={coverPlaceImage.accessibilityLabel ?? undefined}>
            <ImageSourceBadge
              sourceLabel={coverPlaceImage.sourceLabel}
              disclaimerRequired={coverPlaceImage.disclaimerRequired}
              disclaimerText={coverPlaceImage.disclaimerText}
            />
          </View>
        } />
      )}

      {/* Content */}
      <View style={styles.content}>

        {/* Row 1: state + kind + save toggle */}
        <View style={styles.topRow}>
          <RowState live={live} state={stateLabel} kind={kind} />
          {onToggleSave && (
            <Pressable
              onPress={(e) => { e.stopPropagation?.(); onToggleSave(); }}
              style={styles.saveBtn}
              accessibilityRole="button"
              accessibilityState={{ selected: !!isSaved }}
              accessibilityLabel={isSaved ? 'Remove from saved' : 'Save event'}
            >
              <Bookmark size={22} color={isSaved ? brand.orange : brand.ink} fill={isSaved ? brand.orange : 'transparent'} strokeWidth={2.2} />
            </Pressable>
          )}
        </View>

        {/* Row 2: name */}
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={event.title}>
          <Text style={rowText.title} numberOfLines={3} maxFontSizeMultiplier={growth(event.title, rowText.title.fontSize, 184)}>{event.title}</Text>
        </Pressable>

        {/* Row 3: date */}
        <Text style={rowText.when} numberOfLines={2}>{eventWhen(event.startsAt, event.timezone)}</Text>

        {/* Row 4: location — plain text, not a separate tap target. The
            whole card navigates to the event detail screen; a map-pin
            action lives there instead, so this line no longer intercepts
            taps to open Maps directly from the list. */}
        {(event.locationName || event.city) && (
          <Text style={rowText.quiet} numberOfLines={2}>
            {formatEventLocation(event.locationName, event.city)}
          </Text>
        )}

        {/* Row 5: attendance + price. Nothing said about a price counts as free, as on the event page. */}
        <Text style={rowText.quiet}>
          {event.maxAttendees ? `${event.goingCount} of ${event.maxAttendees}` : event.goingCount} going
          {event.waitlistCount > 0 ? ` · ${event.waitlistCount} waiting` : ''}
          {event.priceType === 'free' || event.priceType == null ? ' · Free' : ' · Paid'}
        </Text>

        {/* Row 6: host strip (avatar + name) */}
        {(event.hostName || event.hostAvatarUrl) && (
          <Pressable
            style={styles.hostRow}
            onPress={onHostPress ? (e) => { e.stopPropagation?.(); onHostPress(event.hostId); } : onPress}
            accessibilityRole="button"
            accessibilityLabel={onHostPress ? `View ${primaryIdentityText({ name: event.hostName, handle: event.hostHandle }) || 'host'}'s profile` : `Open ${event.title}`} accessibilityValue={spokenValue(!onHostPress && primaryIdentityText({ name: event.hostName, handle: event.hostHandle }))}
          >
            <Avatar uri={event.hostAvatarUrl ?? ''} user={{ name: event.hostName, handle: event.hostHandle }} size={avatar.s28} />
            <Text style={styles.hostName} numberOfLines={1}>
              {primaryIdentityText({ name: event.hostName, handle: event.hostHandle })}
            </Text>
            {/* No verified mark here: verifiedOnly is a rule for guests, and the
                verification of a host comes from the profile, which a list row does not have. */}
          </Pressable>
        )}

        {/* Row 7: what the viewer can do */}
        <View style={styles.footRow}>
          {hosting && <Text style={styles.word}>You host this</Text>}
          {!hosting && isOpen && event.state !== 'started' && !event.myRsvp && onRsvp && ( // once the server has started it, nobody gets a new place
            <PillButton small tone="ink" label="RSVP" accessibilityLabel="RSVP to event" onPress={(e) => { e.stopPropagation?.(); onRsvp('going'); }} />
          )}
          {!hosting && isOpen && event.myRsvp && <AnswerPill answer={event.myRsvp} label={RSVP_LABELS[event.myRsvp]} onPress={onPress} />}
          {!hosting && (isFull || isWaitlist) && !event.myRsvp && stateLabel !== 'Waitlist' && <Text style={styles.word}>Waitlist</Text>}
          <HideCardMenu card={fromEvent(event)} label={`Hide or mute from ${event.title}`} style={styles.menu} tint={brand.ink} />
        </View>

      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card:      { flexDirection: 'row', gap: 16 },
  pressed:   { opacity: 0.88, transform: [{ scale: 0.985 }] },
  video:     { width: 118, minHeight: 154, alignSelf: 'stretch' },
  thumb:     { ...StyleSheet.absoluteFillObject, borderRadius: 24 },
  day:       { position: 'absolute', left: 8, top: 8 },
  source:    { position: 'absolute', left: 6, right: 6, bottom: 6, alignItems: 'flex-start' },
  content:   { flex: 1, gap: 3 },
  topRow:    { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 30 },
  // Its real size, with the room above and beside it that the row does not use
  saveBtn:   { width: 44, height: 44, marginVertical: -7, marginRight: -11, alignItems: 'center', justifyContent: 'center' },
  hostRow:   { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  hostName:  { ...rowText.quiet, flex: 1, fontWeight: '600', color: brand.ink },
  footRow:   { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginTop: 4 },
  word:      { ...rowText.when, flexShrink: 1 },
  menu:      { marginLeft: 'auto', marginRight: -11 },
});
