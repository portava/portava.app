import React, { useEffect, useState } from 'react';
import { AppState, Text, Pressable, StyleSheet } from 'react-native'; import type { TellRoom } from '../ui/PlaySign.tsx';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { useLanguagePreference } from '../../context/LanguagePreferenceContext.tsx';
import { resolveCaptionSource, readCaptionTrack, readCaptionDraft, CaptionRequestError, type CaptionSource, type CaptionTrackResult } from '../../services/media/captions.ts';
import { TimedCaptionOverlay, wordsNow, type CaptionPlaybackStatus } from './TimedCaptionOverlay.tsx';
import { CaptionAuthoringSheet } from './CaptionAuthoringSheet.tsx';
import { CaptionAsrSheet } from './CaptionAsrSheet.tsx';
import { CaptionTranslationSheet } from './CaptionTranslationSheet.tsx'; import { errorCopy } from '../../lib/errorCopy.ts'; import { isDeviceFile } from '../../lib/deviceFile.ts';
import { webState } from '../../lib/spokenOnWeb.ts'; import { useOnWatch, WatchSlot, watchLook } from './WatchVideoControls.tsx';

/** `watch`: the video of this id on Watch, where the controls are shown by the words over it. `tell`: a player that has more over its video hears how much room they take. */
export function MediaCaptionControls({ source, status, active = true, onSourceChanged, watch, tell, foot }: { source: string; status: CaptionPlaybackStatus | null; active?: boolean; onSourceChanged?: () => void; watch?: string; tell?: TellRoom; /** How far up a caption stands (playerFeet). */ foot?: number }) {
  const { isEnabled } = useFeatureFlags();
  const { userId } = useSession();
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => listener.remove();
  }, []);
  if (!active || !foreground || !userId || !isEnabled('media_captions_enabled') || isDeviceFile(source)) return null;
  return <CaptionSession key={`${userId}:${source}`} source={source} status={status} onSourceChanged={onSourceChanged} watch={watch} tell={tell} foot={foot} />;
}

function CaptionSession({ source, status, onSourceChanged, watch, tell, foot }: { source: string; status: CaptionPlaybackStatus | null; onSourceChanged?: () => void; watch?: string; tell?: TellRoom; /** How far up a caption stands (playerFeet). */ foot?: number }) {
  'use no memo'; const { preferredLanguage } = useLanguagePreference(); const onWatch = useOnWatch(watch), { button, text, message: words } = onWatch ? watchLook : styles;
  const [descriptor, setDescriptor] = useState<CaptionSource | null>(null);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const [sourceFailed, setSourceFailed] = useState(false);
  const [sourceErrorOpen, setSourceErrorOpen] = useState(false);
  const [sourceMessage, setSourceMessage] = useState('Captions unavailable. Try again.');
  const [resolving, setResolving] = useState(false);
  const [track, setTrack] = useState<CaptionTrackResult | null>(null);
  const [trackFailed, setTrackFailed] = useState(false);
  const [shown, setShown] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [expiresAt, setExpiresAt] = useState(0);
  const [languageOverride, setLanguageOverride] = useState<string | null | undefined>();
  const language = languageOverride === undefined ? (shown ? preferredLanguage ?? undefined : undefined) : languageOverride ?? undefined;
  const [reviewingDraft, setReviewingDraft] = useState(false);
  const [requestingAsr, setRequestingAsr] = useState(false);
  const [translating, setTranslating] = useState(false); const waiting = useWaitsLong(shown && busy);

  useEffect(() => {
    const abort = new AbortController();
    setTrack(null);
    setDescriptor(null);
    setResolving(true);
    resolveCaptionSource(source, abort.signal).then((value) => {
      if (!abort.signal.aborted) { setDescriptor(value); setSourceFailed(false); }
    }).catch((error) => {
      if (!abort.signal.aborted) {
        setSourceFailed(true);
        setSourceMessage(error instanceof CaptionRequestError ? errorCopy(error, 'Captions unavailable. Try again.') : 'Captions unavailable. Try again.');
      }
    }).finally(() => { if (!abort.signal.aborted) setResolving(false); });
    return () => abort.abort();
  }, [source, sourceAttempt]);

  useEffect(() => {
    if (!descriptor || (!shown && !editing)) return;
    const abort = new AbortController();
    setBusy(true);
    setTrack(null);
    setTrackFailed(false);
    setMessage('');
    const request = editing && reviewingDraft ? readCaptionDraft(descriptor, abort.signal) : readCaptionTrack(descriptor, abort.signal, language);
    request.then((value) => {
      if (abort.signal.aborted) return;
      setTrack(value);
      setExpiresAt(Date.now() + 10_000);
      setMessage(value.cues.length ? '' : 'No timed captions yet.');
    }).catch((error) => {
      if (!abort.signal.aborted) { setTrack(null); setTrackFailed(true); setMessage(error instanceof CaptionRequestError ? errorCopy(error, 'Captions unavailable. Try again.') : 'Captions unavailable. Try again.'); }
    }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [descriptor, shown, editing, refresh, language, reviewingDraft]);

  useEffect(() => {
    if (!shown || editing || !descriptor || trackFailed) return;
    const timer = setInterval(() => { setTrack(null); setRefresh((value) => value + 1); }, 10_000);
    return () => clearInterval(timer);
  }, [shown, editing, descriptor, trackFailed]);

  const retry = () => {
    // Re-resolve access and generation as well as the track. Retrying an old
    // descriptor forever cannot recover after the source video was replaced.
    setTrack(null);
    setDescriptor(null);
    setSourceFailed(true);
    setSourceErrorOpen(true);
    setResolving(true);
    setSourceAttempt((value) => value + 1);
  };
  if (!descriptor) return sourceFailed ? <WatchSlot id={watch} part="captions" tell={tell}>
    {!sourceErrorOpen ? <Pressable accessibilityRole="button" accessibilityLabel="Captions unavailable. Show details" onPress={() => setSourceErrorOpen(true)} style={button}>{onWatch ? <Text style={text}>Captions unavailable</Text> : <Text style={text}>CC unavailable</Text>}</Pressable> : null}
    {sourceErrorOpen ? <Text accessibilityRole="alert" style={words}>{resolving ? 'Loading captions…' : sourceMessage}</Text> : null}
    {sourceErrorOpen ? <Pressable accessibilityRole="button" accessibilityLabel="Retry captions" accessibilityState={{ disabled: resolving, busy: resolving }} disabled={resolving} onPress={retry} style={button}><Text style={text}>Retry captions</Text></Pressable> : null}
    {sourceErrorOpen ? <Pressable accessibilityRole="button" accessibilityLabel="Dismiss caption error" onPress={() => setSourceErrorOpen(false)} style={button}><Text style={text}>Dismiss</Text></Pressable> : null}
  </WatchSlot> : null;
  return <>
    {shown ? <WatchSlot id={watch} part="cue">{track && Date.now() < expiresAt && wordsNow(track.cues, status) ? <TimedCaptionOverlay cues={track.cues} status={status} placed={onWatch} tell={tell} foot={foot} /> : null}</WatchSlot> : null}
    <WatchSlot id={watch} part="captions" tell={tell}>
      <Pressable accessibilityRole="button" accessibilityLabel={shown ? 'Hide timed captions' : 'Show timed captions'} accessibilityState={{ selected: shown, busy }} {...webState({ selected: shown, busy })} onPress={() => setShown(!shown)} style={[button, onWatch && shown && watchLook.on]}><Text style={[text, onWatch && shown && watchLook.textOn]}>{waiting ? 'Loading captions' : onWatch ? (shown ? 'Captions on' : 'Captions') : `CC ${shown ? 'On' : 'Off'}`}</Text></Pressable>
      {/* Second in the row: behind the owner's four tools it stood out of sight, beside a message that says "Try again". */}
      {trackFailed && (shown || editing) ? <Pressable accessibilityRole="button" accessibilityLabel="Retry captions" onPress={retry} style={button}><Text style={text}>Retry captions</Text></Pressable> : null}
      {descriptor.canEdit ? <Pressable accessibilityRole="button" accessibilityLabel="Edit timed captions" onPress={() => { setTrack(null); setReviewingDraft(false); setEditing(true); }} style={button}><Text style={text}>Edit captions</Text></Pressable> : null}
      {descriptor.canEdit ? <Pressable accessibilityRole="button" accessibilityLabel="Review generated caption draft" onPress={() => { setTrack(null); setReviewingDraft(true); setEditing(true); }} style={button}>{onWatch ? <Text style={text}>Review draft</Text> : <Text style={text}>Review ASR draft</Text>}</Pressable> : null}
      {descriptor.canEdit ? <Pressable accessibilityRole="button" accessibilityLabel="Manage local transcription" onPress={() => { setTrack(null); setEditing(false); setRequestingAsr(true); }} style={button}><Text style={text}>Generate captions</Text></Pressable> : null}
      {descriptor.canEdit ? <Pressable accessibilityRole="button" accessibilityLabel="Manage subtitle translation" onPress={() => { setTrack(null); setEditing(false); setRequestingAsr(false); setTranslating(true); }} style={button}><Text style={text}>Translate captions</Text></Pressable> : null}
      {shown && track ? <Pressable accessibilityRole="button" accessibilityLabel="Use original captions" accessibilityState={{ selected: languageOverride === null, busy }} {...webState({ selected: languageOverride === null, busy })} onPress={() => setLanguageOverride(null)} style={button}><Text style={text}>Original</Text></Pressable> : null}
      {shown && track && (track.availableLanguages?.length ?? 0) > 1 ? <Pressable accessibilityRole="button" accessibilityLabel={`Caption language: ${onWatch ? languageName(track.language) : track.language}. Change language`} onPress={() => {
        const languages = track.availableLanguages!;
        setLanguageOverride(languages[(languages.indexOf(track.language ?? '') + 1) % languages.length]);
      }} style={button}><Text style={text}>{onWatch ? `Language: ${languageName(track.language)}` : track.language}</Text></Pressable> : null}
      {shown && track?.aiLabel ? <Text style={words}>{track.aiLabel}</Text> : null}
      {message && (shown || editing) ? <Text accessibilityRole="alert" style={words}>{message}</Text> : null}
    </WatchSlot>
    {editing && track ? <CaptionAuthoringSheet key={`${descriptor.assetId}:${descriptor.version}:${track.revisionKey}`} source={{ ...descriptor, revisionKey: track.revisionKey }} initialVtt={track.vtt} initialLanguage={track.language} draftId={track.draftId} onClose={() => setEditing(false)} onSaved={(result) => {
      setEditing(false);
      setTrack(null);
      setDescriptor({ ...descriptor, version: result.version, revisionKey: result.revisionKey });
      setMessage(result.cleanupPending ? 'Caption access updated. Storage cleanup needs retry.' : 'Captions saved.');
      onSourceChanged?.();
    }} /> : null}
    {requestingAsr ? <CaptionAsrSheet source={descriptor} onClose={() => setRequestingAsr(false)} onRevoked={() => { setTrack(null); setReviewingDraft(false); setEditing(false); setRefresh((value) => value + 1); onSourceChanged?.(); }} /> : null}
    {translating ? <CaptionTranslationSheet source={descriptor} onClose={() => setTranslating(false)} onPublished={(result) => {
      setTranslating(false); setTrack(null); setDescriptor({ ...descriptor, version: result.version, revisionKey: result.revisionKey });
      setMessage(result.cleanupPending ? 'Translation published. Draft cleanup needs retry.' : 'Translation published. Original captions preserved.');
      onSourceChanged?.();
    }} onRevoked={() => { setTrack(null); setRefresh((value) => value + 1); onSourceChanged?.(); }} /> : null}
  </>;
}

/** An answer that takes more than a second is said. Until then nobody misses it, and the button would flicker with every new look. */
function useWaitsLong(waits: boolean): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setLong(true), 1000);
    return () => { clearTimeout(timer); setLong(false); };
  }, [waits]);
  return long;
}

/** The languages the app itself offers (app/profile/edit/connected.tsx). Another one keeps its code: a guess would be worse. */
const LANGUAGES: Record<string, string> = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', sv: 'Swedish', pl: 'Polish', ru: 'Russian', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian', tl: 'Filipino', und: 'not given' };
const languageName = (code?: string | null) => (code && LANGUAGES[code]) || code || LANGUAGES.und;

const styles = StyleSheet.create({
  button: { minHeight: 44, minWidth: 44, justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.82)', borderRadius: 999, paddingVertical: 8, paddingHorizontal: 16, alignSelf: 'flex-start' },
  text: { color: '#fff', fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25 },
  message: { color: '#fff', backgroundColor: 'rgba(20,20,22,0.82)', borderRadius: 14, overflow: 'hidden', paddingVertical: 10, paddingHorizontal: 14, fontSize: 15, lineHeight: 20 },
});
