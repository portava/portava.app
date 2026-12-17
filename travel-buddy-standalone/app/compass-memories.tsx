/**
 * Compass Remembers screen — Phase 6 layered memory control.
 *
 * View, edit, and forget the structured memories Compass keeps about you,
 * and teach it new preferences explicitly. Wired to real memory records via
 * /api/compass/me/memories. Scope tabs (All / Long-term / This trip / Circles)
 * use the server-side ?scope= filter; circle memories show the circle's name
 * and Teach My Compass can target a circle the user belongs to.
 *
 * Accessible from: Compass Preferences → "Compass Remembers".
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Alert, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { ArrowLeft } from 'lucide-react-native';
import { color, space, type as t } from '../src/theme/tokens';
import {
  fetchCompassMemories, teachCompassMemory, updateCompassMemory, forgetCompassMemory,
  type CompassMemory, type CompassMemoryScope,
} from '../src/services/compass';
import { getMyCircles } from '../src/services/circles';
import { CompassRemembers, type CompassCircleOption } from '../src/components/compass/CompassRemembers';
import { PlainBottomFiller } from '../src/hooks/useBottomInset';

export default function CompassMemoriesScreen() {
  const viewer = usePrivateSurfaceKey();
  return <CompassMemories key={viewer} />;
}

function CompassMemories() {
  const insets = useSafeAreaInsets();
  const [memories, setMemories] = useState<CompassMemory[]>([]);
  const [loading, setLoading]   = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [teaching, setTeaching] = useState(false);
  const [scope, setScope]       = useState<CompassMemoryScope | null>(null);
  const [circles, setCircles]   = useState<CompassCircleOption[]>([]);
  // Guards against a slow fetch for a previous scope overwriting the current one.
  const loadSeq = useRef(0);
  const activeScope = useRef(scope);
  const reading = useRef(false);
  const lifetime = useRef(0);
  // Transient "Remembered for …" confirmation after a successful teach.
  const [teachConfirmation, setTeachConfirmation] = useState<string | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current); }, []);

  const load = useCallback(async (s: CompassMemoryScope | null) => {
    const seq = ++loadSeq.current;
    reading.current = true;
    setLoading(true);
    const r = await fetchCompassMemories(s ?? undefined).catch(() => null);
    if (seq !== loadSeq.current) return;
    // A failed read is said as one, not shown as "Nothing remembered", and the
    // previous scope's rows do not stay up under the new scope's tab.
    reading.current = false;
    const valid = r?.ok && Array.isArray(r.data) && r.data.every(m => s === null || m.scope === s);
    setMemories(valid ? r.data! : []);
    setLoadError(!valid);
    setLoading(false);
  }, []);

  usePrivateFocusEffect(useCallback(() => {
    const view = ++lifetime.current;
    void load(activeScope.current);
    void getMyCircles().catch(() => []).then(rows => {
      if (view === lifetime.current) setCircles(rows.map(c => ({ ownerId: c.ownerId, name: c.name })));
    });
    return () => {
      lifetime.current++;
      loadSeq.current++;
      setTeaching(false);
      setTeachConfirmation(null);
      setMemories([]);
      setCircles([]);
    };
  }, [load]));

  function handleScopeChange(next: CompassMemoryScope | null) {
    if (next === activeScope.current) return;
    activeScope.current = next;
    setScope(next);
    load(next);
  }

  async function handleTeach(statement: string, circleOwnerId?: string) {
    const view = lifetime.current;
    setTeaching(true);
    const r = await teachCompassMemory(statement, circleOwnerId ? { circleOwnerId } : {});
    if (view !== lifetime.current) return;
    setTeaching(false);
    const memory = r.data;
    if (!r.ok || !memory?.id || memory.scope !== (circleOwnerId ? 'circle' : 'long_term')
        || memory.circleOwnerId !== (circleOwnerId ?? null)) {
      Alert.alert('Could not save', 'Compass could not remember that right now — try again shortly.');
      return;
    }
    // The filter may have changed during the write. A read that started
    // before the receipt cannot establish the new contents of this list.
    const current = activeScope.current;
    if (current === null || memory.scope === current) {
      if (reading.current || loadError) void load(current);
      else setMemories(prev => [memory, ...prev.filter(m => m.id !== memory.id)]);
    }
    // Confirm where the memory landed — circle name for group teaches.
    const circleName = circleOwnerId
      ? circles.find((c) => c.ownerId === circleOwnerId)?.name
      : undefined;
    setTeachConfirmation(
      circleOwnerId ? `Remembered for ${circleName ?? 'your circle'}` : 'Remembered for you',
    );
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    confirmTimer.current = setTimeout(() => setTeachConfirmation(null), 4000);
  }

  async function handleEdit(memoryId: string, content: string) {
    const seq = loadSeq.current;
    const r = await updateCompassMemory(memoryId, { content });
    if (seq !== loadSeq.current) return;
    if (!r.ok || r.data?.id !== memoryId) {
      Alert.alert('Could not update', 'That memory could not be updated — try again shortly.');
      return;
    }
    setMemories((prev) => prev.map((m) => (m.id === memoryId ? r.data! : m)));
  }

  function handleForget(memoryId: string) {
    const seq = loadSeq.current;
    let submitted = false;
    Alert.alert('Forget this memory?', 'Compass will stop using it immediately.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: async () => {
          if (submitted || seq !== loadSeq.current) return;
          submitted = true;
          const r = await forgetCompassMemory(memoryId);
          if (seq !== loadSeq.current) return;
          if (!r.ok) {
            Alert.alert('Could not forget', 'Try again shortly.');
            return;
          }
          setMemories((prev) => prev.filter((m) => m.id !== memoryId));
        },
      },
    ]);
  }

  return (
    <View testID="compass-memories-screen" style={[styles.safe, {
      paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right,
    }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={() => router.back()} style={styles.backBtn} testID="back-button">
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.title}>Compass Remembers</Text>
        <View style={{ width: 38 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }}>
        <CompassRemembers
          memories={memories}
          loading={loading}
          teaching={teaching}
          scope={scope}
          onScopeChange={handleScopeChange}
          circles={circles}
          teachConfirmation={teachConfirmation}
          loadError={loadError}
          onRetry={() => load(scope)}
          onTeach={handleTeach}
          onEdit={handleEdit}
          onForget={handleForget}
        />
        <PlainBottomFiller />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1, backgroundColor: color.paper },
  header:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: 8 },
  title:   { ...t.heading, color: color.ink },
});
