import React, { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, Text, Pressable, StyleSheet } from 'react-native';
import { getCaptionAsrStatus, requestCaptionAsr, revokeCaptionAsr, type CaptionSource, type CaptionAsrStatus } from '../../services/media/captions.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { codeText, tr, fullStop } from '../../i18n/index.ts';

export function CaptionAsrSheet({ source, onClose, onRevoked }: { source: CaptionSource; onClose: () => void; onRevoked: () => void }) {
  const [status, setStatus] = useState<CaptionAsrStatus | null>(null);
  const [consent, setConsent] = useState(false);
  const [language, setLanguage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [message, setMessage] = useState(tr('media.checkingTranscriptionAvailability'));
  const mounted = useRef(false);
  const pending = useRef(false);
  const sourceEpoch = useRef(0);
  const statusRequest = useRef(0);
  const action = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const request = ++statusRequest.current;
    sourceEpoch.current += 1;
    mounted.current = true;
    pending.current = false;
    setStatus(null);
    setConsent(false);
    setLanguage('');
    setBusy(false);
    setConfirmRevoke(false);
    setMessage(tr('media.checkingTranscriptionAvailability'));
    getCaptionAsrStatus(source, abort.signal).then((value) => {
      if (!abort.signal.aborted && request === statusRequest.current) { setConsent(false); setStatus(value); setMessage(value.enabled ? tr('media.transcription', { state: codeText(value.state) }) : tr('media.transcriptionUnavailableUntilModelLanguages')); }
    }).catch(() => { if (!abort.signal.aborted && request === statusRequest.current) setMessage(tr('media.transcriptionStatusUnavailableCanStill')); });
    return () => { sourceEpoch.current += 1; mounted.current = false; abort.abort(); action.current?.abort(); };
  }, [source.assetId, source.version, source.revisionKey]);

  const stale = status && (status.sourceVersion !== source.version || status.revisionKey !== source.revisionKey);
  async function submit(revoking: boolean) {
    if (pending.current || !revoking && (!consent || !status?.enabled || stale)) return;
    const requestEpoch = sourceEpoch.current;
    statusRequest.current += 1;
    const isCurrent = () => mounted.current && sourceEpoch.current === requestEpoch;
    pending.current = true;
    setBusy(true);
    const controller = new AbortController();
    action.current = controller;
    try {
      if (revoking) {
        const result = await revokeCaptionAsr(source, controller.signal);
        if (isCurrent()) {
          setConsent(false);
          setConfirmRevoke(false);
          setStatus(null);
          setMessage(result.cleanupPending ? tr('media.consentRevokedProcessingStoppedDraft') : tr('media.consentRevokedGeneratedDraftsDeleted'));
          onRevoked();
          try {
            const refreshed = await getCaptionAsrStatus(source, controller.signal);
            if (isCurrent()) setStatus(refreshed);
          } catch {
            if (isCurrent()) setMessage((value) => tr('media.reopenRefreshConsentStatusBeforeRequesting', { value }));
          }
        }
      } else {
        const result = await requestCaptionAsr(source, language, consent, status!.consentEpoch, controller.signal, status!.processing);
        if (isCurrent()) {
          setStatus(result);
          setConsent(false);
          setMessage(tr('media.transcriptionReviewGeneratedDraftBefore', { state: codeText(result.state) }));
        }
      }
    } catch (error) {
      if (isCurrent()) {
        setConsent(false);
        setStatus(null);
        setMessage(errorCopy(error, tr('media.transcriptionActionCouldNotConfirmed')));
      }
    } finally { if (action.current === controller) action.current = null; if (isCurrent()) { pending.current = false; setBusy(false); } }
  }

  const managed = status?.processing?.provider === 'deepgram';
  const permissionLabel = managed ? tr('media.iHavePermissionSendVideosAudioDeepgram') : tr('media.iHavePermissionTranscribeVideosAudio');
  const requestLabel = managed ? tr('media.requestCaptionDraftDeepgram') : tr('media.requestLocalCaptionDraft');
  const canRequest = status?.enabled && !stale && consent && !busy;
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <ScrollView contentContainerStyle={styles.sheet}>
      <Text accessibilityRole="header" style={styles.title}>{tr('media.generateACaptionDraft')}</Text>
      <Text style={styles.copy}>{managed
        ? tr('media.withPermissionPortavaSendsVideosAudio')
        : tr('media.portavasSelfHostedWorkerProcessesVideos')}</Text>
      <Text style={styles.copy}>{tr('media.youMustHavePermissionFromPeopleSpeaking')}</Text>
      <Text accessibilityRole="alert" style={styles.copy}>{stale ? tr('media.theVideoCaptionsChangedCloseReopenVideo') : message}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('media.transcriptionLanguage', { language: language || tr('media.detectLanguage') })} disabled={busy || !status?.enabled} onPress={() => {
        const languages = ['', ...(status?.languages ?? [])];
        setLanguage(languages[(languages.indexOf(language) + 1) % languages.length]);
        setConsent(false);
      }} style={styles.button}><Text style={styles.buttonText}>{tr('media.language', { language: language || tr('media.detectLanguage') })}</Text></Pressable>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={permissionLabel} accessibilityState={{ checked: consent, disabled: busy || !status?.enabled }} disabled={busy || !status?.enabled} onPress={() => setConsent(!consent)} style={styles.button}><Text style={styles.buttonText}>{consent ? '☑' : '☐'} {permissionLabel}{fullStop()}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={requestLabel} accessibilityState={{ disabled: !canRequest, busy }} disabled={!canRequest} onPress={() => void submit(false)} style={styles.button}><Text style={styles.buttonText}>{requestLabel}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={confirmRevoke ? tr('media.confirmStopTranscriptionDeleteDrafts') : tr('media.stopTranscriptionDeleteDrafts')} accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => confirmRevoke ? void submit(true) : setConfirmRevoke(true)} style={styles.button}><Text style={styles.buttonText}>{confirmRevoke ? tr('media.confirmStopDeleteDrafts') : tr('media.stopTranscriptionDeleteDrafts')}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('media.closeTranscriptionRequest')} onPress={onClose} style={styles.button}><Text style={styles.buttonText}>{tr('common.close')}</Text></Pressable>
    </ScrollView>
  </Modal>;
}

const styles = StyleSheet.create({
  sheet: { padding: 24, paddingTop: 60, gap: 16, backgroundColor: '#fff', flexGrow: 1 },
  title: { fontSize: 24, color: '#111', fontWeight: '600' },
  copy: { fontSize: 16, color: '#111' },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 8, padding: 12, backgroundColor: '#111' },
  buttonText: { color: '#fff', fontSize: 16 },
});
