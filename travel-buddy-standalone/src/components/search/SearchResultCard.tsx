import React, { useRef, useState } from 'react';
import {
  View, Text, Pressable, ActivityIndicator, StyleSheet, Image, Alert,
} from 'react-native';
import { notDone } from '../../lib/notDone.ts';
import { router } from 'expo-router';
import {
  UserPlus, UserCheck, MapPin, Bookmark, BookmarkCheck,
  Clock, Lock, Star,
} from 'lucide-react-native';
import { getPlaceCategoryFallback } from '../../utils/placeCategoryFallback.ts';
import { resolveHeaderImage } from '../../lib/visuals/resolveHeaderImage.ts';
import type { HeaderCandidate } from '../../lib/visuals/resolveHeaderImage.ts';
import { fallbackUriFor } from '../../lib/visuals/fallbackAssets.ts';
import { AiRepresentationLabel } from '../visuals/AiRepresentationLabel.tsx';
import { ImageSourceBadge } from '../visuals/ImageSourceBadge.tsx';
import { usePlaceImage } from '../../hooks/usePlaceImage.ts';
import { UserAvatarButton } from '../interaction/UserAvatarButton.tsx';
import { followUser, unfollowUser } from '../../services/follows.ts';
import { rsvpEvent } from '../../services/events.ts';
import { saveItem, unsaveItem } from '../../services/collections.ts';
import type { UnifiedSearchResult } from '../../services/discovery.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { TypeIcon, resolveRoute } from './searchNav.tsx';
// Straight from the pure module: component tests stub searchNav with resolveRoute only.
import { taxonomySearchTerm } from './searchRoute.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { codeText, countryName, formatDecimal, tr } from '../../i18n/index.ts'; import { shownPlace } from '../../lib/location/shownPlace.ts';

export type { UnifiedSearchResult };

const TYPE_LABELS: Record<string, string> = {
  travelers: tr('discovery.traveler'),
  buddies: tr('discovery.buddy'),
  events: tr('discovery.event'),
  trips: tr('discovery.trip'),
  plans: tr('discovery.plan'),
  places: tr('discovery.place'),
  hidden_gems: tr('discovery.hiddenGem'),
  hashtags: tr('discovery.hashtag'),
  posts: tr('discovery.post'),
  circles: tr('discovery.circle'),
  cities: tr('discovery.cityResult'),
  countries: tr('discovery.country'),
  stamps: tr('discovery.stamp'),
};

const TYPE_BADGE_BG: Record<string, string> = {
  travelers: '#E8F5E9',
  buddies: '#FFF3E0',
  events: '#E3F2FD',
  trips: '#FCE4EC',
  plans: '#FCE4EC',
  places: '#F3E5F5',
  hidden_gems: '#E8EAF6',
  hashtags: '#E8E5DE',
  posts: '#E8E5DE',
  circles: '#E1F5FE',
  cities: '#E8F5E9',
  countries: '#E8F5E9',
  stamps: '#FFF8E1',
};

const TYPE_BADGE_TEXT: Record<string, string> = {
  travelers: '#2E7D5B',
  buddies: '#C8851A',
  events: '#0A3D4A',
  trips: '#C0392B',
  plans: '#C0392B',
  places: '#6A1B9A',
  hidden_gems: '#3949AB',
  hashtags: '#6B6862',
  posts: '#6B6862',
  circles: '#0277BD',
  cities: '#2E7D5B',
  countries: '#2E7D5B',
  stamps: '#F57F17',
};

// TypeIcon + resolveRoute now live in ./searchNav (shared with the
// typeahead SearchSuggestionsPanel so both surfaces stay in lockstep).

// ── Place image with category emoji fallback ──────────────────────────────────

function PlaceImageThumbnail({ imageUrl, imageSource, imageSourceType, disclaimerRequired, disclaimerText, category, size, placeId }: {
  imageUrl: string | null;
  imageSource?: string | null;
  imageSourceType?: string | null;
  disclaimerRequired?: boolean | null;
  disclaimerText?: string | null;
  category: string;
  size: number;
  placeId?: string;
}) {
  const fallback = getPlaceCategoryFallback(category);
  const [imgFailed, setImgFailed] = React.useState(false);

  // Route through resolver with the correct source so isRepresentation is set
  // accurately for AI-generated discovery place images.
  const _searchCandidates: HeaderCandidate[] = imageUrl
    ? [{
        url: imageUrl,
        source: (imageSource as HeaderCandidate['source']) ?? 'provider',
        imageSourceType: imageSourceType ?? null,
        disclaimerRequired: disclaimerRequired ?? null,
        disclaimerText: disclaimerText ?? null,
      }]
    : [];
  const resolved = resolveHeaderImage(_searchCandidates, {
    entityType: 'place',
    category,
    fallbackUrlFor: fallbackUriFor,
  });
  const resolvedUrl = resolved?.url ?? null;

  const placeImage = usePlaceImage({
    url: resolvedUrl,
    imageSourceType: resolved?.imageSourceType ?? imageSourceType,
    disclaimerRequired: resolved?.disclaimerRequired ?? disclaimerRequired,
    disclaimerText: resolved?.disclaimerText ?? disclaimerText,
    isRepresentation: resolved?.isRepresentation,
    altText: codeText(category),
  });

  if (resolvedUrl && !imgFailed) {
    return (
      <View style={[thumbStyles.wrap, { width: size, height: size }]} testID="place-result-image">
        <Image
          source={{ uri: resolvedUrl }}
          style={{ width: size, height: size }}
          resizeMode="cover"
          accessibilityLabel={placeImage.accessibilityLabel ?? undefined}
          onError={() => setImgFailed(true)}
        />
        {placeImage.sourceLabel !== null ? (
          <ImageSourceBadge
            sourceLabel={placeImage.sourceLabel}
            disclaimerRequired={placeImage.disclaimerRequired}
            disclaimerText={placeImage.disclaimerText}
            placeId={placeId}
            imageUrl={resolvedUrl}
            style={{ position: 'absolute', bottom: 2, start: 2, transform: [{ scale: 0.75 }] }}
          />
        ) : placeImage.isRepresentation ? (
          <AiRepresentationLabel style={{ position: 'absolute', bottom: 2, start: 2, transform: [{ scale: 0.75 }] }} />
        ) : null}
      </View>
    );
  }
  return (
    <View
      style={[
        thumbStyles.wrap,
        thumbStyles.fallback,
        { width: size, height: size, backgroundColor: fallback.color + '20' },
      ]}
      testID="place-result-fallback"
    >
      <Text style={{ fontSize: size * 0.38 }}>{fallback.emoji}</Text>
    </View>
  );
}

/** Renders an initials pill consistent with the shared avatar style. */
function InitialsFallback({ initials, size }: { initials: string; size: number }) {
  return (
    <View style={[styles.initialsCircle, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={[styles.initialsText, { fontSize: size * 0.36 }]}>
        {initials}
      </Text>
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
}

export function SearchResultCard({ result, onActionStateChange, onSearchTerm }: Props) {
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

  const isTraveler = result.type === 'travelers' || result.type === 'buddies';
  const isEvent = result.type === 'events';
  const isTrip = result.type === 'trips' || result.type === 'plans';
  const isPlace = result.type === 'places' || result.type === 'hidden_gems';
  const isSaveable = result.type === 'places' || result.type === 'hidden_gems' || result.type === 'posts';

  const placeCategory = (result.metadata?.category as string | undefined) ?? 'places';
  const placeRating = result.metadata?.rating != null ? Number(result.metadata.rating) : null;
  const placeIsOpen = result.metadata?.isOpenNow as boolean | undefined;

  const label = TYPE_LABELS[result.type] ?? codeText(result.type); const title = result.type === 'countries' && result.title ? countryName(result.title) : result.title;
  const badgeBg = TYPE_BADGE_BG[result.type] ?? color.haze;
  const badgeTextColor = TYPE_BADGE_TEXT[result.type] ?? color.mute;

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
        Alert.alert(tr('discovery.couldNotRsvp'), errorCopy(res.message, tr('discovery.refreshEventBeforeTryingAgain')));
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
      Alert.alert(tr('discovery.couldNotRsvp'), tr('discovery.refreshEventBeforeTryingAgain'));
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

  // ── Traveler avatar: use UserAvatarButton (shared component) with initials
  // fallback via the children prop. When avatarUrl is present the component
  // renders the image normally; when absent we supply an InitialsFallback child
  // so the shared component renders it instead of the default 👤 icon.
  const initialsChild = isTraveler && !result.avatarUrl && result.fallbackInitials
    ? <InitialsFallback initials={result.fallbackInitials} size={AVATAR_SIZE} />
    : undefined;

  // Null route means the backend returned a result with no valid destination —
  // the item may have been deleted since it was indexed.
  if (!route) {
    return (
      <View style={[styles.row, styles.rowUnavailable]}>
        <View style={styles.avatarSquare}>
          <TypeIcon type={result.type} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, styles.unavailableText]} numberOfLines={1}>
            {title ?? tr('discovery.unavailable')}
          </Text>
          <Text style={styles.unavailableHint}>{tr('discovery.noLongerAvailable')}</Text>
        </View>
      </View>
    );
  }

  const details = (
    <>
      <Pressable accessible={false} onPress={navigate}>
        {/* Left — UserAvatarButton for travelers/buddies, image+fallback for places, icon for others */}
        {isTraveler ? (
          <View style={styles.avatarCircle}>
            <UserAvatarButton
              userId={result.id}
              handle={result.subtitle ?? result.id}
              avatarUrl={result.avatarUrl}
              size={AVATAR_SIZE}
              disabled
            >
              {initialsChild}
            </UserAvatarButton>
          </View>
        ) : isPlace ? (
          <PlaceImageThumbnail
            imageUrl={result.imageUrl}
            imageSource={(result.metadata?.headerImageSource as string | null | undefined) ?? null}
            imageSourceType={(result.metadata?.imageSourceType as string | null | undefined) ?? null}
            disclaimerRequired={(result.metadata?.disclaimerRequired as boolean | null | undefined) ?? null}
            disclaimerText={(result.metadata?.disclaimerText as string | null | undefined) ?? null}
            category={placeCategory}
            size={AVATAR_SIZE}
            placeId={result.id}
          />
        ) : (
          <View style={styles.avatarSquare}>
            <TypeIcon type={result.type} />
          </View>
        )}
      </Pressable>

      {/* Centre — text */}
      <Pressable style={styles.content} accessibilityRole="link" accessibilityLabel={title} onPress={navigate}>
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
            {title}
          </Text>
          {result.verified && (result.type === 'travelers' || result.type === 'buddies') ? (
            <VerifiedStamp size="sm" />
          ) : null}
          <View style={[styles.badge, { backgroundColor: badgeBg }]}>
            <Text style={[styles.badgeText, { color: badgeTextColor }]}>{label}</Text>
          </View>
        </View>

        {!!result.subtitle && (
          <Text style={styles.subtitle} numberOfLines={1}>{result.type === 'cities' || result.type === 'trips' ? shownPlace(result.subtitle) : result.subtitle}</Text>
        )}

        {!!result.locationPreview && (
          <View style={styles.locationRow}>
            <MapPin size={10} color={color.faint} />
            <Text style={styles.locationText} numberOfLines={1}>{shownPlace(result.locationPreview)}</Text>
          </View>
        )}

        {/* Rating + open status for place results */}
        {isPlace && (placeRating != null || placeIsOpen != null) && (
          <View style={styles.placeMetaRow}>
            {placeRating != null && (
              <>
                <Star size={10} color="#F59E0B" fill="#F59E0B" />
                <Text style={styles.placeRatingText}>{formatDecimal(placeRating.toFixed(1))}</Text>
              </>
            )}
            {placeIsOpen != null && (
              <Text style={[styles.placeOpenBadge, { color: placeIsOpen ? '#047857' : '#B91C1C' }]}>
                {placeIsOpen ? tr('discovery.open2') : tr('discovery.closed')}
              </Text>
            )}
          </View>
        )}

        {!!result.matchedReason && (
          <Text style={styles.reason} numberOfLines={1}>{result.matchedReason}</Text>
        )}
      </Pressable>
    </>
  );

  if (isSaveable) {
    const action = tr((saveToggling ? !isSaved : isSaved) ? 'discovery.unsave' : 'discovery.save', { name: result.title });
    return (
      <View style={styles.row}>
        <View style={styles.resultLink}>{details}</View>
        <View>
          <Pressable
            style={[styles.saveBtn, isSaved && styles.saveBtnActive]}
            accessibilityRole="button"
            accessibilityLabel={saveUnavailable ? tr('discovery.bookmarkStatusUnavailable') : action}
            accessibilityState={{ busy: saveToggling, disabled: saveToggling || saveUnavailable }}
            onPress={handleSaveToggle}
            disabled={saveToggling || saveUnavailable}
            hitSlop={8}
          >
            {saveToggling ? (
              <ActivityIndicator size="small" color={isSaved ? color.signal : color.mute} />
            ) : isSaved ? (
              <BookmarkCheck size={16} color={color.signal} />
            ) : (
              <Bookmark size={16} color={saveUnavailable ? color.faint : color.mute} />
            )}
          </Pressable>
          {(saveFailed || saveUnavailable) && (
            <Text style={styles.unavailableHint} accessibilityLiveRegion="polite">
              {saveUnavailable ? tr('discovery.unavailable') : tr('common.tryAgain')}
            </Text>
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <View style={styles.resultLink}>{details}</View>
      {/* Right — type-specific action buttons */}

      {/* Public traveler: Follow ↔ Following */}
      {isTraveler && !isPrivate && (
        <Pressable
          style={[styles.actionBtn, isFollowing && styles.actionBtnActive]}
          accessibilityRole="button"
          accessibilityLabel={isFollowing ? tr('common.unfollow') : tr('common.follow')}
          accessibilityState={{ busy: followToggling, disabled: followToggling }}
          onPress={() => { void handleFollowToggle(); }}
          disabled={followToggling}
          hitSlop={8}
        >
          {followToggling ? (
            <ActivityIndicator size="small" color={isFollowing ? color.mute : color.onInk} />
          ) : isFollowing ? (
            <>
              <UserCheck size={12} color={color.mute} />
              <Text style={styles.actionBtnActiveText}>{tr('common.following')}</Text>
            </>
          ) : (
            <>
              <UserPlus size={12} color={color.onInk} />
              <Text style={styles.actionBtnText}>{tr('common.follow')}</Text>
            </>
          )}
        </Pressable>
      )}

      {/* Private traveler (not yet following): Request / Requested */}
      {isTraveler && isPrivate && !isFollowing && (
        <Pressable
          style={[styles.actionBtn, isRequestSent && styles.actionBtnActive]}
          accessibilityRole="button"
          accessibilityLabel={isRequestSent ? tr('discovery.requested') : tr('discovery.requestToFollow')}
          accessibilityState={{ busy: followToggling, disabled: followToggling || isRequestSent }}
          onPress={isRequestSent ? undefined : () => { void handleFollowToggle(); }}
          disabled={followToggling || isRequestSent}
          hitSlop={8}
        >
          {followToggling ? (
            <ActivityIndicator size="small" color={color.onInk} />
          ) : isRequestSent ? (
            <>
              <Clock size={12} color={color.mute} />
              <Text style={styles.actionBtnActiveText}>{tr('discovery.requested')}</Text>
            </>
          ) : (
            <Text style={styles.actionBtnText}>{tr('discovery.request')}</Text>
          )}
        </Pressable>
      )}

      {/* Invite-only event or trip: Request Access → navigates to detail */}
      {showRequestAccess && (
        <Pressable accessibilityRole="button" style={styles.actionBtnOutline} onPress={navigate} hitSlop={8}>
          <Lock size={11} color={color.mute} />
          <Text style={styles.actionBtnOutlineText}>{tr('discovery.request')}</Text>
        </Pressable>
      )}

      {/* Accessible event: Join → RSVP API; Attending / Waitlisted → navigates */}
      {isEvent && !showRequestAccess && (
        <Pressable
          style={[
            styles.actionBtn,
            (isAttending || isWaitlisted) && styles.actionBtnActive,
          ]}
          onPress={handleEventJoin}
          accessibilityRole="button"
          accessibilityLabel={rsvpToggling ? tr('discovery.confirmingRsvp') : isAttending ? tr('discovery.attending') : isWaitlisted ? tr('discovery.waitlisted') : tr('common.join')}
          accessibilityState={{ busy: rsvpToggling, disabled: rsvpToggling }}
          disabled={rsvpToggling}
          hitSlop={8}
        >
          {rsvpToggling ? (
            <ActivityIndicator
              size="small"
              color={(isAttending || isWaitlisted) ? color.mute : color.onInk}
            />
          ) : (
            <Text style={(isAttending || isWaitlisted) ? styles.actionBtnActiveText : styles.actionBtnText}>
              {isAttending ? tr('discovery.attending') : isWaitlisted ? tr('discovery.waitlisted') : tr('common.join')}
            </Text>
          )}
        </Pressable>
      )}

      {/* Trip/plan (accessible): Join navigates to trip detail.
          The mobile services layer has no public requestToJoin endpoint for trips;
          joining is handled contextually on the trip detail screen. */}
      {isTrip && !showRequestAccess && (
        <Pressable
          accessibilityRole="button"
          style={[styles.actionBtnOutline, isTripMember && styles.actionBtnActive]}
          onPress={navigate}
          hitSlop={8}
        >
          <Text style={isTripMember ? styles.actionBtnActiveText : styles.actionBtnOutlineText}>
            {isTripMember ? tr('discovery.joined') : tr('common.join')}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const AVATAR_SIZE = 44;

const thumbStyles = StyleSheet.create({
  wrap:     { borderRadius: radius.sm, overflow: 'hidden' },
  fallback: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: color.haze },
});

const styles = StyleSheet.create({
  resultLink: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    backgroundColor: color.paper,
  },
  avatarCircle: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    overflow: 'hidden',
  },
  avatarSquare: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: radius.sm,
    overflow: 'hidden',
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialsCircle: {
    backgroundColor: color.deep,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  initialsText: {
    color: color.onInk,
    fontWeight: '700' as const,
    letterSpacing: 0.5,
  },
  content: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
  },
  title: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700' as const,
    letterSpacing: 0.3,
  },
  subtitle: {
    ...t.small,
    color: color.mute,
    marginTop: 0,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginTop: 1,
  },
  locationText: {
    fontSize: 11,
    color: color.faint,
    flexShrink: 1,
  },
  reason: {
    fontSize: 11,
    color: color.signal,
    marginTop: 1,
  },
  placeMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
  },
  placeRatingText: {
    fontSize: 11,
    color: '#F59E0B',
    fontWeight: '600' as const,
  },
  placeOpenBadge: {
    fontSize: 10,
    fontWeight: '700' as const,
    letterSpacing: 0.2,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: color.signal,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    minWidth: 72,
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionBtnActive: {
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  actionBtnOutline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    minWidth: 60,
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionBtnText: {
    ...t.stamp,
    color: color.onInk,
    fontSize: 11,
  },
  actionBtnActiveText: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
  },
  actionBtnOutlineText: {
    ...t.stamp,
    color: color.ink,
    fontSize: 11,
  },
  saveBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  saveBtnActive: {
    borderColor: color.signal,
    backgroundColor: '#FFF0EE',
  },
  rowUnavailable: {
    opacity: 0.5,
  },
  unavailableText: {
    color: color.mute,
  },
  unavailableHint: {
    ...t.small,
    color: color.faint,
    fontSize: 11,
    marginTop: 2,
  },
});
