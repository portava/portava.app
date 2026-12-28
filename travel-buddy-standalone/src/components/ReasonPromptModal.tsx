/**
 * ReasonPromptModal — cross-platform replacement for Alert.prompt.
 *
 * Alert.prompt is iOS-only (a silent no-op on Android and web), so any flow
 * that needs a free-text reason must use this modal instead. Pattern mirrors
 * the reject-reason modal in app/admin/stamps/[catalogId].tsx.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'; import { Modal, DraftInput, DraftDismiss } from './ui/Modal.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';

export function ReasonPromptModal({
  visible,
  title,
  message,
  placeholder = 'Reason',
  confirmLabel = 'Confirm',
  requireValue = true,
  destructive = false,
  choices,
  choicesLabel,
  maxLength,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  title: string;
  message?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** When true (default) the confirm button is disabled until text is entered. */
  requireValue?: boolean;
  destructive?: boolean;
  /** When given, one of them has to be picked as well. */
  choices?: ReadonlyArray<{ value: string; label: string }>;
  choicesLabel?: string;
  /** What the server takes at most. A longer text would be refused after the prompt has closed, and lost. */
  maxLength?: number;
  onCancel: () => void;
  onSubmit: (value: string, choice?: string) => void;
}) {
  const [value, setValue] = useState('');
  const [choice, setChoice] = useState<string | undefined>(undefined);
  // Guards against a fast double-tap on the confirm button firing onSubmit
  // twice before the parent closes the modal.
  const submittedRef = useRef(false);

  // Reset the input (and the submit-once guard) each time the modal opens.
  useEffect(() => {
    if (visible) {
      setValue('');
      setChoice(undefined);
      submittedRef.current = false;
    }
  }, [visible]);

  const trimmed = value.trim();
  const disabled = (requireValue && !trimmed) || (choices !== undefined && choice === undefined);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <KeyboardSafeScrollView style={styles.backdrop}>
        <View style={styles.card} testID="reason-modal">
          <Text style={styles.title}>{title}</Text>
          {message ? <Text style={styles.subtitle}>{message}</Text> : null}
          {choices ? (
            <View accessibilityRole="radiogroup" accessibilityLabel={choicesLabel}>
              {choicesLabel ? <Text style={styles.choicesLabel}>{choicesLabel}</Text> : null}
              <View style={styles.choices}>
                {choices.map((each) => (
                  <Pressable
                    key={each.value}
                    style={[styles.choice, choice === each.value && styles.choiceOn]}
                    onPress={() => setChoice(each.value)}
                    accessibilityRole="radio"
                    accessibilityLabel={each.label}
                    accessibilityState={{ checked: choice === each.value }}
                    testID={`reason-choice-${each.value}`}
                  >
                    <Text style={[styles.choiceText, choice === each.value && styles.choiceTextOn]}>{each.label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
          <DraftInput
            style={styles.input}
            value={value}
            onChangeText={setValue}
            placeholder={placeholder} accessibilityLabel={placeholder}
            placeholderTextColor="#9CA3AF"
            multiline maxLength={maxLength}
            autoFocus
            testID="reason-input"
          />
          <View style={styles.btnRow}>
            <DraftDismiss accessibilityRole="button" style={[styles.btn, styles.btnCancel]} onPress={onCancel} testID="reason-cancel-btn">
              <Text style={styles.btnCancelText}>Cancel</Text>
            </DraftDismiss>
            <Pressable accessibilityRole="button"
              style={[styles.btn, destructive ? styles.btnDestructive : styles.btnConfirm, disabled && styles.btnDisabled]}
              onPress={() => {
                if (disabled || submittedRef.current) return;
                submittedRef.current = true;
                if (choice === undefined) onSubmit(trimmed); else onSubmit(trimmed, choice);
              }}
              disabled={disabled}
              testID="reason-confirm-btn"
            >
              <Text style={styles.btnConfirmText}>{confirmLabel}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop:      { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  card:          { backgroundColor: '#fff', borderRadius: 12, padding: 16, gap: 10 },
  title:         { fontSize: 16, fontWeight: '700', color: '#111827' },
  subtitle:      { fontSize: 13, color: '#6B7280' },
  input:         { borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 8, padding: 10, minHeight: 72, color: '#111827', textAlignVertical: 'top' },
  choicesLabel:  { fontSize: 13, fontWeight: '700', color: '#111827', marginBottom: 6 },
  choices:       { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice:        { paddingHorizontal: 12, minHeight: 44, justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: '#E5E7EB' },
  choiceOn:      { backgroundColor: '#111827', borderColor: '#111827' },
  choiceText:    { fontSize: 13, color: '#111827' },
  choiceTextOn:  { color: '#fff', fontWeight: '700' },
  btnRow:        { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  btn:           { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8 },
  btnCancel:     { backgroundColor: '#F3F4F6' },
  btnCancelText: { color: '#111827', fontSize: 13, fontWeight: '700' },
  btnConfirm:    { backgroundColor: '#3B82F6' },
  btnDestructive:{ backgroundColor: '#EF4444' },
  btnConfirmText:{ color: '#fff', fontSize: 13, fontWeight: '700' },
  btnDisabled:   { opacity: 0.5 },
});

export default ReasonPromptModal;
