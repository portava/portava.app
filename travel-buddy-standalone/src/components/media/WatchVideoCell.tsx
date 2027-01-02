/**
 * WatchVideoCell — full-screen video cell for the Watch paging list.
 *
 * Responsibilities:
 *   - Plays when isActive=true, pauses (and optionally resets position) when false.
 *   - Shows poster image while buffering to avoid black flashes.
 *   - Reports playback progress via onProgress(ratio 0–1).
 *   - Says "Video unavailable" when a film cannot be played, and tries it once more whenever the video is opened again.
 *   - Respects isMuted prop (controlled by parent mute preference).
 *   - Exposes videoRef so useWatchPlayback can manage it externally.
 */

import React, {
  useRef,
  useEffect,
  useState,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  ActivityIndicator, Platform,
} from 'react-native';
import { imageHydrationRef } from '../../lib/displayMedia.ts';
import { CachedImage } from '../CachedImage.tsx';
import { Video, type AVPlaybackStatus } from 'expo-av';
import { WifiOff, PlayCircle } from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';
import { usePostPlaybackLayer } from '../../hooks/usePostPlaybackLayer.ts';
import { useSmartVideoFit } from '../../hooks/useSmartVideoFit.ts';
import { VideoBlurBackdrop } from '../ui/VideoBlurBackdrop.tsx';
import { MediaCaptionControls } from './MediaCaptionControls.tsx';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { useAdaptivePlayback } from '../../hooks/useAdaptivePlayback.ts';
import { useWatchViewReporting } from '../../hooks/useWatchViewReporting.ts';
import { MediaDubbingSession, useMediaDubbingSession } from './MediaDubbingSession.tsx'; import { useTellSight } from './WatchVideoControls.tsx'; import { openPart } from './roamBars.ts';

// Web: inject stylesheet rules with !important so expo-av's inline-style overrides
// (which run on every React render) can never win. We target by ID suffix so
// cover/contain can switch dynamically as video metadata loads.
if (typeof document !== 'undefined') {
  const _s = document.createElement('style');
  _s.textContent =
    '[id$="-cover"] video{position:absolute!important;inset:0!important;' +
    'width:100%!important;height:100%!important;object-fit:cover!important;}' +
    '[id$="-contain"] video{position:absolute!important;inset:0!important;' +
    'width:100%!important;height:100%!important;object-fit:contain!important;}';
  document.head.appendChild(_s);
}

const { height: SCREEN_H, width: SCREEN_W } = Dimensions.get('window');
/** Until a film has failed. A film that is not known yet is `undefined`, and that may fail too. */ const NOTHING_FAILED = null;

export interface WatchVideoCellProps {
  id: string;
  /** The size of the list it is one page of. Without them it fills the screen. */
  width?: number;
  height?: number;
  sessionId?: string;
  observationEligible?: boolean;
  videoUrl: string;
  captionSource?: string;
  posterUrl: string | null;
  isActive: boolean;
  isViewable?: boolean; /** It is one swipe away: a private film asks for its address already, so it starts at once. */ signAhead?: boolean;
  playbackEligible?: boolean;
  isMuted: boolean;
  /** Called on every playback tick. `durationMs` is null until the video metadata loads. */
  onProgress: (ratio: number, durationMs: number | null) => void;
  /** Called once the cell is fully registered so the playback manager can control it. */
  onVideoRef?: (id: string, ref: React.RefObject<Video | null>) => void;
  onVideoUnmount?: (id: string) => void; /** Whether "Video unavailable" stands there now, in place of a film. */ onUnavailable?: (gone: boolean) => void; /** Where it stands: below the bars, above the words. */ markTop?: number;
}

export interface WatchVideoCellHandle {
  videoRef: React.RefObject<Video | null>;
}

export const WatchVideoCell = forwardRef<WatchVideoCellHandle, WatchVideoCellProps>(
  function WatchVideoCell(
    { id, width = SCREEN_W, height = SCREEN_H, sessionId, observationEligible = true, videoUrl, captionSource, posterUrl: rawPoster, isActive, isViewable = isActive, signAhead = false, playbackEligible = true, isMuted, onProgress, onVideoRef, onVideoUnmount, onUnavailable, markTop },
    ref,
  ) {
    const posterUrl = imageHydrationRef(rawPoster);
    const videoRef = useRef<Video>(null);
    const [controller, setController] = useState<Video | null>(null);
    const captureVideo = useCallback((video: Video | null) => { videoRef.current = video; setController(video); }, []);
    const [isBuffering, setIsBuffering] = useState(true);
    // The player reports an error once and lets go of the film. Nothing starts it again but another film, so the first one counts.
    const [failed, setFailed] = useState<unknown>(NOTHING_FAILED);
    const [captionStatus, setCaptionStatus] = useState<{ source: string; status: AVPlaybackStatus } | null>(null);
    const captionsEnabled = useFeatureFlags().isEnabled('media_captions_enabled');
    const layer = usePostPlaybackLayer();
    const position = useRef(0);
    const [resumeAt, setResumeAt] = useState<number | null>(null);
    const resumeStatus = React.useMemo(() => resumeAt !== null ? { positionMillis: resumeAt } : {}, [resumeAt]);
    useEffect(() => {
      if (!layer.allowed) setResumeAt(isViewable && position.current > 0 ? position.current : null);
    }, [layer.allowed, isViewable]);
    const shouldPlay = isActive && playbackEligible && layer.allowed && !(Platform.OS === 'web' && resumeAt !== null);
    // The captions of a video that was started stay while it is paused, as in every other player: a pause is for reading. They go when the video, or the page, is left.
    const [captioned, setCaptioned] = useState(shouldPlay), inFront = isViewable && playbackEligible && layer.allowed;
    if (shouldPlay ? !captioned : captioned && !inFront) setCaptioned(shouldPlay);
    // A private film is signed first, as in the grid and the feed, and only the signed address reaches the player.
    // One that got no signature rests while it is out of sight. Whoever comes to it then asks again, once: on a return, and on the first visit too.
    const [resting, setResting] = useState(false);
    const { resolved } = useHydratedMedia((isViewable || signAhead) && !resting ? [videoUrl] : []), film = playbackUriState(videoUrl, resolved);
    useEffect(() => { if (film.state === 'unavailable') setResting(true); }, [isViewable]); useEffect(() => { if (isViewable && resting) setResting(false); }, [isViewable, resting]); // eslint-disable-line react-hooks/exhaustive-deps
    const playback = useAdaptivePlayback(captionSource ?? videoUrl, film.state === 'ready' ? film.uri : '', shouldPlay), hasHardFailed = failed !== NOTHING_FAILED && failed === playback.source, giveUp = () => setFailed(playback.source);
    const dubbing = useMediaDubbingSession({ source: captionSource ?? videoUrl, active: shouldPlay && !hasHardFailed,
      controller, controlSource: { shouldPlay, isMuted, volume: 1, rate: 1 } });
    const reportView = useWatchViewReporting({ mediaId: id, sessionId, visible: isViewable, eligible: shouldPlay && observationEligible });
    const mountedRef = useRef(true); useTellSight(id, isViewable); useEffect(() => { if (isViewable) setFailed(NOTHING_FAILED); }, [isViewable]); const unavailable = hasHardFailed || film.state === 'unavailable'; useEffect(() => { onUnavailable?.(unavailable); }, [unavailable, onUnavailable]);
    const { resizeMode, needsLetterbox, onReadyForDisplay } = useSmartVideoFit(width, height);

    // Expose videoRef to parent via imperative handle.
    useImperativeHandle(ref, () => ({ videoRef }), []);

    // Register / unregister with the playback manager.
    useEffect(() => {
      onVideoRef?.(id, videoRef as React.RefObject<Video | null>);
      return () => {
        mountedRef.current = false;
        onVideoUnmount?.(id);
      };
    }, [id, onVideoRef, onVideoUnmount]);

    // React to isActive changes: play or pause.
    useEffect(() => {
      if (hasHardFailed) return;
      if (shouldPlay) {
        videoRef.current?.playAsync().catch(() => {});
      } else {
        videoRef.current?.pauseAsync().catch(() => {});
        // Reset position so the next time this cell becomes active it starts fresh.
        if (!isViewable) videoRef.current?.setPositionAsync(0).catch(() => {});
      }
    }, [isViewable, shouldPlay, hasHardFailed]);

    const handleStatus = useCallback(
      (status: AVPlaybackStatus) => {
        if (!mountedRef.current || !layer.isCurrent()) return;
        reportView(status);
        dubbing.playback.onSourceStatus(status);
        if (captionsEnabled) setCaptionStatus({ source: videoUrl, status });

        if (!status.isLoaded) {
          if ((status as any).error) {
            if (playback.rejectAdaptive()) return;
            // It once waited for three errors in a row.
            // The second never came: a film that could not be loaded stood there as a wheel that turns for ever, or in a
            // browser as a black page without a word.
            //
            // It is tried again when somebody comes back to the video.
            // Another film is tried at once: the address of a private one is given out anew from time to time.
            // `rejectAdaptive` above is such a case. It goes on with the plain file.
            setFailed(playback.source);
          }
          return;
        }

        setIsBuffering(status.isBuffering ?? false);

        if (resumeAt == null) position.current = status.positionMillis;
        const dur = status.durationMillis;
        if (dur && dur > 0) {
          onProgress(status.positionMillis / dur, dur);
        } else {
          onProgress(0, null);
        }
      },
      [reportView, onProgress, captionsEnabled, videoUrl, playback.source, playback.rejectAdaptive, dubbing.playback.onSourceStatus, layer.isCurrent, resumeAt],
    );

    // ── Failure state ─────────────────────────────────────────────────────────

    if (unavailable) { // 2026-10-24: a source no player can load is unavailable — never handed to <Video>
      return (
        <View style={[s.cell, { width, height }]}>
          {posterUrl ? (
            <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" />
          ) : null}
          <View style={[s.failureOverlay, { paddingTop: markTop ?? openPart(height) }]} pointerEvents="none">
            <View style={s.failureBadge}>
              <PlayCircle size={20} color="#fff" strokeWidth={2.2} />
              <Text style={s.failureText}>Video unavailable</Text>
            </View>
          </View>
        </View>
      );
    }

    if (film.state === 'resolving') {
      return (
        <View style={[s.cell, { width, height }]}>
          {posterUrl ? <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" /> : null}
          {shouldPlay ? (
            <View style={s.spinnerOverlay} pointerEvents="none" testID="watch-video-resolving">
              <View style={tailStyles.spinnerBadge}><ActivityIndicator size="large" color="rgba(255,255,255,0.8)" /></View>
            </View>
          ) : null}
        </View>
      );
    }

    return (
      <View nativeID={`watch-cell-${id}-${needsLetterbox ? 'contain' : 'cover'}`} style={[s.cell, { width, height }]}>
        {needsLetterbox && !isBuffering ? <VideoBlurBackdrop uri={posterUrl} /> : null}
        {layer.allowed && <Video
          status={resumeStatus}
          onLoad={async () => {
            if (resumeAt == null) return;
            const target = videoRef.current;
            try { if (Platform.OS === 'web') await target?.setPositionAsync(resumeAt); }
            catch { if (layer.isCurrent() && target === videoRef.current) giveUp(); }
            if (mountedRef.current && layer.isCurrent() && target === videoRef.current) setResumeAt(null);
          }}
          ref={captureVideo}
          source={playback.source}
          style={{ position: 'absolute', top: 0, left: 0, width, height }}
          resizeMode={resizeMode}
          shouldPlay={shouldPlay}
          isLooping
          isMuted={isMuted || dubbing.playback.muteOriginal}
          useNativeControls={false}
          onPlaybackStatusUpdate={handleStatus} onError={Platform.OS === 'web' ? giveUp : undefined /* There the status says nothing of an error. */}
          onReadyForDisplay={onReadyForDisplay}
          progressUpdateIntervalMillis={captionsEnabled || dubbing.enabled ? 100 : 500}
        />}

        {/* Poster: shown while buffering (avoids black flash during seek). */}
        {isBuffering && posterUrl ? (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            <CachedImage
              source={{ uri: posterUrl }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              fallbackLabel=""
            />
          </View>
        ) : null}

        {/* Buffering spinner overlay */}
        {isBuffering && shouldPlay ? (
          <View style={s.spinnerOverlay} pointerEvents="none">
            <View style={tailStyles.spinnerBadge}><ActivityIndicator size="large" color="rgba(255,255,255,0.8)" /></View>
          </View>
        ) : null}
        <MediaCaptionControls source={captionSource ?? videoUrl} status={captionStatus?.source === videoUrl ? captionStatus.status : null} active={captioned} onSourceChanged={dubbing.invalidate} watch={id} />
        <MediaDubbingSession session={dubbing} watch={id} />
      </View>
    );
  },
);

const s = StyleSheet.create({
  cell: {
    backgroundColor: color.ink,
    overflow: 'hidden',
  },
  spinnerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // In the open part of the picture, between the bars above and the words below. The poster stays as it is.
  failureOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
  },
  failureBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingLeft: 12, paddingRight: 16, paddingVertical: 10, borderRadius: 999,
    backgroundColor: 'rgba(20,20,22,0.71)', // census-media §31.12: "Video unavailable" clears 4.5:1 on it over a white poster
  },
  failureText: {
    fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3,
    color: '#fff',
  },
});

// ── census-media §31.12 — appended at the TAIL so no line cited above moves ────
// The buffering spinner was drawn straight on the poster: 1.00:1 over a poster
// its own colour. It now sits on an ink badge; 0.52 is the least alpha at which
// it clears 3:1 over any poster.
const tailStyles = StyleSheet.create({
  spinnerBadge: { padding: 10, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.52)' },
});
import { playbackUriState } from '../../services/playbackUri.ts'; import { useHydratedMedia } from '../../services/mediaUrl.ts'; // 2026-10-24 video playback: the one playback rule
