/**
 * Telegraph §6.3 — a voice message, with waveform, seek and playback speed.
 *
 * Spec §6.3, verbatim: "Voice: waveform, seek, playback speed, optional
 * transcript/translation."
 *
 * Three of the four. There is no transcript, because there is no speech-to-text
 * provider in this tree — see `services/telegraph/voice.ts` for why a nullable
 * field nothing writes was not added instead.
 *
 * ── THE BUCKET IS PRIVATE, SO THE URL MUST BE SIGNED ────────────────────────
 * `post-media` is a private bucket. A stored voice note's `url` is a bare
 * `post-media/<path>` reference, which does not load in anything until
 * `useHydratedMedia` has exchanged it for a signed URL — the same gate every
 * image on every surface goes through. A player that handed the raw reference
 * to `Audio.Sound` would show a play button that silently never plays.
 *
 * ── §11.3, ENFORCED RATHER THAN ASSUMED ─────────────────────────────────────
 * "Do not encode delivery/availability solely by color." The player's state is
 * a WORD and an icon, never a colour alone: the duration is always shown, the
 * speed control shows "1x"/"1.5x"/"2x" as text, and a failure says so in words.
 *
 * ── §11.3 AND THE SEEK THAT WAS REACHABLE ONLY BY POINTING AT A PIXEL ───────
 * The waveform reads `locationX` from a tap. That is the whole of the seek, and
 * a person using VoiceOver, TalkBack or Switch Control cannot produce one — so
 * the control announced itself `adjustable`, promising an adjustment gesture,
 * and implemented none. It now carries a real `accessibilityValue`, real
 * increment/decrement actions and a handler that performs the same seek the tap
 * does. The BARS themselves are decoration and are hidden from the reader:
 * unhidden they were 48 unlabelled stops between the play button and the
 * duration, each announcing nothing.
 *
 * ── WHAT THIS DOES NOT DO ───────────────────────────────────────────────────
 * It does not auto-play, it does not continue into the next voice note, and it
 * releases the sound when it unmounts. A conversation that started playing
 * audio on scroll would be a privacy event in a public place.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native'; import { avatar } from '../../../theme/tokens.ts';
import { Play, Pause, AlertCircle } from 'lucide-react-native';
import { useHydratedMedia } from '../../../services/mediaUrl.ts';
import { useMediaScopeKey } from '../../../hooks/useMediaScopeKey.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts'; import { pressedLook, say } from '../ui/look.ts'; import { corner } from '../../../theme/brand.ts';
import { useTicketInk } from '../ui/MessageTicket.tsx'; import { useSharedCardWidth } from '../sharing/useSharedCardWidth.ts';
import {
  ACCESSIBILITY_SEEK_STEP_SECONDS,
  WAVEFORM_BARS,
  downsampleWaveform,
  formatDuration,
  nextPlaybackSpeed,
  playedFraction,
  seekMillisForStep,
  seekMillisForTap,
} from './voicePolicy.ts';

export interface VoiceMessagePlayerProps {
  /** The stored `post-media/<path>` reference. */
  url: string;
  durationSeconds: number;
  waveform?: number[] | null;
  mine?: boolean;
  /**
   * Injected in tests. Production passes nothing and the component loads
   * `expo-av` lazily, so a screen that renders no voice note never pulls the
   * native AV module in.
   */
  createSound?: (uri: string) => Promise<VoiceSoundHandle>;
}

/** The slice of `expo-av`'s `Audio.Sound` this player uses. */
export interface VoiceSoundHandle {
  playAsync(): Promise<unknown>;
  pauseAsync(): Promise<unknown>;
  setRateAsync(rate: number, shouldCorrectPitch: boolean): Promise<unknown>;
  setPositionAsync(millis: number): Promise<unknown>;
  unloadAsync(): Promise<unknown>;
  setOnPlaybackStatusUpdate(cb: (status: any) => void): void;
}

async function loadExpoAvSound(uri: string): Promise<VoiceSoundHandle> {
  const { Audio } = await import('expo-av');
  const { resolveMediaRequestSources } = await import('../../../services/mediaRequestSource.ts');
  const source = (await resolveMediaRequestSources({ voice: uri })).voice;
  if (!source) throw new Error('Voice media is unavailable');
  const { sound } = await Audio.Sound.createAsync(source, { shouldPlay: false });
  return sound as unknown as VoiceSoundHandle;
}

export function VoiceMessagePlayer({
  url,
  durationSeconds,
  waveform,
  mine = false,
  createSound,
}: VoiceMessagePlayerProps) {
  const palette = useTelegraphPalette();
  const ink = useTicketInk(mine), width = useSharedCardWidth();

  const urlList = React.useMemo(() => [url], [url]);
  const { resolved, loading: signing } = useHydratedMedia(urlList);
  const signedUrl = resolved[url] ?? null;
  const scopeKey = useMediaScopeKey();
  const sourceKey = JSON.stringify([scopeKey, signedUrl]);
  const currentSourceKey = React.useRef(sourceKey);
  currentSourceKey.current = sourceKey;

  const [playing, setPlaying] = React.useState(false);
  const [positionMillis, setPositionMillis] = React.useState(0);
  const [speed, setSpeed] = React.useState<number>(1);
  const [failed, setFailed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [barWidth, setBarWidth] = React.useState(0);

  const soundRef = React.useRef<VoiceSoundHandle | null>(null);
  const soundSourceKey = React.useRef<string | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Release the native player. Without this, backing out of a thread while
      // a voice note is playing leaves the audio running over the next screen.
      const s = soundRef.current;
      soundRef.current = null;
      if (s) void s.unloadAsync().catch(() => {});
    };
  }, []);

  React.useEffect(() => {
    const old = soundRef.current;
    soundRef.current = null;
    soundSourceKey.current = null;
    if (old) void old.unloadAsync().catch(() => {});
    setPlaying(false); setPositionMillis(0); setFailed(false);
  }, [sourceKey]);

  const bars = React.useMemo(() => {
    const down = downsampleWaveform(waveform ?? [], WAVEFORM_BARS);
    // §11.3: a missing derivative degrades, it does not block. A voice note
    // with no waveform draws an even band and is fully playable.
    if (down.length === 0) return new Array(WAVEFORM_BARS).fill(0.35);
    return down;
  }, [waveform]);

  const ensureSound = React.useCallback(async (): Promise<VoiceSoundHandle | null> => {
    if (soundRef.current && soundSourceKey.current === sourceKey) return soundRef.current;
    if (!signedUrl) return null;
    try {
      const make = createSound ?? loadExpoAvSound;
      const sound = await make(signedUrl);
      if (!mountedRef.current || currentSourceKey.current !== sourceKey) {
        void sound.unloadAsync().catch(() => {});
        return null;
      }
      sound.setOnPlaybackStatusUpdate((status: any) => {
        if (!mountedRef.current || currentSourceKey.current !== sourceKey) return;
        if (status?.isLoaded === false) return;
        if (typeof status?.positionMillis === 'number') setPositionMillis(status.positionMillis);
        if (status?.didJustFinish) {
          setPlaying(false);
          setPositionMillis(0);
        } else if (typeof status?.isPlaying === 'boolean') {
          setPlaying(status.isPlaying);
        }
      });
      soundRef.current = sound;
      soundSourceKey.current = sourceKey;
      return sound;
    } catch {
      if (mountedRef.current && currentSourceKey.current === sourceKey) setFailed(true);
      return null;
    }
  }, [signedUrl, createSound, sourceKey]);

  const onToggle = React.useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const sound = await ensureSound();
      if (!sound) {
        setFailed(true);
        return;
      }
      setFailed(false);
      if (playing) {
        await sound.pauseAsync();
        setPlaying(false);
      } else {
        await sound.setRateAsync(speed, true);
        await sound.playAsync();
        setPlaying(true);
      }
    } catch {
      setFailed(true);
      setPlaying(false);
    } finally {
      setBusy(false);
    }
  }, [busy, ensureSound, playing, speed]);

  const onCycleSpeed = React.useCallback(async () => {
    const next = nextPlaybackSpeed(speed);
    setSpeed(next);
    const sound = soundRef.current;
    if (sound) {
      try {
        await sound.setRateAsync(next, true);
      } catch {
        /* a rate the device will not take is not a reason to stop playback */
      }
    }
  }, [speed]);

  const onSeek = React.useCallback(
    async (x: number) => {
      const millis = seekMillisForTap(x, barWidth, durationSeconds, bars.length);
      // Move the playhead immediately so the bar responds to the tap even if
      // the sound has not loaded yet; the status update will confirm it.
      setPositionMillis(millis);
      const sound = await ensureSound();
      if (!sound) return;
      try {
        await sound.setPositionAsync(millis);
      } catch {
        /* a seek the device refuses leaves the playhead where the user put it */
      }
    },
    [barWidth, bars.length, durationSeconds, ensureSound],
  );

  /**
   * The same seek, reached without a gesture.
   *
   * Shares `ensureSound` and `setPositionMillis` with `onSeek` on purpose: two
   * code paths to the playhead is how one of them drifts, and the one that
   * drifts is always the one nobody can see.
   */
  const onAccessibilitySeek = React.useCallback(
    async (actionName: string) => {
      if (actionName !== 'increment' && actionName !== 'decrement') return;
      const millis = seekMillisForStep(
        positionMillis,
        durationSeconds,
        actionName === 'increment' ? 1 : -1,
      );
      setPositionMillis(millis);
      const sound = await ensureSound();
      if (!sound) return;
      try {
        await sound.setPositionAsync(millis);
      } catch {
        /* same posture as the tap: the playhead stays where the person put it */
      }
    },
    [positionMillis, durationSeconds, ensureSound],
  );

  const fraction = playedFraction(positionMillis, durationSeconds);
  const playedBars = Math.round(fraction * bars.length);
  const remaining = Math.max(0, durationSeconds - Math.floor(positionMillis / 1000));
  const positionSeconds = Math.floor(positionMillis / 1000);
  // The duration field changes MEANING when playback starts — total before,
  // remaining during — and "0:12" does not say which it is. Sighted readers have
  // the play/pause icon beside it; the label is that icon, in words.
  const showingRemaining = playing || positionMillis > 0;
  const durationLabel = showingRemaining
    ? `${formatDuration(remaining)} remaining`
    : `Length ${formatDuration(durationSeconds)}`;

  return (
    <View style={[styles.wrap, { width, backgroundColor: ink.ground }]} testID="telegraph-kind-voice">
      <View style={styles.row}>
        <Pressable
          onPress={onToggle}
          disabled={signing}
          accessibilityRole="button"
          accessibilityLabel={playing ? 'Pause voice message' : 'Play voice message'}
          accessibilityState={{ disabled: signing, busy: signing, selected: playing }}
          hitSlop={8}
          style={({ pressed }) => [styles.playButton, { backgroundColor: ink.button }, pressed && pressedLook]}
          testID="telegraph-voice-toggle"
        >
          {signing ? (
            <ActivityIndicator size="small" color={ink.buttonText} testID="telegraph-voice-loading" />
          ) : playing ? (
            <Pause size={20} strokeWidth={2.4} color={ink.buttonText} fill={ink.buttonText} />
          ) : (
            <Play size={20} strokeWidth={2.4} color={ink.buttonText} fill={ink.buttonText} style={styles.playMark} />
          )}
        </Pressable>

        <Pressable
          style={styles.waveWrap}
          onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
          onPress={(e) => void onSeek(e.nativeEvent.locationX)}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Seek within voice message"
          // `adjustable` PROMISES a swipe-up/swipe-down adjustment. These three
          // props are that promise kept; without them the role was a lie and the
          // seek was reachable only by tapping a chosen pixel.
          accessibilityValue={{
            min: 0,
            max: Math.max(0, Math.round(durationSeconds)),
            now: positionSeconds,
            text: `${formatDuration(positionSeconds)} of ${formatDuration(durationSeconds)}`,
          }}
          accessibilityActions={[
            { name: 'increment', label: `Forward ${ACCESSIBILITY_SEEK_STEP_SECONDS} seconds` },
            { name: 'decrement', label: `Back ${ACCESSIBILITY_SEEK_STEP_SECONDS} seconds` },
          ]}
          onAccessibilityAction={(e) => void onAccessibilitySeek(e.nativeEvent.actionName)}
          testID="telegraph-voice-wave"
        >
          {/*
            DECORATION. The bars carry nothing the value above does not, and
            unhidden they are 48 unlabelled nodes a reader stops at one by one.
          */}
          <View
            style={styles.waveBars}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID="telegraph-voice-bars"
          >
            {bars.map((amp, i) => (
              <View
                key={i}
                testID={`telegraph-voice-bar-${i}`}
                style={[
                  styles.bar,
                  {
                    height: 4 + amp * 26,
                    backgroundColor: ink.words, opacity: i < playedBars ? 1 : 0.32,
                  },
                ]}
              />
            ))}
          </View>
        </Pressable>

        <Pressable
          onPress={() => void onCycleSpeed()}
          accessibilityRole="button"
          accessibilityLabel={`Playback speed ${speed}x. Tap to change.`}
          hitSlop={8}
          style={[styles.speed, { backgroundColor: ink.fill }]}
          testID="telegraph-voice-speed"
        >
          {/* §11.3 — the speed is a WORD, not a colour or a bar height. */}
          <Text style={[styles.speedText, { color: ink.words }]}>{speed}x</Text>
        </Pressable>
      </View>

      <View style={styles.foot}>
        <Text style={[styles.kindWord, { color: ink.quiet }]}>Voice</Text>
        <Text
          style={[styles.duration, { color: ink.quiet }]}
          accessibilityLabel={durationLabel}
          testID="telegraph-voice-duration"
        >
          {formatDuration(showingRemaining ? remaining : durationSeconds)}
        </Text>
      </View>

      {failed ? (
        <View
          style={styles.errorRow}
          // Drawn is not announced. Pressing Play and hearing nothing is
          // indistinguishable from a missed tap unless this speaks.
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          testID="telegraph-voice-error"
        >
          <AlertCircle size={16} strokeWidth={2.3} color={mine ? ink.words : palette.attention} />
          <Text style={[styles.errorText, { color: mine ? ink.words : palette.attentionText }]}>This voice message could not be played.</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: '100%', borderRadius: corner.ticket, paddingVertical: 12, paddingHorizontal: 12, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  playButton: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center' },
  playMark: { marginLeft: 2 },
  waveWrap: { flex: 1, minWidth: 60, height: 44, justifyContent: 'center' },
  waveBars: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 32 },
  bar: { width: 2, borderRadius: 1 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 54 },
  kindWord: { ...say.tiny },
  duration: { ...say.tiny, fontVariant: ['tabular-nums'] },
  speed: { minWidth: 44, minHeight: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  speedText: { ...say.small, fontWeight: '700', fontVariant: ['tabular-nums'] },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 4 },
  errorText: { ...say.small, flex: 1 },
});

export default VoiceMessagePlayer;
