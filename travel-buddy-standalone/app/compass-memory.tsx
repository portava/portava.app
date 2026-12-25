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
import {
  View, Text, ScrollView, StyleSheet, Alert, Pressable,
  ActivityIndicator, Share,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { forThisAccount } from '../src/services/forThisAccount.ts';
import { router, useFocusEffect } from 'expo-router';
import {
  Brain, EyeOff, ThumbsDown, Check, XCircle, Trash2,
  Download, RotateCcw,
} from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional';
import { color, space, radius, type as t } from '../src/theme/tokens';
import {
  fetchProjectedMemories, postMemoryFeedback, fetchMemoryExport, postMemoryReset,
  type ProjectedMemory, type MemoryFeedbackKind,
} from '../src/services/compass'; import { codeLabel, codeText, tr } from '../src/i18n/index.ts';
import { PlainBottomFiller } from '../src/hooks/useBottomInset';

// The five feedback actions, in the order they read most naturally on a card.
// Every kind removes the memory from what Compass serves, so any of them drops
// the row from this list on success.
const FEEDBACK_ACTIONS: Array<{
  kind: MemoryFeedbackKind;
  label: string;
  Icon: React.ComponentType<{ size: number; color: string }>;
}> = [
  { kind: 'hide',           label: tr('compass.hide'),          Icon: EyeOff },
  { kind: 'not_interested', label: tr('compass.notForMe'),    Icon: ThumbsDown },
  { kind: 'already_known',  label: tr('compass.iKnowThis'),    Icon: Check },
  { kind: 'incorrect',      label: tr('compass.incorrect'),      Icon: XCircle },
  { kind: 'forget',         label: tr('compass.forget'),         Icon: Trash2 },
];

const MEMORY_TYPE_LABELS: Record<string, string> = {
  episodic: tr('compass.memoryMoment'),
  semantic: tr('compass.memoryPreference'),
  social:   tr('compass.memoryPerson'),
  place:    codeLabel('place'),
  intent:   tr('compass.memoryIntent'),
};

export default function CompassMemoryScreen() {
  const insets = useSafeAreaInsets();
  const [memories, setMemories] = useState<ProjectedMemory[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState(false);
  const [exporting, setExporting] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Transient confirmation banner (e.g. "Reset — cleared 4 memories").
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
      Alert.alert(tr('compass.couldNotSave'), tr('compass.thatFeedbackCouldNotRecordedTryAgain'));
      return;
    }
    flashNotice(kind === 'forget' ? tr('compass.forgotten') : tr('compass.thanksCompassUpdated'));
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    const r = await fetchMemoryExport();
    setExporting(false);
    if (!r.ok) {
      Alert.alert(tr('compass.exportFailed'), tr('compass.yourMemoryDataCouldNotExportedRight'));
      return;
    }
    const rows = r.data ?? [];
    if (rows.length === 0) {
      Alert.alert(tr('compass.nothingToExport'), tr('compass.compassHasNotDerivedAnyMemoryAbout'));
      return;
    }
    try {
      await Share.share({
        title: tr('system.shareCompassMemory'),
        message: JSON.stringify({ exportedAt: new Date().toISOString(), memories: rows }, null, 2),
      });
    } catch {
      // User dismissed the share sheet, or the platform declined — not an error.
    }
  }

  function handleReset() {
    Alert.alert(
      tr('compass.resetPersonalization'),
      tr('compass.compassWillClearMemoryHasDerivedRebuild'
),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.reset'),
          style: 'destructive',
          onPress: forThisAccount(async () => {
            if (resetting) return;
            setResetting(true);
            const r = await postMemoryReset();
            setResetting(false);
            if (!r.ok || !r.data) {
              Alert.alert(tr('compass.resetFailed'), tr('compass.personalizationCouldNotResetRightNow'));
              return;
            }
            setMemories([]);
            const n = r.data.projectionsCleared;
            flashNotice(
              n > 0
                ? tr('compass.resetClearedMemories', { count: n })
                : tr('compass.resetNothingToClear'),
            );
          }),
        },
      ],
    );
  }

  return (
    <View testID="compass-memory-screen" style={[styles.safe, {
      paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right,
    }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={styles.backBtn} testID="back-button">
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.title}>{tr('compass.memoryIntelligence')}</Text>
        <View style={{ width: 38 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }}>
        <View style={styles.intro}>
          <View style={styles.introHead}>
            <Brain size={16} color={color.signal} />
            <Text style={styles.introTitle}>{tr('compass.whatCompassRemembers')}</Text>
          </View>
          <Text style={styles.introBody}>
            {tr('compass.theseMemoriesCompassHasDerivedFromActivity')

}
          </Text>
        </View>

        {notice ? (
          <View style={styles.notice} testID="memory-notice">
            <Check size={13} color={color.success} />
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.lg }} testID="memory-loading" />
        ) : error ? (
          <View style={styles.stateBlock} testID="memory-error">
            <Text style={styles.stateText}>{tr('compass.couldntLoadMemoriesJustNow')}</Text>
            <Pressable onPress={() => void load()} testID="memory-retry" hitSlop={8}>
              <Text style={styles.retry}>{tr('common.tryAgain')}</Text>
            </Pressable>
          </View>
        ) : memories.length === 0 ? (
          <Text style={styles.stateText} testID="memory-empty">
            {tr('compass.noMemoriesYetExploreCompassWillBuild')
}
          </Text>
        ) : (
          memories.map((m) => (
            <View key={m.id} style={styles.memCard} testID={`memory-${m.id}`}>
              <Text style={styles.memMeta}>
                {(MEMORY_TYPE_LABELS[m.memory_type] ?? m.memory_type).toUpperCase()}
                {m.subject_type ? ` · ${codeText(m.subject_type).toUpperCase()}` : ''}
              </Text>
              <Text style={styles.memContent}>{m.content}</Text>
              <View style={styles.feedbackRow}>
                {FEEDBACK_ACTIONS.map((a) => {
                  const Icon = a.Icon;
                  return (
                    <Pressable
                      key={a.kind}
                      style={styles.feedbackPill}
                      testID={`memory-${m.id}-${a.kind}`}
                      onPress={() => handleFeedback(m, a.kind)}
                      hitSlop={4}
                    >
                      <Icon size={12} color={color.mute} />
                      <Text style={styles.feedbackLabel}>{a.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))
        )}

        {/* ── Data controls ── */}
        <View style={styles.controls}>
          <Text style={styles.controlsTitle}>{tr('compass.yourData')}</Text>
          <Pressable
            style={styles.controlRow}
            testID="memory-export"
            onPress={handleExport}
            disabled={exporting}
          >
            <Download size={16} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={styles.controlLabel}>{tr('compass.exportMyMemoryData')}</Text>
              <Text style={styles.controlSub}>{tr('compass.everythingDerivedAboutIncludingWhats')}</Text>
            </View>
            {exporting ? <ActivityIndicator size="small" color={color.deep} /> : null}
          </Pressable>
          <Pressable
            style={styles.controlRow}
            testID="memory-reset"
            onPress={handleReset}
            disabled={resetting}
          >
            <RotateCcw size={16} color={color.signal} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.controlLabel, { color: color.signal }]}>{tr('compass.resetPersonalization2')}</Text>
              <Text style={styles.controlSub}>{tr('compass.clearDerivedMemoryRebuildFromScratch')}</Text>
            </View>
            {resetting ? <ActivityIndicator size="small" color={color.signal} /> : null}
          </Pressable>
        </View>

        <PlainBottomFiller />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1, backgroundColor: color.paper },
  header:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: 8 },
  title:   { ...t.heading, color: color.ink, flexShrink: 1 },
  intro:      { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  introHead:  { flexDirection: 'row', alignItems: 'center', gap: 6 },
  introTitle: { ...t.heading, color: color.ink, flexShrink: 1 },
  introBody:  { ...t.small, color: color.mute, lineHeight: 19 },
  notice:     { flexDirection: 'row', alignItems: 'center', gap: 5 },
  noticeText: { ...t.small, color: color.success, fontWeight: '700', flexShrink: 1 },
  stateBlock: { gap: 4 },
  stateText:  { ...t.small, color: color.mute, lineHeight: 19 },
  retry:      { ...t.small, fontWeight: '700', color: color.signal },
  memCard:    { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, gap: 6 },
  memMeta:    { ...t.stamp, fontFamily: 'Courier', color: color.signal },
  memContent: { ...t.body, color: color.ink },
  feedbackRow:   { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: 4 },
  feedbackPill:  { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  feedbackLabel: { ...t.small, color: color.mute, flexShrink: 1 },
  controls:      { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.lg, padding: space.md, gap: space.sm, marginTop: space.sm },
  controlsTitle: { ...t.stamp, fontFamily: 'Courier', color: color.faint },
  controlRow:    { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze },
  controlLabel:  { ...t.body, color: color.ink, fontWeight: '600' },
  controlSub:    { ...t.small, color: color.mute, fontSize: 11 },
});
