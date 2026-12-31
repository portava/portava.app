import React, { useState } from 'react';
import { View, StyleSheet, Alert } from 'react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { Check } from 'lucide-react-native';
import { reportContent, type ReasonCode } from '../services/reports.ts';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { fieldBox, RadioMark } from './settings/SettingsUI.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, sheetLook } from './ui/SheetParts.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import {
  INITIAL_REPORT_SHEET_STATE,
  canSubmitReport,
  resetReportSheet,
  REPORT_POST_REASONS,
} from './ReportPostSheet.state';
import { errorCopy } from '../lib/errorCopy.ts'; import { useReportOpening } from '../hooks/useReportOpening.ts';

export { REPORT_POST_REASONS };

export function ReportPostSheet({
  postId,
  visible,
  onClose,
  onReported,
}: {
  postId: string;
  visible: boolean;
  onClose: () => void;
  onReported?: () => void;
}) {
  const [reason, setReason]       = useState<ReasonCode | null>(INITIAL_REPORT_SHEET_STATE.reason);
  const [detail, setDetail]       = useState(INITIAL_REPORT_SHEET_STATE.detail);
  const [submitting, setSubmitting] = useState(INITIAL_REPORT_SHEET_STATE.submitting);
  const [done, setDone]           = useState(INITIAL_REPORT_SHEET_STATE.done);

  const { dismiss, begin } = useReportOpening(visible, postId, reset);

  function reset() {
    const s = resetReportSheet();
    setReason(s.reason);
    setDetail(s.detail);
    setSubmitting(s.submitting);
    setDone(s.done);
  }

  function handleClose() {
    dismiss();
    onClose();
  }

  async function submit() {
    if (!canSubmitReport({ reason, detail, submitting, done })) return;
    const opening = begin();
    if (!opening) return;
    setSubmitting(true);
    const res = await reportContent({
      target_type: 'post',
      target_id: postId,
      reason_code: reason!,
      reason_detail: detail.trim() || undefined,
    }).catch(() => ({ ok: false as const, error: undefined }));
    opening.finish();
    if (res.ok && opening.same()) onReported?.();
    if (!opening.active()) return; // closed meanwhile, or about another post by now
    setSubmitting(false);
    if (res.ok) {
      setDone(true);
      setTimeout(() => { if (opening.active()) handleClose(); }, 2500);
    } else {
      Alert.alert('There was a problem', errorCopy(res.error, 'Could not submit report'));
    }
  }

  return (
    <Modal visible={visible} dirty={!done && !submitting && detail !== ''} draftFor={postId} transparent animationType="slide" onRequestClose={handleClose}>
      <KeyboardSafeScrollView style={sheetLook.scrimAround}>
        <DraftDismiss accessible={false} testID="report-post-backdrop" style={StyleSheet.absoluteFill} onPress={handleClose} />
        <View style={[sheetLook.page, rps.sheet]}>
          <SheetHandle />
          {done ? (
            <View testID="report-post-done" style={rps.doneWrap}>
              <SheetMessage icon={Check} title="Report submitted" text="Thank you. Our team will review this shortly." />
            </View>
          ) : (
            <>
              <SheetHeader title="Report post" subtitle="Why are you reporting this post?" onClose={handleClose} closeTestID="report-post-close" />
              <FormScrollView style={rps.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                {REPORT_POST_REASONS.map((r) => (
                  <SheetRow
                    key={r.code}
                    testID={`reason-${r.code}`}
                    label={r.label}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: reason === r.code }}
                    onPress={() => setReason(r.code)}
                    trailing={<RadioMark on={reason === r.code} />}
                  />
                ))}
                {reason === 'other' && (
                  <DraftInput
                    style={rps.detailInput}
                    placeholder="Tell us more (optional)" accessibilityLabel="Tell us more (optional)"
                    placeholderTextColor={brand.secondary}
                    value={detail}
                    onChangeText={setDetail}
                    multiline
                    maxLength={500}
                  />
                )}
              </FormScrollView>
              <SheetFoot>
                <SheetButton
                  testID="report-post-submit" label="Submit report"
                  onPress={submit}
                  busy={submitting}
                  disabled={!canSubmitReport({ reason, detail, submitting, done })}
                />
              </SheetFoot>
            </>
          )}
          <SheetEnd />
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const rps = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  body: { flexGrow: 0, flexShrink: 1 },
  detailInput: { ...fieldBox, minHeight: 104, paddingTop: 14, textAlignVertical: 'top', marginHorizontal: SHEET_PAD, marginTop: space.xs, marginBottom: space.sm },
  doneWrap: { paddingTop: space.sm },
});
