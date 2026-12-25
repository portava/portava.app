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
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, Alert, Pressable } from 'react-native'; import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { ArrowLeft } from '../src/components/icons/directional';
import { color, space, type as t } from '../src/theme/tokens';
import {
  fetchCompassMemories, untilCompassTimeout, teachCompassMemory, updateCompassMemory, forgetCompassMemory,
  type CompassMemory, type CompassMemoryScope,
} from '../src/services/compass';
import { captureMessagingOwnerRequest } from '../src/services/messagingOwnerRequest';
import { getMyCircles } from '../src/services/circles';
import { CompassRemembers, type CompassCircleOption } from '../src/components/compass/CompassRemembers';
import { PlainBottomFiller } from '../src/hooks/useBottomInset'; import { tr } from '../src/i18n/index.ts';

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
  const [writing, setWriting] = useState<{ id: string; action: 'edit' | 'forget' } | null>(null);
  const [scope, setScope] = useState<CompassMemoryScope | null>(null);
  const [circles, setCircles] = useState<CompassCircleOption[]>([]);
  const [circleError, setCircleError] = useState(false);
  const [reviewRequired, setReviewRequired] = useState(false);
  const [teachConfirmation, setTeachConfirmation] = useState<string | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeq = useRef(0);
  const circleSeq = useRef(0);
  const activeScope = useRef(scope);
  const reading = useRef(false);
  const focus = useRef<{ isCurrent: () => boolean; signal: AbortSignal } | null>(null);
  const pending = useRef<CompassMemoryScope | null>(null);
  const review = useRef<CompassMemoryScope | null>(null);
  const prompt = useRef(0);

  const load = useCallback(async (s: CompassMemoryScope | null) => {
    const view = focus.current;
    if (!view?.isCurrent()) return;
    const seq = ++loadSeq.current;
    prompt.current++;
    reading.current = true;
    setLoading(true);
    const r = await fetchCompassMemories(s ?? undefined, view).catch(() => null);
    if (!view.isCurrent() || seq !== loadSeq.current) return;
    reading.current = false;
    const valid = r?.ok && Array.isArray(r.data) && r.data.every(m => s === null || m.scope === s);
    setMemories(valid ? r.data! : []);
    setLoadError(!valid);
    setLoading(false);
    // A read begun before an uncertain response or for an unrelated filter
    // cannot release the retry lock. Never replay the write automatically.
    if (valid && review.current && (s === null || review.current === s)) {
      review.current = null;
      setReviewRequired(false);
    }
  }, []);

  const readCircles = useCallback(async () => {
    const view = focus.current;
    if (!view?.isCurrent()) return null;
    const seq = ++circleSeq.current;
    const check = new AbortController();
    const cancel = () => check.abort();
    view.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 10_000);
    const rows = await untilCompassTimeout(
      getMyCircles({ strict: true, signal: check.signal }), check.signal,
    ).catch(() => null).finally(() => {
      clearTimeout(timer);
      view.signal.removeEventListener('abort', cancel);
    });
    if (!view.isCurrent() || seq !== circleSeq.current) return null;
    setCircleError(rows === null);
    const choices = rows?.map(c => ({ ownerId: c.ownerId, name: c.name })) ?? [];
    setCircles(choices);
    return choices;
  }, []);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    const controller = new AbortController();
    const view = { signal: controller.signal, isCurrent: () => !controller.signal.aborted && !!owner?.isCurrent() };
    focus.current = view;
    if (view.isCurrent()) {
      void load(activeScope.current);
      void readCircles();
    } else {
      setLoading(false);
      setLoadError(true);
    }
    return () => {
      controller.abort();
      focus.current = null;
      loadSeq.current++;
      circleSeq.current++;
      prompt.current++;
      if (pending.current) {
        review.current = pending.current;
        setReviewRequired(true);
      }
      pending.current = null;
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      setWriting(null);
      setTeaching(false);
      setTeachConfirmation(null);
      setLoading(true);
      setMemories([]);
      setCircles([]);
    };
  }, [load, readCircles]));

  function handleScopeChange(next: CompassMemoryScope | null) {
    if (next === activeScope.current) return;
    activeScope.current = next;
    setScope(next);
    void load(next);
  }

  function beginWrite(target: CompassMemoryScope) {
    const view = focus.current;
    if (!view?.isCurrent() || pending.current || review.current) return null;
    prompt.current++;
    pending.current = target;
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    setTeachConfirmation(null);
    return view;
  }

  function failed(action: string, target: CompassMemoryScope, error?: string) {
    const refused = error === 'http_400' || error === 'http_403';
    if (!refused) {
      review.current = target;
      setReviewRequired(true);
      // Retire any list read that began before this write.
      void load(activeScope.current);
    }
    Alert.alert(action, refused ? tr('compass.checkChangesTryAgain')
      : tr('compass.compassCouldNotConfirmResultReviewSaved'));
    return false;
  }

  async function handleTeach(statement: string, circleOwnerId?: string) {
    const target = circleOwnerId ? 'circle' : 'long_term';
    const view = beginWrite(target);
    if (!view) return false;
    setTeaching(true);
    try {
      const circle = circleOwnerId
        ? (await readCircles())?.find(c => c.ownerId === circleOwnerId) : undefined;
      if (!view.isCurrent() || (circleOwnerId && !circle)) return false;
      const r = await teachCompassMemory(statement, circleOwnerId ? { circleOwnerId } : {}, view);
      if (!view.isCurrent()) return false;
      const memory = r.data;
      if (!r.ok || !memory?.id || memory.scope !== target || memory.circleOwnerId !== (circleOwnerId ?? null)) {
        if (circleOwnerId && r.error === 'http_403') {
          setCircles([]);
          setCircleError(true);
        }
        return failed(tr('compass.couldNotSave'), target, r.error);
      }
      const current = activeScope.current;
      if (current === null || memory.scope === current) {
        if (reading.current || loadError) void load(current);
        else setMemories(prev => [memory, ...prev.filter(m => m.id !== memory.id)]);
      }
      setTeachConfirmation(circle ? tr('compass.rememberedFor', { name: circle.name }) : tr('compass.rememberedForYou'));
      confirmTimer.current = setTimeout(() => { if (view.isCurrent()) setTeachConfirmation(null); }, 4000);
      return true;
    } catch {
      return view.isCurrent() && failed(tr('compass.couldNotSave'), target);
    } finally {
      if (view.isCurrent()) {
        pending.current = null;
        setTeaching(false);
      }
    }
  }

  async function changeMemory(row: CompassMemory, content?: string) {
    const action = content === undefined ? 'forget' : 'edit';
    const view = beginWrite(row.scope);
    if (!view) return false;
    const seq = loadSeq.current;
    const context = { ...view, reviewedAt: row.updatedAt };
    const errorTitle = action === 'edit' ? tr('compass.couldNotUpdate') : tr('compass.couldNotForget');
    setWriting({ id: row.id, action });
    try {
      if (content === undefined) {
        const r = await forgetCompassMemory(row.id, context);
        if (!view.isCurrent()) return false;
        if (!r.ok) return failed(errorTitle, row.scope, r.error);
        if (seq === loadSeq.current) setMemories(prev => prev.filter(m => m.id !== row.id));
      } else {
        const r = await updateCompassMemory(row.id, { content }, context);
        if (!view.isCurrent()) return false;
        const saved = r.data;
        if (!r.ok || saved?.id !== row.id || saved.userId !== row.userId || saved.scope !== row.scope
            || saved.circleOwnerId !== row.circleOwnerId || saved.tripId !== row.tripId
            || saved.conversationId !== row.conversationId) return failed(errorTitle, row.scope, r.error);
        if (seq === loadSeq.current) setMemories(prev => prev.map(m => m.id === row.id ? saved : m));
      }
      if (seq !== loadSeq.current && (!activeScope.current || activeScope.current === row.scope)) {
        void load(activeScope.current);
      }
      return true;
    } catch {
      return view.isCurrent() && failed(errorTitle, row.scope);
    } finally {
      if (view.isCurrent()) {
        pending.current = null;
        setWriting(null);
      }
    }
  }

  function handleEdit(memoryId: string, content: string) {
    const row = memories.find(m => m.id === memoryId);
    if (row && !reading.current) return changeMemory(row, content);
    return Promise.resolve(false);
  }

  function handleForget(memoryId: string) {
    const view = focus.current;
    const row = memories.find(m => m.id === memoryId);
    if (!view?.isCurrent() || !row || pending.current || review.current || reading.current) return;
    const ticket = ++prompt.current;
    Alert.alert(tr('compass.forgetThisMemory'), tr('compass.compassWillStopUsingOnceRemovalConfirmed'), [
      { text: tr('common.cancel'), style: 'cancel', onPress: () => { if (ticket === prompt.current) prompt.current++; } },
      {
        text: tr('compass.forget'),
        style: 'destructive',
        onPress: async () => {
          if (!view.isCurrent() || ticket !== prompt.current) return;
          await changeMemory(row);
        },
      },
    ]);
  }

  return (
    <View testID="compass-memories-screen" style={[styles.safe, {
      paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right,
    }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.goBack')} onPress={() => router.back()} style={styles.backBtn} testID="back-button">
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={styles.title}>{tr('compass.compassRemembers')}</Text>
        <View style={{ width: 48 }} />
      </View>
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: space.lg, gap: space.md }}>
        <CompassRemembers
          memories={memories}
          loading={loading}
          teaching={teaching}
          writing={writing}
          circleError={circleError}
          onRetryCircles={readCircles}
          reviewRequired={reviewRequired}
          onReview={() => {
            if (review.current && activeScope.current !== review.current) handleScopeChange(review.current);
            else void load(activeScope.current);
          }}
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
      </FormScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1, backgroundColor: color.paper },
  header:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  title:   { ...t.heading, color: color.ink, flexShrink: 1 },
});
