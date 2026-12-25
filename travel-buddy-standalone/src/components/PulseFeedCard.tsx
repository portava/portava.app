import { RecordingStampBadge } from '../features/capture-stamps/RecordingStamp.tsx';
import { Maximize2 } from 'lucide-react-native';
import React, { useState, useEffect, useCallback, useRef, type RefObject } from 'react';
import { View, Text, Pressable, StyleSheet, Alert, Share, useWindowDimensions } from 'react-native';
import { CachedImage, withStorageParams } from './CachedImage.tsx';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { batchSignUrls } from '../lib/batchSignMedia.ts';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import {
  MapPin, MoreHorizontal, Users,
  Sparkles, Info, Plus, ShieldCheck, Clock,
} from 'lucide-react-native'; import { HelpCircle } from './icons/directional.tsx';
import type { PulseFeedItem } from '../types/models.ts';
import { TranslatedContent } from './TranslatedContent.tsx';
import { color, space, radius, type as t, shadow, layout, avatar, icon } from '../theme/tokens.ts';
import { usePlanPicker } from './PlanPickerController.tsx';
import { RichText } from './RichText.tsx';
import { CompassFeedbackMenu } from './compass/CompassFeedbackMenu.tsx';
import { CompassWhySheet } from './compass/CompassWhySheet.tsx';
import { resolveCompassTitle, formatCompassSubtitle } from '../utils/compassFormat.ts';
import { PostEngagementBar } from './PostEngagementBar.tsx';
import { POST_ACTION_ICON_SIZE } from './PostActionRow.tsx';
import { formatCompactCount } from '../lib/counterFormat.ts';
import { HighlightRing } from './HighlightRing.tsx';
import { HighlightViewer } from './HighlightViewer.tsx';
import { useHighlightRingState } from '../hooks/useHighlightRingState.ts';
import { useSession } from '../context/SessionContext.tsx';
import { LocationChip } from './LocationChip.tsx';
import type { LocationChipVariant } from './LocationChip.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { SaveButton } from './SaveButton.tsx';
import { deletePost } from '../services/postEngagement.ts';
import { hidePost } from '../services/posts.ts'; import { forThisAccount } from '../services/forThisAccount.ts';
import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { OfficialBadge } from './OfficialBadge.tsx';
import { MediaStampOverlay } from './StampOverlayBadge.tsx';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx'; import { FeedAutoplayVideo, type FeedAutoplayVideoHandle } from './media/FeedAutoplayVideo.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { navigateToProfile } from '../lib/navigateToProfile.ts';
import { PostTakeover } from './PostTakeover.tsx'; import { OpenPostStop } from './cards/OpenPostStop.tsx';
import { PostSharePreview, postShareTarget } from './PostReferenceCard.tsx';
import { PostCard as SharedPostCard } from './cards/PostCard.tsx';
import { FeaturedBadge } from './FeaturedBadge.tsx';
import { PlaceQuickActions } from './PlaceQuickActions.tsx';
import { PostWrongPlaceSheet } from './PostWrongPlaceSheet.tsx';
import { useStamp } from '../hooks/useStamp.ts';
import { useDoubleTapToStamp } from '../hooks/useDoubleTapToStamp.ts';
import { PostCardStampBurst, type PostCardStampBurstHandle } from './stamps/PostCardStampBurst.tsx';
import { canonicalUrl } from '../constants/canonicalUrl.ts'; import { withLink } from '../lib/shareLink.ts'; import { codeText, tr, withoutMarks, placeComma } from '../i18n/index.ts'; import { OWN_NAMES } from '../lib/location/shownPlace.ts';
import { useMediaSurfaceActivity } from '../hooks/useMediaSurfaceActivity.ts';

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Map pulse_geo_tags.location_visibility to the LocationChip variant.
 * Falls back to city-level when no visibility info is available.
 */
function resolveLocationChipVariant(
  visibility: PulseFeedItem['locationVisibility'],
  neighborhood?: string,
): LocationChipVariant {
  switch (visibility) {
    case 'venue_tagged': return neighborhood ? 'neighborhood' : 'current_city';
    case 'neighborhood': return 'neighborhood';
    case 'city_only':    return 'current_city';
    case 'exact_hidden': return 'exact_private';
    case 'no_location':  return 'no_location';
    default:             return 'current_city';
  }
}

/* shared bits */
function AuthorRow({
  item, badge, light, onHide, onUnhide, onDeleteSuccess,
}: {
  item: PulseFeedItem;
  badge?: { label: string; bg: string; fg: string };
  light?: boolean;
  onHide?: () => void;
  onUnhide?: () => void;
  onDeleteSuccess?: () => void;
}) {
  const { userId: currentUserId } = useSession();
  const isOwner = !!currentUserId && currentUserId === item.author?.id;
  const ringState = useHighlightRingState(item.author?.id ?? null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const AVATAR_SIZE = 40;

  const handleAuthorPress = item.author?.username
    ? () => navigateToProfile(item.author!.username, item.author!.id, currentUserId)
    : undefined;

  const authorText = item.author
    ? primaryIdentityText({ name: item.author.name, username: item.author.username })
    : '';

  async function sharePost() {
    const permalink = canonicalUrl(`/posts/${item.id}`);
    try {
      await Share.share(withLink(withoutMarks(tr('system.sharePost')), permalink));
    } catch {
      // user cancelled or share unavailable — silent
    }
  }

  function openOverflow() {
    if (isOwner) {
      Alert.alert(tr('posts.postOptions'), undefined, [
        {
          text: tr('posts.editPost'),
          onPress: () => router.push(`/post/edit/${item.id}` as any),
        },
        {
          text: tr('posts.deletePost'),
          style: 'destructive',
          onPress: () =>
            Alert.alert(tr('posts.deletePost2'), tr('posts.thisCannotBeUndone'), [
              { text: tr('common.cancel'), style: 'cancel' },
              {
                text: tr('common.delete'),
                style: 'destructive',
                onPress: async () => {
                  const ok = await deletePost(item.id);
                  if (ok) {
                    onDeleteSuccess?.();
                  } else {
                    Alert.alert(tr('common.error'), tr('posts.couldNotDeletePostPleaseTryAgain'));
                  }
                },
              },
            ]),
        },
        { text: tr('posts.sharePost2'), onPress: sharePost },
        { text: tr('common.cancel'), style: 'cancel' },
      ]);
    } else {
      Alert.alert(tr('posts.postOptions'), undefined, [
        { text: tr('posts.sharePost2'), onPress: sharePost },
        { text: tr('common.report'), onPress: () => setReportOpen(true) },
        {
          text: tr('posts.hideFromFeed'),
          onPress: forThisAccount(async () => {
            onHide?.(); // optimistic dismiss
            const ok = await hidePost(item.id);
            if (!ok) {
              onUnhide?.(); // restore card
              Alert.alert(tr('common.error'), tr('posts.couldNotHidePostPleaseTryAgain'));
            }
          }),
        },
        { text: tr('common.cancel'), style: 'cancel' },
      ]);
    }
  }

  return (
    <View style={s.authorRow}>
      {item.author ? (
        <HighlightRing
          hasActive={ringState?.hasActive ?? false}
          allViewed={ringState?.allViewed ?? false}
          size={AVATAR_SIZE}
          ringWidth={2}
          gap={2}
          onPress={ringState?.hasActive ? () => setViewerOpen(true) : handleAuthorPress}
        >
          <AvatarImage
            uri={item.author.avatarUrl ?? undefined}
            user={{ name: item.author.name ?? undefined, username: item.author.username ?? undefined }}
            size={AVATAR_SIZE}
            style={s.avatar}
          />
        </HighlightRing>
      ) : null}
      <View style={{ flex: 1 }}>
        {badge ? <View style={[s.kindBadge, { backgroundColor: badge.bg }]}><Text style={[s.kindText, { color: badge.fg }]}>{badge.label}</Text></View> : null}
        {item.author ? (
          <Pressable accessibilityRole={handleAuthorPress ? 'button' : undefined} onPress={handleAuthorPress} style={s.authorNameRow}>
            <Text style={[s.author, light ? { color: color.onInk } : undefined]}>{authorText}</Text>
            {item.author.isOfficial ? <OfficialBadge size="sm" /> : item.author.verified ? <VerifiedStamp size="sm" dark={light} /> : null}
          </Pressable>
        ) : null}
        <Text style={[s.meta, light ? { color: color.onInkMute } : undefined]}>{item.timeAgo}{item.neighborhood ? ` · ${item.neighborhood}` : item.city ? ` · ${item.city}` : ''}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.postOptions2')} hitSlop={layout.hitSlop} onPress={openOverflow} testID="overflow-menu-btn">
        <MoreHorizontal size={18} color={light ? color.onInkMute : color.faint} />
      </Pressable>

      {ringState?.highlights && (
        <HighlightViewer
          visible={viewerOpen}
          highlights={ringState.highlights}
          currentUserId={currentUserId ?? undefined}
          onClose={() => setViewerOpen(false)}
        />
      )}

      <ReportSheet
        visible={reportOpen}
        onClose={() => setReportOpen(false)}
        subjectType="post"
        subjectId={item.id}
        subjectUserId={item.author?.id ?? undefined}
        subjectName={authorText || undefined}
      />
    </View>
  );
}

function TagRow({ tags, fallbackFirst }: { tags: string[]; fallbackFirst?: boolean }) {
  if (!tags.length) return null;
  return (
    <View style={s.tags}>
      {tags.map((tg, i) => (
        <View key={tg} style={s.tag}>
          <Text style={[s.tagText, fallbackFirst && i === 0 ? s.tagTextMuted : null]}>{codeText(tg)}</Text>
        </View>
      ))}
    </View>
  );
}

function FitBadge() {
  return <View style={s.fit}><Clock size={11} color={color.success} /><Text style={s.fitText}>{tr('posts.fitsYourTime')}</Text></View>;
}

/* ── Traveler Post ── */
function PostCard({ item, onWhyPress, onDeleteSuccess, sessionId, autoplayVideo = false }: { item: PulseFeedItem; onWhyPress?: OnWhyPress; onDeleteSuccess?: () => void; sessionId?: string | null; /** The feed picked this card to play its video (lib/media/feedAutoplay.ts). */ autoplayVideo?: boolean }) {
  const { width } = useWindowDimensions();
  const chipVariant = resolveLocationChipVariant(item.locationVisibility, item.neighborhood);
  const chipLabel   = item.venueName ?? item.neighborhood ?? item.city;
  const chipSublabel = item.locationDistrict ?? (item.neighborhood ? item.city : undefined);
  const [dismissed, setDismissed] = useState(false);
  const [mediaFailed, setMediaFailed] = useState(false);
  const [wrongPlaceOpen, setWrongPlaceOpen] = useState(false);
  const share = postShareTarget(item.postReferenceId, item.caption);
  const [videoOpen, setVideoOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const mediaActivity = useMediaSurfaceActivity(() => { setVideoOpen(false); setPhotoOpen(false); });
  const inlineVideo = useRef<FeedAutoplayVideoHandle>(null);
  const videoPosition = useRef(0);
  const openingVideo = useRef(false);
  const cardMounted = useRef(true);
  useEffect(() => { cardMounted.current = true; return () => { cardMounted.current = false; }; }, []);
  const noteVideoPosition = useCallback((position: number) => { videoPosition.current = position; }, []);
  const openVideo = useCallback(async () => {
    if (openingVideo.current || !mediaActivity.isCurrent()) return;
    openingVideo.current = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Pause first, then unmount the inline decoder before mounting the modal.
      // A stalled native command must not prevent the user opening their media.
      await Promise.race([inlineVideo.current?.pause(), new Promise<void>(resolve => { timeout = setTimeout(resolve, 400); })]);
    } catch { /* Unmount still releases a failed decoder. */ }
    finally {
      if (timeout) clearTimeout(timeout);
      openingVideo.current = false;
      if (cardMounted.current && mediaActivity.isCurrent()) setVideoOpen(true);
    }
  }, [mediaActivity.isCurrent]);
  const dismiss = () => setDismissed(true);
  const undismiss = () => setDismissed(false);
  const handleDeleted = () => { dismiss(); onDeleteSuccess?.(); };
  const { userId: currentUserIdForPlace } = useSession();

  // ── Stamp state, shared between the engagement bar's StampButton and the
  // card's double-tap gesture (single source of truth — see useStamp). ─────
  const canStamp = item.canLike !== false;
  const postStamp = useStamp({
    entityType: 'post',
    entityId: item.id,
    initialCount: item.likeCount ?? 0,
    initialIsStamped: item.likedByMe ?? false,
  });
  const burstRef = useRef<PostCardStampBurstHandle>(null);
  const handleDoubleTapStamp = useCallback(() => {
    if (!canStamp) return;
    // Instagram-style: double-tap always shows the burst, but only stamps
    // (never un-stamps) so a second double-tap can't accidentally remove it.
    if (!postStamp.isStamped) void postStamp.toggle();
    burstRef.current?.play();
  }, [canStamp, postStamp]);
  const handleTextCardPress = useDoubleTapToStamp(
    () => setPhotoOpen(true),
    handleDoubleTapStamp,
  );
  const handleMediaCardPress = useDoubleTapToStamp(
    () => { if (showsVideo) void openVideo(); else setPhotoOpen(true); },
    handleDoubleTapStamp,
  );

  // Batch-sign the main media URL so list renders share a single POST
  // /api/media/sign call (45-min cache) rather than one redirect per image.
  // When the private-bucket flag is OFF this resolves immediately with the
  // original URL (zero network overhead).
  // A post whose only media is a video FILE (no media row says so) is still a video: drawing its .mov in an <Image>
  // failed, and the card fell back to text — the owner's camera videos showed no picture (2026-10-23).
  const firstMediaUrl = item.media?.[0]?.url ?? item.mediaUrl ?? undefined;
  const showsVideo = item.media?.[0]?.media_type === 'video' || (!item.media?.[0] && isVideoRef(firstMediaUrl));
  const videoPoster = item.media?.[0]?.thumbnail_url ?? derivedVideoPosterRef(firstMediaUrl);
  const rawMediaUrl: string | undefined = showsVideo
    ? undefined
    : (item.media?.[0]?.thumbnail_url ?? firstMediaUrl);
  const [signedMediaUrl, setSignedMediaUrl] = useState<string | undefined>(rawMediaUrl);

  useEffect(() => {
    if (!rawMediaUrl) return;
    let cancelled = false;
    // Pass transform so the server issues a /render/image/sign/ URL resized to
    // 400 px wide — the only resize path that works for private-bucket media.
    batchSignUrls([rawMediaUrl], { width: 400, quality: 80 }).then((signed) => {
      if (!cancelled) setSignedMediaUrl(signed.get(rawMediaUrl) ?? rawMediaUrl);
    });
    return () => { cancelled = true; };
  }, [rawMediaUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  if (dismissed) return null;

  // A text-only post has no media at all, and a post whose only media URL
  // 404s (e.g. a stale/synthetic seed URL) ends up in the same place from the
  // reader's perspective — no viewable image. Both cases must skip the
  // immersive photo frame (and its dark "no image" placeholder) entirely and
  // fall back to the plain text layout, rather than showing a full-height
  // placeholder block for a post that was never really about an image.
  const hasMedia = Boolean(item.media?.[0]?.thumbnail_url ?? item.media?.[0]?.url ?? item.mediaUrl);
  const showMediaFrame = hasMedia && !mediaFailed;

  // 4:5 portrait media frame; capped at 600 for tablet/web
  const effectiveWidth = Math.min(width, 600);
  const mediaHeight = Math.round(effectiveWidth * (5 / 4));
  const tripLabel = item.tripLabel ?? undefined;

  const takeover = (videoOpen || photoOpen) ? <PostTakeover postId={item.id}
    initialPositionMillis={videoPosition.current} onPositionChange={noteVideoPosition} initialMediaUri={firstMediaUrl}
    onClose={() => { setVideoOpen(false); setPhotoOpen(false); }} /> : null;
  if (!showMediaFrame) {
    return (
      <Pressable
        style={({ pressed }) => [s.postCard, s.postCardTextOnly, width > 600 ? s.postCardWide : undefined, pressed && { opacity: 0.93 }]}
        onPress={handleTextCardPress}
        accessible={false}
      >
        {/* Card-local stamp burst — clipped to this card via s.postCard's
            overflow: hidden, positioned relative to the card, not the screen. */}
        <PostCardStampBurst ref={burstRef} />
        <View style={s.postTextOnlyHeader}>
          <AuthorRow item={item} onHide={dismiss} onUnhide={undismiss} onDeleteSuccess={handleDeleted} />
        </View>

        <View style={s.postFooter}>
          {!item.caption || share?.legacyPostId ? <OpenPostStop label={tr('posts.openPost')} onOpen={() => setPhotoOpen(true)} /> : null}
          {share && <PostSharePreview target={share} />}
          {item.caption && !share?.legacyPostId ? (
            <View>
              <OpenPostStop label={item.caption} onOpen={() => setPhotoOpen(true)} />
              <TranslatedContent entityType="post" entityId={item.id} field="content" original={item.caption} style={s.caption} numberOfLines={8}>
                <RichText content={item.caption} tags={item.spanTags} hashtagUsages={item.spanHashtags} style={s.caption} numberOfLines={8} />
              </TranslatedContent>
            </View>
          ) : null}
          {item.updatedAt && item.updatedAt > item.createdAt ? (
            <Text style={s.editedLabel}>{tr('posts.edited')}</Text>
          ) : null}
          <TagRow tags={item.tags} fallbackFirst={item.categoryFallback} />
          {chipVariant !== 'no_location' && (
            <View style={s.locationChipRow}>
              <LocationChip
                variant={chipVariant}
                label={chipLabel}
                sublabel={chipSublabel}
                size="sm"
                muted
              />
              {currentUserIdForPlace && currentUserIdForPlace !== item.author?.id && (
                <Pressable accessibilityRole="button"
                  style={s.wrongPlaceBtn}
                  onPress={() => setWrongPlaceOpen(true)}
                  hitSlop={8}
                  testID={`wrong-place-btn-${item.id}`}
                >
                  <Text style={s.wrongPlaceBtnText}>{tr('posts.wrongPlace')}</Text>
                </Pressable>
              )}
            </View>
          )}
          <PostEngagementBar
            postId={item.id}
            commentCount={item.commentCount ?? 0}
            canStamp={canStamp}
            canComment={item.canComment !== false}
            canShare={item.canShare !== false}
            controlledStamp={postStamp}
            localBurst
            onLocalBurst={() => burstRef.current?.play()}
            right={[
              {
                key: 'save',
                node: (
                  <SaveButton
                    key="save"
                    entityType="post"
                    entityId={item.id}
                    initialSaved={item.savedByMe ?? false}
                    size={POST_ACTION_ICON_SIZE}
                    sessionId={sessionId}
                  />
                ),
              },
              {
                key: 'more',
                node: (
                  <CompassFeedbackMenu
                    key="more"
                    recommendationId={item.id}
                    itemType={item.type}
                    category={item.type}
                    onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
                    onDismiss={dismiss}
                  />
                ),
              },
            ]}
          />
        </View>

        {takeover}
        <PostWrongPlaceSheet
          postId={item.id}
          visible={wrongPlaceOpen}
          onClose={() => setWrongPlaceOpen(false)}
        />
      </Pressable>
    );
  }

  return (
    <Pressable
      style={({ pressed }) => [s.postCard, width > 600 ? s.postCardWide : undefined, pressed && { opacity: 0.93 }]}
      onPress={handleMediaCardPress}
      accessible={false}
    >
      {/* Card-local stamp burst — clipped to this card via s.postCard's
          overflow: hidden, positioned relative to the card, not the screen. */}
      <PostCardStampBurst ref={burstRef} />
      {/* ── Immersive media frame ── */}
      <View style={[s.postMedia, { height: mediaHeight }]}>
        {showsVideo ? (
          <>
            <VideoThumbnail
              posterUri={videoPoster ?? null}
              duration={item.media?.[0]?.duration_seconds ?? undefined}
              style={StyleSheet.absoluteFill}
            />
            {/* The card the feed picked plays its video, muted, over the poster (2026-11-04). */}
            {autoplayVideo && firstMediaUrl && !videoOpen ? <FeedAutoplayVideo ref={inlineVideo} uri={firstMediaUrl} initialPositionMillis={videoPosition.current} onPositionChange={noteVideoPosition} /> : null}
          </>
        ) : (
          // signedMediaUrl is pre-resolved via batchSignUrls (relay URL when flag
          // is ON, original URL when OFF). withStorageParams passes relay URLs
          // through unchanged and adds Supabase transform params to original URLs.
          <CachedImage
            source={{ uri: withStorageParams(signedMediaUrl, 'width=400&quality=80') }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            onError={() => setMediaFailed(true)}
          />
        )}
        <Pressable style={{ position: 'absolute', top: 12, end: 12, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: 'rgba(0,0,0,0.65)', alignItems: 'center', justifyContent: 'center', zIndex: 2 }} accessibilityRole="button" accessibilityLabel={showsVideo ? tr('posts.viewVideoFullScreen') : tr('posts.viewPhotoFullScreen')} onPress={event => { event.stopPropagation?.(); if (showsVideo) void openVideo(); else setPhotoOpen(true); }}><Maximize2 size={22} color="#fff" /></Pressable>
        {/* Passport-stamp overlay — sits on the photo, under the scrim/labels */}
        {!mediaFailed && <MediaStampOverlay raw={item.media?.[0]?.stamp_overlay} />}
        {/* Bottom scrim for AuthorRow readability.
            End-stop 0.85 + height 60 % ensures WCAG AA contrast (≥4.5:1) for
            white author-name text on the brightest travel media (snowy/beach). */}
        <LinearGradient
          colors={['rgba(17,17,15,0)', 'rgba(17,17,15,0.85)']}
          style={s.postScrim}
          pointerEvents="none"
        />
        {/* Top-left badge stack — Featured-by-Portava badge stacks ABOVE the
            passport-stamp label (never overlapping it) when both are present. */}
        <View style={s.topLeftStack} testID="top-left-stack">
          {item.featuredByPortava ? (
            <FeaturedBadge category={item.featuredByPortava} size="sm" dark />
          ) : null}
          {/* Passport-stamp label — city name */}
          <View style={s.postcardLabel} testID="postcard-label">
            <MapPin size={9} color={color.onInk} />
            <Text style={s.postcardLabelText}>{item.city?.toUpperCase() ?? tr('posts.postcard2')}</Text>
          </View>
        </View>
        {/* Date mark top-right */}
        <Text style={s.postcardDate}>{item.timeAgo}</Text>
        {/* Optional trip label badge */}
        {tripLabel ? (
          <View style={s.tripLabelBadge}>
            <Text style={s.tripLabelBadgeText}>{tripLabel}</Text>
          </View>
        ) : null}
        {/* AuthorRow on bottom scrim */}
        <View style={s.postAuthorOverlay}>
          <AuthorRow item={item} light onHide={dismiss} onUnhide={undismiss} onDeleteSuccess={handleDeleted} />
        </View>
      </View>

      {/* ── Content footer ── */}
      <View style={s.postFooter}>
        {item.caption ? (
          <TranslatedContent entityType="post" entityId={item.id} field="content" original={item.caption} style={s.caption} numberOfLines={4}>
            <RichText content={item.caption} tags={item.spanTags} hashtagUsages={item.spanHashtags} style={s.caption} numberOfLines={4} />
          </TranslatedContent>
        ) : null}
        {item.updatedAt && item.updatedAt > item.createdAt ? (
          <Text style={s.editedLabel}>{tr('posts.edited')}</Text>
        ) : null}
        <TagRow tags={item.tags} fallbackFirst={item.categoryFallback} />
        {chipVariant !== 'no_location' && (
          <View style={s.locationChipRow}>
            <LocationChip
              variant={chipVariant}
              label={chipLabel}
              sublabel={chipSublabel}
              size="sm"
              muted
            />
            {/* "Wrong place?" — only shown to non-authors when post has a location */}
            {currentUserIdForPlace && currentUserIdForPlace !== item.author?.id && (
              <Pressable accessibilityRole="button"
                style={s.wrongPlaceBtn}
                onPress={() => setWrongPlaceOpen(true)}
                hitSlop={8}
                testID={`wrong-place-btn-${item.id}`}
              >
                <Text style={s.wrongPlaceBtnText}>{tr('posts.wrongPlace')}</Text>
              </Pressable>
            )}
          </View>
        )}
        <PostEngagementBar
          postId={item.id}
          commentCount={item.commentCount ?? 0}
          canStamp={canStamp}
          canComment={item.canComment !== false}
          canShare={item.canShare !== false}
          controlledStamp={postStamp}
          localBurst
          onLocalBurst={() => burstRef.current?.play()}
          right={[
            {
              key: 'save',
              node: (
                <SaveButton
                  key="save"
                  entityType="post"
                  entityId={item.id}
                  initialSaved={item.savedByMe ?? false}
                  size={POST_ACTION_ICON_SIZE}
                  sessionId={sessionId}
                />
              ),
            },
            {
              key: 'more',
              node: (
                <CompassFeedbackMenu
                  key="more"
                  recommendationId={item.id}
                  itemType={item.type}
                  category={item.type}
                  onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
                  onDismiss={dismiss}
                />
              ),
            },
          ]}
        />
      </View>

      {showsVideo && autoplayVideo && <RecordingStampBadge targetType="post" targetId={item.id} />}
      {takeover}
      <PostWrongPlaceSheet
        postId={item.id}
        visible={wrongPlaceOpen}
        onClose={() => setWrongPlaceOpen(false)}
      />
    </Pressable>
  );
}


/* ── Question — delegates to SharedPostCard ── */
function QuestionCard({ item, onOpenPost, onWhyPress, onDeleteSuccess }: { item: PulseFeedItem; onOpenPost: () => void; onWhyPress?: OnWhyPress; onDeleteSuccess?: () => void }) {
  const [dismissed, setDismissed] = useState(false);
  // dismiss = local-only hide (Compass feedback / hide-from-feed)
  const dismiss = () => setDismissed(true);
  const undismiss = () => setDismissed(false);
  // handleDeleted = local hide + notify parent (actual post deletion via AuthorRow)
  const handleDeleted = () => { setDismissed(true); onDeleteSuccess?.(); };
  if (dismissed) return null;
  return (
    <SharedPostCard
      id={item.id}
      type="question"
      title={item.question ?? item.title ?? null}
      city={item.city ?? null}
      tags={item.tags}
      featuredByPortava={item.featuredByPortava ?? null}
      cardStyle={{ marginBottom: 0 }}
      onPress={onOpenPost}
      authorRow={
        <AuthorRow item={item} badge={{ label: tr('posts.question2'), bg: '#EFE7FA', fg: '#7A4DBF' }} onHide={dismiss} onUnhide={undismiss} onDeleteSuccess={handleDeleted} />
      }
      actionsSlot={
        <>
          <View style={s.actions}>
            <View style={s.action}><HelpCircle size={POST_ACTION_ICON_SIZE} color={color.mute} /><Text style={s.actionText}>{tr('posts.answers', { count: item.replyCount ?? 0, compactCount: formatCompactCount(item.replyCount ?? 0) })}</Text></View>
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" style={s.outlineBtn} hitSlop={8} onPress={() => router.push('/(tabs)/ai')}><Text style={s.outlineText}>{tr('posts.answer')}</Text></Pressable>
            <CompassFeedbackMenu
              recommendationId={item.id}
              itemType={item.type}
              category={item.type}
              onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
              onDismiss={dismiss}
            />
          </View>
          {item.source === 'user' ? (
            <PostEngagementBar
              postId={item.id}
              stampCount={item.likeCount ?? 0}
              commentCount={item.commentCount ?? 0}
              isStampedByViewer={item.likedByMe ?? false}
              canStamp={item.canLike !== false}
              canComment={item.canComment !== false}
              canShare={item.canShare !== false}
            />
          ) : null}
        </>
      }
    />
  );
}

/* ── Open Plan — delegates to SharedPostCard ── */
function PlanCard({ item, onWhyPress, onDeleteSuccess }: { item: PulseFeedItem; onWhyPress?: OnWhyPress; onDeleteSuccess?: () => void }) {
  const planPicker = usePlanPicker();
  const [dismissed, setDismissed] = useState(false);
  const dismiss = () => setDismissed(true);
  const undismiss = () => setDismissed(false);
  const handleDeleted = () => { setDismissed(true); onDeleteSuccess?.(); };
  if (dismissed) return null;
  return (
    <SharedPostCard
      id={item.id}
      type="plan"
      title={item.title ?? null}
      city={item.city ?? null}
      tags={item.tags}
      featuredByPortava={item.featuredByPortava ?? null}
      cardStyle={{ marginBottom: 0 }}
      onPress={() => router.push((item.relatedTripId ? `/trip/${item.relatedTripId}` : '/(tabs)/trips') as any)}
      authorRow={
        <AuthorRow item={item} badge={{ label: tr('posts.openPlan'), bg: '#E3F1EA', fg: color.success }} onHide={dismiss} onUnhide={undismiss} onDeleteSuccess={handleDeleted} />
      }
      actionsSlot={
        <>
          {/* Plan-specific metadata rows */}
          {item.time ? <View style={s.line}><Clock size={13} color={color.mute} /><Text style={s.lineText}>{item.time}</Text></View> : null}
          {item.neighborhood || item.city ? <View style={s.line}><MapPin size={13} color={color.mute} /><Text style={s.lineText}>{item.neighborhood ?? item.city}</Text></View> : null}
          {item.availabilityMatch ? <FitBadge /> : null}
          <View style={s.actions}>
            <Text style={s.going}>{tr('posts.going2', { count: item.attendeeCount ?? 0, compactCount: formatCompactCount(item.attendeeCount ?? 0) })}</Text>
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [s.outlineBtn, pressed && { opacity: 0.7 }]}
              hitSlop={8}
              testID="plan-card-add-to-plan-btn"
              onPress={() => planPicker.open({ id: item.id, type: 'plan', title: item.title ?? OWN_NAMES.meetup, city: item.city, category: 'meeting_point' })}
            >
              <Text style={s.outlineText}>{tr('posts.addToPlan')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={s.solidBtn} hitSlop={8} testID="plan-card-join-plan-btn" onPress={() => router.push((item.relatedTripId ? `/trip/${item.relatedTripId}` : '/(tabs)/trips') as any)}>
              <Text style={s.solidText}>{tr('posts.joinPlan')}</Text>
            </Pressable>
            <CompassFeedbackMenu
              recommendationId={item.id}
              itemType={item.type}
              category={item.type}
              onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
              onDismiss={dismiss}
            />
          </View>
        </>
      }
    />
  );
}

/* ── Hidden Gem Share — delegates to SharedPostCard ── */
function GemCard({ item, onOpenPost, onWhyPress, onDeleteSuccess, sessionId }: { item: PulseFeedItem; onOpenPost: () => void; onWhyPress?: OnWhyPress; onDeleteSuccess?: () => void; sessionId?: string | null }) {
  const planPicker = usePlanPicker();
  const [dismissed, setDismissed] = useState(false);
  const dismiss = () => setDismissed(true);
  const undismiss = () => setDismissed(false);
  const handleDeleted = () => { setDismissed(true); onDeleteSuccess?.(); };
  if (dismissed) return null;
  return (
    <SharedPostCard
      id={item.id}
      type="hidden_gem"
      featuredByPortava={item.featuredByPortava ?? null}
      title={item.title ?? null}
      captionNode={item.blurb ? (
        <TranslatedContent entityType="post" entityId={item.id} field="content" original={item.blurb} style={{ fontSize: 14, lineHeight: 20, color: '#1a1a1a' }} numberOfLines={4}>
        <RichText
          content={item.blurb}
          tags={item.spanTags}
          hashtagUsages={item.spanHashtags}
          style={{ fontSize: 14, lineHeight: 20, color: '#1a1a1a' }}
          numberOfLines={4}
        />
        </TranslatedContent>
      ) : undefined}
      city={item.city ?? null}
      tags={item.tags}
      savedByMe={item.savedByMe ?? false}
      cardStyle={{ marginBottom: 0 }}
      onPress={onOpenPost}
      authorRow={
        <AuthorRow item={item} badge={{ label: tr('posts.hiddenGem2'), bg: '#E3F1EA', fg: color.success }} onHide={dismiss} onUnhide={undismiss} onDeleteSuccess={handleDeleted} />
      }
      actionsSlot={
        <View style={s.actions}>
          <PlaceQuickActions
            place={{ name: item.title ?? tr('posts.aHiddenGem'), city: item.city ?? null }}
            sourceId={item.id}
            variant="light"
          />
          <View style={{ flex: 1 }} />
          <SaveButton entityType="post" entityId={item.id} initialSaved={item.savedByMe ?? false} size={POST_ACTION_ICON_SIZE} sessionId={sessionId} />
          <CompassFeedbackMenu
            recommendationId={item.id}
            itemType={item.type}
            category={item.type}
            onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
            onDismiss={dismiss}
          />
        </View>
      }
    />
  );
}

/* ── Itinerary / Plan Idea — delegates to SharedPostCard ── */
function ItineraryCard({ item, onOpenPost, onWhyPress, onDeleteSuccess, sessionId }: { item: PulseFeedItem; onOpenPost: () => void; onWhyPress?: OnWhyPress; onDeleteSuccess?: () => void; sessionId?: string | null }) {
  const planPicker = usePlanPicker();
  const [dismissed, setDismissed] = useState(false);
  const dismiss = () => setDismissed(true);
  const undismiss = () => setDismissed(false);
  const handleDeleted = () => { setDismissed(true); onDeleteSuccess?.(); };
  if (dismissed) return null;
  return (
    <SharedPostCard
      id={item.id}
      type="itinerary"
      title={item.title ?? null}
      city={item.city ?? null}
      tags={item.tags}
      featuredByPortava={item.featuredByPortava ?? null}
      savedByMe={item.savedByMe ?? false}
      cardStyle={{ marginBottom: 0 }}
      onPress={onOpenPost}
      authorRow={
        <AuthorRow item={item} badge={{ label: tr('posts.itinerary'), bg: '#E2EDF0', fg: color.deep }} onHide={dismiss} onUnhide={undismiss} onDeleteSuccess={handleDeleted} />
      }
      actionsSlot={
        <>
          {item.steps && item.steps.length > 0 ? (
            <View style={{ gap: 5 }}>
              {item.steps.map((step, i) => (
                <View key={i} style={s.step}>
                  <Text style={s.stepN}>{i + 1}.</Text>
                  <Text style={s.stepText} numberOfLines={2}>{step}</Text>
                </View>
              ))}
            </View>
          ) : null}
          <View style={s.actions}>
            <Pressable accessibilityRole="button" style={s.outlineBtn} hitSlop={8} testID="itinerary-card-use-this-plan-btn" onPress={() => planPicker.open({ id: item.id, type: 'experience', title: item.title ?? OWN_NAMES.itinerary, city: item.city, category: OWN_NAMES.itinerary })}>
              <Text style={s.outlineText}>{tr('posts.useThisPlan')}</Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            <SaveButton entityType="post" entityId={item.id} initialSaved={item.savedByMe ?? false} size={POST_ACTION_ICON_SIZE} sessionId={sessionId} />
            <CompassFeedbackMenu
              recommendationId={item.id}
              itemType={item.type}
              category={item.type}
              onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
              onDismiss={dismiss}
            />
          </View>
        </>
      }
    />
  );
}

/* ── Circle Activity ── */
function CircleCard({ item }: { item: PulseFeedItem }) {
  const { userId: currentUserId } = useSession();
  return (
    <View style={[s.card, s.circleCard]}>
      <View style={s.circleHead}>
        <View style={s.circleBadge}><Users size={13} color={color.onInk} /></View>
        <Text style={s.circleLabel}>{tr('posts.circleActivity')}</Text>
      </View>
      <Text style={s.circleText}>{item.activityText}</Text>
      <View style={s.circleRow}>
        <View style={{ flexDirection: 'row' }}>
          {(item.participants ?? []).slice(0, 4).map((p, i) => (
            <UserIdentityLink accessibilityLabel={p.username || tr('posts.traveler')}
              key={p.id}
              userId={p.id}
              handle={p.username ?? null}
              currentUserId={currentUserId}
              style={{ marginStart: i === 0 ? 0 : -9, zIndex: 4 - i }}
              testID={`identity-link-${p.id}`}
            >
              <AvatarImage
                uri={p.avatarUrl ?? undefined}
                size={30}
                style={s.circleAvatar}
              />
            </UserIdentityLink>
          ))}
        </View>
        <View style={{ flex: 1 }} />
        <Pressable accessibilityRole="button" style={s.outlineBtn} hitSlop={8} testID="circle-card-see-circle-btn" onPress={() => router.push('/circle')}><Text style={s.outlineText}>{tr('posts.seeCircle')}</Text></Pressable>
      </View>
    </View>
  );
}

/* ── Compass Suggestion (stub-real: only with explicit reason) ── */
function CompassCard({ item, onWhyPress }: { item: PulseFeedItem; onWhyPress?: OnWhyPress }) {
  'use no memo'; const planPicker = usePlanPicker();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <View style={[s.card, s.compassCard]}>
      <View style={s.compassHead}>
        <View style={s.compassBadge}><Sparkles size={13} color={color.onInk} /></View>
        <Text style={s.compassLabel}>{tr('posts.compassSuggestion')}</Text>
      </View>
      <Text style={s.title}>{resolveCompassTitle(item)}</Text>
      {(() => {
        const subtitle = formatCompassSubtitle(item);
        return subtitle ? <Text style={s.meta} numberOfLines={1}>{subtitle}</Text> : null;
      })()}
      {item.reason ? <View style={s.reasonRow}><Info size={13} color={color.deep} /><Text style={s.reason}>{item.reason}</Text></View> : null}
      {item.isProvisional ? <Text style={s.prov}>{tr('posts.basedStarterCityNotesProvisional')}</Text> : null}
      <View style={s.actions}>
        <Pressable accessibilityRole="button" style={s.outlineBtn} hitSlop={8} testID="compass-card-view-details-btn" onPress={() => router.push('/(tabs)/ai')}><Text style={s.outlineText}>{tr('posts.viewDetails')}</Text></Pressable>
        <View style={{ flex: 1 }} />
        <Pressable accessibilityRole="button" style={s.solidBtn} hitSlop={8} testID="compass-card-add-to-plan-btn" onPress={() => planPicker.open({ id: item.id, type: 'compass_suggestion', title: resolveCompassTitle(item), city: item.city, category: tr('posts.compass') })}><Plus size={POST_ACTION_ICON_SIZE} color={color.onInk} /><Text style={s.solidText}>{tr('posts.addToPlan')}</Text></Pressable>
        <CompassFeedbackMenu
          recommendationId={item.id}
          itemType={item.type}
          category={item.type}
          onWhyPress={item.recommendationId ? (opener) => onWhyPress?.(item.recommendationId!, opener) : undefined}
          onDismiss={() => setDismissed(true)}
        />
      </View>
    </View>
  );
}

/* ── City Note (provisional) ── */
function CityNoteCard({ item }: { item: PulseFeedItem }) {
  const { userId: currentUserId } = useSession();
  return (
    <View style={[s.card, s.noteCard]}>
      <View style={s.noteHead}><Text style={s.noteLabel}>{tr('posts.starterCityNote')}</Text></View>
      <Text style={s.title}>{item.title}</Text>
      {item.blurb ? <RichText content={item.blurb} tags={item.spanTags} hashtagUsages={item.spanHashtags} currentUserId={currentUserId ?? undefined} style={s.blurb} /> : null}
      <View style={s.provRow}><Info size={11} color={color.mute} /><Text style={s.provInline}>{tr('posts.provisionalNotVerified')}</Text></View>
    </View>
  );
}

/* ── Safety (only renders when item present) ── */
function SafetyCard({ item }: { item: PulseFeedItem }) {
  return (
    <View style={[s.card, s.safetyCard]}>
      <View style={s.safetyHead}><ShieldCheck size={16} color={color.success} /><Text style={s.safetyLabel}>{tr('posts.headsUp')}</Text></View>
      <Text style={s.blurb}>{item.blurb}</Text>
    </View>
  );
}

/* ── Rent a Buddy promotional card ── */
function RentABuddyCard({ item }: { item: PulseFeedItem }) {
  return (
    <View style={[s.card, rab.card]}>
      <View style={rab.head}>
        <View style={rab.stamp}><Text style={rab.stampText}>{tr('posts.rentABuddy')}</Text></View>
        <Text style={rab.title}>{tr('posts.connectLocalWhoKnowsCity')}</Text>
        <Text style={rab.sub}>{item.city ? tr('posts.arrivalHelpCityToursNightlifeLanguage', { city: item.city }) : tr('posts.arrivalHelpAndMore')}</Text>
      </View>
      <View style={rab.ctaRow}>
        <Pressable accessibilityRole="button" style={rab.ctaSolid} onPress={() => router.push('/(rent-a-buddy)/search' as any)}>
          <Users size={13} color="#fff" />
          <Text style={rab.ctaSolidText}>{tr('posts.findABuddy')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={rab.ctaOutline} onPress={() => router.push('/(rent-a-buddy)/become' as any)}>
          <Text style={rab.ctaOutlineText}>{tr('posts.becomeABuddy')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/* ── Place recommendation card (type = 'place_card') ── */
function PlaceRecommendationCard({ item }: { item: PulseFeedItem }) {
  return (
    <View style={[s.card, plc.card]}>
      <View style={plc.badge}><Text style={plc.badgeText}>{tr('posts.nearbyPlace')}</Text></View>
      <Text style={plc.name} numberOfLines={2}>{item.title}</Text>
      {(item.neighborhood ?? item.city) ? (
        <View style={s.locationRow}>
          <MapPin size={11} color={color.mute} />
          <Text style={s.lineText} numberOfLines={1}>
            {[item.neighborhood, item.city].filter(Boolean).join(placeComma())}
          </Text>
        </View>
      ) : null}
      {item.blurb ? <Text style={plc.blurb} numberOfLines={2}>{item.blurb}</Text> : null}
      {item.tags?.length ? (
        <View style={[s.tags, { marginTop: 2 }]}>
          {item.tags.slice(0, 2).map((tag) => (
            <View key={tag} style={s.tag}><Text style={s.tagText}>{codeText(tag)}</Text></View>
          ))}
        </View>
      ) : null}
      <Pressable accessibilityRole="button"
        style={plc.exploreBtn}
        onPress={() => router.push({
          pathname: '/(tabs)/discovery' as any,
          params: {
            placeId: item.placeId ?? '',
            placeName: item.title ?? '',
            placeCity: item.city ?? '',
            placeBlurb: item.blurb ?? '',
          },
        })}
      >
        <Text style={plc.exploreBtnText}>{tr('posts.seePlaceDetails')}</Text>
      </Pressable>
    </View>
  );
}

type OnWhyPress = (id: string, opener: RefObject<View | null>) => void;

/* ── Unified renderer: switch on type ── */
export function PulseFeedCard({ item, onDeleteSuccess, sessionId, autoplayVideo = false }: { item: PulseFeedItem; onDeleteSuccess?: () => void; sessionId?: string | null; /** Play this card's video in place, muted (only a post card with a video has one). */ autoplayVideo?: boolean }) {
  const [openedPost, setOpenedPost] = useState<string | null>(null);
  const [whyId, setWhyId] = useState<string | null>(null);
  const [whyOpen, setWhyOpen] = useState(false);

  const whyOpener = useRef<RefObject<View | null> | null>(null);
  const handleWhyPress: OnWhyPress = (id, opener) => { whyOpener.current = opener; setWhyId(id); setWhyOpen(true); };
  // Clear both flags together on close — leaving a stale whyId behind (even
  // though the next press overwrites it) risks a brief flash of the previous
  // recommendation's content if the sheet is ever remounted with visible=true
  // before whyId updates. Also close the sheet if this card loses screen
  // focus (navigated away) while still mounted — e.g. inside a tab navigator
  // that keeps screens alive — so navigating back never reveals a ghost
  // sheet stuck open over unrelated content.
  const handleWhyClose = () => { setWhyOpen(false); setWhyId(null); };
  useFocusEffect(
    useCallback(() => {
      return () => setWhyOpen(false);
    }, []),
  );

  let card: React.ReactNode;
  switch (item.type) {
    case 'post':               card = <PostCard item={item} onWhyPress={handleWhyPress} onDeleteSuccess={onDeleteSuccess} sessionId={sessionId} autoplayVideo={autoplayVideo} />; break;
    case 'question':           card = <QuestionCard onOpenPost={() => setOpenedPost(item.id)} item={item} onWhyPress={handleWhyPress} onDeleteSuccess={onDeleteSuccess} />; break;
    case 'plan':               card = <PlanCard item={item} onWhyPress={handleWhyPress} onDeleteSuccess={onDeleteSuccess} />; break;
    case 'hidden_gem':         card = <GemCard onOpenPost={() => setOpenedPost(item.id)} item={item} onWhyPress={handleWhyPress} onDeleteSuccess={onDeleteSuccess} sessionId={sessionId} />; break;
    case 'itinerary':          card = <ItineraryCard onOpenPost={() => setOpenedPost(item.id)} item={item} onWhyPress={handleWhyPress} onDeleteSuccess={onDeleteSuccess} sessionId={sessionId} />; break;
    case 'circle_activity':    card = <CircleCard item={item} />; break;
    case 'compass_suggestion': card = item.reason ? <CompassCard item={item} onWhyPress={handleWhyPress} /> : null; break;
    case 'city_note':          card = item.isProvisional ? <CityNoteCard item={item} /> : null; break;
    case 'safety':             card = item.blurb ? <SafetyCard item={item} /> : null; break;
    case 'rent_a_buddy':       card = <RentABuddyCard item={item} />; break;
    case 'place_card':         card = <PlaceRecommendationCard item={item} />; break;
    default:                   card = null;
  }

  return (
    <>
      {card}
      {openedPost === item.id && <PostTakeover postId={openedPost} onClose={() => setOpenedPost(null)} />}
      <CompassWhySheet
        visible={whyOpen}
        recommendationId={whyId}
        onClose={handleWhyClose}
        returnFocusRef={whyOpener.current}
      />
    </>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.sm, ...shadow.card },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  authorNameRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  avatar: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: color.haze },
  avatarFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: color.deep },
  avatarFallbackText: { color: color.onInk, fontSize: 16, fontWeight: '700' },
  author: { ...t.bodyStrong, color: color.ink, fontSize: 15, flexShrink: 1 },
  meta: { ...t.small, color: color.faint, fontSize: 12, lineHeight: 16 },
  kindBadge: { alignSelf: 'flex-start', paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.sm, marginBottom: 3 },
  kindText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },

  media: { height: 150, borderRadius: radius.sm, backgroundColor: color.deep, overflow: 'hidden', justifyContent: 'flex-start', padding: space.sm },
  mediaTag: { alignSelf: 'flex-start', backgroundColor: 'rgba(17,17,15,0.5)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
  mediaTagText: { ...t.stamp, color: color.onInk, fontFamily: 'Courier' },
  gemIcon: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: color.success, alignItems: 'center', justifyContent: 'center' },

  caption: { ...t.body, color: color.ink, lineHeight: 22 },
  question: { ...t.heading, color: color.ink, fontSize: 17 },
  title: { ...t.heading, color: color.ink, fontSize: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  estimate: { ...t.small, color: color.mute, fontFamily: 'Courier' },
  blurb: { ...t.small, color: color.mute },
  line: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  lineText: { ...t.small, color: color.mute },
  locationRow: { flexDirection: 'row', alignItems: 'center', marginTop: -2 },
  locationChipRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  wrongPlaceBtn: { paddingVertical: 2 },
  wrongPlaceBtnText: { ...t.small, color: color.faint, fontSize: 11, textDecorationLine: 'underline' },

  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3 },
  tagText: { ...t.small, color: color.ink, fontWeight: '600', fontSize: 11 },
  tagTextMuted: { ...t.small, color: color.mute, fontWeight: '400', fontSize: 11 },

  fit: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', backgroundColor: '#E3F1EA', paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm },
  fitText: { ...t.small, color: color.success, fontWeight: '700', fontSize: 11 },

  actions: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: 2 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  actionText: { ...t.small, color: color.mute, fontWeight: '600' },
  going: { ...t.small, color: color.mute },
  outlineBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 6 },
  outlineText: { ...t.small, fontWeight: '800', color: color.signal, fontSize: 12 },
  solidBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: color.signal, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 6 },
  solidText: { ...t.small, fontWeight: '800', color: color.onInk, fontSize: 12, flexShrink: 1 },

  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  stepN: { fontFamily: 'Courier', fontSize: 11, fontWeight: '700', color: color.deep, width: 16 },
  stepText: { ...t.small, color: color.ink, flex: 1 },

  circleCard: { backgroundColor: '#F3F0FB', borderColor: '#E0D6F5' },
  circleHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  circleBadge: { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: '#7A4DBF', alignItems: 'center', justifyContent: 'center' },
  circleLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: '#7A4DBF', letterSpacing: 1 },
  circleText: { ...t.bodyStrong, color: color.ink },
  circleRow: { flexDirection: 'row', alignItems: 'center' },
  circleAvatar: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, borderWidth: 2, borderColor: '#F3F0FB', backgroundColor: color.haze },

  compassCard: { borderColor: color.deep, borderWidth: 1.5 },
  compassHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  compassBadge: { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center' },
  compassLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.deep, letterSpacing: 1 },
  reasonRow: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#E2EDF0', alignSelf: 'flex-start', paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.sm },
  reason: { ...t.small, color: color.deep, fontSize: 11, flexShrink: 1 },
  prov: { ...t.small, color: color.faint, fontStyle: 'italic', fontSize: 11 },

  noteCard: { backgroundColor: color.paper, borderStyle: 'dashed' },
  noteHead: {},
  noteLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 1 },
  provRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  provInline: { ...t.small, color: color.mute, fontSize: 10, fontStyle: 'italic' },

  safetyCard: { backgroundColor: '#FBF6EC', borderColor: '#EAD9B5' },
  safetyHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  safetyLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.warn, letterSpacing: 1 },

  // ── Immersive PostCard (type='post') — full-bleed, edge-to-edge on mobile ─────
  postCard: { backgroundColor: color.paperRaised, overflow: 'hidden' },
  postCardWide: { maxWidth: 600, alignSelf: 'center' as const, width: '100%', borderRadius: 14, ...shadow.card },
  // Text-only posts skip the immersive media frame entirely (no photo means
  // no "no image" placeholder block) and get a plain author header instead.
  postCardTextOnly: { borderBottomWidth: 1, borderBottomColor: color.haze },
  postTextOnlyHeader: { paddingHorizontal: 16, paddingTop: 14 },
  postMedia: { overflow: 'hidden', backgroundColor: color.deep },
  videoPlayBadge: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center', justifyContent: 'center',
  },
  postScrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '65%' },
  postAuthorOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, paddingBottom: 14 },
  topLeftStack: {
    position: 'absolute', top: 14, start: 14, zIndex: 10,
    flexDirection: 'column', alignItems: 'flex-start', gap: 7,
  },
  postcardLabel: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(17,17,15,0.48)',
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20,
  },
  postcardLabelText: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: 'rgba(250,249,246,0.95)', letterSpacing: 1.2 },
  postcardDate: { position: 'absolute', top: 16, end: 14, fontFamily: 'Courier', fontSize: 10, fontWeight: '600', color: 'rgba(250,249,246,0.70)', letterSpacing: 0.5 },
  tripLabelBadge: { position: 'absolute', bottom: 76, start: 14, backgroundColor: color.signal, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12 },
  tripLabelBadgeText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', color: color.onInk, letterSpacing: 0.5 },
  editedLabel: { fontSize: 11, color: color.faint, fontStyle: 'italic' },
  postFooter: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, gap: 10, backgroundColor: color.paperRaised },
});

const plc = StyleSheet.create({
  card:           { backgroundColor: '#F0FBF4', borderColor: '#A8DFB8' },
  badge:          { alignSelf: 'flex-start', backgroundColor: '#D1F0DC', paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.sm },
  badgeText:      { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', color: '#276C43', letterSpacing: 0.5 },
  name:           { ...t.heading, color: color.ink, fontSize: 16 },
  blurb:          { ...t.small, color: color.mute },
  exploreBtn:     { marginTop: 2, alignSelf: 'flex-start', backgroundColor: '#276C43', borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 7 },
  exploreBtnText: { ...t.small, color: '#fff', fontWeight: '700', fontSize: 12 },
});

const rab = StyleSheet.create({
  card: { backgroundColor: '#FFF5F5', borderColor: '#E53935' + '30' },
  head: { gap: 4 },
  stamp: { alignSelf: 'flex-start', backgroundColor: '#E53935', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4, transform: [{ rotate: '-1deg' }], marginBottom: 4 },
  stampText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', color: '#fff', letterSpacing: 1.5 },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 16 },
  sub: { ...t.small, color: color.mute, fontSize: 12 },
  ctaRow: { flexDirection: 'row', gap: space.sm, marginTop: 2 },
  ctaSolid: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#E53935', borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 8 },
  ctaSolidText: { ...t.small, fontWeight: '800', color: '#fff', fontSize: 12 },
  ctaOutline: { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: '#E53935', borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 8 },
  ctaOutlineText: { ...t.small, fontWeight: '800', color: '#E53935', fontSize: 12 },
});
import { isVideoRef, derivedVideoPosterRef } from '../lib/media/videoPosterRef.ts';
