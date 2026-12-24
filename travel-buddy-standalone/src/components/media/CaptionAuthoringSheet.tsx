import React, { useState, useRef, useEffect } from 'react';
import { Modal, View, Text, TextInput, Pressable, StyleSheet } from 'react-native'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { saveCaptionTrack, deleteCaptionTrack, publishCaptionDraft, type CaptionSource, type CaptionTrackResult } from '../../services/media/captions.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { formatSpan, tr, isRTL } from '../../i18n/index.ts'; import { ltrInput } from '../../i18n/direction.ts';

export function CaptionAuthoringSheet({ source, initialVtt, initialLanguage = 'und', draftId, onClose, onSaved }: {
  source: CaptionSource;
  initialVtt: string | null;
  initialLanguage?: string;
  draftId?: string;
  onClose: () => void;
  onSaved: (result: CaptionTrackResult) => void;
}) {
  const [vtt, setVtt] = useState(initialVtt ?? 'WEBVTT\n\n00:00.000 --> 00:01.000\n');
  const [consent, setConsent] = useState(false);
  const [language, setLanguage] = useState(initialLanguage);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mounted = useRef(true);
  const pending = useRef(false);
  const action = useRef<AbortController | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; action.current?.abort(); }; }, []);

  async function submit(deleting: boolean) {
    if (pending.current || (!deleting && !consent)) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    const controller = new AbortController();
    action.current = controller;
    try {
      const result = deleting ? await deleteCaptionTrack(source, controller.signal) : draftId ? await publishCaptionDraft(source, draftId, vtt, consent, controller.signal) : await saveCaptionTrack(source, vtt, consent, language, controller.signal);
      if (mounted.current) onSaved(result);
    } catch (error) {
      if (mounted.current) setMessage(errorCopy(error, tr('media.captionsCouldNotSaved')));
    } finally {
      if (action.current === controller) action.current = null;
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <FormScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <Text accessibilityRole="header" style={styles.title}>{tr('media.timedCaptions')}</Text>
      {draftId ? <Text style={styles.copy}>{tr('media.aiTranscriptionReviewEveryCueBefore')}</Text> : null}
      <Text style={styles.copy}>{tr('media.typePasteWebvttVideoCaptionsShareVideos')}</Text>
      <Text style={styles.copy}>{tr('media.measuredVideoLength', { span: formatSpan((source.durationMs / 1000).toFixed(1), 'second', 'long') })}</Text>
      <TextInput accessibilityLabel={tr('media.captionLanguageCode')} value={language} onChangeText={setLanguage} editable={!busy && !draftId} maxLength={35} autoCapitalize="none" autoCorrect={false} style={[styles.language, ltrInput()]} />
      <TextInput accessibilityLabel={tr('media.webvttTimedCaptions')} multiline textAlignVertical="top" value={vtt} onChangeText={setVtt} editable={!busy} maxLength={262144} style={[styles.input, ltrInput(), isRTL() && { textAlign: 'left' }]} autoCorrect={false} autoCapitalize="none" />
      <Pressable accessibilityRole="checkbox" accessibilityLabel={tr('media.iHavePermissionShareTheseCaptionsVideos')} accessibilityState={{ checked: consent, disabled: busy }} disabled={busy} onPress={() => setConsent(!consent)} style={styles.button}>
        <Text style={styles.buttonText}>{tr('media.iHavePermissionShareTheseCaptionsVideos2', { value: consent ? '☑' : '☐' })}</Text>
      </Pressable>
      {message ? <Text accessibilityRole="alert" style={styles.copy}>{message}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={tr('media.saveTimedCaptions')} accessibilityState={{ disabled: !consent || busy, busy }} disabled={!consent || busy} onPress={() => void submit(false)} style={styles.button}><Text style={styles.buttonText}>{busy ? tr('common.saving') : tr('media.saveTimedCaptions')}</Text></Pressable>
      {initialVtt !== null && !draftId ? <Pressable accessibilityRole="button" accessibilityLabel={confirmDelete ? tr('media.confirmDeleteCaptions') : tr('media.deleteCaptions')} accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => confirmDelete ? void submit(true) : setConfirmDelete(true)} style={styles.button}><Text style={styles.buttonText}>{confirmDelete ? tr('media.confirmDeleteCaptions') : tr('media.deleteAllCaptionTracks')}</Text></Pressable> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={tr('media.closeCaptionEditor')} onPress={onClose} style={styles.button}><Text style={styles.buttonText}>{tr('common.close')}</Text></Pressable>
    </FormScrollView>
  </Modal>;
}

const styles = StyleSheet.create({
  sheet: { padding: 24, paddingTop: 60, gap: 16, backgroundColor: '#fff', flexGrow: 1 },
  title: { fontSize: 24, color: '#111', fontWeight: '600' },
  copy: { fontSize: 16, color: '#111' },
  input: { minHeight: 220, borderWidth: 1, borderColor: '#555', borderRadius: 8, padding: 12, fontSize: 16, color: '#111' },
  language: { minHeight: 44, borderWidth: 1, borderColor: '#555', padding: 12, color: '#111', fontSize: 16 },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 8, padding: 12, backgroundColor: '#111' },
  buttonText: { color: '#fff', fontSize: 16 },
});
