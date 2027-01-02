import React, { useRef, useState } from 'react';
import {
  View, Text, Pressable, ActivityIndicator, StyleSheet, Image, Alert,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { notDone } from '../../lib/notDone.ts';
import { router } from 'expo-router';
import { Bookmark, BookmarkCheck, Lock, MapPin, Star } from 'lucide-react-native';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';

import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import { UserAvatarButton } from '../interaction/UserAvatarButton.tsx';
import { followUser, unfollowUser } from '../../services/follows.ts';
import { rsvpEvent } from '../../services/events.ts';
import { saveItem, unsaveItem } from '../../services/collections.ts';
import type { UnifiedSearchResult } from '../../services/discovery.ts';
import { cityCode, cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { eventClock, eventDay } from '../../lib/eventDateTime.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { RoundAction } from '../profile/PersonRow.tsx';
import { CityPhoto, SHADES } from '../ui/CityPhoto.tsx';
import { TicketShape, TicketTear } from '../ui/Ticket.tsx';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { TypeIcon, resolveRoute } from './searchNav.tsx'; import { factLine } from './resultGroups.ts';
// Straight from the pure module: component tests stub searchNav with resolveRoute only.
import { taxonomySearchTerm } from './searchRoute.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { webName } from '../../lib/spokenOnWeb.ts'; import { resultLines } from '../../lib/displayIdentity.ts';

export type { UnifiedSearchResult };

const TYPE_LABELS: Record<string, string> = {
  travelers: 'Traveler',
  buddies: 'Buddy',
  events: 'Event',
  trips: 'Trip',
  plans: 'Plan',
  places: 'Place',
  hidden_gems: 'Hidden Gem',
  hashtags: 'Hashtag',
  posts: 'Post',
  circles: 'Circle',
  cities: 'City',
  countries: 'Country',
  stamps: 'Stamp',
  activities: 'Activity', languages: 'Language', interests: 'Interest', vibes: 'Vibe',
};

// TypeIcon + resolveRoute now live in ./searchNav (shared with the
// typeahead SearchSuggestionsPanel so both surfaces stay in lockstep).

/** What a screen reader hears of a row: its name, and after it every fact the row shows. */
interface Spoken { accessibilityLabel: string; accessibilityValue: { text: string }; 'aria-label'?: string }

/**
 * A place is its photograph, with the name on it. The whole tile opens the place. What says where the picture is from
 * lies over that, like the bookmark in the other corner.
 */
function PlaceTile({ result, category, large, spoken, onPress, children, action }: {
  result: UnifiedSearchResult;
  category: string;
  large: boolean;
  spoken: Spoken;
  onPress: () => void;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  const { imageUrl, metadata } = result;
  const fact = <T,>(name: string) => (metadata?.[name] as T | null | undefined) ?? null;
  const imageSourceType = fact<string>('imageSourceType'), disclaimerRequired = fact<boolean>('disclaimerRequired'), disclaimerText = fact<string>('disclaimerText');
  const [imgFailed, setImgFailed] = useState(false);

  // Route through resolver with the correct source so isRepresentation is set
  // accurately for AI-generated discovery place images.
  const _searchCandidates: HeaderCandidate[] = imageUrl
    ? [{
        url: imageUrl,
        source: (fact<string>('headerImageSource') as HeaderCandidate['source'] | null) ?? 'provider',
        imageSourceType,
        disclaimerRequired,
        disclaimerText,
      }]
    : [];
  const resolved = resolveHeaderImage(_searchCandidates, {
    entityType: 'place',
    category,
    // No stock photo of the category: it would pass for this place. Without a picture the card draws its sign.
  });
  const resolvedUrl = resolved?.url ?? null;

  const placeImage = usePlaceImage({
    url: resolvedUrl,
    imageSourceType: resolved?.imageSourceType ?? imageSourceType,
    disclaimerRequired: resolved?.disclaimerRequired ?? disclaimerRequired,
    disclaimerText: resolved?.disclaimerText ?? disclaimerText,
    isRepresentation: resolved?.isRepresentation,
    altText: category,
  });

  const pictured = !!resolvedUrl && !imgFailed;
  return (
    <View style={[s.tile, { minHeight: large ? 330 : pictured ? 196 : 148 }]}>
      {pictured ? (
        <View style={StyleSheet.absoluteFill} testID="place-result-image">
          <Image
            source={{ uri: resolvedUrl }}
            style={s.fill}
            resizeMode="cover"
            accessibilityLabel={placeImage.accessibilityLabel ?? undefined}
            onError={() => setImgFailed(true)}
          />
          <LinearGradient colors={SHADES.foot.colors} locations={SHADES.foot.locations} style={StyleSheet.absoluteFill} pointerEvents="none" />
        </View>
      ) : (
        <View style={s.bare} testID="place-result-fallback">
          <TicketShape width={78} height={53} fill={brand.orange} tilted />
          <View style={s.bareIcon}><MapPin size={26} color={brand.ink} strokeWidth={2.2} /></View>
        </View>
      )}
      <Pressable style={({ pressed }) => [s.tileLink, pressed && s.pressed]} accessibilityRole="link" onPress={onPress} {...spoken}>
        {children}
      </Pressable>
      {pictured && placeImage.sourceLabel !== null ? (
        <View style={s.source}>
          <ImageSourceBadge
            sourceLabel={placeImage.sourceLabel}
            disclaimerRequired={placeImage.disclaimerRequired}
            disclaimerText={placeImage.disclaimerText}
            placeId={result.id}
            imageUrl={resolvedUrl}
          />
        </View>
      ) : pictured && placeImage.isRepresentation ? (
        <View style={s.source}><AiRepresentationLabel /></View>
      ) : null}
      {action ? <View style={s.corner}>{action}</View> : null}
    </View>
  );
}

/** The small ticket in front of a row that has no picture of its own. */
function KindTicket({ type }: { type: string }) {
  return (
    <View style={s.kindTicket}>
      <View style={StyleSheet.absoluteFill}><TicketShape width={60} height={42} fill={brand.soft} tilted /></View>
      <View><TypeIcon type={type} size={21} tint={brand.ink} /></View>
    </View>
  );
}

interface Props {
  result: UnifiedSearchResult;
  onActionStateChange?: (resultId: string, updates: Record<string, boolean>) => void;
  /**
   * Runs a search in place. A language / interest / vibe row has no screen of
   * its own; with this set it searches for its word here instead of pushing a
   * second search screen on top of this one.
   */
  onSearchTerm?: (term: string) => void;
  /** The first answer to a search of everything. */
  large?: boolean;
}

export function SearchResultCard({ result, onActionStateChange, onSearchTerm, large = false }: Props) {
  const route = resolveRoute(result);
  const isPrivate = result.privacyState?.isPrivate ?? false;
  const canAccess = result.accessState?.canAccess ?? true;

  // ── Traveler follow state ──────────────────────────────────────────────────
  const [isFollowing, setIsFollowing] = useState(
    (result.actionState?.isFollowing as boolean | undefined) ?? false,
  );
  // Initialised from backend in case a prior request was already sent
  const [isRequestSent, setIsRequestSent] = useState(
    (result.actionState?.isRequestSent as boolean | undefined) ?? false,
  );
  const [followToggling, setFollowToggling] = useState(false);

  // ── Event RSVP state ───────────────────────────────────────────────────────
  const [isAttending, setIsAttending] = useState(
    (result.actionState?.isAttending as boolean | undefined) ?? false,
  );
  const [isWaitlisted, setIsWaitlisted] = useState(
    (result.actionState?.isWaitlisted as boolean | undefined) ?? false,
  );
  const [rsvpToggling, setRsvpToggling] = useState(false);

  // ── Trip join state ────────────────────────────────────────────────────────
  // Trips have no server-side join API in the current mobile services layer.
  // isMember is initialised from backend actionState for future-proofing; the
  // "Join" button navigates to the trip detail where joining is handled in context.
  const [isTripMember] = useState(
    (result.actionState?.isMember as boolean | undefined) ?? false,
  );

  // ── Place / post save state ────────────────────────────────────────────────
  const [isSaved, setIsSaved] = useState(
    (result.actionState?.isSaved as boolean | undefined) ?? false,
  );
  const [saveToggling, setSaveToggling] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const saving = useRef(false);
  const saveUnavailable = result.actionState?.saveUnavailable === true;

  const isTraveler = result.type === 'travelers' || result.type === 'buddies'; const lines = resultLines(result);
  const isEvent = result.type === 'events';
  const isTrip = result.type === 'trips' || result.type === 'plans';
  const isPlace = result.type === 'places' || result.type === 'hidden_gems';
  /** The answer carries no time zone of the event, so this is the clock of the phone, and says so. */
  const when = isEvent && canAccess && eventDay(result.startsAt) ? `${eventDay(result.startsAt)}, ${eventClock(result.startsAt, null, false)} your time` : null;
  const isSaveable = result.type === 'places' || result.type === 'hidden_gems' || result.type === 'posts';

  const placeCategory = (result.metadata?.category as string | undefined) ?? 'places';
  const placeRating = result.metadata?.rating != null ? Number(result.metadata.rating) : null;
  const placeIsOpen = result.metadata?.isOpenNow as boolean | undefined;

  const label = TYPE_LABELS[result.type] ?? result.type;

  function navigate() {
    if (!route) return;
    const term = onSearchTerm ? taxonomySearchTerm(result) : null;
    if (term && onSearchTerm) { onSearchTerm(term); return; }
    router.push(route as any);
  }

  // ── Follow / request ────────────────────────────────────────────────────
  async function handleFollowToggle() {
    if (followToggling) return;
    setFollowToggling(true);

    if (isPrivate && !isFollowing) {
      const res = await followUser(result.id);
      if (res.ok) {
        setIsRequestSent(true);
        onActionStateChange?.(result.id, { isRequestSent: true });
      } else notDone('send this request', res.message);
      setFollowToggling(false);
      return;
    }

    const was = isFollowing;
    setIsFollowing(!was);
    const res = was ? await unfollowUser(result.id) : await followUser(result.id);
    if (!res.ok) {
      setIsFollowing(was);
      notDone(was ? 'unfollow' : 'follow', res.message);
    } else {
      onActionStateChange?.(result.id, { isFollowing: !was });
    }
    setFollowToggling(false);
  }

  // ── Event RSVP ──────────────────────────────────────────────────────────
  const joining = useRef(false);
  async function handleEventJoin() {
    if (joining.current) return;
    if (isAttending || isWaitlisted) {
      navigate();
      return;
    }
    joining.current = true;
    setRsvpToggling(true);
    try {
      const res = await rsvpEvent(result.id, 'going');
      if (!res.ok) {
        Alert.alert('Could not RSVP', errorCopy(res.message, 'Refresh the event before trying again.'));
        return;
      }
      if (res.data && (res.data as any).status === 'waitlisted') {
        setIsAttending(false);
        setIsWaitlisted(true);
        onActionStateChange?.(result.id, { isWaitlisted: true });
      } else {
        setIsAttending(true);
        onActionStateChange?.(result.id, { isAttending: true });
      }
    } catch {
      Alert.alert('Could not RSVP', 'Refresh the event before trying again.');
    } finally {
      joining.current = false;
      setRsvpToggling(false);
    }
  }

  async function handleSaveToggle() {
    if (saving.current || saveUnavailable) return;
    saving.current = true;
    const was = isSaved;
    setSaveToggling(true);
    setSaveFailed(false);
    setIsSaved(!was);
    const entityType = result.type === 'posts' ? 'post' : result.type === 'hidden_gems' ? 'gem' : 'place';
    let acknowledged = false;
    try {
      acknowledged = await (was ? unsaveItem(entityType, result.id) : saveItem(entityType, result.id));
    } catch {
      // An interrupted request has no confirmed result.
    } finally {
      saving.current = false;
      setSaveToggling(false);
    }
    if (!acknowledged) {
      setIsSaved(was);
      setSaveFailed(true);
      return;
    }
    onActionStateChange?.(result.id, { isSaved: !was });
  }

  // ── Invite-only: content inaccessible to viewer ────────────────────────
  const showRequestAccess = !canAccess && (isEvent || isTrip);

  // Null route means the backend returned a result with no valid destination —
  // the item may have been deleted since it was indexed.
  if (!route) {
    return (
      <View style={s.row}>
        <KindTicket type={result.type} />
        <View style={s.words}>
          <Text style={[s.name, s.quietName]} numberOfLines={1}>
            {lines.title ?? 'Unavailable'}
          </Text>
          <Text style={s.quiet}>No longer available</Text>
        </View>
      </View>
    );
  }

  const place = result.locationPreview;
  const facts = factLine(lines.title, lines.subtitle, place);
  const heard = [label, result.verified && isTraveler && 'Verified', ...facts.split(' · '), isPlace && placeRating != null && `Rated ${placeRating.toFixed(1)}`, isPlace && placeIsOpen != null && (placeIsOpen ? 'Open' : 'Closed'), result.matchedReason, when].filter(Boolean).join(', ');
  const spoken: Spoken = { accessibilityLabel: lines.title, accessibilityValue: { text: heard }, ...webName(lines.title, heard) };
  /** On a button: the word that stands on it, and then whom or what. A list has many buttons with the same word. */
  const named = (words: string) => [words, lines.title].filter(Boolean).join(' ');
  /** Which kind it is, in a word. Every other row stands under a heading or a filter that says so. */
  const kind = large ? label : null;

  const requestAccess = showRequestAccess && (
    // Invite-only event or trip: Request Access → navigates to detail
    <RoundAction label="Request" spoken={named('Request access to')} onPress={navigate} icon={<Lock size={16} color={brand.ink} strokeWidth={2.4} />} />
  );

  if (isTraveler) {
    return (
      <View style={[s.person, large && s.personLarge]}>
        <Pressable accessible={false} tabIndex={-1} onPress={navigate}>
          <UserAvatarButton
            userId={result.id}
            handle={result.subtitle ?? result.id}
            avatarUrl={result.avatarUrl}
            size={large ? 112 : 64}
            disabled
          >
            {/* When avatarUrl is present the component renders the image normally; when absent the initials
                stand here, so that it does not draw its default icon. */}
            {!result.avatarUrl && result.fallbackInitials ? (
              <View style={[s.initials, large && s.initialsLarge]}>
                <Text style={[voice.card, { color: brand.ink }, large && s.initialsWords]}>{result.fallbackInitials}</Text>
              </View>
            ) : undefined}
          </UserAvatarButton>
          {large && result.verified ? <View style={s.seal}><VerifiedStamp size="md" /></View> : null}
        </Pressable>
        <Pressable style={({ pressed }) => [s.words, s.personWords, pressed && s.pressed]} accessibilityRole="link" onPress={navigate} {...spoken}>
          {kind ? <Text style={s.quiet}>{kind}</Text> : null}
          <View style={s.nameLine}>
            <Text style={[s.name, large && s.nameLarge]} numberOfLines={2}>{lines.title}</Text>
            {result.verified && !large ? <VerifiedStamp size="sm" /> : null}
          </View>
          {lines.subtitle ? <Text style={s.quiet} numberOfLines={1}>{lines.subtitle}</Text> : null}
          {place ? <Text style={s.quiet} numberOfLines={1}>{place}</Text> : null}
          {result.matchedReason ? <Text style={s.reason} numberOfLines={2}>{result.matchedReason}</Text> : null}
        </Pressable>
        {isPrivate && !isFollowing ? (
          // Private traveler (not yet following): Request / Requested
          <RoundAction
            tone={isRequestSent ? 'soft' : large ? 'orange' : 'ink'}
            label={isRequestSent ? 'Requested' : 'Request'}
            spoken={named(isRequestSent ? 'Requested to follow' : 'Request to follow')}
            onPress={() => { if (!isRequestSent) void handleFollowToggle(); }}
            busy={followToggling}
            disabled={isRequestSent}
            style={large && s.wideAction}
          />
        ) : !isPrivate ? (
          // Public traveler: Follow ↔ Following
          <RoundAction
            tone={isFollowing ? 'soft' : large ? 'orange' : 'ink'}
            label={isFollowing ? 'Following' : 'Follow'}
            spoken={followToggling ? named(isFollowing ? 'Follow' : 'Unfollow') /* what was pressed: it is not done yet */ : isFollowing ? `${named('Following')}. Unfollow` : named('Follow')}
            onPress={() => { void handleFollowToggle(); }}
            busy={followToggling}
            style={large && s.wideAction}
          />
        ) : null}
      </View>
    );
  }

  const saveAction = (saveToggling ? !isSaved : isSaved) ? 'Unsave' : 'Save';
  const save = isSaveable && (
    <View style={s.save}>
      <Pressable
        style={({ pressed }) => [s.saveBtn, isPlace && s.saveOnPhoto, isSaved && s.saveBtnActive, pressed && s.pressed]}
        accessibilityRole="button"
        accessibilityLabel={saveUnavailable ? 'Bookmark status unavailable' : `${saveAction} ${result.title}`}
        accessibilityState={{ busy: saveToggling, disabled: saveToggling || saveUnavailable }}
        onPress={handleSaveToggle}
        disabled={saveToggling || saveUnavailable}
      >
        {saveToggling ? (
          <ActivityIndicator size="small" color={brand.ink} />
        ) : isSaved ? (
          <BookmarkCheck size={21} color={brand.ink} strokeWidth={2.3} />
        ) : (
          <Bookmark size={21} color={saveUnavailable ? '#A9A9B1' : brand.ink} strokeWidth={2.3} />
        )}
      </Pressable>
      {(saveFailed || saveUnavailable) && (
        <Text style={s.saveNote} accessibilityLiveRegion="polite">
          {saveUnavailable ? 'Unavailable' : 'Try again'}
        </Text>
      )}
    </View>
  );

  if (isPlace || result.type === 'activities') {
    return (
      <View style={s.edge}>
        <PlaceTile result={result} category={placeCategory} large={large} spoken={spoken} onPress={navigate} action={save}>
          {kind ? <Text style={s.onPhoto}>{kind}</Text> : null}
          <Text style={[s.tileName, large && s.tileNameLarge]} numberOfLines={large ? 4 : 2}>{lines.title}</Text>
          {facts ? <Text style={s.onPhoto} numberOfLines={1}>{facts}</Text> : null}
          {isPlace && (placeRating != null || placeIsOpen != null) ? (
            <View style={s.rating}>
              {placeRating != null ? (
                <>
                  <Star size={16} color={brand.accent} fill={brand.accent} />
                  <Text style={[s.onPhoto, s.strong]}>{placeRating.toFixed(1)}</Text>
                </>
              ) : null}
              {placeIsOpen != null ? <Text style={[s.onPhoto, s.strong]}>{placeIsOpen ? 'Open' : 'Closed'}</Text> : null}
            </View>
          ) : null}
          {result.matchedReason ? <Text style={s.onPhoto} numberOfLines={1}>{result.matchedReason}</Text> : null}
        </PlaceTile>
      </View>
    );
  }

  if (isEvent) {
    const day = when ? eventDay(result.startsAt, null, { day: 'numeric' }) : null;
    return (
      <View style={s.edge}>
        <View style={[s.ticket, s.eventPaper]}>
          <Pressable accessible={false} tabIndex={-1} onPress={navigate} style={s.stub}>
            {day ? (
              <>
                <Text style={[displayText(large ? 58 : 42), s.day]} numberOfLines={1} adjustsFontSizeToFit>{day}</Text>
                <Text style={s.month}>{eventDay(result.startsAt, null, { month: 'short' })}</Text>
              </>
            ) : <TypeIcon type={result.type} size={30} tint={brand.accent} />}
          </Pressable>
          <TicketTear vertical ground={brand.paper} line="#5A5A62" />
          <View style={[s.ticketBody, large && s.ticketBodyLarge]}>
            <Pressable style={({ pressed }) => [s.ticketWords, pressed && s.pressed]} accessibilityRole="link" onPress={navigate} {...spoken}>
              {kind ? <Text style={s.onInk}>{kind}</Text> : null}
              <Text style={[s.ticketName, large && s.ticketNameLarge]} numberOfLines={large ? 4 : 3}>{lines.title}</Text>
              {when ? <Text style={s.onInk}>{`${eventDay(result.startsAt, null, { weekday: 'long' })}, ${eventClock(result.startsAt, null, false)} your time`}</Text> : null}
              {facts ? <Text style={s.onInk} numberOfLines={1}>{facts}</Text> : null}
              {result.matchedReason ? <Text style={s.onInk} numberOfLines={2}>{result.matchedReason}</Text> : null}
            </Pressable>
            {/* Accessible event: Join → RSVP API; Attending / Waitlisted → navigates */}
            {requestAccess || (
              <RoundAction
                tone={isAttending || isWaitlisted ? 'soft' : 'orange'}
                label={isAttending ? 'Attending' : isWaitlisted ? 'Waitlisted' : 'Join'}
                spoken={named(rsvpToggling ? 'Confirming RSVP for' : isAttending ? 'Attending' : isWaitlisted ? 'Waitlisted for' : 'Join')}
                onPress={() => { void handleEventJoin(); }}
                busy={rsvpToggling}
              />
            )}
          </View>
        </View>
      </View>
    );
  }

  if (result.type === 'trips') {
    const letters = cityCode(place ?? lines.subtitle);
    return (
      <View style={s.edge}>
        <View style={[s.ticket, s.tripPaper]}>
          <Pressable accessible={false} tabIndex={-1} onPress={navigate} style={s.stub}>
            {letters ? <Text style={[voice.code, large && displayText(48), { color: brand.ink }]} numberOfLines={1} adjustsFontSizeToFit>{letters}</Text>
              : <TypeIcon type={result.type} size={30} tint={brand.ink} />}
          </Pressable>
          <TicketTear vertical ground={brand.paper} line="#A9A9B1" />
          <View style={[s.ticketBody, large && s.ticketBodyLarge]}>
            <Pressable style={({ pressed }) => [s.ticketWords, pressed && s.pressed]} accessibilityRole="link" onPress={navigate} {...spoken}>
              {kind ? <Text style={s.quiet}>{kind}</Text> : null}
              <Text style={[s.ticketName, { color: brand.ink }, large && s.ticketNameLarge]} numberOfLines={large ? 4 : 3}>{lines.title}</Text>
              {facts ? <Text style={s.quiet} numberOfLines={1}>{facts}</Text> : null}
              {result.matchedReason ? <Text style={s.quiet} numberOfLines={2}>{result.matchedReason}</Text> : null}
            </Pressable>
            {/* Trip/plan (accessible): Join navigates to trip detail.
                The mobile services layer has no public requestToJoin endpoint for trips;
                joining is handled contextually on the trip detail screen. */}
            {requestAccess || <RoundAction tone={isTripMember ? 'soft' : 'ink'} label={isTripMember ? 'Joined' : 'Join'} spoken={named(isTripMember ? 'Joined' : 'Join')} onPress={navigate} style={isTripMember && s.onSoft} />}
          </View>
        </View>
      </View>
    );
  }

  const city = result.type === 'cities' ? [lines.title, lines.subtitle].filter(Boolean).join(', ') : null;
  if (city && cityPhotoUri(city)) {
    return (
      <View style={s.edge}>
        <CityPhoto city={city} width={800} height={large ? 700 : 400} style={[s.tile, { minHeight: large ? 300 : 156 }]}>
          <Pressable style={({ pressed }) => [s.tileLink, pressed && s.pressed]} accessibilityRole="link" onPress={navigate} {...spoken}>
            {kind ? <Text style={s.onPhoto}>{kind}</Text> : null}
            <Text style={[s.cityName, large && displayText(56)]} numberOfLines={2}>{lines.title}</Text>
            {lines.subtitle ? <Text style={s.onPhoto} numberOfLines={1}>{lines.subtitle}</Text> : null}
            {result.matchedReason ? <Text style={s.onPhoto} numberOfLines={1}>{result.matchedReason}</Text> : null}
          </Pressable>
        </CityPhoto>
      </View>
    );
  }

  /** A word that is the whole of the thing: it needs no picture beside it. */
  const word = ['hashtags', 'cities', 'countries', 'languages', 'interests', 'vibes'].includes(result.type);
  return (
    <View style={s.row}>
      {word ? null : <Pressable accessible={false} tabIndex={-1} onPress={navigate}><KindTicket type={result.type} /></Pressable>}
      <Pressable style={({ pressed }) => [s.words, s.rowWords, pressed && s.pressed]} accessibilityRole="link" onPress={navigate} {...spoken}>
        {kind ? <Text style={s.quiet}>{kind}</Text> : null}
        <Text style={[s.name, word && s.word, large && s.nameLarge, result.type === 'posts' && s.post]} numberOfLines={result.type === 'posts' ? 3 : 2}>{lines.title}</Text>
        {facts ? <Text style={s.quiet} numberOfLines={2}>{facts}</Text> : null}
        {result.matchedReason ? <Text style={s.reason} numberOfLines={2}>{result.matchedReason}</Text> : null}
      </Pressable>
      {save}
      {isTrip ? requestAccess || <RoundAction label={isTripMember ? 'Joined' : 'Join'} spoken={named(isTripMember ? 'Joined' : 'Join')} onPress={navigate} /> : null}
    </View>
  );
}

const print = { fontSize: 15, lineHeight: 20, letterSpacing: -0.2 } as const;

const s = StyleSheet.create({
  edge: { paddingHorizontal: 20, paddingVertical: 7 },
  fill: { width: '100%', height: '100%' },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },

  row: { flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingHorizontal: 20, paddingVertical: 11, minHeight: 76 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  rowWords: { minHeight: 48, justifyContent: 'center' },
  name: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink, flexShrink: 1 },
  nameLarge: { ...displayText(36) },
  quietName: { color: brand.secondary },
  quiet: { ...print, color: brand.secondary },
  reason: { ...print, fontWeight: '700', color: brand.ink },
  word: { fontSize: 28, lineHeight: 32, letterSpacing: -1.1 },
  post: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3 },
  kindTicket: { width: 60, height: 42, alignItems: 'center', justifyContent: 'center' },

  // With large letters the button goes under the name instead of squeezing it.
  person: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 12, paddingHorizontal: 20, paddingVertical: 11 },
  personLarge: { columnGap: 18, rowGap: 18, paddingTop: 16, paddingBottom: 20 },
  personWords: { flexBasis: 128, minHeight: 64, justifyContent: 'center', gap: 1 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  initials: { width: avatar.s64, height: avatar.s64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.tint },
  initialsLarge: { width: 112, height: 112, borderRadius: 56 },
  initialsWords: { fontSize: 36, lineHeight: 42 },
  seal: { position: 'absolute', right: 0, bottom: 4, padding: 3, borderRadius: 16, backgroundColor: brand.paper },
  wideAction: { flexBasis: '100%', minHeight: 54, borderRadius: 27 },

  tile: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  tileLink: { flex: 1, justifyContent: 'flex-end', gap: 3, padding: 20, paddingTop: 76 },
  tileName: { ...voice.section, color: brand.paper, paddingRight: 12 },
  tileNameLarge: { ...displayText(44) },
  cityName: { ...displayText(36), color: brand.paper },
  onPhoto: { ...print, fontWeight: '600', color: brand.paper },
  strong: { fontWeight: '800' },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bare: { position: 'absolute', top: 22, left: 20, width: 78, height: 53, alignItems: 'center', justifyContent: 'center' },
  bareIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  source: { position: 'absolute', top: 16, left: 16, maxWidth: '70%', borderRadius: 999, backgroundColor: brand.paper },
  corner: { position: 'absolute', top: 12, right: 12 },

  save: { alignItems: 'center', gap: 4 },
  saveBtn: { width: avatar.s48, height: avatar.s48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  saveOnPhoto: { backgroundColor: brand.paper },
  saveBtnActive: { backgroundColor: brand.orange },
  saveNote: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: brand.ink, backgroundColor: brand.paper, borderRadius: 9, paddingHorizontal: 8, overflow: 'hidden' },

  ticket: { flexDirection: 'row', borderRadius: corner.ticket, overflow: 'hidden' },
  eventPaper: { backgroundColor: brand.ink },
  tripPaper: { backgroundColor: brand.soft },
  stub: { width: 94, paddingLeft: 14, paddingVertical: 18, alignItems: 'center', justifyContent: 'center' },
  day: { color: brand.accent },
  month: { ...print, fontWeight: '700', color: brand.paper },
  ticketBody: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: 14, paddingVertical: 20, paddingLeft: 4, paddingRight: 18 },
  ticketBodyLarge: { paddingVertical: 28, gap: 20 },
  ticketWords: { alignSelf: 'stretch', gap: 3 },
  ticketName: { ...voice.card, color: brand.paper },
  ticketNameLarge: { ...displayText(33) },
  onInk: { ...print, color: brand.onInk },
  onSoft: { backgroundColor: brand.paper },
});
