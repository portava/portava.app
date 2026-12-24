import React, { useEffect, useRef, useState } from 'react';
import { Modal, Text, TextInput, Pressable, StyleSheet } from 'react-native'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import type { CaptionSource } from '../../services/media/captions.ts'; import { ltrInput } from '../../i18n/direction.ts'; import { appLocale, codeText, inOrder, isRTL, tr } from '../../i18n/index.ts';
import { getCaptionTranslationStatus, requestCaptionTranslation, revokeCaptionTranslation, readCaptionTranslationDraft, publishCaptionTranslation, type CaptionTranslationStatus, type CaptionTranslationDraftDto, type CaptionTranslationPublishResponse } from '../../services/media/captionTranslation.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

export function CaptionTranslationSheet({ source, onClose, onPublished, onRevoked }: {
  source: CaptionSource;
  onClose: () => void;
  onPublished: (result: CaptionTranslationPublishResponse) => void;
  onRevoked: () => void;
}) {
  const [status, setStatus] = useState<CaptionTranslationStatus | null>(null);
  const [pairIndex, setPairIndex] = useState(0);
  const [consent, setConsent] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [draft, setDraft] = useState<CaptionTranslationDraftDto | null>(null);
  const [vtt, setVtt] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [message, setMessage] = useState(tr('telegraph.checkingSubtitleTranslationAvailability'));
  const operation = useRef(0);
  const pending = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const request = ++operation.current;
    const abort = new AbortController();
    controller.current = abort;
    pending.current = false;
    setStatus(null); setPairIndex(0); setConsent(false); setReviewed(false); setDraft(null); setVtt(''); setBusy(false); setConfirmRevoke(false);
    setMessage(tr('telegraph.checkingSubtitleTranslationAvailability'));
    if (source.canEdit) getCaptionTranslationStatus(source, abort.signal).then((value) => {
      if (request === operation.current) { setStatus(value); setMessage(value.enabled ? tr('telegraph.translation', { state: stateWord(value.state) }) : tr('telegraph.localSubtitleTranslationUnavailable')); }
    }).catch(() => { if (request === operation.current) setMessage(tr('telegraph.translationStatusUnavailableCanStill')); });
    return () => { operation.current += 1; controller.current?.abort(); };
  }, [source.assetId, source.version, source.revisionKey, source.canEdit]);

  const stale = Boolean(status && (status.sourceVersion !== source.version || status.revisionKey !== source.revisionKey || !status.current));
  const pair = status?.allowedPairs[pairIndex];
  const ready = Boolean(status?.enabled && !stale);
  const clearDraft = () => { setDraft(null); setVtt(''); setReviewed(false); };
  async function run(action: 'request' | 'revoke' | 'refresh' | 'review' | 'publish') {
    if (pending.current || !source.canEdit || action === 'request' && (!ready || !pair || !consent) || action === 'review' && (!ready || status?.state !== 'completed') || action === 'publish' && (!ready || !draft || !reviewed)) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const request = ++operation.current;
    const current = () => request === operation.current && !abort.signal.aborted;
    pending.current = true; setBusy(true);
    try {
      if (action === 'request') {
        const response = await requestCaptionTranslation(source, pair!.source, pair!.target, consent, status!.consentEpoch, abort.signal);
        if (current()) { setStatus(response); setConsent(false); clearDraft(); setMessage(tr('telegraph.translationNothingPublishedUntilReview', { state: stateWord(response.state) })); }
      } else if (action === 'revoke') {
        const response = await revokeCaptionTranslation(source, abort.signal);
        if (!current()) return;
        setStatus(null); setConsent(false); setConfirmRevoke(false); clearDraft();
        setMessage(response.cleanupPending ? tr('telegraph.translationPermissionRevokedDraftAccess') : tr('telegraph.translationPermissionRevokedDraftCleanup'));
        onRevoked();
        try { const refreshed = await getCaptionTranslationStatus(source, abort.signal); if (current()) { setStatus(refreshed); setPairIndex(0); } }
        catch { if (current()) setMessage((value) => tr('telegraph.reopenRefreshPermissionBeforeRequesting', { value })); }
      } else if (action === 'refresh') {
        setConsent(false); clearDraft();
        const refreshed = await getCaptionTranslationStatus(source, abort.signal);
        if (current()) { setStatus(refreshed); setPairIndex(0); setMessage(refreshed.enabled ? tr('telegraph.translation', { state: stateWord(refreshed.state) }) : tr('telegraph.localSubtitleTranslationUnavailable')); }
      } else if (action === 'review') {
        clearDraft();
        const value = await readCaptionTranslationDraft(source, abort.signal);
        if (current()) { setDraft(value); setVtt(value?.vtt ?? ''); setMessage(value ? tr('telegraph.reviewEveryCueTimingBeforePublishing') : tr('telegraph.noCompletedTranslationDraftAvailable')); }
      } else {
        const response = await publishCaptionTranslation(source, draft!, vtt, reviewed, abort.signal);
        if (current()) { clearDraft(); setConsent(false); setStatus(null); setMessage(response.cleanupPending ? tr('telegraph.translationPublishedOldDraftCleanup') : tr('telegraph.translationPublishedOriginalCaptions')); onPublished(response); }
      }
    } catch (error) {
      if (current()) {
        setConsent(false); setStatus(null); clearDraft();
        setMessage(action === 'publish' ? tr('telegraph.publicationCouldNotConfirmedCloseReopen') : errorCopy(error, tr('telegraph.translationActionCouldNotConfirmedReopen')));
      }
    } finally { if (current()) { pending.current = false; setBusy(false); } }
  }

  if (!source.canEdit) return null;
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <FormScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <Text accessibilityRole="header" style={styles.title}>{tr('telegraph.translateCaptionDrafts')}</Text>
      <Text style={styles.copy}>{tr('telegraph.portavasSelfHostedWorkerTranslatesExisting')}</Text>
      <Text style={styles.copy}>{tr('telegraph.translationNeedsSeparatePermissionTranscription')}</Text>
      <Text accessibilityRole="alert" style={styles.copy}>{stale ? tr('telegraph.theVideoCaptionsChangedCloseReopenBefore') : message}</Text>
      {status?.cleanupPending ? <Text style={styles.copy}>{tr('telegraph.draftStorageCleanupNeedsRetryWithdrawal')}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={pair ? tr('telegraph.translationLanguagePairTo', { source: languageWord(pair.source), target: languageWord(pair.target) }) : tr('telegraph.translationLanguagePairUnavailable')} disabled={busy || !ready || !status?.allowedPairs.length} onPress={() => { setPairIndex((value) => (value + 1) % status!.allowedPairs.length); setConsent(false); clearDraft(); }} style={styles.button}><Text style={styles.buttonText}>{pair ? inOrder(languageWord(pair.source), languageWord(pair.target)) : tr('telegraph.noValidatedLanguagePairs')}</Text></Pressable>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={tr('telegraph.iHavePermissionTranslateTheseCaptions')} accessibilityState={{ checked: consent, disabled: busy || !ready }} disabled={busy || !ready} onPress={() => setConsent(!consent)} style={styles.button}><Text style={styles.buttonText}>{tr('telegraph.iHavePermissionTranslateTheseCaptions2', { value: consent ? '☑' : '☐' })}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.requestSubtitleTranslationDraft')} accessibilityState={{ disabled: busy || !ready || !pair || !consent, busy }} disabled={busy || !ready || !pair || !consent} onPress={() => void run('request')} style={styles.button}><Text style={styles.buttonText}>{tr('telegraph.requestTranslationDraft')}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.refreshTranslationStatus')} disabled={busy} onPress={() => void run('refresh')} style={styles.button}><Text style={styles.buttonText}>{tr('telegraph.refreshStatus')}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.reviewTranslationDraft')} disabled={busy || !ready || status?.state !== 'completed'} onPress={() => void run('review')} style={styles.button}><Text style={styles.buttonText}>{tr('telegraph.reviewTranslationDraft')}</Text></Pressable>
      {draft ? <>
        <Text style={styles.copy}>{tr('telegraph.aiTranslationNeedsReview')}</Text>
        <Text style={styles.copy}>{tr('telegraph.publishingReplacesAnyExistingCaption', { language: languageWord(draft.language), sourceLanguage: languageWord(draft.sourceLanguage) })}</Text>
        <TextInput accessibilityLabel={tr('telegraph.translatedWebvttCaptions')} value={vtt} onChangeText={(value) => { setVtt(value); setReviewed(false); }} multiline editable={!busy} maxLength={262144} autoCorrect={false} autoCapitalize="none" style={[styles.input, ltrInput(), isRTL() && { textAlign: 'left' }]} />
        <Pressable accessibilityRole="checkbox" accessibilityLabel={tr('telegraph.iReviewedTheseCaptionsHavePermission')} accessibilityState={{ checked: reviewed, disabled: busy }} disabled={busy} onPress={() => setReviewed(!reviewed)} style={styles.button}><Text style={styles.buttonText}>{tr('telegraph.iReviewedTheseCaptionsHavePermission2', { value: reviewed ? '☑' : '☐' })}</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.publishReviewedTranslation')} accessibilityState={{ disabled: busy || !reviewed || !ready, busy }} disabled={busy || !reviewed || !ready} onPress={() => void run('publish')} style={styles.button}><Text style={styles.buttonText}>{tr('telegraph.publishReviewedTranslation')}</Text></Pressable>
      </> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={confirmRevoke ? tr('telegraph.confirmRevokeTranslationEraseDrafts') : tr('telegraph.revokeTranslationEraseDrafts')} disabled={busy} onPress={() => confirmRevoke ? void run('revoke') : setConfirmRevoke(true)} style={styles.button}><Text style={styles.buttonText}>{confirmRevoke ? tr('telegraph.confirmWithdrawalDraftErasure') : tr('telegraph.withdrawTranslationPermissionEraseDrafts')}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.closeSubtitleTranslation')} onPress={onClose} style={styles.button}><Text style={styles.buttonText}>{tr('common.close')}</Text></Pressable>
    </FormScrollView>
  </Modal>;
}

const styles = StyleSheet.create({
  sheet: { padding: 24, paddingTop: 60, gap: 16, backgroundColor: '#fff', flexGrow: 1 },
  title: { fontSize: 24, color: '#111', fontWeight: '600' },
  copy: { fontSize: 16, color: '#111' },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 8, padding: 12, backgroundColor: '#111' },
  buttonText: { color: '#fff', fontSize: 16 },
  input: { minHeight: 220, borderWidth: 1, borderColor: '#555', borderRadius: 8, padding: 12, fontSize: 16, color: '#111' },
});

/** What the service accepts as a state (captionTranslation.ts), in words. */
const STATE_WORDS: Record<string, string> = {
  not_requested: tr('telegraph.stateNotRequested'),
  pending: tr('telegraph.statePending'),
  processing: tr('telegraph.stateProcessing'),
  retrying: tr('telegraph.stateRetrying'),
  completed: tr('telegraph.stateCompleted'),
  failed: tr('telegraph.stateFailed'),
};
const stateWord = (state: string): string => STATE_WORDS[state] ?? codeText(state);

/** The names of the languages that have a word in the `codes` language file. */
const LANGUAGE_NAMES: Record<string, string> = {
  ar: 'arabic', de: 'german', en: 'english', es: 'spanish', fr: 'french', hi: 'hindi', id: 'indonesian', it: 'italian',
  ja: 'japanese', ko: 'korean', nl: 'dutch', pl: 'polish', pt: 'portuguese', ru: 'russian', sv: 'swedish', th: 'thai',
  tl: 'tagalog', tr: 'turkish', vi: 'vietnamese', zh: 'mandarin',
};
/** English shows the code of a language ("en to fr"). The sentences of the other languages are written for its name. */
const languageWord = (code: string): string => (appLocale() === 'en' ? code : codeText(LANGUAGE_NAMES[code.split('-')[0]] ?? code));
