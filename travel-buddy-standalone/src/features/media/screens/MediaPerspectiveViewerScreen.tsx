/**
 * MediaPerspectiveViewerScreen — the §14 CONTEXTUAL media viewer.
 *
 * This is NOT a TikTok-style vertical stranger-video feed (§46.2). It opens on
 * the perspective the user tapped and lets them move between the OTHER
 * perspectives of the SAME entity — the collection is scoped to the entry
 * context (a Place's other perspectives when opened from a Place, etc.), never a
 * global engagement-ranked feed. Each frame shows, per §14:
 *   ←                                             •••
 *   [Entrance] [Rooftop] [Street] [Club]      the related perspectives
 *   [            MEDIA (poster — no autoplay)            ]
 *   An Thuong                                   Stamp
 *   Perspective: Street · 4 min ago
 *   "It's filling up fast."
 *   Maya (verified)  · Trusted nightlife contributor
 *   View Place   Ask Compass
 *
 * It reuses IntelligenceStrip (evidence class + freshness + perspective label)
 * and StampButton; it never plays full-screen stranger video on open (§46.2) —
 * video renders its poster with a play affordance. It degrades cleanly (§33/§39):
 * an empty / missing collection shows a clean empty state and never throws.
 *
 * Additive: the existing generic media viewer (app/media-viewer/[id]) and the
 * media tab are untouched; this is a separate, shell-only surface.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COMPASS_UNAVAILABLE_NOTICE, createPressGuard, mediaCompassHandoff, type MediaCompassHandoff } from '../state/compassHandoff.ts';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  FlatList,
  useWindowDimensions,
  type ViewToken,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Video, ResizeMode, type AVPlaybackStatus } from 'expo-av';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ChevronLeft,
  MoreHorizontal,
  Play,
  Pause,
  MapPin,
  Compass,
  BadgeCheck,
  Volume2,
  VolumeX,
  Captions,
  RotateCcw,
  Rewind,
  FastForward,
} from 'lucide-react-native';

import { color, radius, avatar } from '../../../theme/tokens.ts';
import { displayText, voice } from '../../../theme/brand.ts';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { useHydratedMedia } from '../../../services/mediaUrl.ts'; import { useOnScreen } from '../../../hooks/useIsOnScreen.ts';
import { hydratedMediaSource } from '../../../services/mediaRequestSource.ts';
import { Avatar } from '../../../components/ui/Avatar.tsx';
import { StampButton } from '../../../components/stamps/StampButton.tsx';

import { IntelligenceStrip } from '../components/IntelligenceStrip.tsx';
import { ContributorTrustChips } from '../components/ContributorTrustChips.tsx';
import { LensStateView } from '../components/LensStateView.tsx';
import { COLUMN, EDGE, RoundIcon, WorldAction, WorldChip, kit, nameSize } from '../components/worldKit.tsx';
import type { MediaProjection } from '../types/media.ts';
import type {
  BuildPerspectiveCollectionInput,
  PerspectiveCollection,
} from '../state/perspectiveViewer.ts';
import {
  buildPerspectiveCollection,
  isEmptyCollection,
  clampIndex,
  initialIndexForMedia,
  activeGroupKeyAt,
  groupLabelFor,
  firstIndexOfGroup,
  relatedPerspectives, canonicalPlaceIdFor,
} from '../state/perspectiveViewer.ts';
import { relativeAgeLabel } from '../state/freshness.ts'; import { MediaContextSheet } from '../components/MediaContextSheet.tsx'; // §7 (census-media §19) — on this line so nothing below moves

/** The part of the screen under the picture. The words take at least this much, and more where they need it. */
const FLOOR = 0.34;

export interface MediaPerspectiveViewerScreenProps {
  /** Raw entry-context inputs (kind, entity, groups, media). Null → empty state. */
  input: BuildPerspectiveCollectionInput | null;
  /** The tapped media id; the viewer opens on it (falls back to the first). */
  initialMediaId: string | null;
  onClose: () => void;
  /** §14 "View Place" — open the entity's place screen (when a place id is known). */
  onViewPlace?: (placeId: string) => void;
  /** §14 "Ask Compass" — hand the entity to Compass. */
  onAskCompass?: (entityId: string | null) => void;
  /** Preferred over onAskCompass: the photo ON SCREEN at tap time, with a neutral prompt. */
  onCompassHandoff?: (handoff: MediaCompassHandoff) => void; /** §7 context sheet links (census-media §19, MD314). */ onNavigate?: (href: string) => void;
}

export function MediaPerspectiveViewerScreen({
  input,
  initialMediaId,
  onClose,
  onViewPlace,
  onAskCompass, onCompassHandoff, onNavigate,
}: MediaPerspectiveViewerScreenProps) {
  const insets = useSafeAreaInsets();
  // The page is narrower than the window wherever the navigation stands beside it, and a page of the pager is as wide as the page.
  const window = useWindowDimensions();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const width = size?.width || window.width, height = size?.height || window.height;
  /** How high the words stand, so that the controls of a video stand above them. */
  const [foot, setFoot] = useState(0);
  const floor = Math.round(height * FLOOR);

  // Build the entry-context collection once (pure; never throws on partial data).
  const collection = useMemo<PerspectiveCollection | null>(
    () => (input ? buildPerspectiveCollection(input) : null),
    [input],
  );

  const empty = isEmptyCollection(collection); const [contextOpen, setContextOpen] = useState(false);

  const [activeIndex, setActiveIndex] = useState(() =>
    collection ? initialIndexForMedia(collection, initialMediaId) : 0,
  );

  const listRef = useRef<FlatList<MediaProjection>>(null);
  // Pinned identity — FlatList requires onViewableItemsChanged to be stable.
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    if (viewableItems.length > 0) setActiveIndex(viewableItems[0].index ?? 0);
  }).current;

  const jumpToIndex = useCallback((index: number) => {
    setActiveIndex(index);
    // Best-effort — the viewable-items callback keeps activeIndex authoritative.
    try {
      listRef.current?.scrollToIndex({ index, animated: true });
    } catch {
      /* index momentarily out of range during layout — ignore */
    }
  }, []);

  const at = useRef(activeIndex);
  at.current = activeIndex;
  // Another width moves every page of the pager: stay on the picture that is open.
  useEffect(() => {
    if (size) listRef.current?.scrollToOffset({ offset: size.width * at.current, animated: false });
  }, [size?.width]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Empty / degraded state ────────────────────────────────────────────────
  if (empty || !collection) {
    return (
      <View style={styles.screen}>
        <TopBar entityLabel={input?.entityLabel ?? null} onClose={onClose} insetsTop={insets.top} />
        <View style={[styles.emptyWrap, { paddingTop: insets.top + 60 }]}>
          <LensStateView status="empty" title="Nothing to show here" message="This cannot be shown right now. Go back and try another one." />
        </View>
      </View>
    );
  }

  const safeIndex = clampIndex(collection, activeIndex);
  const activeMedia = collection.items[safeIndex] ?? null;
  const activeKey = activeGroupKeyAt(collection, safeIndex);
  const activeLabel = groupLabelFor(collection, activeKey);
  const related = relatedPerspectives(collection, safeIndex);
  const entityLabel = collection.entityLabel ?? input?.entityLabel ?? null;

  return (
    <View style={styles.screen} onLayout={(e) => { const { width: w, height: h } = e.nativeEvent.layout; setSize((old) => (old && old.width === w && old.height === h ? old : { width: w, height: h })); }}>
      {/* Horizontal pager over the entry-context collection (NOT a global feed). */}
      <FlatList<MediaProjection>
        ref={listRef}
        data={collection.items}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        decelerationRate="fast"
        snapToInterval={width}
        snapToAlignment="center"
        initialScrollIndex={safeIndex}
        getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
        keyExtractor={(m, i) => m.id || `p${i}`}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        windowSize={3}
        maxToRenderPerBatch={2}
        initialNumToRender={2}
        renderItem={({ item }) => <PerspectiveFrame media={item} width={width} height={height} floor={floor} foot={Math.max(foot, floor)} />}
      />

      {/* Top bar — back to the entity + overflow, and the entity's other groups to jump between (§14). */}
      <TopBar entityLabel={null} onClose={onClose} insetsTop={insets.top} onMore={activeMedia ? () => setContextOpen(true) : undefined}>
        {collection.grouped && related.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.related}
            contentContainerStyle={styles.relatedChips}
            accessibilityLabel="Related perspectives"
          >
            {related.map((r) => (
              <WorldChip
                key={r.key}
                title={r.label}
                count={r.count > 0 ? r.count : null}
                selected={r.active}
                onPhoto
                onPress={() => jumpToIndex(firstIndexOfGroup(collection, r.key))}
                accessibilityLabel={`${r.label} perspectives`} accessibilityValue={spokenValue(r.count > 0 && String(r.count))}
              />
            ))}
          </ScrollView>
        ) : null}
      </TopBar>
      {activeMedia ? <MediaContextSheet visible={contextOpen} media={activeMedia} entry={input ? { kind: input.kind, entityId: collection.entityId, entityLabel } : null} onClose={() => setContextOpen(false)} onNavigate={onNavigate} /> : null}
      {/* The words, on ink that the picture runs into. */}
      <View style={[styles.overlay, { minHeight: floor + 24 }]} onLayout={(e) => setFoot(e.nativeEvent.layout.height)}>
        <LinearGradient pointerEvents="none" colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.95)']} style={styles.run} />
        <ScrollView style={{ flexGrow: 0, maxHeight: Math.round(height * 0.64) }} showsVerticalScrollIndicator={false} alwaysBounceVertical={false}>
          {activeMedia ? (
            <PerspectiveContext
              media={activeMedia}
              entityLabel={entityLabel}
              room={Math.min(width, COLUMN) - 2 * EDGE}
              position={collection.items.length > 1 ? `${safeIndex + 1} of ${collection.items.length}` : null}
              perspectiveLabel={activeLabel}
              entityId={collection.entityId} placeId={canonicalPlaceIdFor(collection, activeMedia)}
              onViewPlace={onViewPlace}
              onAskCompass={onAskCompass}
              onCompassHandoff={onCompassHandoff}
              currentMediaId={activeMedia.id ?? null}
            />
          ) : null}
          <View style={{ height: Math.max(insets.bottom, 12) + 8 }} />
        </ScrollView>
      </View>
    </View>
  );
}

// ── Top bar ───────────────────────────────────────────────────────────────────

function TopBar({
  entityLabel,
  onClose,
  insetsTop, onMore, children,
}: {
  /** Said here only where no words stand under a picture. */
  entityLabel: string | null;
  onClose: () => void;
  insetsTop: number; onMore?: () => void; children?: React.ReactNode;
}) {
  return (
    <View style={[styles.topBar, { paddingTop: insetsTop + 6 }]} pointerEvents="box-none">
      <View style={styles.topRow} pointerEvents="box-none">
        <RoundIcon icon={ChevronLeft} onPhoto onPress={onClose} accessibilityLabel="Back" />
        {entityLabel ? <Text style={styles.topTitle} numberOfLines={1}>{entityLabel}</Text> : <View style={styles.topRoom} pointerEvents="none" />}
        <RoundIcon icon={MoreHorizontal} onPhoto onPress={onMore} disabled={!onMore} accessibilityLabel="What this is part of" testID="perspective-viewer-context" />
      </View>
      {children}
    </View>
  );
}

// ── One media frame (poster; no autoplay — §46.2) ─────────────────────────────

function PerspectiveFrame({ media, width, height, floor, foot }: { media: MediaProjection; width: number; height: number; floor: number; foot: number }) {
  const uri = media.url ?? media.thumbnailUrl ?? null;
  const isVideo = media.mediaType === 'video' && Boolean(media.url);
  /**
   * `MediaProjection.url` MAY BE A BARE BUCKET PATH (`post-media/<uid>/x.mp4`)
   * — post-media is a PRIVATE bucket and that is what the rows hold. expo-av
   * cannot even parse a reference with no scheme, so handing `media.url`
   * straight to <Video> renders a silent blank frame with no error, which is
   * the exact defect documented at the top of components/ui/SharedVideoPlayer.
   * The image arm does not need this because CachedImage hydrates internally.
   *
   * Until the resolve lands `hydrated[url]` is undefined and the plain value is
   * used, which is already correct for the absolute URLs some rows hold; a
   * `null` means the server refused to sign it, which is a playback error.
   */
  const { resolved: hydrated, sources } = useHydratedMedia(isVideo && media.url ? [media.url] : []);
  const hydratedUrl = media.url ? hydrated[media.url] : undefined;
  const sourceState = playbackUriState(media.url ?? null, hydrated); const playbackUri = sourceState.state === 'ready' ? sourceState.uri : null; // 2026-10-24: no player until the source is loadable (a bare ref is never handed to <Video>)
  const unresolvable = isVideo && sourceState.state === 'unavailable'; void hydratedUrl;
  const videoRef = useRef<Video>(null); const inFront = useOnScreen(); useEffect(() => { if (!inFront) videoRef.current?.pauseAsync().catch(() => {}); }, [inFront]); // a page opened above it silences it
  const [isMuted, setIsMuted] = useState(false); // 2026-11-04: a video the viewer TAPS to play plays with sound (it was muted by default, so a tap played silence); a saved mute still wins
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [hasPlaybackError, setHasPlaybackError] = useState(false); useEffect(() => { setHasPlaybackError(false); }, [playbackUri]); // a new source (a late or refreshed signature) starts clean
  const [showCaptions, setShowCaptions] = useState(false);
  const [progress, setProgress] = useState(0);
  const durationRef = useRef(media.durationMs ?? 0);

  useEffect(() => {
    AsyncStorage.getItem('media:muted')
      .then((value) => {
        if (value !== null) setIsMuted(value === 'true');
      })
      .catch(() => {});
  }, []);

  const togglePlay = useCallback(() => {
    if (!videoRef.current) return;
    setHasPlaybackError(false);
    if (isPlaying) {
      videoRef.current.pauseAsync().catch(() => {});
    } else {
      videoRef.current.playAsync().catch(() => setHasPlaybackError(true));
    }
    setIsPlaying((playing) => !playing);
  }, [isPlaying]);

  const seekBy = useCallback((deltaMs: number) => {
    const video = videoRef.current;
    if (!video || durationRef.current <= 0) return;
    video.getStatusAsync().then((status) => {
      if (!status.isLoaded) return;
      const next = Math.max(0, Math.min(durationRef.current, status.positionMillis + deltaMs));
      video.setPositionAsync(next).catch(() => {});
    }).catch(() => {});
  }, []);

  const retryPlayback = useCallback(() => {
    setHasPlaybackError(false);
    setIsBuffering(true);
    videoRef.current?.replayAsync().then(() => {
      setIsPlaying(true);
    }).catch(() => setHasPlaybackError(true));
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((muted) => {
      const next = !muted;
      AsyncStorage.setItem('media:muted', String(next)).catch(() => {});
      return next;
    });
  }, []);

  const handleStatus = useCallback((status: AVPlaybackStatus) => {
    if (!status.isLoaded) {
      if (status.error) setHasPlaybackError(true);
      return;
    }
    durationRef.current = status.durationMillis ?? durationRef.current;
    setProgress(status.durationMillis ? status.positionMillis / status.durationMillis : 0);
    setIsBuffering(status.isBuffering);
    setIsPlaying(status.isPlaying);
  }, []);

  return (
    <View style={[styles.frame, { width, height }]}>
      <View style={[styles.picture, { bottom: floor }]}>
      {uri ? (
        isVideo && playbackUri && !unresolvable ? (
          <>
          <Video key={playbackUri}
            ref={videoRef}
            source={hydratedMediaSource(playbackUri, sources) ?? undefined}
            style={StyleSheet.absoluteFill}
            resizeMode={ResizeMode.CONTAIN}
            shouldPlay={false}
            isLooping={false}
            isMuted={isMuted}
            useNativeControls={false}
            onPlaybackStatusUpdate={handleStatus}
          />
          {/* Until the film first runs its stage shows its poster, and not an empty ground. Over the player, not under
              it: the film is fitted whole into the frame, and a picture below would show beside it. */}
          {media.thumbnailUrl && !isPlaying && progress === 0 ? (
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <CachedImage source={{ uri: media.thumbnailUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" />
            </View>
          ) : null}
          </>
        ) : (
          // A video whose reference could not be signed shows its POSTER, not
          // the reference the server just refused — CachedImage would only fail
          // on it a second time.
          <CachedImage
            source={{ uri: isVideo ? (media.thumbnailUrl ?? uri) : uri }} // a video still being signed, or refused, shows its poster — never the video file as an image
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            fallbackLabel=""
          />
        )
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.frameFallback]} />
      )}
      </View>
      {isVideo ? (
        <>
          <View style={[styles.stage, { bottom: foot }]} pointerEvents="box-none">
            {hasPlaybackError || unresolvable ? (
              <Pressable
                style={({ pressed }) => [styles.playBadge, styles.retryBadge, pressed && kit.pressed]}
                onPress={retryPlayback}
                accessibilityRole="button"
                accessibilityLabel="Retry video playback"
              >
                <RotateCcw size={20} color={color.onInk} strokeWidth={2.3} />
                <Text style={styles.controlLabel}>Retry</Text>
              </Pressable>
            ) : (
              <Pressable
                style={({ pressed }) => [styles.playBadge, pressed && kit.pressed]}
                onPress={togglePlay}
                accessibilityRole="button"
                accessibilityLabel={isPlaying ? 'Pause video' : 'Play video'}
              >
                {isPlaying
                  ? <Pause size={30} color={color.onInk} strokeWidth={2.2} fill={color.onInk} />
                  : <Play size={30} color={color.onInk} strokeWidth={2.2} fill={color.onInk} />}
              </Pressable>
            )}
            {isBuffering ? <Text style={styles.bufferingLabel}>Loading video…</Text> : null}
          </View>
          <View style={[styles.videoControls, { bottom: foot + 22 }]} accessibilityLabel="Video controls">
            <Pressable
              style={styles.controlButton}
              onPress={() => seekBy(-10_000)}
              accessibilityRole="button"
              accessibilityLabel="Rewind 10 seconds"
            >
              <Rewind size={20} color={color.onInk} strokeWidth={2.2} />
            </Pressable>
            <Pressable
              style={styles.controlButton}
              onPress={toggleMute}
              accessibilityRole="button"
              accessibilityLabel={isMuted ? 'Unmute video' : 'Mute video'}
            >
              {isMuted ? <VolumeX size={20} color={color.onInk} strokeWidth={2.2} /> : <Volume2 size={20} color={color.onInk} strokeWidth={2.2} />}
            </Pressable>
            <Pressable
              style={styles.controlButton}
              onPress={() => seekBy(10_000)}
              accessibilityRole="button"
              accessibilityLabel="Forward 10 seconds"
            >
              <FastForward size={20} color={color.onInk} strokeWidth={2.2} />
            </Pressable>
            {media.note ? (
              <Pressable
                style={[styles.controlButton, showCaptions && styles.controlButtonActive]}
                onPress={() => setShowCaptions((visible) => !visible)}
                accessibilityRole="button"
                accessibilityLabel={showCaptions ? 'Hide captions' : 'Show captions'}
                accessibilityState={{ selected: showCaptions }}
              >
                <Captions size={20} color={showCaptions ? color.ink : color.onInk} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
          <View
            style={[styles.videoProgressTrack, { bottom: foot + 10 }]}
            accessible accessibilityRole="progressbar"
            accessibilityLabel="Video progress"
            accessibilityValue={{ min: 0, max: 1, now: progress }}
          >
            <View style={[styles.videoProgressFill, { width: `${Math.round(progress * 100)}%` }]} />
          </View>
          {showCaptions && media.note ? (
            <View style={[styles.captionBox, { bottom: foot + 78 }]} accessibilityRole="text">
              <Text style={styles.captionText}>{media.note}</Text>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

// ── Contextual overlay body: perspective + contributor + note + actions ───────

function PerspectiveContext({
  media,
  entityLabel,
  room,
  position,
  perspectiveLabel,
  entityId, placeId,
  onViewPlace,
  onAskCompass,
  onCompassHandoff,
  currentMediaId,
}: {
  media: MediaProjection;
  entityLabel: string | null;
  /** The width of the words. */
  room: number;
  /** Which of the pictures this is, or null for the only one. */
  position: string | null;
  perspectiveLabel: string | null;
  entityId: string | null; /** Canonical place of THIS media, or null — never the bare entry entity. */ placeId: string | null;
  onViewPlace?: (placeId: string) => void;
  onAskCompass?: (entityId: string | null) => void;
  onCompassHandoff?: (handoff: MediaCompassHandoff) => void;
  /** The media that is active NOW — a press bound to an older frame is stale. */
  currentMediaId: string | null;
}) {
  const [compassNotice, setCompassNotice] = useState<string | null>(null);
  const latestId = useRef(currentMediaId);
  latestId.current = currentMediaId;
  const guard = useRef(createPressGuard()).current;
  const askCompass = () => {
    if (!onCompassHandoff) { onAskCompass?.(entityId); return; }
    if (media.id !== latestId.current) return; // stale tap from a frame that is no longer active
    const h = mediaCompassHandoff(media.id);
    if (!h) { setCompassNotice(COMPASS_UNAVAILABLE_NOTICE); return; }
    setCompassNotice(null);
    if (guard(h.mediaId!)) onCompassHandoff(h);
  };
  const contributor = media.contributor ?? null;
  const age = media.freshnessLabel ?? relativeAgeLabel(media.ageMinutes);
  // "Perspective: Street · 4m ago" — the §14 contextual headline.
  const headline = perspectiveLabel
    ? age
      ? `Perspective: ${perspectiveLabel} · ${age}`
      : `Perspective: ${perspectiveLabel}`
    : age
      ? `Perspective · ${age}`
      : 'Perspective';

  // `entityId` is the entry entity (event, trip, person, …) and only Ask Compass
  // takes it; View Place and the reputation subject take `placeId`.

  return (
    <View style={styles.contextBlock}>
      <View style={styles.top}>
        <View style={styles.names}>
          {entityLabel ? <Text style={[displayText(nameSize(entityLabel, room - 62, 42, 28)), styles.name]} accessibilityRole="header" numberOfLines={2}>{entityLabel}</Text> : null}
          <View style={styles.headRow}>
            <Text style={styles.headline}>{headline}</Text>
            {position ? <Text style={styles.position}>{position}</Text> : null}
          </View>
        </View>
        {media.id ? (
          <StampButton
            key={media.id}
            entityType="media"
            entityId={media.id}
            // The page's own answer has no stamp state, so the button
            // reads the count and the viewer's stamp itself.
            iconSize={26} tone="onDark"
            style={styles.stampBtn}
          />
        ) : null}
      </View>

      {/* Evidence class + freshness — reused, honest strip. The perspective group is named in the line above. */}
      <IntelligenceStrip
        observationClass={media.observationClass}
        freshness={media.freshness}
        ageMinutes={media.ageMinutes}
      />

      {/* On-the-ground note — "It's filling up fast." (§14). */}
      {media.note ? (
        <Text style={styles.note} numberOfLines={3}>
          “{media.note}”
        </Text>
      ) : null}

      {/* Contributor + trust context — visible but secondary (§14/§46). */}
      {contributor ? (
        <>
          <View style={styles.contributorRow}>
            <Avatar
              uri={contributor.avatarUrl}
              name={contributor.displayName}
              size={avatar.s40}
            />
            <View style={styles.contributorText}>
              <View style={styles.contributorNameRow}>
                <Text style={styles.contributorName} numberOfLines={1}>
                  {contributor.displayName}
                </Text>
                {contributor.verified ? (
                  <View accessible accessibilityRole="image" accessibilityLabel="Verified"><BadgeCheck size={18} color={color.onInk} strokeWidth={2.4} /></View>
                ) : null}
              </View>
              {contributor.trustLabel ? (
                <Text style={styles.trustLabel} numberOfLines={1}>
                  {contributor.trustLabel}
                </Text>
              ) : null}
            </View>
          </View>
          {/* §25 intelligence-trust dimensions — calm trust CONTEXT, NOT
              popularity. Flag-gated + self-hides when empty/off/error. */}
          <ContributorTrustChips contributorId={contributor.id} subjectId={placeId} />
        </>
      ) : null}

      {/* Actions — the media connects to a social contribution + context (§2/§14/§15). */}
      <View style={styles.actionRow}>
        {onViewPlace && placeId ? (
          <WorldAction title="View Place" icon={MapPin} onPress={() => onViewPlace(placeId)} accessibilityLabel="View place" />
        ) : null}

        {onAskCompass || onCompassHandoff ? (
          <Pressable
            style={({ pressed }) => [styles.pillBtn, pressed && kit.pressed]}
            onPress={askCompass}
            accessibilityRole="button"
            accessibilityLabel="Ask Compass"
          >
            <Compass size={18} color={color.onInk} strokeWidth={2.3} />
            <Text style={styles.pillText}>Ask Compass</Text>
          </Pressable>
        ) : null}

      </View>
      {compassNotice ? <Text style={styles.notice} accessibilityLiveRegion="polite">{compassNotice}</Text> : null}
    </View>
  );
}

// Every ground under words or icons here is measured over any photograph, a white one included (mediaContrast.test.ts).
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ink },

  topBar: { position: 'absolute', top: 0, left: 0, right: 0, gap: 8, zIndex: 10 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12 },
  topRoom: { flex: 1 },
  topTitle: { ...voice.card, flex: 1, color: color.onInk },
  related: { flexGrow: 0 },
  relatedChips: { gap: 6, paddingHorizontal: 12 },

  frame: { backgroundColor: color.ink, overflow: 'hidden' },
  picture: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  frameFallback: { backgroundColor: '#1B1B18' },
  stage: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center', gap: 12 },
  playBadge: { width: avatar.s72, height: avatar.s72, borderRadius: avatar.s72 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(17,17,15,0.62)' },
  retryBadge: { width: 'auto', height: 52, borderRadius: 26, flexDirection: 'row', gap: 9, paddingHorizontal: 22 },
  controlLabel: { ...voice.button, color: color.onInk },
  videoControls: { position: 'absolute', right: 14, flexDirection: 'row', gap: 8, alignItems: 'center' },
  controlButton: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(17,17,15,0.7)' },
  controlButtonActive: { backgroundColor: color.onInk }, // census-media §31.12: ON is an opaque onInk badge under an ink icon (17.95:1); the old 0.32 light wash had no floor over a photo
  videoProgressTrack: { position: 'absolute', left: 14, right: 14, height: 4, borderRadius: 2, backgroundColor: 'rgba(17,17,15,0.80)' }, // census-media §31: a dark track, the least alpha at which the `signal` fill clears 3:1 over any photo
  videoProgressFill: { height: 4, borderRadius: 2, backgroundColor: color.signal },
  captionBox: { position: 'absolute', left: 20, right: 20, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 16, backgroundColor: 'rgba(17,17,15,0.74)' },
  captionText: { color: color.onInk, fontSize: 17, lineHeight: 23, fontWeight: '600', textAlign: 'center' },
  bufferingLabel: { color: color.onInkMute, fontSize: 15, lineHeight: 20, fontWeight: '700', backgroundColor: 'rgba(17,17,15,0.74)', borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 6, overflow: 'hidden' },

  overlay: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(20,20,22,0.95)' },
  run: { position: 'absolute', left: 0, right: 0, top: -88, height: 88 },
  contextBlock: { ...kit.inset, gap: 14, paddingTop: 2 },
  top: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  names: { flex: 1, gap: 2 },
  name: { color: color.onInk },
  headRow: { flexDirection: 'row', alignItems: 'baseline', gap: 12 },
  headline: { flex: 1, color: color.onInk, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
  position: { color: color.faint, fontSize: 15, lineHeight: 20, fontWeight: '600', fontVariant: ['tabular-nums'] },

  contributorRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  contributorText: { flex: 1 },
  contributorNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  contributorName: { color: color.onInk, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, flexShrink: 1 },
  trustLabel: { color: color.onInkMute, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1 },
  note: { color: color.onInk, fontSize: 19, lineHeight: 25, fontWeight: '600', letterSpacing: -0.4 },
  notice: { color: color.onInk, fontSize: 15, lineHeight: 21, fontWeight: '600' },

  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  stampBtn: { minWidth: 50, minHeight: 50, alignItems: 'center', justifyContent: 'center' },
  pillBtn: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18, borderRadius: radius.pill, backgroundColor: 'rgba(250,249,246,0.14)' },
  pillText: { ...voice.button, color: color.onInk },

  emptyWrap: { flex: 1 },
});

import { playbackUriState } from '../../../services/playbackUri.ts'; import { spokenValue } from '../../../lib/spokenValue.ts'; // 2026-10-24 video playback: the one playback rule
