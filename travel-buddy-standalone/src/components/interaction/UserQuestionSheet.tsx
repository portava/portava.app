/** The shell of Block, Mute and Restrict: one question about one person, the answer, and the way back. */
import React from 'react';
import { Text, Pressable, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { space } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { SHEET_PAD, SheetButton, SheetEnd, SheetHandle, sheetLook } from '../ui/SheetParts.tsx';
import { useSheetMotion } from '../ui/useSheetMotion.ts';
import { useSheetFocus } from '../../hooks/useSheetFocus.ts';
import { holdAnnouncements } from './menuAnnouncements.ts';

interface Props {
  visible: boolean;
  title: string;
  body: string;
  /** What the button does, also while it is at work. */
  confirmLabel: string;
  /** What it shows while it is at work. */
  busyLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

export function UserQuestionSheet({ visible, title, body, confirmLabel, busyLabel, destructive, onConfirm, onCancel, onDismiss, loading, failed }: Props) {
  const sheet = useSheetFocus(holdAnnouncements), motion = useSheetMotion();
  return (
    <Modal visible={visible} transparent animationType={motion} onRequestClose={onCancel} onShow={sheet.onShow} onDismiss={onDismiss}>
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrimAround} onPress={onCancel}>
        <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={onCancel} style={[sheetLook.page, s.sheet]} onPress={(e) => e.stopPropagation()}>
          <SheetHandle />
          <Text ref={sheet.title} accessibilityRole="header" style={s.title}>{title}</Text>
          <Text style={s.body}>{body}</Text>
          {failed && !loading ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.failed}>
              Could not confirm the change. Check your settings or try again.
            </Text>
          ) : null}
          <SheetButton
            tone={destructive ? 'danger' : 'main'}
            label={loading ? busyLabel : confirmLabel}
            accessibilityLabel={confirmLabel}
            accessibilityState={{ busy: !!loading, disabled: !!loading }}
            onPress={onConfirm}
            disabled={loading}
          />
          <SheetButton tone="quiet" label={loading ? 'Close' : 'Cancel'} onPress={onCancel} />
          <SheetEnd />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { paddingHorizontal: SHEET_PAD, gap: 10 },
  title: { ...voice.section, color: brand.ink, paddingTop: space.xs },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, marginBottom: space.md },
  failed: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.strong, marginBottom: space.sm },
});
