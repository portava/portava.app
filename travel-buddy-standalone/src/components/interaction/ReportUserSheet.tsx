import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native'; import { Modal, DraftInput, useDraftDismiss, useDraftHeld } from '../ui/Modal.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { REPORT_REASON_LABELS, type ReportReason } from '../../services/reports.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { useSheetFocus } from '../../hooks/useSheetFocus.ts';
import { holdAnnouncements } from './menuAnnouncements.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';

interface Props {
  visible: boolean;
  displayName: string;
  onSubmit: (reason: ReportReason, details?: string) => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

const REASONS = Object.entries(REPORT_REASON_LABELS) as [ReportReason, string][];

export function ReportUserSheet({ visible, onDismiss, ...form }: Props) {
  const sheet = useSheetFocus(holdAnnouncements);
  // iOS reports dismissal only to a mounted Modal, so keep it here. Drop the form as
  // soon as it closes, even if the native dismissal animation is still running.
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={form.onCancel} onShow={sheet.onShow} onDismiss={onDismiss}>
      {visible ? <ReportForm {...form} title={sheet.title} /> : null}
    </Modal>
  );
}

function ReportForm({ displayName, onSubmit, onCancel: close, loading, failed, title }: Omit<Props, 'visible' | 'onDismiss'> & { title: React.RefObject<Text | null> }) {
  const [selected, setSelected] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const dismiss = useDraftDismiss();
  const onCancel = () => dismiss(close);
  useDraftHeld(details !== '' && !loading); // also while another reason hides the field; what is being sent is not lost

  function handleSubmit() {
    if (loading || !selected) return;
    onSubmit(selected, selected === 'other' ? details.trim() || undefined : undefined);
  }

  return (
    <KeyboardSafeScrollView>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={onCancel} style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text ref={title} accessibilityRole="header" style={styles.title}>Report {displayName}</Text>
          <FormScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 320 }} showsVerticalScrollIndicator={false}>
            {REASONS.map(([value, label]) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: selected === value, disabled: !!loading }}
                disabled={loading}
                style={[styles.option, selected === value && styles.optionSelected]}
                onPress={() => setSelected(value)}
              >
                <Text style={[styles.optionText, selected === value && styles.optionTextSelected]}>
                  {label}
                </Text>
              </Pressable>
            ))}
            {selected === 'other' && (
              <DraftInput saved={loading ? details : ''}
                style={styles.input}
                accessibilityLabel="Report details"
                editable={!loading}
                placeholder="Describe the issue…"
                placeholderTextColor={color.mute}
                value={details}
                onChangeText={setDetails}
                multiline
                numberOfLines={3}
              />
            )}
          </FormScrollView>
          {failed && !loading ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.optionText}>
              Could not send report. Please try again.
            </Text>
          ) : null}
          <View style={styles.row}>
            <Pressable accessibilityRole="button" style={[styles.btn, styles.cancel]} onPress={onCancel}>
              <Text style={styles.cancelText}>{loading ? 'Close' : 'Cancel'}</Text>
            </Pressable>
            <Pressable
              style={[styles.btn, styles.submit, (!selected || loading) && styles.btnDisabled]}
              accessibilityRole="button"
              accessibilityLabel="Submit report"
              accessibilityState={{ busy: !!loading, disabled: !selected || !!loading }}
              onPress={handleSubmit}
              disabled={!selected || loading}
            >
              <Text style={styles.submitText}>{loading ? 'Sending…' : 'Submit'}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.xl,
    gap: space.md,
  },
  title: { ...t.heading, fontSize: 17, color: color.ink, textAlign: 'center' },
  option: {
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    marginBottom: space.sm,
  },
  optionSelected: { borderColor: color.signal, backgroundColor: color.signal + '11' },
  optionText: { fontSize: 14, color: color.ink },
  optionTextSelected: { color: color.signal, fontWeight: '600' },
  input: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
    fontSize: 14,
    color: color.ink,
    minHeight: 72,
    textAlignVertical: 'top',
    marginTop: space.sm,
  },
  row: { flexDirection: 'row', gap: space.md },
  btn: { flex: 1, alignItems: 'center', padding: space.md, borderRadius: radius.md },
  btnDisabled: { opacity: 0.4 },
  cancel: { backgroundColor: color.haze },
  submit: { backgroundColor: color.signal },
  cancelText: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  submitText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
});
