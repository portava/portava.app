/**
 * livekitBridge — the real LiveKitBridge implementation over
 * @livekit/react-native.
 *
 * CallContext owns all call state; this module only translates the bridge
 * port's verbs into LiveKit SDK calls. The native WebRTC module is absent in
 * Expo Go and on web, so everything is loaded lazily with require() inside
 * try/catch (dynamic `await import()` breaks under jest-expo) and
 * createLiveKitBridge() returns null when the SDK is unavailable — CallContext
 * then fails gracefully with its "not available in this build" message.
 */
import { Platform } from 'react-native';
import type { LiveKitBridge } from '../context/CallContext.tsx';

type LiveKitModule = typeof import('@livekit/react-native');

let _mod: LiveKitModule | null | undefined;

function loadSdk(): LiveKitModule | null {
  if (_mod !== undefined) return _mod;
  if (Platform.OS === 'web') { _mod = null; return _mod; }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@livekit/react-native') as LiveKitModule;
    // registerGlobals wires the WebRTC primitives; throws in Expo Go where the
    // native module is missing.
    mod.registerGlobals();
    _mod = mod;
  } catch {
    _mod = null;
  }
  return _mod;
}

/** Null when the native LiveKit SDK is unavailable (Expo Go / web). */
export function createLiveKitBridge(): LiveKitBridge | null {
  const sdk = loadSdk();
  if (!sdk) return null;

  // livekit-client is a transitive dependency of @livekit/react-native.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Room, RoomEvent, ConnectionState } = require('livekit-client');

  let room: any = null;
  let revision = 0;
  // AudioSession is process-wide. Keep slow native starts/stops ordered even
  // when the user hangs up and immediately enters another room.
  let audio = Promise.resolve();
  function routeAudio(attempt: number, start: boolean) {
    audio = audio.then(async () => {
      if (revision !== attempt) return;
      try {
        if (start) await sdk!.AudioSession.startAudioSession();
        else await sdk!.AudioSession.stopAudioSession();
      } catch { /* non-critical */ }
    });
    return audio;
  }
  let connListeners: Array<(s: 'connected' | 'reconnecting' | 'disconnected') => void> = [];
  let speakerListeners: Array<(userIds: string[]) => void> = [];

  const emit = (s: 'connected' | 'reconnecting' | 'disconnected') => {
    for (const cb of connListeners) cb(s);
  };

  // Server mints LiveKit tokens with identity = userId (livekitService), so
  // participant identities map 1:1 to app user ids — no lookup needed.
  const emitSpeakers = (speakers: any[]) => {
    const ids = (speakers ?? [])
      .map((p) => p?.identity)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    for (const cb of speakerListeners) cb(ids);
  };

  return {
    async connect({ url, token, videoEnabled, microphoneEnabled = true }) {
      const attempt = ++revision;
      const previous = room;
      room = null;
      if (previous) { try { await previous.disconnect(); } catch { /* already down */ } }
      if (attempt !== revision) return;
      const next = new Room();
      room = next;
      next.on(RoomEvent.ConnectionStateChanged, (state: any) => {
        if (room !== next) return;
        if (state === ConnectionState.Connected) emit('connected');
        else if (state === ConnectionState.Reconnecting) emit('reconnecting');
        else if (state === ConnectionState.Disconnected) emit('disconnected');
      });
      next.on(RoomEvent.ActiveSpeakersChanged, (speakers: any[]) => {
        if (room === next) emitSpeakers(speakers);
      });
      await next.connect(url, token);
      if (room !== next) {
        try { await next.disconnect(); } catch { /* late connection */ }
        return;
      }
      if (microphoneEnabled) await next.localParticipant.setMicrophoneEnabled(true);
      if (room !== next) return;
      if (videoEnabled) await next.localParticipant.setCameraEnabled(true);
      // Calls default to the earpiece-style audio session managed by the SDK;
      // speakerphone is a user toggle below.
      await routeAudio(attempt, true);
    },

    async disconnect() {
      const attempt = ++revision;
      const r = room;
      room = null;
      connListeners = [];
      speakerListeners = [];
      if (r) { try { await r.disconnect(); } catch { /* already down */ } }
      await routeAudio(attempt, false);
    },

    async setMicEnabled(on) {
      await room?.localParticipant?.setMicrophoneEnabled(on);
    },

    async setCameraEnabled(on) {
      await room?.localParticipant?.setCameraEnabled(on);
    },

    async flipCamera() {
      const pub = room?.localParticipant?.getTrackPublication?.('camera')
        ?? [...(room?.localParticipant?.videoTrackPublications?.values?.() ?? [])][0];
      const track: any = pub?.track;
      if (!track) return;
      const current = track.mediaStreamTrack?.getSettings?.().facingMode;
      await track.restartTrack?.({ facingMode: current === 'environment' ? 'user' : 'environment' });
    },

    async setSpeakerphone(on) {
      try {
        await sdk.AudioSession.configureAudio({
          android: { audioTypeOptions: on ? sdk.AndroidAudioTypePresets.media : sdk.AndroidAudioTypePresets.communication },
          ios: { defaultOutput: on ? 'speaker' : 'earpiece' },
        });
      } catch { /* non-critical */ }
    },

    onConnectionState(cb) {
      connListeners.push(cb);
      return () => { connListeners = connListeners.filter((x) => x !== cb); };
    },

    onActiveSpeakers(cb) {
      speakerListeners.push(cb);
      return () => { speakerListeners = speakerListeners.filter((x) => x !== cb); };
    },
  };
}
