import React from 'react';
import { View, Text, Pressable, Modal, StyleSheet } from 'react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { useSheetFocus } from '../../hooks/useSheetFocus.ts';
import { holdAnnouncements } from './menuAnnouncements.ts'; import { tr } from '../../i18n/index.ts';

interface Props {
  visible: boolean;
  displayName: string;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

export function BlockUserConfirmSheet({ visible, displayName, onConfirm, onCancel, onDismiss, loading, failed }: Props) {
  const sheet = useSheetFocus(holdAnnouncements);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel} onShow={sheet.onShow} onDismiss={onDismiss}>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={onCancel} style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text ref={sheet.title} accessibilityRole="header" style={styles.title}>{tr('ui.block', { displayName })}</Text>
          <Text style={styles.body}>
            {tr('ui.theyWontAbleFindProfileSendMessages')}
          </Text>
          {failed && !loading ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.body}>
              {tr('ui.couldNotConfirmChangeCheckSettingsTry')}
            </Text>
          ) : null}
          <Pressable
            style={[styles.btn, styles.destructive, loading && styles.btnDisabled]}
            accessibilityRole="button"
            accessibilityLabel={tr('common.block')}
            accessibilityState={{ busy: !!loading, disabled: !!loading }}
            onPress={onConfirm}
            disabled={loading}
          >
            <Text style={styles.destructiveText}>{loading ? tr('ui.blocking') : tr('common.block')}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.btn} onPress={onCancel}>
            <Text style={styles.cancelText}>{loading ? tr('common.close') : tr('common.cancel')}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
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
  title: {
    ...t.heading,
    fontSize: 17,
    color: color.ink,
    textAlign: 'center',
  },
  body: {
    fontSize: 14,
    color: color.mute,
    textAlign: 'center',
    lineHeight: 20,
  },
  btn: {
    alignItems: 'center',
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: color.haze,
  },
  btnDisabled: { opacity: 0.5 },
  destructive: { backgroundColor: '#FEE2E2' },
  destructiveText: { ...t.bodyStrong, color: '#DC2626', fontSize: 15 },
  cancelText: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
});
