/**
 * WatchVideoCell — full-screen video cell for the Watch paging list.
 *
 * Responsibilities:
 *   - Plays when isActive=true, pauses (and optionally resets position) when false.
 *   - Shows poster image while buffering to avoid black flashes.
 *   - Reports playback progress via onProgress(ratio 0–1).
 *   - After 3 consecutive load failures, shows the playback-failed state.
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
import { color, type as t } from '../../theme/tokens.ts';
import { usePostPlaybackLayer } from '../../hooks/usePostPlaybackLayer.ts';
import { useSmartVideoFit } from '../../hooks/useSmartVideoFit.ts';
import { VideoBlurBackdrop } from '../ui/VideoBlurBackdrop.tsx';
import { MediaCaptionControls } from './MediaCaptionControls.tsx';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { useAdaptivePlayback } from '../../hooks/useAdaptivePlayback.ts';
import { useWatchViewReporting } from '../../hooks/useWatchViewReporting.ts';
import { MediaDubbingSession, useMediaDubbingSession } from './MediaDubbingSession.tsx';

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
const MAX_FAILURES = 3;

export interface WatchVideoCellProps {
  id: string;
  sessionId?: string;
  observationEligible?: boolean;
  videoUrl: string;
  captionSource?: string;
  posterUrl: string | null;
  isActive: boolean;
  isViewable?: boolean;
  playbackEligible?: boolean;
  isMuted: boolean;
  /** Called on every playback tick. `durationMs` is null until the video metadata loads. */
  onProgress: (ratio: number, durationMs: number | null) => void;
  /** Called once the cell is fully registered so the playback manager can control it. */
  onVideoRef?: (id: string, ref: React.RefObject<Video | null>) => void;
  onVideoUnmount?: (id: string) => void;
}

export interface WatchVideoCellHandle {
  videoRef: React.RefObject<Video | null>;
}

export const WatchVideoCell = forwardRef<WatchVideoCellHandle, WatchVideoCellProps>(
  function WatchVideoCell(
    { id, sessionId, observationEligible = true, videoUrl, captionSource, posterUrl: rawPoster, isActive, isViewable = isActive, playbackEligible = true, isMuted, onProgress, onVideoRef, onVideoUnmount },
    ref,
  ) {
    const posterUrl = imageHydrationRef(rawPoster);
    const videoRef = useRef<Video>(null);
    const [controller, setController] = useState<Video | null>(null);
    const captureVideo = useCallback((video: Video | null) => { videoRef.current = video; setController(video); }, []);
    const [isBuffering, setIsBuffering] = useState(true);
    const [failureCount, setFailureCount] = useState(0);
    const [hasHardFailed, setHasHardFailed] = useState(false);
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
    const playback = useAdaptivePlayback(captionSource ?? videoUrl, videoUrl, shouldPlay);
    const dubbing = useMediaDubbingSession({ source: captionSource ?? videoUrl, active: shouldPlay && !hasHardFailed,
      controller, controlSource: { shouldPlay, isMuted, volume: 1, rate: 1 } });
    const reportView = useWatchViewReporting({ mediaId: id, sessionId, visible: isViewable, eligible: shouldPlay && observationEligible });
    const mountedRef = useRef(true);
    const { resizeMode, needsLetterbox, onReadyForDisplay } = useSmartVideoFit(SCREEN_W, SCREEN_H);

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
            setFailureCount((c) => {
              const next = c + 1;
              if (next >= MAX_FAILURES) setHasHardFailed(true);
              return next;
            });
          }
          return;
        }

        // Reset failure count on successful load.
        if (failureCount > 0) setFailureCount(0);

        setIsBuffering(status.isBuffering ?? false);

        if (resumeAt == null) position.current = status.positionMillis;
        const dur = status.durationMillis;
        if (dur && dur > 0) {
          onProgress(status.positionMillis / dur, dur);
        } else {
          onProgress(0, null);
        }
      },
      [reportView, failureCount, onProgress, captionsEnabled, videoUrl, playback.rejectAdaptive, dubbing.playback.onSourceStatus, layer.isCurrent, resumeAt],
    );

    // ── Failure state ─────────────────────────────────────────────────────────

    if (hasHardFailed || !isLoadablePlaybackUri(videoUrl)) { // 2026-10-24: a source no player can load is unavailable — never handed to <Video>
      return (
        <View style={s.cell}>
          {posterUrl ? (
            <CachedImage source={{ uri: posterUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" />
          ) : null}
          <View style={s.failureOverlay}>
            <PlayCircle size={40} color="rgba(255,255,255,0.7)" />
            <Text style={s.failureText}>{tr('media.videoUnavailable')}</Text>
          </View>
        </View>
      );
    }

    return (
      <View nativeID={`watch-cell-${id}-${needsLetterbox ? 'contain' : 'cover'}`} style={s.cell}>
        {needsLetterbox && !isBuffering ? <VideoBlurBackdrop uri={posterUrl} /> : null}
        {layer.allowed && <Video
          status={resumeStatus}
          onLoad={async () => {
            if (resumeAt == null) return;
            const target = videoRef.current;
            try { if (Platform.OS === 'web') await target?.setPositionAsync(resumeAt); }
            catch { if (layer.isCurrent() && target === videoRef.current) setHasHardFailed(true); }
            if (mountedRef.current && layer.isCurrent() && target === videoRef.current) setResumeAt(null);
          }}
          ref={captureVideo}
          source={playback.source}
          style={{ position: 'absolute', top: 0, start: 0, width: SCREEN_W, height: SCREEN_H }}
          resizeMode={resizeMode}
          shouldPlay={shouldPlay}
          isLooping
          isMuted={isMuted || dubbing.playback.muteOriginal}
          useNativeControls={false}
          onPlaybackStatusUpdate={handleStatus}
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
        <MediaCaptionControls source={captionSource ?? videoUrl} status={captionStatus?.source === videoUrl ? captionStatus.status : null} active={shouldPlay} onSourceChanged={dubbing.invalidate} />
        <MediaDubbingSession session={dubbing} />
      </View>
    );
  },
);

const s = StyleSheet.create({
  cell: {
    width: SCREEN_W,
    height: SCREEN_H,
    backgroundColor: color.ink,
    overflow: 'hidden',
  },
  spinnerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  failureOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(17,17,15,0.71)', // census-media §31.12: the least alpha at which "Video unavailable" clears 4.5:1 over a white poster; was 0.6
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  failureText: {
    ...t.small,
    color: 'rgba(255,255,255,0.7)',
  },
});

// ── census-media §31.12 — appended at the TAIL so no line cited above moves ────
// The buffering spinner was drawn straight on the poster: 1.00:1 over a poster
// its own colour. It now sits on an ink badge; 0.52 is the least alpha at which
// it clears 3:1 over any poster.
const tailStyles = StyleSheet.create({
  spinnerBadge: { padding: 10, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.52)' },
});
import { isLoadablePlaybackUri } from '../../services/playbackUri.ts'; import { tr } from '../../i18n/index.ts'; // 2026-10-24 video playback: the one playback rule
