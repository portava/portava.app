import React, { useState } from 'react';
import { Text, Pressable, StyleSheet } from 'react-native'; import { Modal, DraftInput, useDraftDismiss, useDraftHeld } from '../ui/Modal.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { REPORT_REASON_LABELS, type ReportReason } from '../../services/reports.ts';
import { space } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { fieldBox, RadioMark } from '../settings/SettingsUI.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetHandle, sheetLook } from '../ui/SheetParts.tsx';
import { useSheetFocus } from '../../hooks/useSheetFocus.ts'; import { useSheetMotion } from '../ui/useSheetMotion.ts';
import { holdAnnouncements } from './menuAnnouncements.ts';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx'; import { webState } from '../../lib/spokenOnWeb.ts';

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
  const sheet = useSheetFocus(holdAnnouncements), motion = useSheetMotion();
  // iOS reports dismissal only to a mounted Modal, so keep it here. Drop the form as
  // soon as it closes, even if the native dismissal animation is still running.
  return (
    <Modal visible={visible} transparent animationType={motion} onRequestClose={form.onCancel} onShow={sheet.onShow} onDismiss={onDismiss}>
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
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrimAround} onPress={onCancel}>
        <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={onCancel} style={[sheetLook.page, styles.sheet]} onPress={(e) => e.stopPropagation()}>
          <SheetHandle />
          <Text ref={title} accessibilityRole="header" style={styles.title}>Report {displayName}</Text>
          <FormScrollView keyboardShouldPersistTaps="handled" style={styles.reasons} showsVerticalScrollIndicator={false}>
            {REASONS.map(([value, label]) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: selected === value, disabled: !!loading }} {...webState({ selected: selected === value })}
                disabled={loading}
                style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
                onPress={() => setSelected(value)}
              >
                <Text style={styles.optionText}>{label}</Text>
                <RadioMark on={selected === value} />
              </Pressable>
            ))}
            {selected === 'other' && (
              <DraftInput saved={loading ? details : ''}
                style={styles.input}
                accessibilityLabel="Report details"
                editable={!loading}
                placeholder="Describe the issue…"
                placeholderTextColor={brand.secondary}
                value={details}
                onChangeText={setDetails}
                multiline
                numberOfLines={3}
              />
            )}
          </FormScrollView>
          {failed && !loading ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.failed}>
              Could not send report. Please try again.
            </Text>
          ) : null}
          <SheetButton
            label={loading ? 'Sending…' : 'Submit'}
            accessibilityLabel="Submit report"
            accessibilityState={{ busy: !!loading, disabled: !selected || !!loading }}
            onPress={handleSubmit}
            disabled={!selected || loading}
          />
          <SheetButton tone="quiet" label={loading ? 'Close' : 'Cancel'} onPress={onCancel} />
          <SheetEnd />
        </Pressable>
      </Pressable>
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: SHEET_PAD, gap: 10 },
  title: { ...voice.section, color: brand.ink, paddingTop: space.xs, paddingBottom: space.xs },
  // The rows reach the edge of the sheet when they are pressed.
  reasons: { maxHeight: 340, marginHorizontal: -SHEET_PAD },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 54, paddingHorizontal: SHEET_PAD, paddingVertical: 10 },
  optionPressed: { backgroundColor: brand.soft },
  optionText: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  input: { ...fieldBox, minHeight: 96, textAlignVertical: 'top', marginHorizontal: SHEET_PAD, marginTop: space.xs, marginBottom: space.sm },
  failed: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.strong },
});
