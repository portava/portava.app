import React, { useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'; import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppHeader } from '../src/components/ui/AppHeader.tsx';
import { DisplayMediaImage } from '../src/components/ui/DisplayMediaImage.tsx';
import { SharedVideoPlayer } from '../src/components/ui/SharedVideoPlayer.tsx';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../src/services/messagingOwnerRequest.ts';
import { layout } from '../src/theme/tokens.ts';
import { brand, corner, voice } from '../src/theme/brand.ts';
import { TiltHeading } from '../src/components/ui/TiltHeading.tsx';
import { choice, FieldInput, sheet } from '../src/components/ui/formKit.tsx';
import { Check, Clapperboard, ImageIcon, RefreshCw } from 'lucide-react-native';
import { createGenerationDraft, deleteGenerationDraft, generationRequestId, getGenerationDrafts, previewGenerationDraft, subscribeGenerationDrafts, type GeneratedDraft, type GenerationAvailability, type GenerationRequest } from '../src/services/media/generation.ts'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { webState } from '../src/lib/spokenOnWeb'; import { dayOnly } from '../src/lib/dateTime/dayTime.ts';

/** What became of a draft, in words. */
const DRAFT_STATE: Record<string, string> = {
  queued: 'waiting', running: 'being made', ready: 'ready', failed: 'could not be made', blocked: 'not allowed',
  deleting: 'being deleted', deleted: 'deleted',
};

export default function CreateAiPage() {
  const scope = usePrivateSurfaceKey();
  return <CreationStudio key={scope} />;
}
function CreationStudio() {
  const { width } = useWindowDimensions();
  const [availability, setAvailability] = useState<GenerationAvailability | null>(null);
  const [kind, setKind] = useState<'image' | 'video'>('image');
  const [ratio, setRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [prompt, setPrompt] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Checking availability…');
  const [preview, setPreview] = useState<(GeneratedDraft & { url: string }) | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const pendingIntent = useRef<GenerationRequest | null>(null);
  const pending = useRef<AbortController | null>(null);
  const refreshPending = useRef(false);
  const owner = useRef(captureMessagingOwnerRequest());
  const mounted = useRef(false);
  const current = () => mounted.current && AppState.currentState !== 'background' && AppState.currentState !== 'inactive' && owner.current?.isCurrent() === true;
  const run = async (action: 'refresh' | 'create' | 'preview' | 'delete' | 'save', id?: string) => {
    if (!current()) return;
    if (pending.current) { if (action === 'refresh') refreshPending.current = true; return; }
    if (action === 'create' && (!consent || !availability?.[kind] || prompt.trim().length < 3)) return;
    const controller = new AbortController(); pending.current = controller; setBusy(true);
    const valid = () => current() && pending.current === controller && !controller.signal.aborted;
    try {
      if (action === 'create') {
        // Preserve the exact intent after a lost response. Retry never mints a new billable request.
        pendingIntent.current ??= { requestId: generationRequestId(), kind, prompt: prompt.trim(), aspectRatio: ratio, consentVersion: availability!.policyVersion };
        const result = await createGenerationDraft(pendingIntent.current, controller.signal);
        if (!valid()) return;
        pendingIntent.current = null; setUncertain(false); setConsent(false); setPrompt('');
        setMessage('Draft queued. You can leave this screen while it generates.');
        setAvailability(value => value ? { ...value, jobs: [result, ...value.jobs.filter(j => j.id !== result.id)].slice(0, 20) } : value);
      } else if (action === 'refresh') {
        const next = await getGenerationDrafts(controller.signal);
        if (!valid()) return;
        setAvailability(next);
        if (pendingIntent.current && next.jobs.some(j => j.requestId === pendingIntent.current?.requestId)) {
          pendingIntent.current = null; setUncertain(false); setConsent(false); setPrompt('');
          setMessage('Your request was received. Its draft is listed below.');
        } else setMessage(next.enabled ? '' : 'AI creation is not available yet. Existing drafts remain private.');
      } else if (action === 'delete' && id) {
        await deleteGenerationDraft(id, controller.signal);
        if (!valid()) return;
        setPreview(null); setAvailability(value => value ? { ...value, jobs: value.jobs.map(j => j.id === id ? { ...j, state: 'deleting' } : j) } : value);
        setMessage('Removal requested. Generation already in progress may finish before provider cleanup completes.');
      } else if (id) {
        const result = await previewGenerationDraft(id, controller.signal);
        if (!valid()) return;
        if (action === 'save') await Linking.openURL(result.url);
        else setPreview(result);
      }
    } catch (error) {
      if (valid()) {
        if (action === 'create') setUncertain(true);
        if (action === 'refresh') setAvailability(null);
        setMessage(errorCopy(error, 'Could not confirm the action. Refresh to check your drafts.'));
      }
    } finally { if (pending.current === controller) {
      pending.current = null; if (mounted.current) setBusy(false);
      if (refreshPending.current && current()) { refreshPending.current = false; void run('refresh'); }
    } }
  };
  useEffect(() => {
    mounted.current = true; void run('refresh');
    const connect = () => subscribeGenerationDrafts(() => { if (current()) void run('refresh'); }, () => { if (current()) setMessage('Live updates are disconnected. Reconnect or refresh to check your drafts.'); });
    let disconnect = connect();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') { disconnect(); disconnect = connect(); void run('refresh'); return; }
      disconnect();
      pending.current?.abort(); pending.current = null; setPreview(null); setConsent(false); setBusy(false);
    });
    return () => { mounted.current = false; pending.current?.abort(); disconnect(); subscription.remove(); };
    // Session changes remount this private surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!preview) return;
    const expiry = setTimeout(() => setPreview(null), 55000);
    return () => clearTimeout(expiry);
  }, [preview]);
  const locked = busy || uncertain;
  const canCreate = !busy && consent && availability?.[kind] === true && prompt.trim().length >= 3;
  const consentOff = busy || !availability?.[kind];
  return <SafeAreaView edges={['bottom']} style={styles.screen}>
    <AppHeader quiet variant="detail" title="AI creation" onBack={() => returnToPreviousScreen('/')} />
    <FormScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <TiltHeading lead="Imagine something" accent="new" size={42} accentColor={brand.strong} />
      <Text style={styles.copy}>Create an image or a silent 5-second video. Preview it privately, then save it when you’re happy with it.</Text>
      <View style={choice.row}>{(['image', 'video'] as const).map(value => { const Icon = value === 'image' ? ImageIcon : Clapperboard; return (
        <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: kind === value, disabled: locked }} {...webState({ checked: kind === value }, 'radio')} disabled={locked} onPress={() => { setKind(value); setConsent(false); }} style={({ pressed }) => [choice.chip, kind === value && choice.on, locked && styles.locked, pressed && choice.pressed]}>
          <Icon size={18} strokeWidth={2.3} color={kind === value ? brand.paper : brand.ink} /><Text style={[choice.text, kind === value && choice.textOn]}>{value === 'image' ? 'Image' : 'Video · 5s'}</Text>
        </Pressable>); })}</View>
      <FieldInput accessibilityLabel="Describe your AI creation" style={styles.input} placeholder="A playful illustrated beach picnic at sunset…" multiline maxLength={2000} value={prompt} editable={!locked} onChangeText={text => { setPrompt(text); setConsent(false); }} />
      <View style={choice.row}>{(['16:9', '9:16', '1:1'] as const).map(value => (
        <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: ratio === value, disabled: locked }} {...webState({ checked: ratio === value }, 'radio')} disabled={locked} style={({ pressed }) => [choice.chip, ratio === value && choice.on, locked && styles.locked, pressed && choice.pressed]} onPress={() => setRatio(value)}>
          <View style={[styles.frame, FRAME[value], { borderColor: ratio === value ? brand.accent : brand.ink }]} /><Text style={[choice.text, styles.number, ratio === value && choice.textOn]}>{value}</Text>
        </Pressable>))}</View>
      <View style={styles.terms}>
        <Text style={styles.copy}>{availability?.disclosure ?? 'Your prompt will be processed by Higgsfield. Generated media is illustrative and does not verify a real place or visit.'}</Text>
        {availability && <Text style={styles.copy}>{availability.models[kind].label} · estimated provider cost ${availability.models[kind].estimateUsd.toFixed(4)} per draft, within Rumazi’s creation allowance.</Text>}
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: consent, disabled: consentOff }} {...webState({ checked: consent }, 'checkbox')} disabled={consentOff} style={({ pressed }) => [styles.consent, consentOff && styles.locked, pressed && choice.pressed]} onPress={() => setConsent(v => !v)}>
          <View style={[styles.box, consent && styles.boxOn]}>{consent ? <Check size={18} strokeWidth={3} color={brand.paper} /> : null}</View>
          <Text style={styles.consentText}>I agree to send this prompt for AI generation.</Text>
        </Pressable>
      </View>
      <Pressable accessibilityRole="button" disabled={!canCreate} accessibilityState={{ disabled: !canCreate }} style={({ pressed }) => [sheet.main, !canCreate && sheet.mainOff, pressed && choice.pressed]} onPress={() => void run('create')}><Text style={[sheet.mainText, !canCreate && sheet.mainTextOff]}>{uncertain ? 'Retry same request' : 'Create private draft'}</Text></Pressable>
      {!!message && <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>}
      <View style={styles.draftsHead}><Text accessibilityRole="header" style={styles.title}>Your drafts</Text><Pressable accessibilityRole="button" disabled={busy} style={({ pressed }) => [choice.chip, busy && styles.locked, pressed && choice.pressed]} onPress={() => void run('refresh')}><RefreshCw size={17} strokeWidth={2.3} color={brand.ink} /><Text style={choice.text}>Refresh</Text></Pressable></View>
      {availability?.jobs.length === 0 && <Text style={styles.copy}>Your generated drafts will appear here.</Text>}
      {availability?.jobs.map(job => <View key={job.id} style={styles.card}>
        {preview?.id === job.id && (job.kind === 'image' ? <DisplayMediaImage uri={preview.url} width={Math.max(1, Math.min(width, layout.maxWidth) - 72)} height={300} style={styles.preview} resizeMode="contain" alt="AI-generated image preview" /> : <SharedVideoPlayer uri={preview.url} autoplay={false} style={styles.preview} />)}
        <View>
          <Text style={styles.job}>AI {job.kind} · {DRAFT_STATE[job.state] ?? job.state}</Text>
          <Text style={styles.expires}>Expires {dayOnly(job.expiresAt)}</Text>
        </View>
        <View style={choice.row}>
          {job.state === 'ready' && <>
            <Pressable accessibilityRole="button" disabled={busy} style={({ pressed }) => [choice.chip, styles.act, styles.actMain, pressed && choice.pressed]} onPress={() => void run('preview', job.id)}><Text style={[choice.text, styles.actMainText]}>Preview</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={busy} style={({ pressed }) => [choice.chip, styles.act, pressed && choice.pressed]} onPress={() => void run('save', job.id)}><Text style={[choice.text, choice.textOn]}>Open to save</Text></Pressable>
          </>}
          {job.state !== 'deleting' && <Pressable accessibilityRole="button" disabled={busy} style={({ pressed }) => [choice.chip, styles.act, pressed && choice.pressed]} onPress={() => void run('delete', job.id)}><Text style={[choice.text, choice.textOn]}>Delete</Text></Pressable>}
        </View>
      </View>)}
    </FormScrollView>
  </SafeAreaView>;
}
/** The shape of the picture, drawn on its button. */
const FRAME = { '16:9': { width: 23, height: 13 }, '9:16': { width: 12, height: 21 }, '1:1': { width: 17, height: 17 } } as const;
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper }, content: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 8, gap: 18, paddingBottom: 48 },
  title: { ...voice.section, color: brand.ink, flex: 1 }, copy: { color: brand.ink, fontSize: 16, lineHeight: 23, letterSpacing: -0.2 },
  input: { backgroundColor: brand.paper, borderWidth: 0, borderRadius: 0, borderBottomWidth: 2, borderColor: brand.ink, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 14, minHeight: 120, fontSize: 21, lineHeight: 28, fontWeight: '700', letterSpacing: -0.5 },
  locked: { opacity: 0.5 }, frame: { borderWidth: 2.2, borderRadius: 4 }, number: { fontVariant: ['tabular-nums'] },
  terms: { gap: 12, borderRadius: corner.tile, backgroundColor: brand.soft, padding: 18 },
  consent: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 48, paddingVertical: 4 },
  box: { width: 30, height: 30, borderRadius: 9, borderWidth: 2.5, borderColor: brand.ink, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' }, boxOn: { backgroundColor: brand.ink },
  consentText: { flex: 1, color: brand.ink, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25 },
  message: { color: brand.ink, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25 },
  draftsHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14 },
  card: { borderRadius: corner.card, backgroundColor: brand.ink, padding: 16, gap: 16 }, preview: { width: '100%', height: 300, borderRadius: 16, overflow: 'hidden' },
  job: { ...voice.card, color: brand.paper }, expires: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.onInk, marginTop: 3, fontVariant: ['tabular-nums'] },
  act: { backgroundColor: brand.inkLine }, actMain: { backgroundColor: brand.orange }, actMainText: { color: brand.ink },
});
