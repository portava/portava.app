import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { useSheetFocus } from '../../hooks/useSheetFocus.ts';
import { holdAnnouncements } from './menuAnnouncements.ts';

interface Props {
  visible: boolean;
  displayName: string;
  isMuted: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

export function MuteUserSheet({ visible, displayName, isMuted, onConfirm, onCancel, onDismiss, loading, failed }: Props) {
  const sheet = useSheetFocus(holdAnnouncements);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel} onShow={sheet.onShow} onDismiss={onDismiss}>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} accessibilityViewIsModal onAccessibilityEscape={onCancel} style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text ref={sheet.title} accessibilityRole="header" style={styles.title}>{isMuted ? 'Unmute' : 'Mute'} {displayName}?</Text>
          <Text style={styles.body}>
            {isMuted
              ? "You'll start seeing their posts and activity again."
              : "Their posts and activity won't appear in your feeds. They won't know."}
          </Text>
          {failed && !loading ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.body}>
              Could not confirm the change. Check your settings or try again.
            </Text>
          ) : null}
          <Pressable
            style={[styles.btn, styles.action, loading && styles.btnDisabled]}
            accessibilityRole="button"
            accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}
            accessibilityState={{ busy: !!loading, disabled: !!loading }}
            onPress={onConfirm}
            disabled={loading}
          >
            <Text style={styles.actionText}>
              {loading ? (isMuted ? 'Unmuting…' : 'Muting…') : (isMuted ? 'Unmute' : 'Mute')}
            </Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.btn} onPress={onCancel}>
            <Text style={styles.cancelText}>{loading ? 'Close' : 'Cancel'}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.xl,
    gap: space.md,
  },
  title: { ...t.heading, fontSize: 17, color: color.ink, textAlign: 'center' },
  body: { fontSize: 14, color: color.mute, textAlign: 'center', lineHeight: 20 },
  btn: { alignItems: 'center', padding: space.md, borderRadius: radius.md, backgroundColor: color.haze },
  btnDisabled: { opacity: 0.5 },
  action: { backgroundColor: color.signal },
  actionText: { ...t.bodyStrong, color: color.onInk, fontSize: 15 },
  cancelText: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
});
