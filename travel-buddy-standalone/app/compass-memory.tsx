/**
 * Compass Memory screen — Memory + Experience Intelligence management (§17).
 *
 * The user's window into the memory Compass derives from their activity:
 *   • View    — the projected memories currently in use (GET /me/memory)
 *   • Feedback — hide / not-interested / already-known / incorrect / forget a
 *                single memory (POST /me/memory/feedback); the row leaves the
 *                list immediately since every kind suppresses it from retrieval
 *   • Export  — everything derived, incl. suppressed/decayed rows, via the OS
 *                share sheet (GET /me/memory/export)
 *   • Reset   — rebuild personalization from scratch, with a destructive-action
 *                confirm (POST /me/memory/reset). Prior "forget" choices survive.
 *
 * Everything is empty until the server's `memory_projection` flag is on and the
 * projector has populated the tables — so the list's empty state reads as "no
 * memories yet", never an error.
 *
 * Accessible from: Compass Preferences → Memory → "Memory Intelligence".
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, Alert, Pressable, ActivityIndicator, Share } from 'react-native';
import { forThisAccount } from '../src/services/forThisAccount.ts';
import { useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { EyeOff, ThumbsDown, Check, XCircle, Trash2, Download, RotateCcw, type LucideIcon } from 'lucide-react-native';
import { radius, space } from '../src/theme/tokens';
import { brand } from '../src/theme/brand';
import { DANGER } from '../src/components/ui/formKit';
import { CompassPage, RowsWaiting } from '../src/components/compass/CompassPage';
import { SettingsButton, SettingsDivider, SettingsNote, SettingsRow, SettingsSection } from '../src/components/settings/SettingsUI';
import {
  fetchProjectedMemories, postMemoryFeedback, fetchMemoryExport, postMemoryReset,
  type ProjectedMemory, type MemoryFeedbackKind,
} from '../src/services/compass';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';

// The five feedback actions, in the order they read most naturally on a card.
// Every kind removes the memory from what Compass serves, so any of them drops
// the row from this list on success.
const FEEDBACK_ACTIONS: Array<{
  kind: MemoryFeedbackKind;
  label: string;
  Icon: LucideIcon;
}> = [
  { kind: 'hide',           label: 'Hide',          Icon: EyeOff },
  { kind: 'not_interested', label: 'Not for me',    Icon: ThumbsDown },
  { kind: 'already_known',  label: 'I know this',    Icon: Check },
  { kind: 'incorrect',      label: 'Incorrect',      Icon: XCircle },
  { kind: 'forget',         label: 'Forget',         Icon: Trash2 },
];

const MEMORY_TYPE_LABELS: Record<string, string> = {
  episodic: 'Moment',
  semantic: 'Preference',
  social:   'Person',
  place:    'Place',
  intent:   'Intent',
};

/** One person's memories: another account, or signing out, starts the screen again. */
export default function CompassMemoryScreen() { return <ViewerMemories key={usePrivateSurfaceKey()} />; } function ViewerMemories() {
  const [memories, setMemories] = useState<ProjectedMemory[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState(false);
  const [exporting, setExporting] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Transient confirmation banner (e.g. "Reset. Cleared 4 memories.").
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeq = useRef(0);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 4000);
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(false);
    const r = await fetchProjectedMemories('compass');
    if (seq !== loadSeq.current) return;
    if (r.ok) {
      setMemories(r.data ?? []);
    } else {
      // Pre-launch / unconfigured states are simply "no memories", not errors.
      setError(r.error !== 'not_configured');
      setMemories([]);
    }
    setLoading(false);
  }, []);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); };
  }, [load]));

  async function handleFeedback(m: ProjectedMemory, kind: MemoryFeedbackKind) {
    // Optimistically drop the row — every feedback kind suppresses it.
    setMemories((prev) => prev.filter((x) => x.id !== m.id));
    const r = await postMemoryFeedback({ kind, projectionId: m.id });
    if (!r.ok) {
      // Put it back and tell the user; nothing was recorded.
      setMemories((prev) => [m, ...prev.filter((x) => x.id !== m.id)]);
      Alert.alert('Could not save', 'That feedback could not be recorded. Try again shortly.');
      return;
    }
    flashNotice(kind === 'forget' ? 'Forgotten' : 'Thanks. Compass is updated.');
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    const r = await fetchMemoryExport();
    setExporting(false);
    if (!r.ok) {
      Alert.alert('Export failed', 'Your memory data could not be exported right now. Try again shortly.');
      return;
    }
    const rows = r.data ?? [];
    if (rows.length === 0) {
      Alert.alert('Nothing to export', 'Compass has not derived any memory about you yet.');
      return;
    }
    try {
      await Share.share({
        title: 'My Compass memory',
        message: JSON.stringify({ exportedAt: new Date().toISOString(), memories: rows }, null, 2),
      });
    } catch {
      // User dismissed the share sheet, or the platform declined — not an error.
    }
  }

  function handleReset() {
    Alert.alert(
      'Reset personalization?',
      'Compass will clear the memory it has derived and rebuild it from scratch. '
        + 'This cannot be undone. Memories you explicitly forgot stay forgotten.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            if (resetting) return;
            setResetting(true);
            const r = await postMemoryReset();
            setResetting(false);
            if (!r.ok || !r.data) {
              Alert.alert('Reset failed', 'Personalization could not be reset right now. Try again shortly.');
              return;
            }
            setMemories([]);
            const n = r.data.projectionsCleared;
            flashNotice(
              n > 0
                ? `Reset. Cleared ${n} ${n === 1 ? 'memory' : 'memories'}.`
                : 'Reset. There was nothing to clear.',
            );
          }),
        },
      ],
    );
  }

  return (
    <CompassPage title="Memory Intelligence" onBack={() => returnToPreviousScreen('/compass-preferences')} testID="compass-memory-screen">
      {notice ? <SettingsNote tone="on" icon={Check} alert testID="memory-notice">{notice}</SettingsNote> : null}

      <SettingsSection
        title="What Compass remembers"
        subtitle="These are the memories Compass has derived from your activity to personalize what it shows you. Review them, correct anything that's off, or clear them entirely. You're always in control."
      >
        {loading ? (
          <RowsWaiting label="Loading your memories" testID="memory-loading" />
        ) : error ? (
          <View style={styles.message} testID="memory-error">
            <Text accessibilityRole="alert" style={styles.messageText}>Couldn't load your memories just now.</Text>
            <SettingsButton small tone="ink" label="Try again" onPress={() => void load()} testID="memory-retry" />
          </View>
        ) : memories.length === 0 ? (
          <View style={styles.message}>
            <Text style={styles.messageText} testID="memory-empty">
              No memories yet. As you explore, Compass will build a private memory
              here that you can review, correct, or clear at any time.
            </Text>
          </View>
        ) : (
          memories.map((m, i) => (
            <View key={m.id} testID={`memory-${m.id}`}>
              {i ? <SettingsDivider /> : null}
              <View style={styles.memory}>
                <Text style={styles.memoryText}>{m.content}</Text>
                <Text style={styles.memoryNote}>
                  {MEMORY_TYPE_LABELS[m.memory_type] ?? m.memory_type.replace(/_/g, ' ')}
                  {m.subject_type && m.subject_type !== m.memory_type && m.subject_type !== MEMORY_TYPE_LABELS[m.memory_type]?.toLowerCase() ? ` · ${m.subject_type.replace(/_/g, ' ')}` : ''}
                </Text>
                <View style={styles.answers}>
                  {FEEDBACK_ACTIONS.map((a) => {
                    const Icon = a.Icon, forget = a.kind === 'forget';
                    return (
                      <Pressable
                        key={a.kind} accessibilityRole="button"
                        style={({ pressed }) => [styles.answer, pressed && styles.pressed]}
                        testID={`memory-${m.id}-${a.kind}`}
                        onPress={() => handleFeedback(m, a.kind)}
                      >
                        <Icon size={17} strokeWidth={2.2} color={forget ? DANGER : brand.ink} />
                        <Text style={[styles.answerText, forget && styles.forgetText]}>{a.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>
          ))
        )}
      </SettingsSection>

      {/* ── Data controls ── */}
      <SettingsSection title="Your data">
        <SettingsRow
          testID="memory-export"
          icon={<Download size={19} strokeWidth={2.2} color={brand.ink} />}
          title="Export my memory data"
          subtitle="Everything derived about you, including what's hidden."
          onPress={handleExport}
          disabled={exporting} accessibilityState={{ busy: exporting }}
          right={exporting ? <ActivityIndicator size="small" color={brand.ink} /> : undefined}
        />
        <SettingsDivider />
        <SettingsRow
          danger
          testID="memory-reset"
          icon={<RotateCcw size={19} strokeWidth={2.2} color={DANGER} />}
          title="Reset personalization"
          subtitle="Clear derived memory and rebuild from scratch."
          onPress={handleReset}
          disabled={resetting} accessibilityState={{ busy: resetting }}
          right={resetting ? <ActivityIndicator size="small" color={brand.ink} /> : undefined}
        />
      </SettingsSection>
    </CompassPage>
  );
}

const styles = StyleSheet.create({
  message: { padding: space.xl, gap: space.lg, alignItems: 'flex-start' },
  messageText: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  memory: { padding: space.lg, gap: 3 },
  memoryText: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.45, color: brand.ink },
  memoryNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  answer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44, borderRadius: radius.pill, backgroundColor: brand.paper, paddingHorizontal: 15, paddingVertical: space.sm },
  answerText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  // It works at once and nothing here brings the memory back, so it is red and not the loudest of the five.
  forgetText: { color: DANGER },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
