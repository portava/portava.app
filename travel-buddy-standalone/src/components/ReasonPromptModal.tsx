/**
 * ReasonPromptModal — cross-platform replacement for Alert.prompt.
 *
 * Alert.prompt is iOS-only (a silent no-op on Android and web), so any flow
 * that needs a free-text reason must use this modal instead. Pattern mirrors
 * the reject-reason modal in app/admin/stamps/[catalogId].tsx.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native'; import { Modal, DraftInput, DraftDismiss } from './ui/Modal.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { webState } from '../lib/spokenOnWeb.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { radius, space } from '../theme/tokens.ts';
import { fieldBox } from './settings/SettingsUI.tsx';
import { SheetButton } from './ui/SheetParts.tsx';

export function ReasonPromptModal({
  visible,
  title,
  about,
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
  /** Whom or what the reason is for. Also spoken with the field, where the focus starts, and with the button. */
  about?: string | null;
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
  const named = (words: string) => (about ? `${words.replace(/[\s….:]+$/, '')}. ${about}` : words);
  const disabled = (requireValue && !trimmed) || (choices !== undefined && choice === undefined);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <KeyboardSafeScrollView style={styles.backdrop}>
        <View style={styles.card} testID="reason-modal">
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          {about ? <Text style={styles.about} numberOfLines={3} testID="reason-about">{about}</Text> : null}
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
                    accessibilityState={{ checked: choice === each.value }} {...webState({ checked: choice === each.value }, 'radio')}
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
            placeholder={placeholder} accessibilityLabel={named(placeholder)}
            placeholderTextColor={brand.secondary}
            multiline maxLength={maxLength}
            autoFocus
            testID="reason-input"
          />
          <SheetButton
            tone={destructive ? 'danger' : 'main'}
            label={confirmLabel} accessibilityLabel={named(confirmLabel)}
            onPress={() => {
              if (disabled || submittedRef.current) return;
              submittedRef.current = true;
              if (choice === undefined) onSubmit(trimmed); else onSubmit(trimmed, choice);
            }}
            disabled={disabled}
            testID="reason-confirm-btn"
          />
          <DraftDismiss accessibilityRole="button" style={styles.cancel} onPress={onCancel} testID="reason-cancel-btn">
            <Text style={styles.cancelText}>Cancel</Text>
          </DraftDismiss>
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.56)', justifyContent: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: brand.paper, borderRadius: corner.card, padding: 22, gap: space.md },
  title: { ...voice.card, fontSize: 24, lineHeight: 28, color: brand.ink },
  about: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  subtitle: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  input: { ...fieldBox, minHeight: 104, paddingTop: 14, textAlignVertical: 'top' },
  choicesLabel: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, marginBottom: space.sm },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  choice: { paddingHorizontal: space.lg, minHeight: 44, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.soft },
  choiceOn: { backgroundColor: brand.ink },
  choiceText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  choiceTextOn: { color: brand.paper },
  cancel: { minHeight: 54, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.soft },
  cancelText: { ...voice.button, color: brand.ink },
});

export default ReasonPromptModal;
