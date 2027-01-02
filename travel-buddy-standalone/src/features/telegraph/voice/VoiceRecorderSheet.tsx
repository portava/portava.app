/**
 * Telegraph §6.1 — the composer's Voice entry, as a recorder.
 *
 * Spec §6.1: "[ + ]  Message…  [🎤]" and the `+` menu's Voice entry.
 *
 * ── THE SHAPE OF THE FLOW, AND WHY EACH STEP IS WHERE IT IS ─────────────────
 *   idle → recording → review → sending → (sent | failed)
 *
 * There is a REVIEW step, and it is not decoration. A voice note is the one
 * message kind a traveller cannot proof-read before sending, and this is a
 * messaging surface where an unsend does not exist on every deployment. So the
 * recording stops, the traveller hears what they are about to send, and sending
 * is a second, separate press. Discard is always available and is destructive
 * only to the local file.
 *
 * ── THE CEILING IS ENFORCED BY THE RECORDER, NOT BY THE SERVER'S 400 ────────
 * `recordingShouldStop` is checked on every meter tick, so a recording ENDS at
 * the ceiling. Letting it run and refusing it afterwards would mean the
 * traveller records six minutes and is then told the message cannot be sent —
 * the failure mode `composerMenu.ts` was written to avoid in the first place.
 *
 * ── PERMISSION ──────────────────────────────────────────────────────────────
 * A denied microphone permission is stated, once, in words, with no retry loop.
 * The sheet closes and the traveller is left where they were; it does not open
 * Settings on their behalf.
 *
 * ── WHAT IS INJECTED, AND WHY ───────────────────────────────────────────────
 * `expo-av`'s recorder is native and cannot run in a component test. It is
 * reached through `createRecorder`, which production leaves undefined (the real
 * module is then imported lazily, so a thread with no voice note never loads
 * it) and a test supplies. The same is true of `upload`/`send`. Everything
 * else in this file — the state machine, the ceiling, the waveform assembly,
 * the refusal to send a fumble — is ordinary code and is tested.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, AppState, Platform } from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { Mic, Square, Trash2, Send } from 'lucide-react-native'; import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useTelegraphPalette, useTelegraphStyles, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { makeSheetLook, pressedLook, say } from '../ui/look.ts';
import {
  VOICE_MAX_DURATION_SECONDS,
  WAVEFORM_MAX_PEAKS,
  downsampleWaveform,
  formatDuration,
  isSendableRecording,
  meteringToAmplitude,
  recordingShouldStop,
} from './voicePolicy.ts';
import { RECORDING_EXPIRED, uploadVoiceRecording, sendVoiceMessage } from './voiceApi.ts'; import { keptBack, UNCONFIRMED } from '../sharing/sendSharedCard.ts';
import { forgetRecording, keepRecording, keptRecording, type Turn, type VoiceAttempt } from './keptRecordings.ts'; import { holdRecording } from './recordingFiles.ts';
import { tellSentAnyway } from '../kinds/otherShares.ts';
import { showAlert } from '../../../lib/showAlert.ts';
import { newClientEventId } from '../../../services/clientEventId.ts';
import { currentAccountKey, onObservedLoginChange } from '../../../services/observedOwnerSnapshot.ts';
import { applyPlaybackAudioMode } from '../../../services/audio/playbackAudioMode.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

/** The slice of `expo-av`'s `Audio.Recording` this sheet uses. */
export interface VoiceRecorderHandle {
  stopAndUnloadAsync(): Promise<unknown>;
  getURI(): string | null;
  setOnRecordingStatusUpdate(cb: (status: any) => void): void;
  setProgressUpdateInterval(ms: number): void;
}

export type RecorderFactory = () => Promise<
  { ok: true; recorder: VoiceRecorderHandle } | { ok: false; reason: 'permission' | 'error' }
>;

async function createExpoAvRecorder(): ReturnType<RecorderFactory> {
  try {
    const { Audio } = await import('expo-av');
    return await startExpoAvRecording(Audio);
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/** The slice of expo-av's `Audio` the recorder uses. */
export type RecorderAudio = Pick<typeof import('expo-av').Audio, 'requestPermissionsAsync' | 'setAudioModeAsync' | 'Recording' | 'RecordingOptionsPresets'>;

/**
 * The expo-av recorder, given the `Audio` module. Separate from the lazy import
 * above only so a test can hand it a stand-in (jest cannot run a dynamic import).
 *
 * Stopping hands the session back to playback. It used to stay in
 * allowsRecordingIOS (iOS PlayAndRecord), which plays through the EARPIECE:
 * after one voice note the review playback and every video afterwards were
 * nearly silent until the app restarted (services/audio/playbackAudioMode.ts).
 */
export async function startExpoAvRecording(Audio: RecorderAudio): ReturnType<RecorderFactory> {
  const restorePlayback = () => applyPlaybackAudioMode((mode) => Audio.setAudioModeAsync(mode));
  try {
    const perm = await Audio.requestPermissionsAsync();
    if (!perm.granted) return { ok: false, reason: 'permission' };
    await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
    let recording: InstanceType<typeof Audio.Recording>;
    try {
      ({ recording } = await Audio.Recording.createAsync({
        ...Audio.RecordingOptionsPresets.HIGH_QUALITY,
        isMeteringEnabled: true,
      }));
    } catch (e) {
      await restorePlayback();
      throw e;
    }
    const recorder: VoiceRecorderHandle = {
      stopAndUnloadAsync: () => recording.stopAndUnloadAsync().finally(restorePlayback),
      getURI: () => recording.getURI(),
      setOnRecordingStatusUpdate: (cb) => recording.setOnRecordingStatusUpdate(cb),
      setProgressUpdateInterval: (ms) => recording.setProgressUpdateInterval(ms),
    };
    return { ok: true, recorder };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

type Phase = 'idle' | 'recording' | 'review' | 'sending';

/** Stops a recorder whose recording nobody will send, and deletes its file. */
function throwAway(rec: VoiceRecorderHandle): void {
  void rec.stopAndUnloadAsync().then(() => deleteUnlessHeld(rec.getURI())).catch(() => {});
}
const deleteUnlessHeld = (uri: string | null) => { if (uri) holdRecording(uri)(); };

/** The press on Cancel stopped it, and has said so. */
const stoppedIn = (turn: Turn) => turn.cancelled && !turn.left;

const MAY_BE_THERE = 'We could not confirm it. Your voice message may be in the chat or still arrive.';
/** In the sheet, which lies over the newest messages. */
const LOST_HERE = `${MAY_BE_THERE} Close this and look in the chat before sending again. The recording is kept for this chat until you send it, discard it, sign out or close the app.`;
const WAY_BACK = 'The recording is kept: open Voice in that chat to send it again or discard it. It is lost when you sign out or the app closes.';
/** The sheet was closed before that was known. */
const LOST_AWAY = `${MAY_BE_THERE} Look in the chat before sending again. ${WAY_BACK}`;
const KEPT = 'We could not confirm this voice message. If it is in the chat, discard this recording. If it is not, you can send it again.';
const NOT_SENT = 'This voice message was not sent. You can send it again or discard it.';
const FILE_GONE = 'This recording can no longer be opened on this device. Please record it again.';
const GONE_AND_UNCONFIRMED = 'This recording can no longer be opened on this device, and we could not confirm an earlier try. If it is not in the chat, please record it again.';
const CANCELLED = 'Cancelled. Nothing was sent.';
const HAS_LEFT = 'It has already left your phone. When we know whether it arrived, you can take it back.';
const LEFT_APP = 'The recording ended when the app went to the background. What you said before that is here.';
/** Nobody touches the screen while speaking. A phone that locks itself sends the app to the background, and that ends the recording. */
const SCREEN_ON = 'telegraph-voice-recording';
/** A double tap on Cancel: its second tap falls on Discard, which has taken that place. */
const DOUBLE_TAP_MS = 500;

export interface VoiceRecorderSheetProps {
  visible: boolean;
  threadId: string;
  onClose: () => void;
  /** Called after the message is written, so the thread can reload. `repliedTo` is the message it answers. */
  onSent?: (repliedTo: string | null) => void;
  /** The message may be in the chat although no answer said so: read the chat again. */
  onUnconfirmed?: () => void;
  replyToId?: string | null;
  /** What the open chat was told; when it does not know, the server is asked before the recording leaves the phone. */
  encrypted?: boolean | null;
  /** Test seams. Production passes none of these. */
  createRecorder?: RecorderFactory;
  upload?: typeof uploadVoiceRecording;
  send?: typeof sendVoiceMessage;
}

export function VoiceRecorderSheet({
  visible,
  threadId,
  onClose,
  onSent,
  onUnconfirmed,
  replyToId = null,
  encrypted = null,
  createRecorder,
  upload = uploadVoiceRecording,
  send = sendVoiceMessage,
}: VoiceRecorderSheetProps) {
  const palette = useTelegraphPalette();
  const styles = useTelegraphStyles(makeStyles);

  const [phase, setPhase] = React.useState<Phase>('idle');
  const [elapsed, setElapsed] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [localUri, setLocalUri] = React.useState<string | null>(null);

  const recorderRef = React.useRef<VoiceRecorderHandle | null>(null);
  const peaksRef = React.useRef<number[]>([]);
  const finalWaveRef = React.useRef<number[]>([]);
  const finalSecondsRef = React.useRef(0);
  // Guards the ceiling stop from re-entering while the async stop is running.
  const stoppingRef = React.useRef(false);
  /** The recording in this sheet, from its first Send on. A discarded one, or one whose sheet was closed, is no longer it. */
  const attemptRef = React.useRef<VoiceAttempt | null>(null);
  const turnRef = React.useRef<Turn | null>(null);
  /** Counts how often the sheet was closed or removed, so that what was started before that knows it. */
  const closedRef = React.useRef(0);
  const startingRef = React.useRef<number | null>(null);
  const cancelledAtRef = React.useRef(0);
  const closeRef = React.useRef(onClose);
  React.useEffect(() => { closeRef.current = onClose; }, [onClose]);

  const reset = React.useCallback(() => {
    setPhase('idle');
    setElapsed(0);
    setError(null);
    setLocalUri(null);
    peaksRef.current = [];
    finalWaveRef.current = [];
    finalSecondsRef.current = 0;
    stoppingRef.current = false;
    attemptRef.current = null;
    turnRef.current = null;
  }, []);

  // A sheet that closes or goes away mid-recording must not leave the microphone open.
  const letGo = React.useCallback(() => {
    closedRef.current += 1;
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec) throwAway(rec);
  }, []);
  React.useEffect(() => () => { letGo(); attemptRef.current = null; }, [letGo]);
  // The recording that is in this sheet keeps its file; one that is discarded, sent or closed away loses it.
  React.useEffect(() => (localUri ? holdRecording(localUri) : undefined), [localUri]);
  React.useEffect(() => {
    if (!visible) { letGo(); reset(); return; }
    const waiting = keptRecording(threadId);
    if (!waiting || attemptRef.current) return;
    attemptRef.current = waiting;
    finalSecondsRef.current = waiting.seconds;
    finalWaveRef.current = waiting.waveform;
    setLocalUri(waiting.localUri);
    const waits = () => { setPhase('review'); setError(waiting.gone ?? (waiting.unconfirmed ? KEPT : waiting.refused ?? NOT_SENT)); };
    const running = waiting.running;
    if (!running || stoppedIn(running)) { waits(); return; }
    // The sheet that sent it was closed, perhaps with its chat, so it cannot tell this one how that ends.
    turnRef.current = running;
    setPhase('sending');
    if (running.cancelled) setError(HAS_LEFT);
    const at = closedRef.current;
    void running.ended.then(() => {
      if (closedRef.current !== at || stoppedIn(running)) return;
      if (keptRecording(threadId) === waiting) waits(); else closeRef.current();
    });
  }, [visible, threadId, letGo, reset]);
  // Somebody else's sheet does not show what the person before them recorded.
  React.useEffect(() => onObservedLoginChange(() => { letGo(); reset(); }), [letGo, reset]);

  const finishRecording = React.useCallback(async (words?: string) => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    const at = closedRef.current;
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (!rec) {
      setPhase('idle');
      stoppingRef.current = false;
      return;
    }
    try {
      await rec.stopAndUnloadAsync();
      if (closedRef.current !== at) { deleteUnlessHeld(rec.getURI()); return; }
      const uri = rec.getURI();
      finalWaveRef.current = downsampleWaveform(peaksRef.current, WAVEFORM_MAX_PEAKS);
      if (!uri) {
        setError('The recording could not be saved.');
        setPhase('idle');
        return;
      }
      setLocalUri(uri);
      setPhase('review');
      if (words) setError(words);
    } catch {
      if (closedRef.current !== at) return;
      setError('The recording could not be saved.');
      setPhase('idle');
    } finally {
      if (closedRef.current === at) stoppingRef.current = false;
    }
  }, []);

  // An iPhone pauses the recorder in the background and does not start it again; Android records on. So it ends
  // there. 'inactive' is not that: the question about the microphone causes it. A browser records on in another tab.
  const inApp = Platform.OS !== 'web';
  React.useEffect(() => {
    if (!visible || !inApp) return;
    const watch = AppState.addEventListener('change', (state) => { if (state === 'background' && recorderRef.current) void finishRecording(LEFT_APP); });
    return () => watch.remove();
  }, [visible, inApp, finishRecording]);
  React.useEffect(() => {
    if (phase !== 'recording') return;
    const on = activateKeepAwakeAsync(SCREEN_ON).catch(() => undefined); // a browser may refuse it
    return () => { void on.then(() => deactivateKeepAwake(SCREEN_ON)).catch(() => undefined); };
  }, [phase]);

  const startRecording = React.useCallback(async () => {
    const at = closedRef.current;
    if (startingRef.current === at) return; // a second press while the microphone starts would open a second one
    startingRef.current = at;
    setError(null);
    peaksRef.current = [];
    setElapsed(0);
    finalSecondsRef.current = 0;
    const make = createRecorder ?? createExpoAvRecorder;
    const started = await make().finally(() => { if (startingRef.current === at) startingRef.current = null; });
    if (closedRef.current !== at) { // closed while the microphone was starting
      if (started.ok) throwAway(started.recorder);
      return;
    }
    if (!started.ok) {
      setError(
        started.reason === 'permission'
          ? 'Rumazi needs microphone access to record a voice message. You can turn it on in your device settings.'
          : 'The microphone could not be started.',
      );
      setPhase('idle');
      return;
    }
    const rec = started.recorder;
    if (inApp && AppState.currentState === 'background') {
      throwAway(rec);
      setError('You left the app before the microphone was ready, so nothing was recorded.');
      return;
    }
    recorderRef.current = rec;
    rec.setProgressUpdateInterval(200);
    rec.setOnRecordingStatusUpdate((status: any) => {
      const millis = typeof status?.durationMillis === 'number' ? status.durationMillis : 0;
      const seconds = millis / 1000;
      finalSecondsRef.current = seconds;
      setElapsed(seconds);
      peaksRef.current.push(meteringToAmplitude(status?.metering));
      // The ceiling is the RECORDER's, not the server's 400.
      if (recordingShouldStop(seconds)) void finishRecording();
    });
    setPhase('recording');
  }, [createRecorder, finishRecording, inApp]);

  const onSend = React.useCallback(async () => {
    if (!localUri) return;
    const seconds = Math.round(finalSecondsRef.current), waveform = finalWaveRef.current; // of this recording: the sheet can be closed, and another one made, during the upload
    if (!isSendableRecording(seconds)) {
      // A mis-tap on the mic button. Discard it rather than collecting a 400.
      setError('That recording was too short to send.');
      setPhase('idle');
      setLocalUri(null);
      return;
    }
    setPhase('sending');
    setError(null);
    const attempt = (attemptRef.current ??= { clientId: newClientEventId(), replyToId, localUri, seconds, waveform });
    let end!: () => void;
    const turn: Turn = (turnRef.current = { cancelled: false, left: false, upload: new AbortController(), ended: new Promise<void>((resolve) => { end = resolve; }) });
    attempt.running = turn;
    attempt.refused = attempt.gone = undefined; // this try finds out for itself
    const letFileGo = holdRecording(localUri);
    const unwatchLogin = onObservedLoginChange(() => turn.upload.abort()); // the voice of one person is not uploaded as another's
    const stopped = () => stoppedIn(turn);
    const account = currentAccountKey();
    const at = closedRef.current;
    const open = () => closedRef.current === at && attemptRef.current === attempt;
    /** Said in the sheet, or, when it was closed meanwhile, over what the person does now. Somebody else who signed in is told nothing. */
    const tell = (title: string, message: string) => {
      if (open()) { setError(message); setPhase('review'); }
      else if (currentAccountKey() === account) showAlert(title, message);
    };
    /** It is known that this try sent nothing. A closed sheet has let go of the recording, so it is kept, and the alert names the way back. */
    const notSent = (title: string, message: string) => {
      if (open()) { tell(title, message); return; }
      if (currentAccountKey() !== account) return;
      keepRecording(threadId, attempt);
      tell(title, `${message.replace(/[^.!?]$/, '$&.')} ${attempt.gone ? 'Open Voice in that chat to discard it.' : attempt.refused ? 'The recording is kept: open Voice in that chat to discard it.' : WAY_BACK}`);
    };
    try {
      const kept = await keptBack(threadId, encrypted);
      if (stopped()) return;
      if (kept) {
        if (kept.state === 'refused') attempt.refused = kept.message;
        if ('message' in kept) notSent(kept.title, kept.message);
        else if (open()) setPhase('review');
        return;
      }

      /** Null: it is not uploaded, this try ends here, and the person has been told. */
      const uploadedPayload = async () => {
        if (attempt.payload) return attempt.payload;
        const uploaded = await upload(localUri, 'audio/mp4', turn.upload.signal);
        if (stopped()) return null;
        if (currentAccountKey() !== account) { if (open()) setPhase('review'); return null; }
        if (!uploaded.ok) {
          if (uploaded.error === 'read_failed') attempt.gone = attempt.unconfirmed ? GONE_AND_UNCONFIRMED : FILE_GONE; // the system may empty the folder it lies in
          notSent('Voice message not sent', attempt.gone ?? errorCopy(uploaded.message, 'The recording could not be uploaded.'));
          return null;
        }
        return (attempt.payload = {
          url: uploaded.data.url,
          durationSeconds: seconds,
          waveform,
          mimeType: uploaded.data.mimeType,
          sizeBytes: uploaded.data.sizeBytes,
        });
      };
      const sendIt = (payload: NonNullable<VoiceAttempt['payload']>) => send(threadId, payload, { replyToId: attempt.replyToId, clientId: attempt.clientId, uploadedBefore: attempt.uploadedBefore, mayLeave: () => !turn.cancelled && currentAccountKey() === account && (turn.left = true) });

      let payload = await uploadedPayload();
      if (!payload) return;
      let sent = await sendIt(payload);
      if (!sent.ok && sent.error === RECORDING_EXPIRED) {
        // It was uploaded too long ago, and this try sent nothing. The person need not know: the same message goes out with a new upload.
        attempt.payload = undefined;
        (attempt.uploadedBefore ??= []).push(payload.url);
        if (!turn.cancelled && currentAccountKey() === account) {
          turn.left = false;
          payload = await uploadedPayload();
          if (!payload) return;
          sent = await sendIt(payload);
        }
      }
      if (stopped()) return;
      if (currentAccountKey() !== account) { if (open()) setPhase('review'); return; }
      if (!sent.ok) {
        // A repetition that is refused says nothing about the try before it, whose answer was lost.
        if (sent.unconfirmed) attempt.unconfirmed = true;
        if (attempt.unconfirmed) {
          keepRecording(threadId, attempt);
          tell(UNCONFIRMED.title, open() ? LOST_HERE : LOST_AWAY);
          onUnconfirmed?.();
          return;
        }
        // After Cancel it was not uploaded again. That is no fault, and there is nothing to press.
        notSent('Voice message not sent', turn.cancelled && sent.error === RECORDING_EXPIRED ? CANCELLED : errorCopy(sent.message, 'The voice message could not be sent.'));
        // Nothing of it is on the server: the next try is a new one. One that is kept stays the same, so that it is forgotten when it is sent or discarded.
        if (open() && keptRecording(threadId) !== attempt) attemptRef.current = null;
        return;
      }
      forgetRecording(threadId, attempt);
      if (sent.data.deleted) {
        tell('Voice message not sent', `This voice message was sent here before and then removed from the chat, so nothing was sent now.${open() ? ' To send it as a new message, press Send again.' : ''}`);
        if (open()) attemptRef.current = null;
        onUnconfirmed?.();
        return;
      }
      onSent?.(attempt.replyToId);
      if (open()) onClose();
      if (turn.cancelled) tellSentAnyway({ anyway: { id: sent.data.id } }, 'VOICE', null, onUnconfirmed);
    } finally {
      if (attempt.running === turn) attempt.running = undefined;
      end();
      unwatchLogin();
      letFileGo();
    }
  }, [localUri, upload, send, threadId, replyToId, encrypted, onSent, onUnconfirmed, onClose]);

  const cancelSending = () => {
    const turn = turnRef.current;
    if (!turn || turn.cancelled) return;
    turn.cancelled = true;
    if (turn.left) { setError(HAS_LEFT); return; }
    turn.upload.abort();
    cancelledAtRef.current = Date.now();
    setError(attemptRef.current?.unconfirmed ? KEPT : CANCELLED);
    setPhase('review');
  };

  const discard = () => {
    if (Date.now() - cancelledAtRef.current < DOUBLE_TAP_MS) return;
    forgetRecording(threadId, attemptRef.current); // no send of it runs: that is shown as "Sending", with Cancel
    reset();
  };

  if (!visible) return null;

  // Closing does not stop a message that is on its way; Cancel does, as long as it can be stopped.
  const closeLabel = phase === 'sending' ? 'Close, keep sending' : 'Close';
  const remaining = Math.max(0, VOICE_MAX_DURATION_SECONDS - Math.floor(elapsed));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="telegraph-voice-recorder">
          <View style={styles.handle} />
          <Text style={styles.title} accessibilityRole="header">Voice message</Text>

          {/*
            §11.3 — the state is a WORD, never a colour alone. And a LIVE
            REGION: "Recording" is the most consequential state this surface
            has (a microphone is open), and the press that starts it leaves
            focus on a button, so nothing was ever spoken. Drawn is not
            announced.
          */}
          <Text
            style={[styles.phase, phase === 'recording' && styles.phaseOn]}
            accessibilityLiveRegion="polite"
            testID="telegraph-voice-recorder-phase"
          >
            {phase === 'idle'
              ? 'Ready'
              : phase === 'recording'
                ? `Recording · ${formatDuration(elapsed)} · ${formatDuration(remaining)} left`
                : phase === 'review'
                  ? `Ready to send · ${formatDuration(Math.round(finalSecondsRef.current))}`
                  : 'Sending…'}
          </Text>

          {error ? (
            <Text
              style={styles.error}
              // The header says a denied permission "is stated, once, in words".
              // It is — and until this it was never spoken, so the one statement
              // the flow makes was inaudible to the people most likely to need
              // it repeated.
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              testID="telegraph-voice-recorder-error"
            >
              {error}
            </Text>
          ) : null}

          <View style={styles.row}>
            {phase === 'idle' ? (
              <Pressable
                onPress={() => void startRecording()}
                style={({ pressed }) => [styles.primary, pressed && pressedLook]}
                accessibilityRole="button"
                accessibilityLabel="Start recording"
                testID="telegraph-voice-record"
              >
                <Mic size={20} strokeWidth={2.3} color={palette.mainOn} />
                <Text style={styles.primaryText}>Record</Text>
              </Pressable>
            ) : null}

            {phase === 'recording' ? (
              <Pressable
                onPress={() => void finishRecording()}
                style={({ pressed }) => [styles.primary, pressed && pressedLook]}
                accessibilityRole="button"
                accessibilityLabel="Stop recording"
                testID="telegraph-voice-stop"
              >
                <Square size={16} strokeWidth={2.3} color={palette.mainOn} fill={palette.mainOn} />
                <Text style={styles.primaryText}>Stop</Text>
              </Pressable>
            ) : null}

            {phase === 'review' ? (
              <>
                <Pressable
                  onPress={discard}
                  style={({ pressed }) => [styles.secondary, pressed && pressedLook]}
                  accessibilityRole="button"
                  accessibilityLabel="Discard recording"
                  testID="telegraph-voice-discard"
                >
                  <Trash2 size={19} strokeWidth={2.2} color={palette.recvText} />
                  <Text style={styles.secondaryText}>Discard</Text>
                </Pressable>
                <Pressable
                  onPress={() => void onSend()}
                  style={({ pressed }) => [styles.primary, pressed && pressedLook]}
                  accessibilityRole="button"
                  accessibilityLabel="Send voice message"
                  testID="telegraph-voice-send"
                >
                  <Send size={18} strokeWidth={2.3} color={palette.mainOn} />
                  <Text style={styles.primaryText}>Send</Text>
                </Pressable>
              </>
            ) : null}

            {phase === 'sending' ? (
              // The phase line above already says "Sending…" and is a live
              // region. A second, unlabelled node saying the same nothing is
              // noise, so the spinner is decoration.
              <>
                <ActivityIndicator
                  size="small"
                  color={palette.recvText}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  testID="telegraph-voice-sending"
                />
                <Pressable
                  onPress={cancelSending}
                  style={({ pressed }) => [styles.secondary, pressed && pressedLook]}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel sending"
                  testID="telegraph-voice-cancel"
                >
                  <Text style={styles.secondaryText}>Cancel</Text>
                </Pressable>
              </>
            ) : null}
          </View>

          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
            testID="telegraph-voice-close"
            style={({ pressed }) => [styles.closeButton, pressed && pressedLook]}
          >
            <Text style={styles.close}>{closeLabel}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (p: TelegraphPalette) => {
  const look = makeSheetLook(p);
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: look.overlay.backgroundColor },
    sheet: { ...look.sheet, paddingBottom: 26 },
    handle: look.handle,
    title: { ...say.sheet, color: p.recvText },
    phase: { ...say.words, fontWeight: '600', color: p.mute, marginTop: 6, fontVariant: ['tabular-nums'] },
    phaseOn: { color: p.recvText },
    error: { ...say.body, fontWeight: '600', color: p.attentionText, marginTop: 10 },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 20 },
    primary: { ...look.main, flexGrow: 2, minHeight: 56, borderRadius: 28 },
    primaryText: look.mainText,
    secondary: { ...look.main, flexGrow: 1, minHeight: 56, borderRadius: 28, backgroundColor: p.soft },
    secondaryText: look.quietText,
    closeButton: { ...look.quiet, marginTop: 6 },
    close: { ...look.quietText, color: p.mute },
  });
};

export default VoiceRecorderSheet;
