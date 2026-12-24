/**
 * FeedAutoplayVideo — the muted, looping video a Pulse feed card plays while it
 * is the card the feed picked (lib/media/feedAutoplay.ts).
 *
 *   - MUTED, always. A feed scrolls past many videos, browsers refuse to start
 *     one with sound, and tapping the card opens the post, which plays it with
 *     sound. A small speaker-off badge says so.
 *   - SIGNED like every player (services/playbackUri.ts): a private-bucket ref
 *     mounts no <Video> until its signed URL is back. Until then, and if the
 *     video fails, the card keeps the poster it already draws underneath.
 *   - INVISIBLE until the first frame is ready, so the poster never flashes to
 *     black while the video loads.
 *   - TOUCH-THROUGH: the card's tap (open the post) and double-tap (stamp) are
 *     handled by the card, so nothing here takes a touch.
 *
 * The caller mounts it only for the one card that should play and unmounts it
 * when that changes, which also stops the video and frees the decoder.
 */
import { usePostPlaybackLayer } from '../../hooks/usePostPlaybackLayer.ts';
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Platform, View, StyleSheet } from 'react-native';
import { Video, ResizeMode } from 'expo-av';
import { VolumeX } from 'lucide-react-native';
import { useHydratedMedia } from '../../services/mediaUrl.ts';
import { hydratedMediaSource } from '../../services/mediaRequestSource.ts';
import { playbackUriState } from '../../services/playbackUri.ts';
import { avatar } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export interface FeedAutoplayVideoHandle { pause: () => Promise<void> }
type FeedVideoProps = { uri: string; muted?: boolean; initialPositionMillis?: number; onPositionChange?: (position: number) => void };
export const FeedAutoplayVideo = forwardRef<FeedAutoplayVideoHandle, FeedVideoProps>(function FeedAutoplayVideo(props, ref) {
  const layer = usePostPlaybackLayer();
  const position = useRef({ uri: props.uri, millis: props.initialPositionMillis ?? 0 });
  if (position.current.uri !== props.uri) position.current = { uri: props.uri, millis: props.initialPositionMillis ?? 0 };
  const notePosition = useCallback((millis: number) => {
    if (!layer.isCurrent() || props.uri !== position.current.uri) return;
    position.current.millis = millis;
    props.onPositionChange?.(millis);
  }, [layer.isCurrent, props.uri, props.onPositionChange]);
  return layer.allowed ? <FeedVideoDecoder key={props.uri} {...props} ref={ref} initialPositionMillis={position.current.millis} onPositionChange={notePosition} /> : null;
});
const FeedVideoDecoder = forwardRef<FeedAutoplayVideoHandle, FeedVideoProps>(function FeedVideoDecoder({ uri, muted = true, initialPositionMillis = 0, onPositionChange }, ref) {
  const player = useRef<Video>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const initialStatus = useRef({ positionMillis: initialPositionMillis }).current;
  const [resuming, setResuming] = useState(Platform.OS === 'web' && initialPositionMillis > 0);
  useImperativeHandle(ref, () => ({ pause: async () => {
    const status = await player.current?.pauseAsync();
    if (mounted.current && status?.isLoaded) onPositionChange?.(status.positionMillis);
  } }), [onPositionChange]);
  const { resolved, sources } = useHydratedMedia([uri]);
  const source = playbackUriState(uri, resolved);
  const [shownFor, setShownFor] = useState<string | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);

  if (source.state !== 'ready' || failedFor === source.uri) return null;
  const playbackUri = source.uri;
  const shown = shownFor === playbackUri;

  return (
    <View
      testID="feed-autoplay-video"
      style={[StyleSheet.absoluteFill, shown ? null : s.hidden]}
      pointerEvents="none"
    >
      <Video
        ref={player}
        key={playbackUri}
        source={hydratedMediaSource(playbackUri, sources) ?? undefined}
        style={StyleSheet.absoluteFill}
        resizeMode={ResizeMode.COVER}
        shouldPlay={!resuming}
        isLooping
        isMuted={muted}
        useNativeControls={false}
        status={initialStatus}
        onLoad={() => { if (resuming) void player.current?.setPositionAsync(initialStatus.positionMillis).then(() => { if (mounted.current) setResuming(false); }).catch(() => { if (mounted.current) setFailedFor(playbackUri); }); }}
        onPlaybackStatusUpdate={status => { if (mounted.current && !resuming && status.isLoaded) onPositionChange?.(status.positionMillis); }}
        onReadyForDisplay={() => setShownFor(playbackUri)}
        onError={() => setFailedFor(playbackUri)}
      />
      {shown && muted ? (
        <View style={s.mutedBadge} accessibilityLabel={tr('media.playingWithoutSoundTapVideoOpenFull')}>
          <VolumeX size={14} color="#fff" />
        </View>
      ) : null}
    </View>
  );
});

const s = StyleSheet.create({
  hidden: { opacity: 0 },
  mutedBadge: {
    position: 'absolute',
    top: 36, // under the card's date mark (top 16, right 14)
    end: 12,
    width: avatar.s28,
    height: avatar.s28,
    borderRadius: avatar.s28 / 2,
    backgroundColor: 'rgba(17,17,15,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
