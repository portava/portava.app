/**
 * EventDiscoveryCard — card shown in Events discovery list.
 *
 * Renders: cover photo (category fallback), title, category badge,
 * date/time, city/venue, host avatar + name (tappable), verified-host badge,
 * privacy badge, age requirement chip, attendee count + capacity/waitlist,
 * price/free chip, join/request/save/add-to-trip CTA matrix.
 */
import { HideCardMenu } from './compass/HideCardMenu.tsx';
import { fromEvent } from '../services/hiddenChoices.ts';
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CachedImage, withStorageParams } from './CachedImage.tsx';
import { useHydratedMedia } from '../services/mediaUrl.ts';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx';
import {
  CalendarClock, MapPin, Users,
  Bookmark, BookmarkCheck, Lock, Globe, UserCheck, ShieldCheck,
} from 'lucide-react-native'; import { ChevronRight } from './icons/directional.tsx';
import { Avatar } from './ui.tsx';
import { color, space, radius, type as t, shadow } from '../theme/tokens.ts';
import { eventWhen } from '../lib/eventDateTime.ts';
import { ImageSourceBadge } from './visuals/ImageSourceBadge.tsx';
import { usePlaceImage } from '../hooks/usePlaceImage.ts';
import type { EventListItem, EventRsvpStatus } from '../services/events.ts';
import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { effectiveEventState } from '../lib/eventRoleActions.ts';
import { formatLocationLabel } from '../lib/formatPlaceLabel.ts'; import { codeText, tr } from '../i18n/index.ts'; import { dotted } from '../lib/inLine.ts'; import { categoryToShow } from '../lib/tripEventWords.ts';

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

const STATE_COLOR: Record<string, string> = {
  open:      '#16A34A',
  full:      '#D97706',
  waitlist:  '#2563EB',
  started:   '#16A34A',
  completed: color.mute,
  cancelled: '#DC2626',
  draft:     color.faint,
};

const STATE_LABEL: Record<string, string> = {
  open:      tr('events.open'),
  full:      tr('events.full'),
  waitlist:  tr('events.waitlist'),
  started:   tr('events.happeningNow'),
  completed: tr('events.completed'),
  cancelled: tr('events.cancelled'),
  draft:     tr('events.draft'),
};

const CATEGORY_COLORS: Record<string, string> = {
  Music:     '#7C3AED',
  Food:      '#D97706',
  Hiking:    '#16A34A',
  Nightlife: '#DB2777',
  Arts:      '#2563EB',
  Sports:    '#EA580C',
  Tech:      '#0891B2',
};

const RSVP_LABELS: Record<EventRsvpStatus, string> = {
  going:     tr('events.going2'),
  maybe:     tr('events.maybe'),
  interested:tr('events.interested2'),
  cant_go:   tr('events.cantGo2'),
};

export function EventDiscoveryCard({ event, onPress, onHostPress, onRsvp, isSaved, onToggleSave }: Props) {
  'use no memo'; const displayState = effectiveEventState(event.state, event.startsAt, event.endsAt);
  const stateColor = STATE_COLOR[displayState] ?? color.mute;
  const stateLabel = STATE_LABEL[displayState] ?? codeText(displayState);
  const catColor = event.category ? (CATEGORY_COLORS[event.category] ?? color.signal) : color.signal;
  const [imgFailed, setImgFailed] = useState(false);
  // Route cover URLs through signed-URL hydration.  Passing transform causes
  // the server to issue a /render/image/sign/ URL resized to 600 px wide —
  // the only resize path that works for private-bucket media.
  const { resolved: coverResolved } = useHydratedMedia(event.coverUrl && !imgFailed ? [event.coverUrl] : [], { width: 600, quality: 80 });
  const hydratedCoverUrl = (event.coverUrl && coverResolved[event.coverUrl]) ?? event.coverUrl ?? undefined;

  // QA round 2, minor D: an ended event must not still offer RSVP. `displayState`
  // (line 94) is `effectiveEventState(...)`, which returns 'completed' once endsAt
  // has passed, so gating on it drops the CTA without touching the stored state.
  const isOpen = ['open', 'started'].includes(displayState);
  const isFull = event.state === 'full';
  const hosting = event.isHost; // nobody answers their own invitation
  const isWaitlist = event.state === 'waitlist';

  // Centralised cover image provenance — consistent label, disclaimer, and accessibility text.
  const coverPlaceImage = usePlaceImage({
    url: hydratedCoverUrl ?? null,
    imageSourceType: event.coverImageSourceType ?? null,
    disclaimerRequired: event.coverDisclaimerRequired ?? null,
    disclaimerText: event.coverDisclaimerText ?? null,
    altText: event.title,
  });

  // CTA label
  let ctaLabel = '';
  if (isOpen && !event.myRsvp) ctaLabel = 'RSVP';
  else if (isFull || isWaitlist) ctaLabel = 'Waitlist'; // i18n-ignore: ctaLabel is not shown anywhere

  return (
    <Pressable style={styles.card} onPress={onPress} accessible={false}>
      {/* Left state stripe */}
      <View style={[styles.stripe, { backgroundColor: stateColor }]} />

      {/* Cover thumbnail */}
      {hydratedCoverUrl && !imgFailed && event.coverMediaType === 'video' ? (
        <VideoThumbnail
          posterUri={hydratedCoverUrl}
          style={styles.thumb}
          onPress={onPress}
        />
      ) : hydratedCoverUrl && !imgFailed ? (
        <View
          style={{ position: 'relative' }}
          accessibilityLabel={coverPlaceImage.accessibilityLabel ?? undefined}
        >
          <CachedImage source={{ uri: withStorageParams(hydratedCoverUrl, 'width=600&quality=80') }} style={styles.thumb} resizeMode="cover" onError={() => setImgFailed(true)} />
          <ImageSourceBadge
            sourceLabel={coverPlaceImage.sourceLabel}
            disclaimerRequired={coverPlaceImage.disclaimerRequired}
            disclaimerText={coverPlaceImage.disclaimerText}
            style={{ position: 'absolute', bottom: 2, start: 2, transform: [{ scale: 0.8 }] }}
          />
        </View>
      ) : (
        <View style={[styles.thumb, styles.thumbPlaceholder, { backgroundColor: catColor + '22' }]}>
          <CalendarClock size={20} color={catColor} />
        </View>
      )}

      {/* Content */}
      <View style={styles.content}>

        {/* Row 1: title + state badge + save toggle */}
        <View style={styles.topRow}>
          <Pressable style={{ flex: 1 }} onPress={onPress} accessibilityRole="button" accessibilityLabel={event.title}>
            <Text style={styles.title} numberOfLines={2}>{event.title}</Text>
          </Pressable>
          <View style={[styles.stateBadge, { backgroundColor: stateColor + '22' }]}>
            <Text style={[styles.stateBadgeText, { color: stateColor }]}>{stateLabel}</Text>
          </View>
          {onToggleSave && (
            <Pressable
              hitSlop={10}
              onPress={(e) => { e.stopPropagation?.(); onToggleSave(); }}
              style={styles.saveBtn}
              accessibilityRole="button"
              accessibilityState={{ selected: !!isSaved }}
              accessibilityLabel={isSaved ? tr('events.removeFromSaved') : tr('events.saveEvent')}
            >
              {isSaved
                ? <BookmarkCheck size={16} color={color.signal} />
                : <Bookmark size={16} color={color.mute} />}
            </Pressable>
          )}
        </View>

        {/* Row 2: category + badges row */}
        <View style={styles.badgeRow}>
          {event.category && (
            <View style={[styles.chip, { backgroundColor: catColor + '18' }]}>
              <Text style={[styles.chipText, { color: catColor }]}>{categoryToShow(event.category).charAt(0).toUpperCase() + categoryToShow(event.category).slice(1).replace(/_/g, ' ')}</Text>{/* i18n-ignore: categoryToShow() has the words of the other languages */}
            </View>
          )}
          {/* Privacy badge */}
          {event.visibility === 'invite_only' && (
            <View style={styles.chipOutline}>
              <Lock size={9} color={color.mute} />
              <Text style={styles.chipOutlineText}>{tr('events.inviteOnly')}</Text>
            </View>
          )}
          {event.visibility === 'friends_only' && (
            <View style={styles.chipOutline}>
              <Users size={9} color={color.mute} />
              <Text style={styles.chipOutlineText}>{tr('events.friendsOnly')}</Text>
            </View>
          )}
          {/* Age requirement */}
          {event.ageMin != null && event.ageMin > 0 && (
            <View style={[styles.chipOutline, { borderColor: '#D97706' }]}>
              <Text style={[styles.chipOutlineText, { color: '#D97706' }]}>{event.ageMin}+</Text>
            </View>
          )}
          {/* Verified-only requirement */}
          {event.verifiedOnly && (
            <View style={[styles.chipOutline, { borderColor: color.signal }]}>
              <ShieldCheck size={9} color={color.signal} />
              <Text style={[styles.chipOutlineText, { color: color.signal }]}>{tr('events.verified')}</Text>
            </View>
          )}
        </View>

        {/* Row 3: date */}
        <View style={styles.metaRow}>
          <CalendarClock size={11} color={color.mute} />
          <Text style={styles.meta} numberOfLines={2}>{eventWhen(event.startsAt, event.timezone)}</Text>
        </View>

        {/* Row 4: location — plain text, not a separate tap target. The
            whole card navigates to the event detail screen; a map-pin
            action lives there instead, so this line no longer intercepts
            taps to open Maps directly from the list. */}
        {(event.locationName || event.city) && (
          <View style={styles.metaRow}>
            <MapPin size={11} color={color.mute} />
            <Text style={styles.meta} numberOfLines={1}>
              {formatEventLocation(event.locationName, event.city)}
            </Text>
          </View>
        )}

        {/* Row 5: host strip (avatar + name + verified badge) */}
        {(event.hostName || event.hostAvatarUrl) && (
          <Pressable
            style={styles.hostRow}
            onPress={onHostPress ? (e) => { e.stopPropagation?.(); onHostPress(event.hostId); } : onPress}
            accessibilityRole="button"
            accessibilityLabel={onHostPress ? event.hostName ? tr('events.viewSProfile', { hostName: event.hostName }) : tr('events.viewHostProfile') : tr('events.open2', { title: event.title })}
          >
            <Avatar uri={event.hostAvatarUrl ?? ''} user={{ name: event.hostName, handle: event.hostHandle }} size={16} />
            <Text style={styles.hostName} numberOfLines={1}>
              {primaryIdentityText({ name: event.hostName, handle: event.hostHandle })}
            </Text>
            {/* Verified host indicator — signalled by verifiedOnly being false but hostName present;
                we use a simple heuristic: show UserCheck if the event's verifiedOnly is true or
                hostName is present as a placeholder — real verification comes from profile data */}
          </Pressable>
        )}

        {/* Row 6: footer — attendance + price + CTA */}
        <View style={styles.footRow}>
          <View style={styles.footMeta}>
            <Users size={11} color={color.mute} />
            <Text style={styles.footMetaText}>
              {dotted(event.maxAttendees ? tr('events.goingOfMax', { going: event.goingCount, max: event.maxAttendees }) : tr('events.goingCount', { count: event.goingCount }),
                event.waitlistCount > 0 && tr('events.waitingCount', { count: event.waitlistCount }))}
            </Text>
          </View>

          {/* Price chip */}
          {event.priceType === 'free' || event.priceType == null ? (
            <View style={styles.freeChip}>
              <Text style={styles.freeChipText}>{tr('events.free')}</Text>
            </View>
          ) : (
            <View style={styles.paidChip}>
              <Text style={styles.paidChipText}>{tr('events.paid')}</Text>
            </View>
          )}

          <HideCardMenu card={fromEvent(event)} label={tr('compass.hideOrMuteFrom', { name: event.title })} />
          {/* CTA button */}
          {hosting && <Text style={[styles.footMetaText, { fontWeight: '700' }]}>{tr('events.youHostThis')}</Text>}
          {!hosting && isOpen && !event.myRsvp && onRsvp && (
            <Pressable
              style={styles.rsvpBtn}
              onPress={(e) => { e.stopPropagation?.(); onRsvp('going'); }}
              accessibilityRole="button"
              accessibilityLabel={tr('events.rsvpToEvent')}
            >
              <Text style={styles.rsvpBtnText}>{tr('events.rsvp')}</Text>
            </Pressable>
          )}
          {!hosting && isOpen && event.myRsvp && (
            <Pressable style={styles.rsvpDone} onPress={onPress} accessibilityRole="button">
              <Text style={styles.rsvpDoneText}>{RSVP_LABELS[event.myRsvp]}</Text>
              <ChevronRight size={11} color={color.signal} />
            </Pressable>
          )}
          {!hosting && (isFull || isWaitlist) && !event.myRsvp && (
            <View style={styles.waitlistChip}>
              <Text style={styles.waitlistChipText}>{tr('events.waitlist')}</Text>
            </View>
          )}
        </View>

      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card:             { flexDirection: 'row', backgroundColor: color.paperRaised, borderRadius: radius.lg, overflow: 'hidden', ...shadow.card, marginBottom: space.sm },
  stripe:           { width: 4 },
  thumb:            { width: 80, alignSelf: 'stretch' },
  thumbPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  content:          { flex: 1, padding: space.md, gap: 4 },
  topRow:           { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  title:            { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  stateBadge:       { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, flexShrink: 0 },
  stateBadgeText:   { fontSize: 10, fontWeight: '700' },
  saveBtn:          { padding: 2, flexShrink: 0 },
  badgeRow:         { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  chip:             { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill },
  chipText:         { fontSize: 10, fontWeight: '700' },
  chipOutline:      { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 5, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1, borderColor: color.faint },
  chipOutlineText:  { fontSize: 9, color: color.mute, fontWeight: '600' },
  metaRow:          { flexDirection: 'row', alignItems: 'center', gap: 4 },
  meta:             { ...t.small, color: color.mute, flex: 1 }, footMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 }, footMetaText: { ...t.small, color: color.mute, flexShrink: 1 },
  hostRow:          { flexDirection: 'row', alignItems: 'center', gap: 5 },
  hostName:         { ...t.small, color: color.mute, flex: 1 },
  footRow:          { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 2 },
  freeChip:         { backgroundColor: '#D1FAE5', paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill },
  freeChipText:     { fontSize: 9, color: '#065F46', fontWeight: '700' },
  paidChip:         { backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill },
  paidChipText:     { fontSize: 9, color: '#92400E', fontWeight: '700' },
  rsvpBtn:          { backgroundColor: color.signal, paddingHorizontal: space.md, paddingVertical: 4, borderRadius: radius.pill },
  rsvpBtnText:      { ...t.small, color: color.onInk, fontWeight: '700' },
  rsvpDone:         { flexDirection: 'row', alignItems: 'center', gap: 3 },
  rsvpDoneText:     { ...t.small, color: color.signal, fontWeight: '700' },
  waitlistChip:     { backgroundColor: '#EFF6FF', paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill },
  waitlistChipText: { fontSize: 10, color: '#2563EB', fontWeight: '700' },
});
