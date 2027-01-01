/**
 * ConfirmSheet — the generic in-app confirmation modal.
 *
 * QA round 2, minor F: `app/layover/[id].tsx` used a raw `window.confirm()` on web
 * ("End this layover? Your plan stays saved."), which renders the browser chrome
 * instead of the app's visual language and blocks the JS thread while open.
 * The app already had exactly one confirm modal —
 * `src/components/interaction/BlockUserConfirmSheet.tsx` — but its copy is
 * hard-coded to blocking a user, so it could not be reused. This is that same
 * component with the copy lifted into props.
 *
 * Native code paths can keep using `Alert.alert` (it is the platform idiom);
 * this exists so web has an equivalent that looks like the rest of Portava.
 */
import React from 'react';
import { Text, Pressable, StyleSheet } from 'react-native'; import { Modal } from './Modal.tsx';
import { space } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { SHEET_PAD, SheetButton, SheetEnd, SheetHandle, sheetLook } from './SheetParts.tsx';
import { useSheetMotion } from './useSheetMotion.ts';

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Renders the confirm action in the destructive (dark orange) treatment. */
  destructive?: boolean;
  /** Disables the confirm button and swaps in `loadingLabel`. */
  loading?: boolean;
  loadingLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmSheet({
  visible,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  loading = false,
  loadingLabel,
  onConfirm,
  onCancel,
}: ConfirmSheetProps) {
  const motion = useSheetMotion();
  return (
    <Modal visible={visible} transparent animationType={motion} onRequestClose={onCancel}>
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrimAround} onPress={onCancel}>
        <Pressable accessible={false} style={[sheetLook.page, styles.sheet]} onPress={(e) => e.stopPropagation()}>
          <SheetHandle />
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          {body ? <Text style={styles.body}>{body}</Text> : null}
          <SheetButton
            tone={destructive ? 'danger' : 'main'}
            label={loading ? (loadingLabel ?? `${confirmLabel}…`) : confirmLabel}
            onPress={onConfirm}
            disabled={loading}
          />
          <SheetButton tone="quiet" label={cancelLabel} onPress={onCancel} />
          <SheetEnd />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: SHEET_PAD, gap: 10 },
  title: { ...voice.section, color: brand.ink, paddingTop: space.xs },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, marginBottom: space.md },
});
