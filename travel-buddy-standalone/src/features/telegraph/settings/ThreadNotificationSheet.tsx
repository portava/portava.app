/**
 * Telegraph §30A.6 — the per-thread notification choice.
 *
 * Offers ONLY what the server says this deployment can store: on a database
 * without migration 3760 that is All and Muted; with it and its flag on, also
 * Mentions only, Important only and a temporary mute. Every state is honest:
 *   - loading: a spinner, no choices;
 *   - a failed read: the reason and Try again, and NO choices — offering
 *     options over an unknown current state invites a change from a value that
 *     is not the person's;
 *   - a choice saves immediately and the sheet then shows what the server READ
 *     BACK; a refused save says so and changes nothing on screen.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { Check } from 'lucide-react-native'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { makeSheetLook, pressedLook, say } from '../ui/look.ts';
import { useTelegraphStyles, useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts';
import {
  LEVEL_COPY,
  SAFETY_COPY,
  fetchThreadNotificationPolicy,
  muteDurationLabel,
  setThreadNotificationPolicy,
  type ThreadNotificationLevel,
  type ThreadNotificationPolicy,
} from './threadNotificationApi.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

export interface ThreadNotificationSheetProps {
  visible: boolean;
  threadId: string | null;
  onClose: () => void;
  /** Told what the server holds after a successful save (e.g. to update a mute icon). */
  onChanged?: (policy: ThreadNotificationPolicy) => void;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; policy: ThreadNotificationPolicy };

export function ThreadNotificationSheet({ visible, threadId, onClose, onChanged }: ThreadNotificationSheetProps) {
  const { palette, styles } = useTelegraphTheme(makeStyles), look = useTelegraphStyles(makeSheetLook), insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const read = useCallback(async () => {
    if (!threadId) return;
    setLoad({ status: 'loading' });
    const r = await fetchThreadNotificationPolicy(threadId);
    setLoad(r.ok ? { status: 'ready', policy: r.data } : { status: 'error', message: errorCopy(r.message, 'We could not read this setting.') });
  }, [threadId]);

  useEffect(() => {
    if (visible) void read();
  }, [visible, read]);

  const choose = async (level: ThreadNotificationLevel, muteForMinutes: number | null = null) => {
    if (!threadId || saving) return;
    setSaving(true);
    setSaveError(null);
    const r = await setThreadNotificationPolicy(threadId, level, muteForMinutes);
    setSaving(false);
    if (r.ok) {
      setLoad({ status: 'ready', policy: r.data });
      onChanged?.(r.data);
    } else {
      setSaveError(errorCopy(r.message, 'Your choice was not saved. Nothing was changed.', UNCONFIRMED_CHANGE));
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" style={look.overlay} onPress={onClose} onAccessibilityTap={onClose} accessibilityLabel="Close notification settings" />
      <View style={[look.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]} testID="thread-notification-sheet">
        <View style={look.handle} />
        <Text style={styles.title} accessibilityRole="header">Notifications for this conversation</Text>
        {/* Scrolls, so that on a short screen or with large type the last choices and the safety note can be reached. */}
        <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
        {load.status === 'loading' ? (
          <ActivityIndicator testID="thread-notification-loading" color={palette.mute} style={{ marginVertical: 24 }} />
        ) : load.status === 'error' ? (
          <View testID="thread-notification-error">
            <Text style={styles.error}>{load.message}</Text>
            <Pressable onPress={() => { void read(); }} accessibilityRole="button" style={({ pressed }) => [look.main, styles.retry, pressed && pressedLook]}>
              <Text style={look.mainText}>Try again</Text>
            </Pressable>
          </View>
        ) : (
          <View>
            <View style={look.group}>{load.policy.levelsAvailable.map((level) => {
              const selected = load.policy.level === level;
              return (
                <Pressable
                  key={level}
                  testID={`thread-notification-level-${level}`}
                  accessibilityRole="radio"
                  accessibilityState={{ selected, disabled: saving }}
                  disabled={saving}
                  onPress={() => { void choose(level); }}
                  style={({ pressed }) => [look.row, pressed && look.rowPressed]}
                >
                  <View style={look.rowText}>
                    <Text style={[look.rowLabel, selected && styles.rowLabelOn]}>{LEVEL_COPY[level].label}</Text>
                    <Text style={look.rowSub}>{LEVEL_COPY[level].sub}</Text>
                  </View>
                  {selected ? <Check size={21} strokeWidth={2.6} color={palette.recvText} /> : null}
                </Pressable>
              );
            })}</View>
            {load.policy.temporaryMuteAvailable ? (
              <View style={styles.tempRow}>
                {load.policy.temporaryMuteMinutes.map((m) => (
                  <Pressable
                    key={m}
                    testID={`thread-notification-mute-${m}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Mute for ${muteDurationLabel(m)}`}
                    disabled={saving}
                    onPress={() => { void choose(load.policy.level === 'MUTED' ? 'ALL' : load.policy.level, m); }}
                    style={({ pressed }) => [styles.chip, pressed && pressedLook]}
                  >
                    <Text style={styles.chipLabel}>Mute {muteDurationLabel(m)}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {load.policy.temporaryMuteActive && load.policy.mutedUntil ? (
              <Text style={[look.note, { marginTop: 10 }]} testID="thread-notification-temp-active">
                Muted until {dayTime(load.policy.mutedUntil)}
              </Text>
            ) : null}
          </View>
        )}
        {saveError ? <Text style={styles.error} testID="thread-notification-save-error">{saveError}</Text> : null}
        <Text style={styles.safety}>{SAFETY_COPY}</Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({ // census T123/T124: the scheme's palette; Try again is ordinary emphasis (ink)
  title: { ...say.sheet, color: p.recvText, marginBottom: 14 },
  rowLabelOn: { fontWeight: '800' },
  tempRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 16, borderRadius: 22, backgroundColor: p.soft, minHeight: 44, justifyContent: 'center' },
  chipLabel: { ...say.button, color: p.recvText },
  error: { ...say.body, color: p.danger, marginBottom: 12 },
  retry: { alignSelf: 'flex-start' },
  safety: { ...say.small, color: p.mute, marginTop: 14 },
});

export default ThreadNotificationSheet;
