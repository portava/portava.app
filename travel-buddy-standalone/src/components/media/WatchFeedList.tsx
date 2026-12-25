/**
 * WatchFeedList — full-screen paging FlatList for Watch mode.
 *
 * - One item per viewport, snapToInterval = screen height.
 * - Viewability tracking drives isActive prop on each cell.
 * - Gesture layer: single-tap → toggle play/pause, double-tap → like,
 *   press-and-hold → pause while held + open radial quick-menu.
 * - Swipe right (≥60 px) → Route It place sheet.
 * - StampItBurst animation on double-tap.
 * - Progress bar at the bottom with scrubbing (pan to seek).
 * - Mute/unmute button with AsyncStorage persistence.
 * - Poster prefetch for upcoming items on active-index change.
 * - Swipe-right hint arrow shown after the first 3 videos.
 */

import React, {
  useCallback,
  useRef,
  useState,
  useEffect, useLayoutEffect,
  useMemo,
} from 'react';
import {
  FlatList,
  View,
  Pressable,
  StyleSheet,
  Dimensions,
  Text,
  Animated,
  type ViewToken, AppState, Platform,
} from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { imageHydrationRef } from '../../lib/displayMedia.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Volume2, VolumeX, Play } from 'lucide-react-native';
import type { Video } from 'expo-av';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { WatchVideoCell, type WatchVideoCellHandle } from './WatchVideoCell.tsx';
import { WatchItemOverlay } from './WatchItemOverlay.tsx';
import { StampItBurst, type StampItBurstHandle } from './StampItBurst.tsx';
import { RouteItPlaceSheet } from './RouteItPlaceSheet.tsx';
import { WatchRadialMenu } from './WatchRadialMenu.tsx'; import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { useWatchPlayback } from '../../hooks/useWatchPlayback.ts'; import { useMediaSurfaceDecisions } from '../../features/media/hooks/useMediaSurfaceDecisions.ts'; import { mediaEvents } from '../../lib/mediaEvents.ts';
import { useWatchStamp } from '../../hooks/useWatchStamp.ts';
import type { MediaFeedItem } from '../../types/media.ts';
import { color, radius, avatar, dot} from '../../theme/tokens.ts';
import { usePlanPicker } from '../PlanPickerController.tsx';
import { ShareSheet } from '../ShareSheet.tsx'; import { recordMediaShare } from '../../services/mediaInteractions.ts'; import { tr } from '../../i18n/index.ts'; import { OWN_NAMES } from '../../lib/location/shownPlace.ts';
import { isPrivateMediaRefOf } from '../../services/playbackUri.ts';
import { hydratedMediaSource } from '../../services/mediaRequestSource.ts'; import { ltrBox } from '../../i18n/direction.ts'; import { forwardChevron, isRTL } from '../../i18n/index.ts';

const { height: SCREEN_H, width: SCREEN_W } = Dimensions.get('window');
const MUTE_KEY = 'media:muted';

// ── Viewability config ────────────────────────────────────────────────────────

const VIEWABILITY_CONFIG = {
  minimumViewTime: 150,
  itemVisiblePercentThreshold: 60,
};

// ── Per-cell gesture + progress wrapper ───────────────────────────────────────

interface CellWrapperProps {
  sessionId?: string;
  item: MediaFeedItem;
  isActive: boolean;
  observed: boolean;
  playbackEligible: boolean;
  isMuted: boolean;
  currentUserId?: string;
  onComment: (id: string) => void;
  onSave: (id: string) => void;
  onMore: (id: string) => void;
  onVideoRef: (id: string, ref: React.RefObject<Video | null>) => void;
  onVideoUnmount: (id: string) => void;
  isSaved: boolean;
  /** Show a faint swipe-right hint arrow (after user has seen ≥3 videos). */
  showSwipeHint?: boolean; /** census-media §34 (F2): MEDIA_WATCH_TAP_TO_PLAY_ENABLED, read once by the list. false — the seed — is today's autoplay. */ tapToPlay?: boolean;
}

const CellWrapper = React.memo(function CellWrapper({
  sessionId,
  item,
  isActive,
  observed,
  playbackEligible,
  isMuted,
  currentUserId,
  onComment,
  onSave,
  onMore,
  onVideoRef,
  onVideoUnmount,
  isSaved,
  showSwipeHint = false, tapToPlay = false,
}: CellWrapperProps) {
  // ── Playback state ─────────────────────────────────────────────────────────
  const [progress, setProgress] = useState(0);
  const [playbackState, setPlaybackState] = useState({
    tapToPlay,
    userPaused: tapToPlay,
    pausedBeforeHold: null as boolean | null,
  });
  if (playbackState.tapToPlay !== tapToPlay) {
    setPlaybackState({
      ...playbackState,
      tapToPlay,
      userPaused: tapToPlay || playbackState.userPaused,
      pausedBeforeHold: tapToPlay ? null : playbackState.pausedBeforeHold,
    });
  }
  const { userPaused } = playbackState;
  const setUserPaused = useCallback((paused: boolean) => {
    setPlaybackState((current) => ({ ...current, userPaused: paused, pausedBeforeHold: null }));
  }, []);
  const restoreAfterHold = useCallback(() => {
    setPlaybackState((current) => {
      if (current.tapToPlay && current.pausedBeforeHold === null) return current;
      return {
        ...current,
        userPaused: current.tapToPlay && current.pausedBeforeHold === true,
        pausedBeforeHold: null,
      };
    });
  }, []);
  useTapToPlayRestOnLeave(tapToPlay, setUserPaused);

  // ── Scrub state ────────────────────────────────────────────────────────────
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubProgress, setScrubProgress] = useState(0);
  const isScrubbingRef = useRef(false);
  const scrubProgressRef = useRef(0);
  const durationMsRef = useRef<number | null>(null);
  const lastSeekRef = useRef(0);

  // ── Refs ───────────────────────────────────────────────────────────────────
  const cellVideoHandle = useRef<WatchVideoCellHandle>(null);
  const stampBurstRef = useRef<StampItBurstHandle>(null);

  // ── Stamp state — single shared controller for the rail button AND the
  // double-tap-on-content gesture below (bug fix: previously the rail button
  // and double-tap each had no shared source of truth / no wiring at all).
  const stamp = useWatchStamp(item);

  // ── Route It state ────────────────────────────────────────────────────────
  const [showRouteIt, setShowRouteIt] = useState(false);
  const routeItTriggeredRef = useRef(false);

  // Swipe hint arrow opacity — fades in after showSwipeHint becomes true,
  // then fades out once the Route It gesture fires.
  const swipeHintOpacity = useRef(new Animated.Value(0)).current;
  const swipeHintShownRef = useRef(false);

  useEffect(() => {
    if (showSwipeHint && isActive && !swipeHintShownRef.current) {
      swipeHintShownRef.current = true;
      Animated.sequence([
        Animated.delay(800),
        Animated.timing(swipeHintOpacity, { toValue: 1, duration: 300, useNativeDriver: true }),
        Animated.delay(2000),
        Animated.timing(swipeHintOpacity, { toValue: 0, duration: 400, useNativeDriver: true }),
      ]).start();
    }
  }, [showSwipeHint, isActive, swipeHintOpacity]);

  // ── Radial menu state ────────────────────────────────────────────────────
  const [showRadialMenu, setShowRadialMenu] = useState(false); const { opener: videoControl, request: requestMenuFocus, onDismiss: returnMenuFocus } = useMenuFocusReturn(showRadialMenu);
  const { open: openPlanPicker } = usePlanPicker(); useLayoutEffect(() => { if (!showRadialMenu) returnMenuFocus(); }, [showRadialMenu, returnMenuFocus]); // A plain overlay: UIKit never reports its dismissal.

  // Reset user-pause and scrub when the cell becomes active/inactive.
  useEffect(() => {
    if (!isActive) {
      setUserPaused(tapToPlay);
      setProgress(0);
      setScrubProgress(0);
      isScrubbingRef.current = false;
      setIsScrubbing(false);
      setShowRadialMenu(false);
    }
  }, [isActive, tapToPlay, setUserPaused]);

  // ── Progress callback ──────────────────────────────────────────────────────

  const handleProgress = useCallback((ratio: number, durMs: number | null) => {
    if (!isScrubbingRef.current) {
      setProgress(ratio);
    }
    if (durMs != null) {
      durationMsRef.current = durMs;
    }
  }, []);

  // ── Double-tap → Stamp ───────────────────────────────────────────────────

  // Bug fix (2026-07-28): double-tap used to only fire a heart-burst visual
  // and had no effect on stamp state. Per the Universal Stamp spec,
  // double-tapping anywhere on the content must trigger the full stamp
  // animation launched FROM the tap coordinates, sharing state with the
  // rail's stamp button via `stamp` (useWatchStamp).
  const handleDoubleTapStamp = useCallback(
    (x: number, y: number) => {
      stampBurstRef.current?.trigger();
      stamp.triggerAt(x, y);
    },
    [stamp],
  );

  // ── Radial menu action callbacks ──────────────────────────────────────────

  const handleSaveGem = useCallback(() => {
    router.push('/media/add-gem' as any);
  }, []);

  const handleAddToTrip = useCallback(() => {
    const locationParts = [item.place?.name, item.place?.city].filter(Boolean);
    openPlanPicker({
      id: item.place?.id ?? item.id,
      type: 'place',
      title: item.place?.name ?? (item.caption.slice(0, 60) || OWN_NAMES.video),
      city: item.place?.city ?? undefined,
      locationName: locationParts.join(', ') || undefined,
    });
  }, [item, openPlanPicker]);

  const [sendMounted, setSendMounted] = useState(false), [sendOpen, setSendOpen] = useState(false);
  const handleShareTelegraph = useCallback(() => {
    setSendMounted(true); setSendOpen(true);
  }, []);

  const handleFindHere = useCallback(() => {
    const query = item.place?.name?.trim() || item.place?.city?.trim();
    router.push(query ? { pathname: '/search', params: { q: query } } : '/search');
  }, [item.place]);

  const handleRadialDismiss = useCallback((returnFocus: boolean) => {
    if (returnFocus) requestMenuFocus(); setShowRadialMenu(false);
    restoreAfterHold();
  }, [requestMenuFocus, restoreAfterHold]);

  // ── Main gesture (full-screen layer) ──────────────────────────────────────

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDuration(250)
    .runOnJS(true)
    .onEnd((e) => { handleDoubleTapStamp(e.absoluteX, e.absoluteY); });

  function toggleVideo() {
    if (!isActive) return;
    setPlaybackState(current => ({ ...current, userPaused: !current.userPaused, pausedBeforeHold: null }));
  }

  function openVideoActions() {
    if (!isActive || showRadialMenu) return;
    setPlaybackState(current => ({ ...current, pausedBeforeHold: current.userPaused, userPaused: true }));
    setShowRadialMenu(true);
  }

  const singleTap = Gesture.Tap()
    .numberOfTaps(1)
    .maxDuration(250)
    .requireExternalGestureToFail(doubleTap)
    .runOnJS(true)
    .onEnd(toggleVideo);

  // Long-press: pause video AND open radial quick-menu.
  const longPress = Gesture.LongPress()
    .minDuration(400)
    .runOnJS(true)
    .onStart(openVideoActions)
    .onEnd(restoreAfterHold)
    .onFinalize(restoreAfterHold);

  // ── Route It pan gesture (swipe right ≥60 px, horizontal-only) ────────────

  const routeItPan = useMemo(
    () =>
      Gesture.Pan()
        // Only activate after 60+ px of rightward horizontal movement (leftward where text runs right to left)
        .activeOffsetX(isRTL() ? -60 : [60, 99999])
        // Fail if vertical drift exceeds ±15 px — keeps vertical scroll intact
        .failOffsetY([-15, 15])
        .runOnJS(true)
        .onStart(() => {
          if (!routeItTriggeredRef.current) {
            routeItTriggeredRef.current = true;
            setShowRouteIt(true);
            // Fade out hint once gesture fires
            Animated.timing(swipeHintOpacity, {
              toValue: 0,
              duration: 200,
              useNativeDriver: true,
            }).start();
          }
        })
        .onFinalize(() => {
          routeItTriggeredRef.current = false;
        }),
    // swipeHintOpacity is a ref — safe to omit from deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Bug fix (2026-07-28): these four gestures used to be composed as
  // Simultaneous(Exclusive(tap gestures), routeItPan). Simultaneous meant the
  // swipe-right pan could activate independently WHILE a tap/double-tap was
  // still being recognized — a normal finger's lateral drift during a
  // double-tap was enough to also satisfy routeItPan's 60px activeOffsetX,
  // so double-tapping content could spuriously open the Route It sheet.
  // A single Exclusive group ensures only one gesture ever wins per touch.
  const composed = Gesture.Exclusive(doubleTap, singleTap, longPress, routeItPan);

  // ── Scrub gesture (progress bar area) ─────────────────────────────────────

  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(1)
        .runOnJS(true)
        .onBegin((e) => {
          isScrubbingRef.current = true;
          setIsScrubbing(true);
          const ratio = Math.max(0, Math.min(1, e.absoluteX / SCREEN_W));
          scrubProgressRef.current = ratio;
          setScrubProgress(ratio);
        })
        .onChange((e) => {
          const ratio = Math.max(0, Math.min(1, e.absoluteX / SCREEN_W));
          scrubProgressRef.current = ratio;
          setScrubProgress(ratio);
          // Throttle actual seek calls to ≈12 fps to avoid hammering expo-av
          const now = Date.now();
          if (now - lastSeekRef.current >= 80 && durationMsRef.current) {
            lastSeekRef.current = now;
            cellVideoHandle.current?.videoRef.current
              ?.setPositionAsync(ratio * durationMsRef.current)
              .catch(() => {});
          }
        })
        .onFinalize(() => {
          isScrubbingRef.current = false;
          setIsScrubbing(false);
          // Final seek to exact scrub position
          if (durationMsRef.current) {
            cellVideoHandle.current?.videoRef.current
              ?.setPositionAsync(scrubProgressRef.current * durationMsRef.current)
              .catch(() => {});
          }
        }),
    [], // all values accessed via refs — safe to skip as deps
  );

  // ── Video ref forwarding (for playback manager) ────────────────────────────

  const handleVideoRef = useCallback(
    (id: string, ref: React.RefObject<Video | null>) => {
      onVideoRef(id, ref);
    },
    [onVideoRef],
  );

  const effectiveActive = isActive && !userPaused;
  const displayProgress = isScrubbing ? scrubProgress : progress;

  return (
    <View style={s.cellContainer}>
      <WatchVideoCell
        ref={cellVideoHandle}
        id={item.id}
        sessionId={sessionId}
        observationEligible={observed && !isScrubbing}
        videoUrl={item.videoUrl}
        posterUrl={item.posterUrl}
        isActive={effectiveActive}
        isViewable={isActive}
        playbackEligible={playbackEligible}
        isMuted={isMuted}
        onProgress={handleProgress}
        onVideoRef={handleVideoRef}
        onVideoUnmount={onVideoUnmount}
      />

      {/* Full-screen gesture layer (tap / double-tap / long press / swipe right) */}
      <GestureDetector gesture={composed}>
        <View ref={videoControl} style={StyleSheet.absoluteFill}
          accessible={isActive && !showRadialMenu}
          accessibilityRole="button"
          accessibilityLabel={userPaused ? tr('media.playVideo') : tr('media.pauseVideo')}
          accessibilityActions={[{name:'activate'}, {name:'showMenu', label:tr('media.videoActions')}]}
          onAccessibilityAction={({nativeEvent}) => {
            if (!isActive || showRadialMenu) return;
            if (nativeEvent.actionName === 'activate') toggleVideo();
            if (nativeEvent.actionName === 'showMenu') openVideoActions();
          }}
        />
      </GestureDetector>

      {/* Overlay (creator info, captions, actions) */}
      <WatchItemOverlay
        showRecordingStamp={effectiveActive}
        item={item}
        currentUserId={currentUserId}
        isSaved={isSaved}
        onComment={() => onComment(item.id)}
        onSave={() => onSave(item.id)}
        onMore={() => onMore(item.id)}
        stampGroupRef={stamp.stampGroupRef}
        stampVisualIsStamped={stamp.visualIsStamped}
        stampVisualCount={stamp.visualCount}
        stampButtonStyle={stamp.buttonStyle}
        onStampPress={stamp.handleStampPress}
      />

      {/* ── Progress bar with scrub gesture ──────────────────────────── */}
      <GestureDetector gesture={scrubGesture}>
        <View
          style={[s.progressHitArea, isScrubbing && s.progressHitAreaActive]}
          accessible={isActive && !showRadialMenu}
          accessibilityRole="adjustable"
          accessibilityLabel={tr('media.videoPosition')}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(displayProgress * 100) }}
          accessibilityActions={[{ name: 'increment', label: tr('media.forward10Seconds') }, { name: 'decrement', label: tr('media.back10Seconds') }]}
          onAccessibilityAction={({ nativeEvent }) => {
            const duration = durationMsRef.current;
            const video = cellVideoHandle.current?.videoRef.current;
            if (!isActive || showRadialMenu || isScrubbingRef.current || !video || !duration || duration <= 0) return;
            const { actionName } = nativeEvent;
            if (actionName !== 'increment' && actionName !== 'decrement') return;
            const delta = actionName === 'increment' ? 10000 : -10000;
            const position = Math.max(0, Math.min(duration, progress * duration + delta));
            void video.setPositionAsync(position).catch(() => {});
          }}
        >
          <View style={[s.progressTrack, isScrubbing && s.progressTrackActive, ltrBox()]}>{/* a video plays from left to right in every language, and the finger's x is counted from the left */}
            <View
              style={[
                s.progressFill,
                { width: `${Math.round(displayProgress * 100)}%` as any },
              ]}
            />
            {/* Scrub handle dot — visible only while scrubbing */}
            {isScrubbing ? (
              <View
                style={[
                  s.scrubHandle,
                  { left: displayProgress * SCREEN_W - 6 }, // rtl-ok: on the ltr track
                ]}
              />
            ) : null}
          </View>
        </View>
      </GestureDetector>

      {/* Stamp burst animation overlay */}
      <StampItBurst ref={stampBurstRef} />

      {/* Pause indicator */}
      {userPaused && tapToPlay ? <TapToPlayBadge /> : userPaused ? (
        <View style={s.pauseIndicator} pointerEvents="none">
          <View style={s.pauseIcon}>
            <View style={s.pauseBar} />
            <View style={s.pauseBar} />
          </View>
        </View>
      ) : null}

      {/* ── Swipe-right hint arrow ─────────────────────────────── */}
      <Animated.View
        style={[s.swipeHint, { opacity: swipeHintOpacity }]}
        pointerEvents="none"
      >
        <Text style={s.swipeHintArrow}>{forwardChevron()}</Text>
        <Text style={s.swipeHintLabel}>{tr('media.routeIt')}</Text>
      </Animated.View>

      {/* ── Route It place sheet ───────────────────────────────── */}
      <RouteItPlaceSheet
        visible={showRouteIt}
        place={item.place}
        mediaId={item.id}
        mediaTitle={item.place?.name}
        onClose={() => setShowRouteIt(false)}
      />

      {/* ── Radial quick-menu ──────────────────────────────────── */}
      <WatchRadialMenu
        visible={showRadialMenu}
        onDismiss={handleRadialDismiss}
        onSaveGem={handleSaveGem}
        onAddToTrip={handleAddToTrip}
        onShareTelegraph={handleShareTelegraph}
        onFindHere={handleFindHere}
      />
      {sendMounted ? <ShareSheet visible={sendOpen} postId={item.id} onClose={() => setSendOpen(false)}
        onShareSuccess={(target) => { recordMediaShare(item.id, target === 'external' || target === 'copy_link' ? 'native' : 'telegraph').catch(() => {}); }} /> : null}
    </View>
  );
});

// ── Props ─────────────────────────────────────────────────────────────────────

export interface WatchFeedListProps {
  sessionId?: string;
  /** Roam plays the current video as soon as it becomes visible. */
  autoplayOnView?: boolean;
  items: MediaFeedItem[];
  activeIndex: number;
  currentUserId?: string;
  onActiveIndexChange: (idx: number) => void;
  onEndReached: () => void;
  onComment: (id: string) => void;
  onSave: (id: string) => void;
  onMore: (id: string) => void;
  /** Saved items set (id → true). */
  savedSet: Record<string, boolean>;
}

// ── Main component ────────────────────────────────────────────────────────────

export function WatchFeedList({
  sessionId,
  autoplayOnView = false,
  items,
  activeIndex,
  currentUserId,
  onActiveIndexChange,
  onEndReached,
  onComment,
  onSave,
  onMore,
  savedSet,
}: WatchFeedListProps) {
  const insets = useSafeAreaInsets();
  // Autoplay can start before native layout. Only a matching token permits credit.
  // undefined is initial playback, null is a confirmed empty viewport.
  const [visible, setVisible] = useState<{ index: number; key: string } | null>();
  const [start, setStart] = useState({ sessionId, index: activeIndex });
  if (start.sessionId !== sessionId) {
    setStart({ sessionId, index: activeIndex });
    setVisible(undefined);
  }
  const tapToPlayPolicy = useMediaSurfaceDecisions().tapToPlay;
  const tapToPlay = !autoplayOnView && tapToPlayPolicy;
  const playback = useWatchPlayback({ autoplay: !tapToPlay, cellOwnsPlayback: autoplayOnView }); // census-media §34 (F2): tapToPlay false — the seed — is today's autoplaying manager and cells

  // Mute state — persisted to AsyncStorage.
  const [isMuted, setIsMuted] = useState(Platform.OS === 'web'); // 2026-11-04: sound on in the app ("the videos have no sound"); web starts muted because browsers refuse to autoplay with sound

  useEffect(() => {
    AsyncStorage.getItem(MUTE_KEY).then((val) => {
      if (val !== null) setIsMuted(val === 'true');
    }).catch(() => {});
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((m) => {
      const next = !m;
      AsyncStorage.setItem(MUTE_KEY, String(next)).catch(() => {});
      return next;
    });
  }, []);

  // Track how many unique videos have been seen to trigger the swipe hint.
  const videoSeenCountRef = useRef(0);
  const [showSwipeHint, setShowSwipeHint] = useState(false);

  // ── Poster prefetch — preload upcoming items so they start fast ────────────

  useEffect(() => {
    // Warm only public posters in the cache used by the mounted image.
    // Private references need the visible cell's current viewer and no disk cache.
    const nextItems = items.slice(activeIndex + 1, activeIndex + 3);
    let warmed: string | undefined;
    for (const item of nextItems) {
      const poster = imageHydrationRef(item.posterUrl);
      if (poster === warmed) continue;
      if (!poster?.startsWith('https://') || isPrivateMediaRefOf(poster) || !hydratedMediaSource(poster)) continue;
      warmed = poster;
      ExpoImage.prefetch(poster, 'disk').catch(() => {});
    }
  }, [activeIndex, items]);

  // ── Viewability ────────────────────────────────────────────────────────────

  const keyExtractor = useCallback((item: MediaFeedItem) => item.id, []);
  const latest = useRef({ sessionId, items, onActiveIndexChange });
  React.useLayoutEffect(() => {
    latest.current = { sessionId, items, onActiveIndexChange };
    if (visible && items[visible.index]?.id !== visible.key) setVisible(undefined);
  }, [sessionId, items, onActiveIndexChange, visible]);

  const { setActiveId } = playback;
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      const current = latest.current;
      if (current.sessionId !== sessionId) return;
      if (viewableItems.length === 0) {
        setVisible(null);
        void setActiveId(null);
        return;
      }
      // A delayed callback after a hide cannot select the replacement at this index.
      const first = viewableItems[0];
      const idx = first.index;
      if (!first.isViewable || idx == null) return;
      const item = current.items[idx];
      if (!item || first.item?.id !== item.id || first.key !== item.id) return;
      setVisible({ index: idx, key: first.key });
      current.onActiveIndexChange(idx);
      void setActiveId(item.id);

      // Increment seen-video counter for swipe hint discovery
      videoSeenCountRef.current += 1;
      if (videoSeenCountRef.current >= 3) {
        setShowSwipeHint(true);
      }
    },
    [sessionId, setActiveId],
  );

  // ── Render item ────────────────────────────────────────────────────────────

  const renderItem = useCallback(
    ({ item, index }: { item: MediaFeedItem; index: number }) => (
      <CellWrapper
        sessionId={sessionId}
        item={item}
        isActive={visible !== null && index === activeIndex}
        observed={visible?.index === index && visible.key === item.id}
        playbackEligible={playback.playbackEligible}
        isMuted={isMuted}
        currentUserId={currentUserId}
        onComment={onComment}
        onSave={onSave}
        onMore={onMore}
        onVideoRef={playback.registerRef}
        onVideoUnmount={playback.unregisterRef}
        isSaved={savedSet[item.id] ?? item.savedByMe}
        showSwipeHint={showSwipeHint} tapToPlay={tapToPlay}
      />
    ),
    [sessionId, activeIndex, visible, isMuted, currentUserId, onComment, onSave, onMore,
      playback.registerRef, playback.unregisterRef, playback.playbackEligible, savedSet,
      showSwipeHint, tapToPlay],
  );

  const getItemLayout = useCallback(
    (_: unknown, index: number) => ({
      length: SCREEN_H,
      offset: SCREEN_H * index,
      index,
    }),
    [],
  );

  return (
    <View style={s.root}>
      {/* Retire native minimumViewTime timers on feed switches only. */}
      <FlatList keyboardShouldPersistTaps="handled"
        key={sessionId}
        initialScrollIndex={sessionId && start.index > 0 && start.index < items.length ? start.index : undefined}
        data={items}
        style={s.list}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        pagingEnabled
        snapToInterval={SCREEN_H}
        snapToAlignment="start"
        decelerationRate="fast"
        showsVerticalScrollIndicator={false}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY_CONFIG}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.5}
        windowSize={7}
        maxToRenderPerBatch={3}
        initialNumToRender={2}
        removeClippedSubviews
        scrollEventThrottle={16}
      />

      {/* Mute / unmute button — floats top-right */}
      <Pressable
        style={[s.muteBtn, { top: insets.top + 60 }]}
        onPress={toggleMute}
        accessibilityRole="button"
        accessibilityLabel={isMuted ? tr('media.soundOn') : tr('media.soundOff')}
        hitSlop={8}
      >
        {isMuted
          ? <VolumeX size={18} color="#fff" />
          : <Volume2 size={18} color="#fff" />}
      </Pressable>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.ink,
  },
  list: {
    flex: 1,
  },
  cellContainer: {
    width: SCREEN_W,
    height: SCREEN_H,
    backgroundColor: color.ink,
    overflow: 'hidden',
  },

  // ── Progress bar ──────────────────────────────────────────────────────────
  progressHitArea: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 28,      // large touch target
    justifyContent: 'flex-end',
  },
  progressHitAreaActive: {
    height: 36,      // slightly larger while scrubbing for easier control
  },
  progressTrack: {
    height: 3,
    backgroundColor: 'rgba(17,17,15,0.80)', // census-media §31.12: a dark track, the least alpha at which the `signal` fill clears 3:1 over any frame; was a 0.22 light wash (1.00:1)
  },
  progressTrackActive: {
    height: 5,
  },
  progressFill: {
    height: '100%',
    backgroundColor: color.signal,
  },
  scrubHandle: {
    position: 'absolute',
    bottom: -4.5,   // vertically centre on the 3-px track
    width: dot.s12,
    height: dot.s12,
    borderRadius: dot.s12 / 2,
    backgroundColor: '#fff',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },

  // ── Pause indicator ───────────────────────────────────────────────────────
  pauseIndicator: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pauseIcon: {
    flexDirection: 'row',
    gap: 6,
    width: 44, borderRadius: radius.md, backgroundColor: 'rgba(17,17,15,0.57)', // census-media §31.12: an ink backing, the least alpha at which the pause bars clear 3:1 over any frame
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pauseBar: {
    width: 6,
    height: 32,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.7)',
  },

  // ── Mute button ───────────────────────────────────────────────────────────
  muteBtn: {
    position: 'absolute',
    end: 16,
    width: avatar.s36, height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    backgroundColor: 'rgba(17,17,15,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
  },

  // ── Swipe-right hint arrow ────────────────────────────────────────────────
  swipeHint: {
    position: 'absolute',
    end: 68,   // just left of the right-rail action buttons
    top: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.59)', // census-media §31.12: the least alpha at which the hint clears 4.5:1 over a white frame; was 0.4
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  swipeHintArrow: {
    fontSize: 20,
    color: 'rgba(255,255,255,0.85)',
    fontWeight: '300',
    lineHeight: 22,
  },
  swipeHintLabel: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.85)',
    fontWeight: '600',
  },
});

// ── census-media §34 (owner decision F2) — tap-to-play ────────────────────────
//
// Appended at the TAIL so no line the census cites moves. Live only while
// MEDIA_WATCH_TAP_TO_PLAY_ENABLED is on (seeded OFF by migration 3342, read
// through features/media/state/mediaSurfaceFlags.ts). Off, CellWrapper starts
// every cell unpaused and useWatchPlayback plays whatever becomes viewable —
// today's autoplay — and neither of these is mounted or subscribed.
//
// On: a cell that becomes the viewable one waits PAUSED under this mark, and
// the single tap that pauses today is what starts it (MD425: autoplay is no
// longer the navigation). The list still pages; what it no longer does is play.

function TapToPlayBadge() {
  return (
    <View style={s.pauseIndicator} pointerEvents="none" testID="watch-tap-to-play" accessible accessibilityLabel={tr('media.tapToPlay')}>
      <View style={tapToPlayStyles.badge}>
        <Play size={26} color="#fff" fill="#fff" />
        <Text style={tapToPlayStyles.label}>{tr('media.tapToPlay')}</Text>
      </View>
    </View>
  );
}

/**
 * While tap-to-play is on, leaving the tab (MEDIA_PAUSE_ALL, emitted by the
 * Media tab on blur) or the app (AppState background/inactive) returns the cell
 * to "Tap to play". useWatchPlayback pauses the player itself on both; this
 * keeps the paused state the viewer SEES equal to the state the player is in,
 * because with autoplay off nothing resumes it on the way back.
 */
function useTapToPlayRestOnLeave(tapToPlay: boolean, setUserPaused: (paused: boolean) => void): void {
  useEffect(() => {
    if (!tapToPlay) return undefined;
    const unsubscribe = mediaEvents.on('MEDIA_PAUSE_ALL', () => setUserPaused(true));
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background' || next === 'inactive') setUserPaused(true);
    });
    return () => {
      unsubscribe();
      sub.remove();
    };
  }, [tapToPlay, setUserPaused]);
}

const tapToPlayStyles = StyleSheet.create({
  // The pause mark's own ink backing, widened for the label: 0.71 is the least
  // alpha at which white text clears 4.5:1 over a white frame (census-media §31.12).
  badge: { alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 12, borderRadius: radius.md, backgroundColor: 'rgba(17,17,15,0.71)' },
  label: { fontSize: 13, fontWeight: '700', color: '#fff' },
});
