/**
 * MediaViewer — full-screen edge-to-edge viewer for grid items.
 *
 * Wave C upgrades:
 *   - Horizontal FlatList pager — swipe left/right between all items that
 *     were loaded in the grid when the tile was tapped.
 *   - ViewerOverlay: author, caption, place, like/comment/save/share actions.
 *   - Like/save backed by useMediaLike + useMediaSave (optimistic, API-synced).
 *   - Full post data is lazy-fetched for the active and adjacent items so the
 *     overlay fills in progressively without blocking the transition.
 *   - Mute/unmute toggle for videos.
 *   - Falls back to a single-item view when opened via deep-link (no context).
 *
 * Web: CSS injection forces expo-av <video> to cover-fill with !important.
 */

import { RecordingStampBadge } from '../../src/features/capture-stamps/RecordingStamp.tsx';
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  View,
  StyleSheet,
  Pressable,
  useWindowDimensions,
  ActivityIndicator,
  Text,
  FlatList,
  Platform,
  type ViewToken,
} from 'react-native';
import { Avatar } from '../../src/components/ui/Avatar'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { CachedImage } from '../../src/components/CachedImage';
import { useLocalSearchParams, router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Video, ResizeMode } from 'expo-av';
import {
  X,
  MessageCircle,
  Bookmark,
  Volume2,
  VolumeX,
  ChevronLeft,
  Zap,
  Compass,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, voice } from '../../src/theme/brand.ts'; import { WordsShade } from '../../src/components/media/WordsShade.tsx'; import { PlaceTitle } from '../../src/components/media/PlaceTitle.tsx'; import { railGlass } from '../../src/components/media/railGlass.ts';
import { fetchMediaFeedItemById } from '../../src/services/mediaFeed.ts';
import { VerifiedLocationStamp } from '../../src/components/media/VerifiedLocationStamp.tsx';
import { useMediaSave } from '../../src/hooks/useMediaSave.ts';
import { SaveToCollectionSheet } from '../../src/components/SaveToCollectionSheet.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts'; import { useOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import { StampButton } from '../../src/components/stamps/StampButton.tsx';
import { recordMediaShare } from '../../src/services/mediaInteractions.ts'; import { spokenCount, UNREAD_COUNT_MARK, unreadCountLabel } from '../../src/lib/unreadCount.ts';
import { MediaCommentSheet } from '../../src/components/media/MediaCommentSheet.tsx'; import { ShareSheet } from '../../src/components/ShareSheet.tsx';
import {
  getViewerContext,
  clearViewerContext,
  type ViewerContextItem,
} from '../../src/lib/viewerContext.ts';
import { formatLocationLabel } from '../../src/lib/formatPlaceLabel.ts'; import { handleUnderName, primaryIdentityText, withoutHandleAsName } from '../../src/lib/displayIdentity.ts';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon.tsx';
import { color, space, avatar, dot} from '../../src/theme/tokens.ts';
import { useSession } from '../../src/context/SessionContext.tsx';
import { PlaceQuickActions } from '../../src/components/PlaceQuickActions.tsx';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx';
import { MediaActionRail } from '../../src/features/media/components/MediaActionRail.tsx';

// ── Web: force expo-av <video> to cover-fill ──────────────────────────────────
if (typeof document !== 'undefined') {
  const _s = document.createElement('style');
  _s.textContent =
    '[id^="mv-"] video{' +
    'position:absolute!important;inset:0!important;' +
    'width:100%!important;height:100%!important;object-fit:cover!important;}';
  document.head.appendChild(_s);
}

// ── Post data shape used in the viewer ───────────────────────────────────────

interface ViewerPost {
  id: string;
  mediaUrl: string | null;
  isVideo: boolean;
  posterUrl: string | null;
  caption: string;
  authorId: string | null;
  authorHandle: string | null;
  authorName: string | null;
  authorAvatarUrl: string | null;
  locationName: string | null;
  locationCity: string | null;
  likeCount: number | null; // census-media §47: a count or flag the server could not read is null, never 0/false
  commentCount: number | null;
  saveCount: number | null;
  likedByMe: boolean | null;
  savedByMe: boolean | null;
  /** Number of distinct viewers who stamped this post. From MediaFeedStats.stampItCount. */
  stampItCount: number | null;
}

function mapMediaFeedItem(item: import('../../src/types/media.ts').MediaFeedItem): ViewerPost {
  return {
    id: item.id,
    mediaUrl: item.videoUrl || null,
    isVideo: Boolean(item.videoUrl),
    posterUrl: item.posterUrl,
    caption: item.caption ?? '',
    authorId: item.creator.id,
    authorHandle: item.creator.username,
    authorName: item.creator.displayName,
    authorAvatarUrl: item.creator.avatarUrl,
    locationName: item.place?.name ?? null,
    locationCity: item.place?.city ?? null,
    likeCount: item.likeCount,
    commentCount: item.commentCount,
    saveCount: item.saveCount,
    likedByMe: item.likedByMe,
    savedByMe: item.savedByMe,
    stampItCount: item.stampItCount !== undefined ? item.stampItCount : 0, // absent (older server) = 0; null (unread) stays null
  };
}

// ── Count formatter ───────────────────────────────────────────────────────────

function fmtCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

// ── Viewer overlay ────────────────────────────────────────────────────────────

interface OverlayProps {
  post: ViewerPost | null;
  isSaved: boolean;
  saveCount: number | null;
  commentCount: number | null;
  isMuted: boolean;
  isVideo: boolean;
  onClose: () => void;
  onComment: () => void;
  onSave: () => void;
  onShare: () => void;
  onMuteToggle: () => void;
  /** True when the media was GPS-verified at the tagged place at upload time. */
  locationVerified?: boolean;
  /** Location name for the verified stamp — sourced from viewer context. */
  locationName?: string | null;
  /** True when the viewing user is the post's creator. */
  isOwner: boolean;
  /** Number of distinct viewers who stamped this post. Shown only to the creator. */
  stampItCount: number | null;
  /** Media v2 World shell (§15): show the action-rail entry when enabled. */
  showActions?: boolean;
  /** Opens the media action rail. */
  onActions?: () => void; /** The post could not be read: the page says so, nothing is loading. */ unread?: boolean; /** census-media §40: the screen draws page dots in their own slot under the columns; the columns rise by PAGE_DOTS_SLOT to leave it free. */ pageDots?: boolean;
}

function ViewerOverlay({
  post,
  isSaved,
  saveCount,
  commentCount,
  isMuted,
  isVideo,
  onClose,
  onComment,
  onSave,
  onShare,
  onMuteToggle,
  locationVerified,
  locationName,
  isOwner,
  stampItCount,
  showActions,
  onActions, pageDots, unread,
}: OverlayProps) {
  const insets = useSafeAreaInsets(), author = withoutHandleAsName({ name: post?.authorName, handle: post?.authorHandle });
  const { width: windowWidth } = useWindowDimensions();
  const [wordsWidth, setWordsWidth] = useState(Math.min(windowWidth, WORDS_COLUMN) - 2 * space.lg); // until it is measured
  const beside = Math.max(space.lg, (windowWidth - wordsWidth) / 2); // the shade goes to both edges of the window
  const under = overlayBaseline(insets.bottom) + (pageDots ? PAGE_DOTS_SLOT : 0);
  const place = post?.locationName ? formatLocationLabel(post.locationName, post.locationCity, ' · ') : null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {/* ── Top bar: close + mute ────────────────────────────────────── */}
      <View style={[ov.topBar, { paddingTop: insets.top + 8 }]}>
        <Pressable
          style={ov.iconBtn}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={8}
        >
          <ChevronLeft size={25} color="#fff" strokeWidth={2.4} />
        </Pressable>

        {isVideo ? (
          <Pressable
            style={ov.iconBtn}
            onPress={onMuteToggle}
            accessibilityRole="button"
            accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}
            hitSlop={8}
          >
            {isMuted
              ? <VolumeX size={21} color="#fff" strokeWidth={2.2} />
              : <Volume2 size={21} color="#fff" strokeWidth={2.2} />}
          </Pressable>
        ) : null}
      </View>

      {/* ── Bottom area: author + actions ────────────────────────────── */}
      <View
        style={[ov.bottom, { paddingBottom: under }]}
        pointerEvents="box-none" testID="viewer-overlay-bottom"
      >
        {/* One block on one shade: the place, who and what, then the actions in a row below, so that nothing stands on the picture itself */}
        <View style={ov.words} pointerEvents="box-none" onLayout={(e) => setWordsWidth(e.nativeEvent.layout.width)}>
          <WordsShade left={beside} right={beside} under={under} fade={130} />
          {isVideo && post && <RecordingStampBadge targetType="post" targetId={post.id} />}
          {post ? (
            <>
              {/* Verified location stamp */}
              {locationVerified && locationName ? (
                <VerifiedLocationStamp locationName={locationName} style={ov.verified} />
              ) : null}

              {/* The place */}
              {post.locationName ? (
                <View style={ov.place} pointerEvents="none" accessible accessibilityLabel={place ?? undefined}>
                  <PlaceTitle name={post.locationName} width={wordsWidth} />
                  {post.locationCity && place !== post.locationName ? <Text style={ov.city} numberOfLines={1}>{post.locationCity}</Text> : null}
                </View>
              ) : null}

              {/* Author row */}
              {post.authorHandle ? (
                <Pressable accessibilityRole={post.authorHandle ? 'button' : undefined}
                  style={ov.authorRow}
                  onPress={() => {
                    if (post.authorHandle) {
                      router.push(`/u/${post.authorHandle}` as any);
                    }
                  }}
                  hitSlop={4}
                >
                  <Avatar
                    uri={post.authorAvatarUrl}
                    name={primaryIdentityText(author)}
                    size={44}
                    style={ov.avatarRing}
                  />
                  <View style={ov.authorWords}>
                    {handleUnderName(author) ? (
                      <Text style={ov.authorName} numberOfLines={1}>{primaryIdentityText(author)}</Text>
                    ) : null}
                    <Text style={ov.authorHandle} numberOfLines={1}>
                      @{post.authorHandle}
                    </Text>
                  </View>
                </Pressable>
              ) : null}

              {/* Caption */}
              {post.caption ? (
                <Text style={ov.caption} numberOfLines={3}>{post.caption}</Text>
              ) : null}

              {/* Quick actions — shown when a location is tagged */}
              {post.locationName ? (
                <PlaceQuickActions
                  place={{
                    name: post.locationName,
                    city: post.locationCity ?? null,
                  }}
                  sourceId={post.id}
                  variant="dark"
                />
              ) : null}
            </>
          ) : unread ? null : (
            /* Loading shimmer */
            <View style={ov.loadingRow}>
              <ActivityIndicator accessible accessibilityLabel="Loading" size="small" color={brand.paper} />
            </View>
          )}

        {/* The actions, each on its own dark glass */}
        <View style={ov.actions}>
          {/* Stamp — key forces remount when the active post changes so stamp state resets */}
          {post ? (
            <StampButton
              key={post.id}
              entityType="media"
              entityId={post.id}
              initialCount={post.likeCount}
              initialIsStamped={post.likedByMe === true}
              iconSize={34} tone="onDark"
              style={[railGlass.button, railGlass.buttonOn, ov.stamp]}
            />
          ) : null}

          {/* Comment */}
          <Pressable style={({ pressed }) => [railGlass.button, commentCount !== 0 && railGlass.counted, pressed && ov.pressed]} onPress={onComment} hitSlop={4} accessibilityRole="button" accessibilityLabel="Comment" accessibilityValue={spokenValue(spokenCount(commentCount))}>
            <MessageCircle size={23} color="#fff" strokeWidth={2.1} />
            {commentCount === null ? <Text style={railGlass.count} accessibilityLabel={unreadCountLabel('Comment')}>{UNREAD_COUNT_MARK}</Text> : commentCount > 0 ? <Text style={railGlass.count}>{fmtCount(commentCount)}</Text> : null}
          </Pressable>

          {/* Save */}
          <Pressable style={({ pressed }) => [railGlass.button, isSaved && railGlass.buttonOn, saveCount !== 0 && railGlass.counted, pressed && ov.pressed]} onPress={onSave} hitSlop={4} accessibilityRole="button" accessibilityLabel={isSaved ? 'Unsave' : 'Save'} accessibilityValue={spokenValue(spokenCount(saveCount))}>
            <Bookmark size={23} color={isSaved ? color.signal : '#fff'} fill={isSaved ? color.signal : 'transparent'} strokeWidth={2.1} />
            {saveCount === null ? <Text style={railGlass.count} accessibilityLabel={unreadCountLabel('Save')}>{UNREAD_COUNT_MARK}</Text> : saveCount > 0 ? <Text style={railGlass.count}>{fmtCount(saveCount)}</Text> : null}
          </Pressable>

          {/* Stamp count — creator-only analytics signal */}
          {isOwner && stampItCount !== null && stampItCount > 0 ? ( /* unread (§47): the creator-only vanity count is not drawn, as at 0 */
            <View style={[railGlass.button, railGlass.counted]} pointerEvents="none" accessibilityLabel={`${stampItCount} stamps`}>
              <Zap size={19} color="#fff" fill="#fff" strokeWidth={2.1} />
              <Text style={railGlass.count}>{fmtCount(stampItCount)}</Text>
            </View>
          ) : null}

          {/* Share */}
          <Pressable style={({ pressed }) => [railGlass.button, pressed && ov.pressed]} onPress={onShare} hitSlop={4} accessibilityRole="button" accessibilityLabel="Share this media">
            <PortavaShareIcon size={30} color="#fff" />
          </Pressable>

          {/* Media v2 action rail entry — additive, only when the World shell is on */}
          {showActions && onActions ? (
            <Pressable style={({ pressed }) => [railGlass.button, pressed && ov.pressed]} onPress={onActions} hitSlop={4} accessibilityRole="button" accessibilityLabel="More actions">
              <Compass size={23} color="#fff" strokeWidth={2.1} />
            </Pressable>
          ) : null}
        </View>
        </View>
      </View>
    </View>
  );
}

/** In a wide browser window the words stand in the middle column, as on every page, and below the picture. */
const WORDS_COLUMN = 720;

const ov = StyleSheet.create({
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    zIndex: 10,
  },
  iconBtn: {
    width: avatar.s46, height: avatar.s46,
    borderRadius: avatar.s46 / 2,
    backgroundColor: 'rgba(17,17,15,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.lg,
  },
  // The words stand on the shade, not in a box: WordsShade is never thinner behind them than its first colour.
  words: { gap: 12, width: '100%', maxWidth: WORDS_COLUMN - 2 * space.lg, alignSelf: 'center' },
  /** A little into the picture: the turn needs the room, and it reads as stamped on. */
  verified: { marginLeft: 2, marginBottom: 2 },
  place: { gap: 3 },
  city: { ...voice.button, color: brand.paper },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  authorWords: { flexShrink: 1 },
  // Sizing/shape come from <Avatar size>; this is the contrast ring only.
  avatarRing: {
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.85)',
  },
  authorName: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.paper },
  authorHandle: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1, color: color.onInkMute },
  caption: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  loadingRow: {
    height: 36,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  // The glass is hardly seen on the shade: it is the icons that stand in line with the words.
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 2, marginLeft: -11 },
  /** The drawing of the stamp brings room of its own. */
  stamp: { paddingLeft: 5, paddingRight: 8 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});

// ── Per-page media renderer ───────────────────────────────────────────────────

interface ViewerPageProps {
  item: ViewerContextItem;
  isActive: boolean;
  isMuted: boolean;
  postData: ViewerPost | null; unread?: UnreadPost; onRetry?: () => void;
}

function ViewerPage({ item, isActive, isMuted, postData, unread, onRetry }: ViewerPageProps) {
  const page = useWindowDimensions(), size = { width: page.width, height: page.height };
  const videoRef = useRef<InstanceType<typeof Video>>(null); const inFront = useOnScreen(); // under a page that was opened from here it waits, without a sound, where it is
  const [showPoster, setShowPoster] = useState(true);

  // Autoplay/pause based on active state
  useEffect(() => {
    if (item.mediaType !== 'video') return;
    if (isActive) {
      (inFront ? videoRef.current?.playAsync() : videoRef.current?.pauseAsync())?.catch(() => {});
    } else {
      videoRef.current?.pauseAsync().catch(() => {});
      videoRef.current?.setPositionAsync(0).catch(() => {});
      setShowPoster(true);
    }
  }, [isActive, inFront, item.mediaType]);

  // Media URL: from full post data when available, thumbnail for images
  const mediaUrl = postData?.mediaUrl
    ?? (item.mediaType === 'image' ? (item.thumbnailUrl ?? item.posterUrl) : null);
  const posterUrl = ((p: string | null | undefined) => (isVideoRef(p) ? derivedVideoPosterRef(p) : p ?? null))(postData?.posterUrl ?? item.posterUrl ?? item.thumbnailUrl); // 2026-10-24: a video file is never drawn as its own poster
  const isVideo = postData?.isVideo === true || item.mediaType === 'video' || isVideoRef(mediaUrl); const { resolved, sources } = useHydratedMedia(isVideo ? [mediaUrl] : []), film = playbackUriState(mediaUrl, resolved); /* a private film is signed first, and only the signed address reaches the player */ // 2026-10-24: any of the three says video — the full post's flag, the opening item's type, or a video FILE about to be shown (was: postData's flag alone whenever postData existed, so a .mov could reach <CachedImage>)

  return (
    <View
      style={[pg.screen, size]}
      nativeID={`mv-${item.id}`}
    >
      {!mediaUrl && postData && posterUrl ? <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" fallbackBg={color.ink} /> : !mediaUrl ? (
        /* Still fetching, or it could not be read */
        <View style={pg.loadingWrap}>
          {posterUrl ? (
            <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" fallbackBg={color.ink} />
          ) : null}
          {unread || postData ? <UnreadNote reason={unread ?? 'gone'} onRetry={onRetry} /> : <View style={tailStyles.spinnerBadge}><ActivityIndicator size="large" color={color.onInk} /></View>}
        </View>
      ) : isVideo && film.state !== 'ready' ? (<View style={pg.loadingWrap} testID={film.state === 'resolving' ? 'mv-video-resolving' : 'mv-video-unloadable'}>{posterUrl ? <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" fallbackBg={color.ink} /> : null}{film.state === 'resolving' ? <View style={tailStyles.spinnerBadge}><ActivityIndicator size="large" color={color.onInk} /></View> : null}</View>) : isVideo && film.state === 'ready' ? (
        <>
          <Video
            ref={videoRef}
            source={hydratedMediaSource(film.uri, sources) ?? undefined}
            style={[pg.video, size]}
            resizeMode={ResizeMode.CONTAIN}
            shouldPlay={isActive && inFront}
            isLooping
            isMuted={isMuted}
            useNativeControls={false}
            onPlaybackStatusUpdate={(status) => {
              if (status.isLoaded && !status.isBuffering && showPoster) {
                setShowPoster(false);
              }
            }}
          />
          {/* Poster until first frame renders */}
          {showPoster && posterUrl && Platform.OS !== 'web' ? (
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" fallbackBg={color.ink} />
            </View>
          ) : null}
        </>
      ) : (
        <CachedImage source={{ uri: mediaUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" fallbackBg={color.ink} />
      )}
    </View>
  );
}

const pg = StyleSheet.create({
  screen: {
    backgroundColor: color.ink,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  loadingWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  video: {
    position: 'absolute',
    top: 0,
    left: 0,
  },
});

// ── Main MediaViewer ──────────────────────────────────────────────────────────

export default function MediaViewer() {
  const scope = usePrivateSurfaceKey();
  return <MediaViewerForSession key={scope} />;
}

function MediaViewerForSession() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const currentUserId = session?.userId ?? undefined;
  const { isEnabled } = useFeatureFlags();
  // Media v2 World shell (§15): the action rail is ADDITIVE and only appears
  // when the World shell flag is on — the existing viewer is untouched otherwise.
  const worldShellEnabled = isEnabled('MEDIA_WORLD_SHELL_ENABLED');
  const [actionsOpen, setActionsOpen] = useState(false);

  // Accept only the tapped destination for this audience. A previous viewer
  // retiring later must not clear a newer pending navigation.
  const [context] = useState(() => getViewerContext(id ?? ''));
  const [items] = useState<ViewerContextItem[]>(() => context.items.length ? context.items : id ? [{
    id, posterUrl: null, thumbnailUrl: null, mediaType: 'video',
  }] : []);
  const initialIndex = context.initialIndex;
  useEffect(() => { clearViewerContext(context); }, [context]);

  // ── Active index tracking ──────────────────────────────────────────────────
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const flatListRef = useRef<FlatList<ViewerContextItem>>(null);
  const { width: pageWidth } = useWindowDimensions(), laidAt = useRef(pageWidth);
  // Hoisted above the early returns below so hook order stays stable across
  // renders. useRef(fn).current intentionally pins the first callback identity,
  // which FlatList requires of onViewableItemsChanged.
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    if (viewableItems.length > 0) {
      setActiveIndex(viewableItems[0].index ?? 0);
    }
  }).current;

  useEffect(() => {
    if (initialIndex > 0 && flatListRef.current) {
      setTimeout(() => {
        flatListRef.current?.scrollToIndex({ index: initialIndex, animated: false });
      }, 50);
    }
  }, [initialIndex]);

  // A browser window of another width moves every page: stay on the one that is open.
  useEffect(() => {
    if (laidAt.current === pageWidth) return;
    laidAt.current = pageWidth;
    flatListRef.current?.scrollToOffset({ offset: pageWidth * activeIndex, animated: false });
  }, [pageWidth, activeIndex]);

  // ── Save hook ──────────────────────────────────────────────────────────────
  const saveHook = useMediaSave();

  // ── Mute state — shared with WatchFeedList via AsyncStorage ───────────────
  const MUTE_KEY = 'media:muted';
  const [isMuted, setIsMuted] = useState(false);

  // Load persisted mute preference on mount (same key as WatchFeedList).
  useEffect(() => {
    AsyncStorage.getItem(MUTE_KEY).then((val) => {
      if (val !== null) setIsMuted(val === 'true');
    }).catch(() => {});
  }, []);

  // ── Full post data per item ────────────────────────────────────────────────
  const [postDataMap, setPostDataMap] = useState<Record<string, ViewerPost>>({}); const [unreadMap, setUnreadMap] = useState<Record<string, UnreadPost | undefined>>({});
  const fetchingRef = useRef(new Set<string>());

  const fetchItem = useCallback(
    (item: ViewerContextItem) => {
      if (!item || fetchingRef.current.has(item.id) || postDataMap[item.id]) return;
      fetchingRef.current.add(item.id);

      fetchMediaFeedItemById(item.id)
        .then((result) => {
          if (result.ok && result.data) {
            const vp = mapMediaFeedItem(result.data);
            setPostDataMap((prev) => ({ ...prev, [item.id]: vp }));
            // Seed save state from server data; stamp state is managed by StampButton
            saveHook.seed([{ id: item.id, savedByMe: vp.savedByMe }]);
          } else setUnreadMap((prev) => ({ ...prev, [item.id]: result.errorKind === 'not_found' ? 'gone' : 'failed' }));
        })
        .catch(() => { setUnreadMap((prev) => ({ ...prev, [item.id]: 'failed' })); })
        .finally(() => { fetchingRef.current.delete(item.id); });
    },
    [postDataMap, saveHook],
  );

  // Fetch active item and its immediate neighbours
  useEffect(() => {
    const toFetch = [activeIndex - 1, activeIndex, activeIndex + 1].filter(
      (i) => i >= 0 && i < items.length,
    );
    for (const i of toFetch) {
      fetchItem(items[i]);
    }
  }, [activeIndex, items]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Comment sheet ──────────────────────────────────────────────────────────
  const [commentItemId, setCommentItemId] = useState<string | null>(null);
  const [saveItemId, setSaveItemId] = useState<string | null>(null);
  const [shareItemId, setShareItemId] = useState<string | null>(null); // stays set, so that the sheet can close in its own time
  const [shareOpen, setShareOpen] = useState(false);

  // ── Handlers ───────────────────────────────────────────────────────────────

  const handleSave = useCallback(() => {
    const item = items[activeIndex];
    if (item) setSaveItemId(item.id);
  }, [activeIndex, items]);

  const handleComment = useCallback(() => {
    const item = items[activeIndex];
    if (item) setCommentItemId(item.id);
  }, [activeIndex, items]);

  const handleShare = useCallback(() => { const item = items[activeIndex]; if (item) { setShareItemId(item.id); setShareOpen(true); } }, [activeIndex, items]);

  const handleMuteToggle = useCallback(() => {
    setIsMuted((m) => {
      const next = !m;
      AsyncStorage.setItem(MUTE_KEY, String(next)).catch(() => {});
      return next;
    });
  }, []);

  const handleClose = useCallback(() => {
    returnToPreviousScreen('/(tabs)/media');
  }, []);

  // ── Render ─────────────────────────────────────────────────────────────────

  if (items.length === 0) {
    return (
      <View style={ms.screen}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel="Close media viewer"
          style={[ms.closeBtn, { top: insets.top + 12 }]}
          onPress={handleClose}
          hitSlop={8}
        >
          <View style={ms.closeBtnInner}>
            <X size={22} color={color.onInk} strokeWidth={2.4} />
          </View>
        </Pressable>
        <Text style={ms.errText}>Media not available</Text>
      </View>
    );
  }

  const activeItem = items[activeIndex];
  const activePost = activeItem ? postDataMap[activeItem.id] ?? null : null;

  // Counts — save is optimistic via hook; stamp is managed by StampButton itself
  const activeIsSaved      = activeItem ? (saveHook.savedSet[activeItem.id] ?? activePost?.savedByMe ?? false) : false;
  const activeSaveCount    = activePost ? activePost.saveCount : 0; // null (unread, §47) stays null: drawn as the mark
  const activeCommentCount = activePost ? activePost.commentCount : 0;
  const activeStampItCount = activePost ? activePost.stampItCount : 0;
  const activeIsOwner      = Boolean(activePost && currentUserId && activePost.authorId === currentUserId);

  return (
    <View style={ms.screen}><FrontStatusBar style="light" />
      {/* ── Horizontal pager ──────────────────────────────────────── */}
      <FlatList<ViewerContextItem>
        ref={flatListRef}
        data={items}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        decelerationRate="fast"
        snapToInterval={pageWidth}
        snapToAlignment="center"
        initialScrollIndex={initialIndex}
        getItemLayout={(_, index) => ({
          length: pageWidth,
          offset: pageWidth * index,
          index,
        })}
        keyExtractor={(item) => item.id}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        windowSize={3}
        maxToRenderPerBatch={2}
        initialNumToRender={2}
        renderItem={({ item, index }) => (
          <ViewerPage
            item={item}
            isActive={index === activeIndex}
            isMuted={isMuted}
            postData={postDataMap[item.id] ?? null} unread={unreadMap[item.id]} onRetry={() => { setUnreadMap((prev) => ({ ...prev, [item.id]: undefined })); fetchItem(item); }}
          />
        )}
      />

      {/* ── Overlay (always on top) ───────────────────────────────── */}
      <ViewerOverlay
        post={activePost}
        isSaved={activeIsSaved}
        saveCount={activeSaveCount}
        commentCount={activeCommentCount}
        isMuted={isMuted}
        isVideo={(activeItem?.mediaType === 'video' && activePost?.isVideo !== false) || activePost?.isVideo === true || isVideoRef(activePost?.mediaUrl ?? activeItem?.thumbnailUrl)}
        onClose={handleClose}
        onComment={handleComment}
        onSave={handleSave}
        onShare={handleShare}
        onMuteToggle={handleMuteToggle}
        locationVerified={activeItem?.locationVerified}
        locationName={activeItem?.locationName}
        isOwner={activeIsOwner}
        stampItCount={activeStampItCount}
        showActions={worldShellEnabled}
        onActions={() => setActionsOpen(true)} pageDots={items.length > 1} unread={Boolean(activeItem && !activePost && unreadMap[activeItem.id])}
      />

      {/* ── Comment sheet ─────────────────────────────────────────── */}
      {saveItemId ? <SaveToCollectionSheet
        key={saveItemId}
        visible entityType="post" entityId={saveItemId}
        onStatusRead={saved => saveHook.setSaved(saveItemId, saved)}
        onSaved={() => saveHook.setSaved(saveItemId, true)}
        onUnsaved={() => saveHook.setSaved(saveItemId, false)}
        onClose={() => setSaveItemId(null)}
      /> : null}
      {shareItemId ? <ShareSheet key={`share-${shareItemId}`} visible={shareOpen} postId={shareItemId} onClose={() => setShareOpen(false)}
        onShareSuccess={(target) => { recordMediaShare(shareItemId, target === 'external' || target === 'copy_link' ? 'native' : 'telegraph').catch(() => {}); }} /> : null}
      <MediaCommentSheet
        mediaId={commentItemId}
        visible={commentItemId !== null}
        onClose={() => setCommentItemId(null)}
      />

      {/* ── Media v2 action rail (§15) — additive, World-shell-gated ── */}
      {worldShellEnabled ? (
        <MediaActionRail
          mediaId={activeItem?.id ?? null}
          visible={actionsOpen}
          onClose={() => setActionsOpen(false)}
          onSavedChange={saveHook.setSaved}
        />
      ) : null}

      {/* Page indicator dots (only when multiple items) */}
      {items.length > 1 ? (
        <View
          style={[ms.dots, { bottom: overlayBaseline(insets.bottom) /* census-media §40: the columns' old baseline, now the dots' slot; was Math.max(insets.bottom + 80, 90), over the left column's last lines */ }]}
          pointerEvents="none" testID="viewer-page-dots"
        >
          <View style={tailStyles.dotsPill}>{items.map((_, i) => (
            <View
              key={i}
              style={[ms.dot, i === activeIndex && ms.dotActive, pageDotWindow(i, activeIndex, items.length)]}
            />
          ))}</View>
        </View>
      ) : null}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const ms = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: color.ink,
  },
  closeBtn: {
    position: 'absolute',
    left: 16,
    zIndex: 20,
  },
  closeBtnInner: {
    width: avatar.s46, height: avatar.s46,
    borderRadius: avatar.s46 / 2,
    backgroundColor: brand.dark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errText: {
    ...voice.section, color: brand.paper,
    marginTop: '45%', marginHorizontal: 20,
  },
  dots: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 5,
  },
  dot: {
    width: dot.s5,
    height: dot.s5,
    borderRadius: dot.s5 / 2,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  dotActive: {
    backgroundColor: '#fff',
    width: 14,
    borderRadius: 2.5,
  },
});

// census-media §31.13 — two badges, appended at the tail so no cited line moves.
// The page spinner sat straight on the poster: 1.00:1 over a poster its own
// colour. 0.47 is the least ink alpha at which onInk clears 3:1 over any frame.
// The page dots sat straight on the frame. 0.87 is the least alpha at which
// the inactive dot (white at 0.35) clears 3:1 over any frame; the active dot
// is also 14 px wide against 5, so the page does not rest on colour alone.
const tailStyles = StyleSheet.create({
  spinnerBadge: { padding: 10, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.47)' },
  dotsPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.87)' },
});

// census-media §40 — the page dots get a slot of their own. The pill sat at
// max(insets.bottom + 80, 90), over the left column's last lines, and once it
// had its 0.87 backing it hid a caption line (H8, lane S). Now the dots sit on
// the columns' old baseline and, when they show, the columns rise by the
// pill's height (2 × its paddingVertical 6, plus one dot) and a gap, so neither
// covers the other whatever the left column holds. Pinned by
// __tests__/pageDots.layout.component.test.tsx.
const PAGE_DOTS_SLOT = 2 * 6 + dot.s5 + space.sm;
function overlayBaseline(insetBottom: number): number {
  return Math.max(insetBottom + 16, 24);
}

// census-media §40.13 — at most PAGE_DOTS_MAX dots. The pill is 10 px wider
// per item (a 5 px dot and a 5 px gap), so with the Grid's whole loaded feed as
// pages it outgrew the left column at ~28 items and the screen at ~36. Up to
// PAGE_DOTS_MAX items nothing changes. Beyond that the dots are a window of
// PAGE_DOTS_MAX around the current page (it sits in the middle once it can),
// and a window edge that has more pages beyond it draws its dot at 3 px instead
// of 5. The current page keeps its 14 px white dot. The widest pill is
// 9 × 10 + 20 = 110 px, under any left column (the column is the screen less
// 93 px: 227 px on a 320 px screen).
const PAGE_DOTS_MAX = 9;
const PAGE_DOT_HIDDEN = { display: 'none' } as const;
const PAGE_DOT_EDGE = { width: 3, height: 3, borderRadius: 1.5 } as const;
function pageDotWindow(i: number, active: number, count: number) {
  if (count <= PAGE_DOTS_MAX) return null;
  const start = Math.max(0, Math.min(active - Math.floor(PAGE_DOTS_MAX / 2), count - PAGE_DOTS_MAX));
  const end = start + PAGE_DOTS_MAX; // exclusive
  if (i < start || i >= end) return PAGE_DOT_HIDDEN;
  if ((i === start && start > 0) || (i === end - 1 && end < count)) return PAGE_DOT_EDGE;
  return null;
}
import { isVideoRef, derivedVideoPosterRef } from '../../src/lib/media/videoPosterRef.ts'; import { playbackUriState } from '../../src/services/playbackUri.ts'; import { useHydratedMedia } from '../../src/services/mediaUrl.ts'; import { hydratedMediaSource } from '../../src/services/mediaRequestSource.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts'; // 2026-10-24 video playback: the one ref rule

// A post that could not be read: said on the page, with a way to try again, instead of a spinner that never ends.
type UnreadPost = 'gone' | 'failed';
function UnreadNote({ reason, onRetry }: { reason: UnreadPost; onRetry?: () => void }) {
  return (
    <View style={noteStyles.box} testID="mv-unread">
      <Text style={noteStyles.text}>{reason === 'gone' ? 'This is not available.' : 'This could not be loaded.'}</Text>
      {reason === 'failed' && onRetry ? (
        <Pressable onPress={onRetry} style={({ pressed }) => [noteStyles.again, pressed && { opacity: 0.85, transform: [{ scale: 0.975 }] }]} hitSlop={8} accessibilityRole="button" accessibilityLabel="Try again">
          <Text style={noteStyles.retry}>Try again</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
const noteStyles = StyleSheet.create({
  box: { alignItems: 'center', gap: space.lg, marginHorizontal: space.xl, paddingHorizontal: space.xl, paddingVertical: space.xl, borderRadius: 28, backgroundColor: 'rgba(17,17,15,0.87)' },
  text: { ...voice.card, color: color.onInk, textAlign: 'center' },
  again: { minHeight: 52, borderRadius: 26, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl, paddingVertical: space.md },
  retry: { ...voice.button, color: brand.ink },
});
