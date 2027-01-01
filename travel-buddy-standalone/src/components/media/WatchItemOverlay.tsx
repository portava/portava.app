/**
 * WatchItemOverlay — full-screen overlay drawn on top of WatchVideoCell.
 *
 * The words (bottom-left), on one shade that rises from the bottom edge:
 *   - The name of the place in large print (→ place screen), its city, and the stamp of a picture taken there
 *   - Creator avatar → profile, display name → profile, username → profile
 *   - Follow / Request button
 *   - Caption with "Show more" and "Show less". Open it scrolls in the room there is (WatchPostText)
 *   - Hashtags
 *   - Linked entity (event / trip / place / plan) and audio label, as plain lines
 *   - Trip and Event (→ AddToPlan) — shown when item.place is populated
 *   All of them never reach up over the bars: watchWords.ts says what stands there.
 * Right column (bottom-right):
 *   - Stamp button + count (ink overlay appears centered over the video frame)
 *   - Comment button + count
 *   - Save button + count
 *   - Share button
 *   - More (ellipsis) button
 */

import { RecordingStampBadge } from '../../features/capture-stamps/RecordingStamp.tsx';
import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import Animated from 'react-native-reanimated';
import {
  ActivityIndicator,
  View,
  Text,
  Pressable,
  StyleSheet,
  Alert,
  useWindowDimensions, type LayoutChangeEvent,
} from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { recordMediaShare, mediaSignalRecorder } from '../../services/mediaInteractions.ts'; import { emitMediaSignal, emitMediaNorthStar } from '../../features/media/telemetry/mediaTelemetry.ts';
import { ShareSheet } from '../ShareSheet.tsx'; import { sharePostLink, usePostLinkCheck } from '../../lib/sharePostLink.ts';
import { formatCompactCount } from '../../lib/counterFormat.ts'; import { spokenCount, UNREAD_COUNT_MARK, unreadCountLabel } from '../../lib/unreadCount.ts';
import { WordsShade } from './WordsShade.tsx'; import { PlaceTitle } from './PlaceTitle.tsx'; import { railGlass } from './railGlass.ts'; import { BAR_GAP, captionType, countPrint, cueRoom, isLowScreen, pausedNoteAt, RAIL_WIDE, railPlan, roamBars } from './roamBars.ts'; import { lookOfPerson, WORDS_GAP, type WordsTall } from './watchWords.ts'; import { useWatchWords } from './useWatchWords.ts'; import { WatchPostText } from './WatchPostText.tsx'; import { FLOATING_TAB_BAR_OFFSET, floatingTabBarMetrics } from '../navigation/floatingTabBarGeometry.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { useLayoverAwareBottomInset } from '../../hooks/useBottomInset.ts'; import { getOverlayHeaderTotalHeight } from '../ui/AppHeader.tsx'; // census-media §40.11: the rail's vertical budget
import { router } from 'expo-router';
import {
  MessageCircle,
  Bookmark,
  Ellipsis,
  Music2,
  MapPin,
  Tag,
  UserPlus,
  UserCheck,
  Calendar,
  Map,
  Compass,
  Camera,
  ChevronRight,
  Send,
  Share as ShareGlyph,
  Zap,
} from 'lucide-react-native';
import { color, space, avatar } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { FeaturedBadge } from '../FeaturedBadge.tsx';
import { useFollow } from '../../hooks/useFollow.ts';
import type { MediaFeedItem } from '../../types/media.ts';
import { StampIcon } from '../stamps/StampIcon.tsx';
import { VerifiedLocationStamp } from './VerifiedLocationStamp.tsx';
import { PlaceQuickActions } from '../PlaceQuickActions.tsx'; import { AddToEventSheet } from '../AddToEventSheet.tsx';
import { formatLocationLabel } from '../../lib/formatPlaceLabel.ts'; import { handleUnderName, primaryIdentityText, withoutHandleAsName } from '../../lib/displayIdentity.ts';
import { useMediaSurfaceDecisions } from '../../features/media/hooks/useMediaSurfaceDecisions.ts'; import { openPlaceByIdPerspectives } from '../../features/media/services/perspectiveOpeners.ts'; import { ASK_COMPASS_DEFAULT_PROMPT } from '../../features/media/services/mediaActions.ts'; import type { MediaProjection } from '../../features/media/types/media.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
import { webState } from '../../lib/spokenOnWeb.ts'; import { useInertOutOfSight, useWatchHas, useWatchSpeaks, PausedNote, WatchControls, WatchCue, watchLook } from './WatchVideoControls.tsx';

// ── Entity icon helper ────────────────────────────────────────────────────────

function entityIcon(kind: string) {
  const look = { size: 16, color: brand.paper, strokeWidth: 2.3 };
  switch (kind) {
    case 'event':  return <Calendar {...look} />;
    case 'trip':   return <Map {...look} />;
    case 'plan':   return <Compass {...look} />;
    case 'place':  return <MapPin {...look} />;
    default:       return <Tag {...look} />;
  }
}

// ── Follow button ─────────────────────────────────────────────────────────────

function FollowButton({ userId, currentUserId }: { userId: string; currentUserId?: string }) {
  const { isFollowing, loading, toggling, toggle } = useFollow(userId);

  if (!currentUserId || userId === currentUserId) return null;

  return (
    <Pressable
      onPress={toggle}
      disabled={loading || toggling}
      style={s.followBtn}
      accessibilityRole="button"
      accessibilityLabel={isFollowing ? 'Unfollow' : 'Follow'}
      hitSlop={{ top: 10, bottom: 16, left: 6, right: 12 }} // 18 of words, and 44 to press
    >
      {isFollowing
        ? <UserCheck size={14} color={brand.paper} strokeWidth={2.6} />
        : <UserPlus size={14} color={brand.paper} strokeWidth={2.6} />}
      <Text style={s.followBtnText}>{isFollowing ? 'Following' : 'Follow'}</Text>
    </Pressable>
  );
}

// ── Action button ─────────────────────────────────────────────────────────────

interface ActionBtnProps {
  icon: React.ReactNode;
  count?: number | null; // null = the server could not read it (census-media §47): drawn as the mark
  onPress: () => void;
  onLongPress?: () => void;
  active?: boolean;
  label: string;
  /** The press is being worked on: a spinner stands where the icon was. */
  busy?: boolean;
}

function ActionBtn({ icon, count, onPress, onLongPress, active, busy = false, label }: ActionBtnProps) {
  const counted = count === null || (count !== undefined && count > 0), { fontScale } = useWindowDimensions();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={500}
      style={[railGlass.button, active && railGlass.buttonOn, counted && railGlass.counted]}
      accessibilityRole="button"
      accessibilityLabel={label} accessibilityValue={spokenValue(spokenCount(count))} accessibilityState={{ busy }}
      hitSlop={6}
    >
      {busy ? <ActivityIndicator size="small" color="#fff" style={{ width: 26, height: 26 }} /> : icon}
      {count === null ? <Text style={railGlass.count} accessibilityLabel={unreadCountLabel(label)}>{UNREAD_COUNT_MARK}</Text> : count !== undefined && count > 0 ? (
        <Text style={[railGlass.count, { fontSize: countPrint(formatCompactCount(count), fontScale) }]}>{formatCompactCount(count)}</Text>
      ) : null}
    </Pressable>
  );
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface WatchItemOverlayProps {
  item: MediaFeedItem;
  currentUserId?: string;
  showRecordingStamp?: boolean; /** The video is stopped, and no large mark says so: a small one stands beside the words. */ saysPaused?: boolean; /** Where the bars over the video end, counted from above, and how far up the words reach, counted from below. */ onRoom?: (barsEnd: number, wordsReach: number) => void; /** Where they end, if the page has measured it: it knows whether there is a choice of a feed, and what else stands below it. */ barsEnd?: number; /** The video is the one in sight. A text that is open closes with it. */ inSight?: boolean; /** A finger is on an open text that can be scrolled: the list has to stand still. */ onTextTouch?: (touching: boolean) => void;
  isSaved: boolean;
  onComment: () => void;
  onSave: () => void;
  onMore: () => void;
  /** Drawn over the top of the picture and below everything that can be pressed there. */
  topShade?: React.ReactNode;
  /** When true, the create button routes to /media/add-gem and shows "Add a Gem" label. */
  isGemsMode?: boolean;
  /**
   * Stamp state + handlers — owned by the CellWrapper's useWatchStamp() so
   * the rail button and the double-tap-on-content gesture share ONE source
   * of truth instead of racing each other. See useWatchStamp.ts.
   */
  stampGroupRef: React.RefObject<View | null>;
  stampVisualIsStamped: boolean;
  stampVisualCount: number | null;
  stampButtonStyle: unknown;
  onStampPress: () => void;
}

// ── Main component ────────────────────────────────────────────────────────────

export function WatchItemOverlay({
  item,
  currentUserId, showRecordingStamp = false, saysPaused = false, onRoom, barsEnd, inSight = true, onTextTouch,
  isSaved,
  onComment,
  onSave,
  onMore, topShade,
  isGemsMode = false,
  stampGroupRef,
  stampVisualIsStamped,
  stampVisualCount,
  stampButtonStyle,
  onStampPress,
}: WatchItemOverlayProps) {
  const insets = useSafeAreaInsets(); const contextFirst = useMediaSurfaceDecisions().contextOverlay; // census-media §34 (F2): false — the seed, and any unread flag — renders exactly today's overlay
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [sendSheetVisible, setSendSheetVisible] = useState(false), [eventSheetOpen, setEventSheetOpen] = useState(false);
  const { width: windowW, height: windowH, fontScale } = useWindowDimensions(); const [wordsHeight, setWordsHeight] = useState(0);
  const [wordsWidth, setWordsWidth] = useState(windowW - 2 * space.lg - space.lg - avatar.s52); // until it is measured
  const checkingShare = usePostLinkCheck(item.id);

  const handleCreate = useCallback(() => {
    if (isGemsMode) {
      router.push('/media/add-gem' as any);
    } else {
      router.push('/create');
    }
  }, [isGemsMode]);

  const handleShare = useCallback(async () => {
    // The link of the post: its page carries the picture for the preview, and it opens the app.
    if (!await sharePostLink(item.id, item.caption || 'Check this out on Rumazi!')) return;
    // Record share event in background — never block on this
    recordMediaShare(item.id, 'native').catch(() => {});
  }, [item.id, item.caption]);

  // Defensive fallback: if the profile join for this post's author fails to
  // resolve (schema drift / missing row), displayName and username both come
  // back as "" and the creator row silently renders nothing — indistinguishable
  // from "no attribution at all". Always show something rather than blank text.
  const creatorIdentity = withoutHandleAsName(item.creator), creatorDisplayName = primaryIdentityText(creatorIdentity);
  const creatorUsername = handleUnderName(creatorIdentity); // "@handle", under a shown name only

  const goProfile = useCallback(() => {
    // Profile route is username-based: /u/[username]
    if (!item.creator.username) return;
    router.push(`/u/${item.creator.username}` as any); emitMediaSignal(mediaSignalRecorder, 'profile_open', { mediaId: item.id, creatorId: item.creator.id, surface: 'watch_overlay' });
  }, [item.creator.username, item.creator.id, item.id]);

  const goPlace = useCallback(() => {
    // Only navigate when a canonical place ID is available; location-label-only
    // items (no structured place record) are shown as non-tappable text.
    if (!item.place?.id) return;
    router.push(`/place/${item.place.id}` as any); emitMediaSignal(mediaSignalRecorder, 'place_open', { mediaId: item.id, placeId: item.place.id, surface: 'watch_overlay' }); emitMediaNorthStar(mediaSignalRecorder, 'show_on_map', { mediaId: item.id, placeId: item.place.id, entityKind: 'place', surface: 'watch_overlay' });
  }, [item.place, item.id]);

  const goEntity = useCallback(() => {
    if (!item.linkedEntity) return;
    const { kind, id } = item.linkedEntity;
    const routes: Record<string, string> = {
      event: `/event/${id}`,
      trip: `/trip/${id}`,
      // Plans (saved routes) live under app/route/[id] — there is no /plan/ route.
      plan: `/route/${id}`,
      place: `/place/${id}`,
    };
    router.push((routes[kind] ?? `/place/${id}`) as any);
  }, [item.linkedEntity]);

  const low = isLowScreen(windowH), bottomPad = Math.max(insets.bottom + 100, low ? 112 : 120); // leave space for progress bar + nav pill
  const own = !!currentUserId && item.creator.id === currentUserId, bars = roamBars(fontScale), fit = useWatchRailPlan(insets.top, bottomPad, contextFirst);
  // What is being said stands between the bars and the words. Where that is too little, the post's hashtags, the name of the place and at last its text wait until the captions are off.
  const inert = useInertOutOfSight(item.id), captionsOn = useWatchHas(item.id, 'cue'), [hadCaptions, setHadCaptions] = useState(captionsOn), belowBars = barsEnd ?? getOverlayHeaderTotalHeight(insets.top) + 4 + bars.mode + BAR_GAP + bars.toggle + BAR_GAP, cueWidth = wordsWidth + 2 * space.lg;
  if (hadCaptions !== captionsOn) { setHadCaptions(captionsOn); if (captionsOn) setCaptionExpanded(false); } if (captionExpanded && !inSight) setCaptionExpanded(false); // Whoever switches them on wants to read them, and a text that is open takes their room.
  const { plan, creator, tall, tell, round, cueWaits, shows, cut, scrolls } = useWatchWords({ item, person: { name: creatorDisplayName, handle: creatorUsername }, follow: !!currentUserId && !own, open: captionExpanded, width: wordsWidth, room: (windowH || NOT_MEASURED) - belowBars - bottomPad, cue: captionsOn ? space.sm + cueRoom(cueWidth, captionType(windowW, windowH).lineHeight, fontScale) : 0, low, fontScale, oneRow: fit.compassAway || fit.share === 'away' }), row = plan.oneRow ? 'oneRow' : 'controls', name = plan.second ? creator : creator.alone, tells = (part: keyof WordsTall) => ({ nativeEvent }: LayoutChangeEvent) => tell(part, nativeEvent.layout.height), reach = Math.max(0, Math.min(RAIL_WIDE, windowW - 3 * space.lg - wordsWidth) - CLEAR_OF_THE_FAB);
  useEffect(() => { onRoom?.(belowBars, bottomPad + wordsHeight); }, [onRoom, belowBars, bottomPad, wordsHeight]); const speaks = useWatchSpeaks(item.id) && !cueWaits, underWords = bottomPad - insets.bottom - FLOATING_TAB_BAR_OFFSET - floatingTabBarMetrics(fontScale).height, noteAt = pausedNoteAt({ low, caption: speaks, above: windowH - belowBars - bottomPad - wordsHeight, below: underWords, fontScale });
  const rail = useWatchRailFit(insets.top, bottomPad, contextFirst); // census-media §40.11: the rail clears the Media tab's FAB and fits under the header
  return (
    <WatchRoom.Provider value={{ name: plan.nameRoom, under: plan.under, onUnder: tells('under'), compassAway: fit.compassAway }}><View style={s.overlay} pointerEvents="box-none" {...inert}>
      {topShade}
      {/* ── Create button — top-right, BELOW the overlay header, level with the mode selector. At insets.top + 12 it sat under the header bar (zIndex 20), which took every tap: the button could be seen and never pressed. */}
      <Pressable
        style={[s.createBtn, { top: getOverlayHeaderTotalHeight(insets.top) + space.sm }]}
        onPress={handleCreate}
        accessibilityRole="button"
        accessibilityLabel={isGemsMode ? 'Add a Gem' : 'Create a post'}
        hitSlop={8}
      >
        {isGemsMode ? (
          <Text style={s.createBtnText}>+ Gem</Text>
        ) : (
          <Camera size={18} color="#fff" strokeWidth={2.2} />
        )}
      </Pressable>

      {/* Bottom content */}
      <View style={[s.bottom, { paddingBottom: bottomPad }]} pointerEvents="box-none">

        {/* ── The words ───────────────────────────────────────────────── */}
        <View style={s.leftCol} testID="watch-words" pointerEvents="box-none" onLayout={(e) => { setWordsWidth(e.nativeEvent.layout.width - space.lg); setWordsHeight(e.nativeEvent.layout.height); }}>
          <WordsShade left={space.lg} right={PAST_THE_RAIL} under={bottomPad} />{saysPaused && noteAt === 'below' ? <PausedNote style={s.pausedBelow} room={underWords} /> : null}

          {/* Verified location stamp — shown when post was GPS-verified at the tagged place */}
          {item.place?.name && shows('stamp') ? (
            <View onLayout={tells('stamp')}><VerifiedLocationStamp locationName={item.place.name} style={s.verified} /></View>
          ) : null}

          {/* The place — tappable only when a canonical place ID is available.
              Location-label-only items (name/city/country without a place record)
              render as plain non-interactive text to avoid /place/undefined routes. */}
          {!shows('place') ? null : contextFirst ? <ContextPlaceHeader item={item} width={wordsWidth} /> : item.place ? (
            item.place.id ? (
              <Pressable onPress={goPlace} style={s.place} hitSlop={4} accessibilityRole="link" accessibilityLabel={`Go to ${item.place.name}`} accessibilityValue={spokenValue(formatLocationLabel(item.place.name, item.place.city) !== item.place.name && item.place.city)}>
                <PlaceWords place={item.place} width={wordsWidth} opens />
              </Pressable>
            ) : (
              <View style={s.place} pointerEvents="none">
                <PlaceWords place={item.place} width={wordsWidth} />
              </View>
            )
          ) : null}

          {showRecordingStamp && item.videoUrl && shows('recording') ? <View style={!tall.recording && s.nothing} onLayout={tells('recording')}><RecordingStampBadge targetType="post" targetId={item.id} /></View> : null}
          {/* Creator row */}
          {shows('creator') ? <View style={s.creatorRow} pointerEvents="box-none" onLayout={tells(lookOfPerson(plan))}>
            <Pressable accessibilityRole={item.creator.username ? 'button' : undefined} accessibilityLabel={item.creator.username ? `Profile of ${creatorDisplayName}` : undefined} onPress={goProfile} hitSlop={6}>
              <Avatar
                uri={item.creator.avatarUrl}
                name={creatorDisplayName}
                size={36}
                style={s.avatarRing}
              />
            </Pressable>

            <View style={s.creatorInfo} pointerEvents="box-none">
              <Pressable accessibilityRole={item.creator.username ? 'button' : undefined} onPress={goProfile} hitSlop={4} style={s.creatorNameRow}>
                <Text style={[s.displayName, { fontSize: name.size, lineHeight: name.line }]} numberOfLines={plan.second ? creator.lines : 1}>
                  {creatorDisplayName}
                </Text>
                {item.creator.verified ? <VerifiedStamp size="sm" dark /> : null}
              </Pressable>
              {/* Beside "Follow", or above it where large text would leave the handle a letter or two. It goes before a name does. */}
              <View style={[s.creatorSecond, creator.apart && s.creatorApart]} pointerEvents="box-none">
                {creatorUsername && (!creator.apart || plan.handle) ? (
                  <Pressable accessibilityRole={item.creator.username ? 'button' : undefined} onPress={goProfile} hitSlop={4} style={s.usernameRoom}>
                    <Text style={s.username} numberOfLines={1}>
                      {creatorUsername}
                    </Text>
                  </Pressable>
                ) : null}
                <FollowButton userId={item.creator.id} currentUserId={currentUserId} />
              </View>
            </View>
          </View> : null}

          {/* Featured by Portava badge */}
          {item.featuredByPortava && shows('featured') ? (
            <View onLayout={tells('featured')}><FeaturedBadge category={item.featuredByPortava} size="sm" dark /></View>
          ) : null}

          {/* Caption: all of it can be read, in the room there is */}
          {shows('text') ? (
            <WatchPostText
              text={item.caption}
              lines={plan.lines}
              cut={cut}
              open={captionExpanded} room={plan.textRoom} scrolls={scrolls}
              onOpen={setCaptionExpanded}
              onHeight={(height) => tell('whole', height)} round={round}
              onTouching={onTextTouch}
              look={LOOK}
            />
          ) : null}

          {/* Hashtags */}
          {shows('tags') ? (
            <Text style={s.hashtags} numberOfLines={1} onLayout={tells('tags')}>
              {item.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ')}
            </Text>
          ) : null}

          {/* Linked entity */}
          {item.linkedEntity && shows('entity') ? (
            <Pressable accessibilityRole="button" onPress={goEntity} style={s.line} hitSlop={8} onLayout={tells('entity')}>
              {entityIcon(item.linkedEntity.kind)}
              <Text style={s.entityText} numberOfLines={1}>
                {item.linkedEntity.label}
              </Text>
              <ChevronRight size={16} color={brand.paper} strokeWidth={2.4} />
            </Pressable>
          ) : null}

          {/* Audio label */}
          {shows('audio') ? (
            <View style={s.line} pointerEvents="none" onLayout={tells('audio')}>
              <Music2 size={14} color={color.onInkMute} strokeWidth={2.2} />
              <Text style={s.audioText} numberOfLines={1}>
                {item.audioLabel}
              </Text>
            </View>
          ) : null}

          {/* The captions' buttons, and what can be done with the place. They stay
              mounted under a text that is open: the captions are drawn from there. */}
          <View
            style={[{ marginRight: -reach, gap: WORDS_GAP }, !shows('controls') ? s.away : tall[row] === 0 && s.nothing]}
            pointerEvents="box-none"
            onLayout={({ nativeEvent }) => { if (shows('controls')) tell(row, nativeEvent.layout.height); }}
          >
            <WatchControls id={item.id} own={own} oneRow={plan.oneRow} lead={fit.compassAway || fit.share === 'away' ? <>{contextFirst ? <ContextCompassButton item={item} lead /> : null}{fit.share === 'away' ? <ShareLead onPress={() => setSendSheetVisible(true)} /> : null}</> : undefined}>
              {item.place ? (
                <PlaceQuickActions
                  place={{
                    id: item.place.id,
                    name: item.place.name,
                    city: item.place.city ?? null,
                    lat: item.place.lat ?? null, lng: item.place.lng ?? null,
                  }}
                  sourceId={item.id}
                  variant="dark" onEvent={() => setEventSheetOpen(true)}
                />
              ) : null}
            </WatchControls>
          </View>
        </View>

        {/* ── Right action column ──────────────────────────────────────── */}
        <View style={[s.rightCol, rail.style]} onLayout={rail.onLayout} testID="watch-action-rail" pointerEvents="box-none">{contextFirst ? <ContextCompassButton item={item} /> : null}
          {/* Stamp button — traveling ink overlay launched from this position */}
          <View ref={stampGroupRef} style={s.heartGroup}>
            <Animated.View style={stampButtonStyle as any}>
              <ActionBtn
                icon={<StampIcon size={34} active={stampVisualIsStamped} color={stampVisualIsStamped ? color.signal : '#fff'} />} active={stampVisualIsStamped}
                count={contextFirst ? undefined : stampVisualCount}
                onPress={onStampPress}
                label={stampVisualIsStamped ? 'Unstamp' : 'Stamp'}
              />
            </Animated.View>
            {/* Stamp-it count — shown when at least one viewer has Stamp It'd */}
            {!contextFirst && (item.stampItCount ?? 0) > 0 ? (
              <View style={[s.stampRow, fit.countAway && s.away]} pointerEvents="none">
                <Zap size={11} color="#fff" fill="#fff" />
                <Text style={[railGlass.count, { fontSize: countPrint(formatCompactCount(item.stampItCount!), fontScale) }]}>{formatCompactCount(item.stampItCount!)}</Text>
              </View>
            ) : null}
          </View>

          <ActionBtn
            icon={<MessageCircle size={23} color="#fff" strokeWidth={2.1} />}
            count={contextFirst ? undefined : item.commentCount}
            onPress={onComment}
            label="Comment"
          />

          <ActionBtn
            icon={
              <Bookmark
                size={23}
                color={isSaved ? color.signal : '#fff'}
                fill={isSaved ? color.signal : 'transparent'}
                strokeWidth={2.1}
              />
            }
            active={isSaved}
            count={contextFirst ? undefined : item.saveCount}
            onPress={onSave}
            label={isSaved ? 'Unsave' : 'Save'}
          />

          {fit.share === 'away' ? null : <ActionBtn
            icon={<ShareGlyph size={22} color="#fff" strokeWidth={2.1} />}
            onPress={fit.share === 'one button' ? () => setSendSheetVisible(true) : handleShare}
            label="Share"
            busy={checkingShare}
          />}

          {fit.share !== 'two buttons' ? null : <ActionBtn
            icon={<Send size={21} color="#fff" strokeWidth={2.1} />}
            onPress={() => setSendSheetVisible(true)}
            label="Send to a chat"
          />}

          <ActionBtn
            icon={<Ellipsis size={24} color="#fff" strokeWidth={2.4} />}
            onPress={onMore}
            label="More options"
          />
        </View>
      </View>

      {cueWaits ? null : <WatchCue id={item.id} width={cueWidth} above={bottomPad + wordsHeight + space.sm} below={belowBars} paused={saysPaused && noteAt === 'above'} />}
      {/* Held here and not by its button: the buttons change their row when captions come in, and the sheet closed with them. */}
      {eventSheetOpen && item.place ? <AddToEventSheet visible place={{ id: item.place.id, name: item.place.name, city: item.place.city ?? null, lat: item.place.lat ?? null, lng: item.place.lng ?? null }} onClose={() => setEventSheetOpen(false)} /> : null}
      <ShareSheet
        visible={sendSheetVisible}
        postId={item.id}
        onClose={() => setSendSheetVisible(false)}
        onShareSuccess={(target) => {
          recordMediaShare(item.id, target === 'external' || target === 'copy_link' ? 'native' : 'telegraph').catch(() => {});
        }}
      />

    </View></WatchRoom.Provider>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

/** The shade starts at the words and has to reach the right edge of the picture, past the rail. The overlay clips the rest. */
const PAST_THE_RAIL = 160;
/** The round button of the tab stands 72 from the right edge, and a row of buttons ends 8 before it. */ const CLEAR_OF_THE_FAB = 48;

const s = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: space.lg,
  },
  // The words. They stand on the shade, not in a box: WordsShade is never thinner behind them than its first colour.
  leftCol: {
    flex: 1,
    gap: WORDS_GAP,
    paddingRight: space.lg,
  },
  /** A little into the picture: the turn needs the room, and it reads as stamped on. */
  verified: { marginLeft: 2, marginBottom: 2 },
  place: { alignSelf: 'flex-start', maxWidth: '100%', gap: 3 }, /** Between the last button of the words and the bar of the tabs. */ pausedBelow: { position: 'absolute', left: 0, top: '100%' },
  cityRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  city: { ...voice.button, color: brand.paper, flexShrink: 1 },
  creatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  // Sizing/shape come from <Avatar size>; this is the contrast ring only.
  avatarRing: {
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.85)',
  },
  creatorInfo: { flex: 1, gap: 1 },
  creatorSecond: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  creatorApart: { flexDirection: 'column', alignItems: 'flex-start', gap: 1 },
  usernameRoom: { flexShrink: 1, maxWidth: '100%' },
  creatorNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  displayName: {
    fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.35, flexShrink: 1,
    color: brand.paper,
  },
  username: {
    fontSize: 13, lineHeight: 17, letterSpacing: -0.1,
    color: color.onInkMute,
  },
  // Words, not a third button: the two round ones below are the only ones in this area.
  followBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  followBtnText: {
    fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.3,
    color: brand.paper,
  },
  /** A row that has nothing to draw takes no gap either. */
  nothing: { marginTop: -WORDS_GAP },
  away: { display: 'none' }, shareLead: { width: 44, paddingHorizontal: 0 },
  caption: {
    fontSize: 16, lineHeight: 22, letterSpacing: -0.2,
    color: brand.paper,
  },
  captionMore: {
    fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2,
    color: color.onInkMute,
  },
  hashtags: {
    fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15,
    color: color.onInkMute,
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%' },
  entityText: {
    fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, flexShrink: 1,
    color: brand.paper,
  },
  audioText: {
    fontSize: 14, lineHeight: 19, letterSpacing: -0.15, flexShrink: 1,
    color: color.onInkMute,
  },
  // Create button — top-right corner
  createBtn: {
    position: 'absolute',
    right: 16,
    minWidth: avatar.s36, minHeight: avatar.s36, paddingHorizontal: 9,
    borderRadius: 999,
    backgroundColor: 'rgba(20,20,22,0.62)', // census-media §31.12: was a 0.18 light wash (1.00:1 over a white frame)
    flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center',
    gap: 4,
  },
  createBtnText: {
    fontSize: 14, lineHeight: 18, letterSpacing: -0.2,
    color: '#fff',
    fontWeight: '800',
  },
  // The rail. It has no ground of its own: each button stands on its own glass (railGlass).
  rightCol: {
    alignItems: 'flex-end',
    gap: space.xl,
  },
  // Stamp action group (icon + stampItCount below)
  heartGroup: {
    alignItems: 'flex-end',
    gap: 4,
  },
  stampRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: 'rgba(20,20,22,0.62)',
  },
});

/** The name of the place and, under it, its city; or the hint that a tap shows more of it. */
function PlaceWords({ place, width, hint, opens }: { place: NonNullable<MediaFeedItem['place']>; width: number; hint?: string; opens?: boolean }) {
  const city = formatLocationLabel(place.name, place.city) === place.name ? null : place.city, { name, under, onUnder } = useContext(WatchRoom);
  return (
    <>
      <PlaceTitle name={place.name} width={width} room={name} />
      {under && (city || hint || opens) ? (
        <View style={s.cityRow} onLayout={onUnder}>
          {city ? <Text style={s.city} numberOfLines={1}>{city}</Text> : null}
          {hint ? <Text style={ctx.placeHint} numberOfLines={1}>{hint}</Text> : null}
          {opens ? <ChevronRight size={18} color={brand.paper} strokeWidth={2.6} /> : null}
        </View>
      ) : null}
    </>
  );
}

// ── census-media §34 (owner decision F2) — the context-first overlay ─────────
//
// Appended at the TAIL so no line the census cites moves. Rendered only while
// MEDIA_WATCH_CONTEXT_OVERLAY_ENABLED is on (seeded OFF by migration 3341,
// read through features/media/state/mediaSurfaceFlags.ts); off, the component
// above draws exactly today's rail and neither of these is mounted.
//
// ON, three things change and nothing else does:
//   1. Ask Compass LEADS the rail — the first control and the largest, handing
//      the media id to Compass exactly as the §15 action rail does (§32).
//   2. Stamp, comment and save keep their controls and lose their counts, and
//      the Stamp It count under the Stamp is not drawn (§46 minimal vanity
//      metrics; the counts stop dominating, MD215/MD408/MD424).
//   3. The left column opens on the PLACE, which opens that place's other
//      perspectives through the §14 entry context — the contextual viewer —
//      and falls back to the place screen when there is nothing to stage
//      (MD87: a Watch open routed through an entry context). The creator row
//      follows it, where it was.

function ContextCompassButton({ item, lead = false }: { item: MediaFeedItem; /** It leads the row of the place, because the rail has no room for it. */ lead?: boolean }) {
  const { compassAway } = useContext(WatchRoom), ask = () => {
    emitMediaNorthStar(mediaSignalRecorder, 'ask_compass', { mediaId: item.id, placeId: item.place?.id ?? null, entityKind: item.place?.id ? 'place' : 'media', surface: 'watch_overlay' });
    router.push({ pathname: '/(tabs)/ai', params: { mediaId: item.id, prefillMessage: ASK_COMPASS_DEFAULT_PROMPT } } as never);
  };
  return compassAway !== lead ? null : (
    <Pressable
      onPress={ask}
      style={lead ? ctx.compassLead : ctx.compassBtn}
      accessibilityRole="button"
      accessibilityLabel="Ask Compass about this"
      hitSlop={6}
      testID="watch-context-compass"
    >
      {lead ? <Compass size={19} color={color.ink} strokeWidth={2.4} /> : <Compass size={24} color={color.ink} strokeWidth={2.2} />}
      <Text style={lead ? ctx.compassLeadLabel : ctx.compassLabel}>Compass</Text>
    </Pressable>
  );
}

function ContextPlaceHeader({ item, width }: { item: MediaFeedItem; width: number }) {
  const place = item.place;
  if (!place) return null;
  const label = formatLocationLabel(place.name, place.city, ' · ');
  const placeId = place.id;
  const open = () => {
    if (!placeId) return;
    emitMediaSignal(mediaSignalRecorder, 'place_open', { mediaId: item.id, placeId, surface: 'watch_overlay' });
    emitMediaNorthStar(mediaSignalRecorder, 'show_on_map', { mediaId: item.id, placeId, entityKind: 'place', surface: 'watch_overlay' });
    const fallback = () => router.push(`/place/${placeId}` as never);
    // Only the tapped media's id is read (perspectiveOpeners → placeHandoff), so
    // the viewer opens on THIS perspective when the place's collection holds it.
    void openPlaceByIdPerspectives(placeId, { id: item.id } as unknown as MediaProjection)
      .then((opened) => { if (!opened) fallback(); })
      .catch(fallback);
  };
  const body = <PlaceWords place={place} width={width} hint={placeId ? "See this place's perspectives" : undefined} opens={!!placeId} />;
  return placeId ? (
    <Pressable
      onPress={open}
      style={s.place}
      accessibilityRole="link"
      accessibilityLabel={`See ${place.name}'s perspectives`} accessibilityValue={spokenValue(label !== place.name && place.city)}
      hitSlop={4}
      testID="watch-context-place"
    >
      {body}
    </Pressable>
  ) : (
    <View style={s.place} testID="watch-context-place">{body}</View>
  );
}

const ctx = StyleSheet.create({
  // Sits first in the rail and is the only one on white: an opaque ground, so its contrast does not depend on the frame.
  compassBtn: { alignItems: 'center', justifyContent: 'center', minWidth: 52, minHeight: 52, gap: 1, paddingTop: 9, paddingBottom: 8, paddingHorizontal: 10, borderRadius: 24, backgroundColor: brand.paper },
  compassLead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, paddingHorizontal: 13, borderRadius: 999, backgroundColor: brand.paper }, compassLeadLabel: { ...voice.button, fontSize: 15, color: brand.ink },
  compassLabel: { fontSize: 11, lineHeight: 14, letterSpacing: -0.25, color: brand.ink, fontWeight: '800' },
  placeHint: { fontSize: 14, lineHeight: 20, letterSpacing: -0.15, color: color.onInkMute, flexShrink: 1 },
});

// ── census-media §40.11 — the Watch rail's vertical budget ───────────────────
//
// The rail sat on the overlay's bottom row, 120 above the screen's bottom edge,
// and the Media tab's FAB (app/(tabs)/media.tsx `fab`: 16 above
// useLayoverAwareBottomInset(), avatar.s52 tall) floats over the same right
// edge, so "More options" was under the FAB and a tap on it created a post.
//
//   1. The rail's bottom edge now starts space.sm above the FAB's top edge (a
//      marginBottom on top of the row's bottomPad; the left column is unmoved).
//   2. The rail's top edge stays below the chrome over the feed: the overlay
//      header (getOverlayHeaderTotalHeight) and the mode selector under it (4
//      below the header, with a border of 1), plus space.sm. When the rail's
//      natural height would cross that line, its gaps shrink from space.xl
//      toward space.xs, and where even those do not fit a button finds another
//      place (railPlan): "Compass" lay over "Gems" on a screen of 320x568.
const WATCH_RAIL_FAB_CLEARANCE = 16 + avatar.s52 + space.sm;
/** Where the rail ends, and how high it may be. */
function useRailRoom(insetsTop: number, bottomPad: number) {
  const { height, fontScale } = useWindowDimensions(), railBottom = Math.max(bottomPad, useLayoverAwareBottomInset() + WATCH_RAIL_FAB_CLEARANCE);
  return { railBottom, fontScale, budget: height - railBottom - (getOverlayHeaderTotalHeight(insetsTop) + 4 + roamBars(fontScale).mode + 2 + space.sm) };
}
function useWatchRailPlan(insetsTop: number, bottomPad: number, contextFirst: boolean) {
  const { budget, fontScale } = useRailRoom(insetsTop, bottomPad);
  return railPlan(budget, contextFirst, fontScale);
}
function useWatchRailFit(insetsTop: number, bottomPad: number, contextFirst: boolean) {
  const { railBottom, budget } = useRailRoom(insetsTop, bottomPad), { gaps } = useWatchRailPlan(insetsTop, bottomPad, contextFirst);
  const [content, setContent] = useState<number | null>(null);
  const gap = content === null ? space.xl : watchRailGap(budget, content, gaps);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const measured = Math.round(e.nativeEvent.layout.height - gap * gaps);
    setContent((prev) => (prev === measured ? prev : measured));
  }, [gap, gaps]);
  return { style: { marginBottom: railBottom - bottomPad, gap }, onLayout };
}

/** The rail's gap: space.xl when the rail fits its budget, less when it would not, never under space.xs. */
export function watchRailGap(budget: number, content: number, gaps: number): number {
  return Math.max(space.xs, Math.min(space.xl, Math.floor((budget - content) / gaps)));
}
/** What the place and "Ask Compass" have to know of the room around them. Outside of the overlay there is as much as they like. */
const WatchRoom = createContext<{ name?: number; under: boolean; onUnder?: (e: LayoutChangeEvent) => void; compassAway: boolean }>({ under: true, compassAway: false });
const LOOK = { words: s.caption, more: s.captionMore };
/** "Share" among the buttons of the place, where not even one stands in the rail for it. It opens the sheet that has every way to share. Round and without its word, as in the rail: with it "Trip" stood out of sight, and nothing said that the row goes on. */
function ShareLead({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[watchLook.button, s.shareLead]} accessibilityRole="button" accessibilityLabel="Share" hitSlop={{ top: 6, bottom: 6 }}>
      <ShareGlyph size={20} color={brand.paper} strokeWidth={2.2} />
    </Pressable>
  );
}
/** In a browser the window is 0 high until it is measured. That is no low screen, and nothing gives way for it. */
const NOT_MEASURED = 844;
