/**
 * Passport Layout — Edit Profile & Settings sub-page.
 *
 * Shares per-section actions with the owner sheet. The inline editor keeps
 * its preview and unsaved-changes guard. Classic order and no hidden rows
 * are stored as explicit nulls.
 * The 'identity' row never shows an eye icon — it cannot be hidden.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Animated, PanResponder, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import { markProfileStale } from '../../../src/hooks/usePassport';
import { useSession } from '../../../src/context/SessionContext';
import { PassportSectionControls } from '../../../src/components/passport/PassportSectionControls.tsx';
import { AlertCircle, RotateCcw } from 'lucide-react-native';
import {
  SettingsButton, SettingsNote, SettingsScreen, SettingsSection, SaveBar, useUnsavedGuard, useSavedThenBack, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { brand, voice } from '../../../src/theme/brand.ts';
import { space, radius } from '../../../src/theme/tokens';
import { PassportReorderRowIndex } from '../../../src/components/passport/PassportReorderRowIndex';
import { getMyProfile, updateMyProfile } from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow'; import { errorCopy } from '../../../src/lib/errorCopy.ts';
import {
  CANONICAL_SECTION_ORDER, SECTION_LABELS, isCanonicalOrder, moveSection, resolveSectionOrder,
  resolveHiddenSections,
  type PassportSectionKey,
} from '../../../src/components/passport/passportSections';

/** Room for a label of two lines. It grows with enlarged system text, and the drag counts in the same measure. */
const ROW_HEIGHT = 60;

function ordersEqual(a: PassportSectionKey[], b: PassportSectionKey[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

function setsEqual<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export default function PassportLayoutScreen() {
  const { userId } = useSession();
  if (!userId) return (
    <SettingsScreen title="Passport Layout">
      <Text accessibilityRole="alert" style={sx.signIn}>Sign in to edit your passport.</Text>
    </SettingsScreen>
  );
  return <PassportLayoutEditor key={userId} ownerId={userId} />;
}

function PassportLayoutEditor({ ownerId }: { ownerId: string }) {
  const rowHeight = Math.round(ROW_HEIGHT * Math.max(1, useWindowDimensions().fontScale));
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<PassportSectionKey[]>(() => [...CANONICAL_SECTION_ORDER]);
  const [order, setOrder] = useState<PassportSectionKey[]>(() => [...CANONICAL_SECTION_ORDER]);
  const [baselineHidden, setBaselineHidden] = useState<Set<PassportSectionKey>>(() => new Set());
  const [hidden, setHidden] = useState<Set<PassportSectionKey>>(() => new Set());
  const [dragKey, setDragKey] = useState<PassportSectionKey | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const savedThenBack = useSavedThenBack(setSaveState);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dragY = useRef(new Animated.Value(0)).current;
  const submitting = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const locked = saveState === 'saving' || saveState === 'saved';
  const dirty = !ordersEqual(order, baseline) || !setsEqual(hidden, baselineHidden);
  useUnsavedGuard(dirty);

  // Load initial order and hidden sections via getMyProfile.
  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await getMyProfile();
      if (!alive) return;
      setLoading(false);
      if (res.ok && res.data?.id === ownerId) {
        const resolved = resolveSectionOrder(res.data.passportSectionOrder);
        const resolvedHidden = resolveHiddenSections(res.data.passportHiddenSections);
        setBaseline(resolved);
        setOrder(resolved);
        setBaselineHidden(resolvedHidden);
        setHidden(resolvedHidden);
      } else {
        setLoadError(errorCopy(res.message, 'Could not load your passport layout'));
      }
    })();
    return () => { alive = false; };
  }, [ownerId, attempt]);

  // Refs so PanResponder always sees fresh state (duplicated from the sheet).
  const orderRef = useRef(order);
  orderRef.current = order;
  const dragKeyRef = useRef(dragKey);
  dragKeyRef.current = dragKey;
  const startIndexRef = useRef(0);
  const dyOffsetRef = useRef(0);

  const beginDrag = useCallback((key: PassportSectionKey) => {
    startIndexRef.current = orderRef.current.indexOf(key);
    dragY.setValue(0);
    setDragKey(key);
  }, [dragY]);

  const endDrag = useCallback(() => {
    setDragKey(null);
    dragY.setValue(0);
  }, [dragY]);

  const makeResponder = useCallback((key: PassportSectionKey) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
      onPanResponderGrant: () => {
        dyOffsetRef.current = 0;
        beginDrag(key);
      },
      onPanResponderMove: (_e, g) => {
        const key2 = dragKeyRef.current;
        if (!key2) return;
        const dy = g.dy - dyOffsetRef.current;
        dragY.setValue(dy);
        const current = orderRef.current;
        const fromIndex = current.indexOf(key2);
        const targetIndex = Math.min(
          current.length - 1,
          Math.max(0, fromIndex + Math.round(dy / rowHeight)),
        );
        if (targetIndex !== fromIndex) {
          const next = current.filter((k) => k !== key2);
          next.splice(targetIndex, 0, key2);
          setOrder(next);
          dyOffsetRef.current += (targetIndex - fromIndex) * rowHeight;
          dragY.setValue(g.dy - dyOffsetRef.current);
        }
      },
      onPanResponderRelease: endDrag,
      onPanResponderTerminate: endDrag,
    }), [beginDrag, endDrag, dragY, rowHeight]);

  const toggleHidden = useCallback((key: PassportSectionKey) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (saveState !== 'idle') setSaveState('idle');
  }, [saveState]);

  const handleReset = useCallback(() => {
    setOrder([...CANONICAL_SECTION_ORDER]);
    setHidden(new Set());
    if (saveState !== 'idle') setSaveState('idle');
  }, [saveState]);

  const handleSave = useCallback(async () => {
    if (locked || submitting.current) return;
    submitting.current = true;
    setSaveState('saving');
    setSaveError(null);
    const canonical = isCanonicalOrder(order);
    const hiddenArr = Array.from(hidden) as PassportSectionKey[];
    const res = await updateMyProfile({
      passportSectionOrder: canonical ? null : order,
      passportHiddenSections: hiddenArr.length === 0 ? null : hiddenArr,
    }, ownerId);
    if (!active.current) return;
    submitting.current = false;
    const outcome = resolveProfileSaveOutcome(res, 'Please try again.');
    if (outcome.kind === 'error') {
      setSaveState('error');
      setSaveError(outcome.message);
      return;
    }
    // Reset dirty baseline; show 'saved' briefly, then auto-return to the
    // previous screen (universal post-save behavior).
    setBaseline(order);
    setBaselineHidden(hidden);
    markProfileStale();
    savedThenBack();
  }, [order, hidden, ownerId, locked, savedThenBack]);

  if (loading) {
    return (
      <SettingsScreen title="Passport Layout" subtitle="Arrange your passport sections">
        <View style={sx.loading}><ActivityIndicator color={brand.ink} size="large" /></View>
      </SettingsScreen>
    );
  }

  if (loadError) {
    return (
      <SettingsScreen title="Passport Layout" subtitle="Arrange your passport sections">
        <View style={sx.failed}>
          <SettingsNote tone="danger" icon={AlertCircle} alert>{loadError}</SettingsNote>
          <SettingsButton tone="ink" icon={RotateCcw} label="Retry" accessibilityLabel="Retry loading passport layout"
            onPress={() => { setLoading(true); setLoadError(null); setAttempt(n => n + 1); }} />
        </View>
      </SettingsScreen>
    );
  }

  const isAtDefault = isCanonicalOrder(order) && hidden.size === 0;

  return (
    <SettingsScreen title="Passport Layout" subtitle="Arrange your passport sections">
      <SettingsSection
        title="Section Order & Visibility"
        subtitle="Use the arrows or drag to reorder. Tap the eye to show or hide a section. Visitors always see the classic layout."
      >
        <View style={{ height: rowHeight * order.length }}>
          {order.map((key, index) => {
            const isDragging = dragKey === key;
            const isHidden = hidden.has(key);
            return (
              <Animated.View
                key={key}
                style={[
                  sx.row,
                  { top: index * rowHeight, height: rowHeight },
                  index > 0 && !dragKey && sx.rowLine,
                  isDragging && [sx.rowDragging, { transform: [{ translateY: dragY }] }],
                ]}
              >
                <View style={isHidden && sx.indexHidden}><PassportReorderRowIndex index={index} /></View>
                <Text style={[sx.rowLabel, isHidden && sx.rowLabelHidden]}>
                  {SECTION_LABELS[key]}{isHidden ? ' (Hidden)' : ''}
                </Text>
                <PassportSectionControls
                  section={key}
                  index={index}
                  count={order.length}
                  hidden={isHidden}
                  locked={locked}
                  dragging={dragKey !== null}
                  onToggle={() => toggleHidden(key)}
                  onMove={direction => setOrder(current => moveSection(current, key, direction))}
                  panHandlers={makeResponder(key).panHandlers}
                />
              </Animated.View>
            );
          })}
        </View>
      </SettingsSection>

      {/* Preview strip */}
      <View style={sx.previewBlock}>
        <Text accessibilityRole="header" style={sx.previewLabel}>Preview</Text>
        <View style={sx.previewStrip}>
          {order.map((key, index) => {
            const isHidden = hidden.has(key);
            return (
              <View key={key} style={[sx.pill, isHidden && sx.pillHidden]}>
                <Text style={[sx.pillNum, isHidden && sx.pillTextHidden]}>{index + 1}</Text>
                <Text style={[sx.pillText, isHidden && sx.pillTextHidden]}>
                  {SECTION_LABELS[key]}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Reset */}
      <SettingsButton
        icon={RotateCcw}
        label="Reset to classic layout"
        onPress={handleReset}
        disabled={locked || isAtDefault}
        accessibilityLabel="Reset to classic layout"
      />

      <SaveBar
        state={saveState}
        onPress={handleSave}
        disabled={!dirty}
        error={saveError}
        label="Save layout"
      />
    </SettingsScreen>
  );
}

const sx = StyleSheet.create({
  loading: { paddingVertical: 80, alignItems: 'center' },
  signIn: { fontSize: 16, lineHeight: 23, color: brand.secondary },
  failed: { gap: space.md },

  row: {
    position: 'absolute', left: 0, right: 0,
    flexDirection: 'row', alignItems: 'center', gap: 2,
    paddingLeft: space.md, paddingRight: 6,
    backgroundColor: brand.soft,
  },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#DFE0E5' },
  // Lifted off the panel while it is dragged.
  rowDragging: {
    backgroundColor: brand.paper, borderRadius: 16, zIndex: 10, elevation: 6,
    shadowColor: brand.ink, shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
  },
  indexHidden: { opacity: 0.4 },

  rowLabel: { flex: 1, marginLeft: space.sm, fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  rowLabelHidden: { color: brand.secondary },

  previewBlock: { gap: space.md },
  previewLabel: { ...voice.card, color: brand.ink },
  previewStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36,
    backgroundColor: brand.ink, borderRadius: radius.pill,
    paddingHorizontal: 14, paddingVertical: space.sm,
  },
  pillHidden: { backgroundColor: brand.soft },
  pillNum: { fontSize: 14, lineHeight: 18, fontWeight: '800', color: brand.accent },
  pillText: { flexShrink: 1, fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.15, color: brand.paper },
  pillTextHidden: { color: brand.secondary },
});
