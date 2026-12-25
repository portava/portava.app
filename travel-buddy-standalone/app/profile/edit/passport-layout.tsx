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
  View, Text, Pressable, StyleSheet, Animated, PanResponder, ActivityIndicator,
} from 'react-native';
import { markProfileStale } from '../../../src/hooks/usePassport';
import { useSession } from '../../../src/context/SessionContext';
import { PassportSectionControls } from '../../../src/components/passport/PassportSectionControls.tsx';
import { RotateCcw } from 'lucide-react-native';
import {
  SettingsScreen, SettingsSection, SaveBar, useUnsavedGuard, useSavedThenBack, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t, icon } from '../../../src/theme/tokens';
import { PassportReorderRowIndex } from '../../../src/components/passport/PassportReorderRowIndex';
import { getMyProfile, updateMyProfile } from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow'; import { errorCopy } from '../../../src/lib/errorCopy.ts';
import {
  CANONICAL_SECTION_ORDER, SECTION_LABELS, isCanonicalOrder, moveSection, resolveSectionOrder,
  resolveHiddenSections,
  type PassportSectionKey,
} from '../../../src/components/passport/passportSections'; import { tr, sentenceGap } from '../../../src/i18n/index.ts';

const ROW_HEIGHT = 56;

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
    <SettingsScreen title={tr('passport.passportLayout')}>
      <Text accessibilityRole="alert" style={sx.errorText}>{tr('passport.signEditPassport')}</Text>
    </SettingsScreen>
  );
  return <PassportLayoutEditor key={userId} ownerId={userId} />;
}

function PassportLayoutEditor({ ownerId }: { ownerId: string }) {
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
        setLoadError(errorCopy(res.message, tr('passport.couldNotLoadPassportLayout')));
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
          Math.max(0, fromIndex + Math.round(dy / ROW_HEIGHT)),
        );
        if (targetIndex !== fromIndex) {
          const next = current.filter((k) => k !== key2);
          next.splice(targetIndex, 0, key2);
          setOrder(next);
          dyOffsetRef.current += (targetIndex - fromIndex) * ROW_HEIGHT;
          dragY.setValue(g.dy - dyOffsetRef.current);
        }
      },
      onPanResponderRelease: endDrag,
      onPanResponderTerminate: endDrag,
    }), [beginDrag, endDrag, dragY]);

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
    const outcome = resolveProfileSaveOutcome(res, tr('common.pleaseTryAgain'));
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
      <SettingsScreen title={tr('passport.passportLayout')} subtitle={tr('passport.arrangeYourPassportSections')}>
        <View style={sx.loading}><ActivityIndicator color={PP.ink} /></View>
      </SettingsScreen>
    );
  }

  if (loadError) {
    return (
      <SettingsScreen title={tr('passport.passportLayout')} subtitle={tr('passport.arrangeYourPassportSections')}>
        <View style={sx.loading}>
          <Text accessibilityRole="alert" style={sx.errorText}>{loadError}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('passport.retryLoadingPassportLayout')}
            style={sx.resetBtn} onPress={() => { setLoading(true); setLoadError(null); setAttempt(n => n + 1); }}>
            <Text style={sx.resetText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      </SettingsScreen>
    );
  }

  const isAtDefault = isCanonicalOrder(order) && hidden.size === 0;

  return (
    <SettingsScreen title={tr('passport.passportLayout')} subtitle={tr('passport.arrangeYourPassportSections')}>
      <SettingsSection
        title={tr('passport.sectionOrderVisibility')}
        subtitle={tr('passport.useArrowsDragReorderTapEyeShow')}
      >
        <View style={{ height: ROW_HEIGHT * order.length }}>
          {order.map((key, index) => {
            const isDragging = dragKey === key;
            const isHidden = hidden.has(key);
            return (
              <Animated.View
                key={key}
                style={[
                  sx.row,
                  isHidden && sx.rowHidden,
                  { top: index * ROW_HEIGHT },
                  isDragging && {
                    transform: [{ translateY: dragY }],
                    zIndex: 10, elevation: 6,
                    shadowColor: PP.ink, shadowOpacity: 0.18, shadowRadius: 10,
                    backgroundColor: '#FFFDF7',
                  },
                ]}
              >
                <PassportReorderRowIndex index={index} />
                <Text style={[sx.rowLabel, isHidden && sx.rowLabelHidden]}>
                  {SECTION_LABELS[key]}{isHidden ? `${sentenceGap()}${tr('passport.hidden')}` : ''}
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
        <Text style={sx.previewLabel}>{tr('passport.preview')}</Text>
        <View style={sx.previewStrip}>
          {order.map((key, index) => {
            const isHidden = hidden.has(key);
            return (
              <View key={key} style={[sx.pill, isHidden && sx.pillHidden]}>
                <View style={[sx.pillNum, isHidden && sx.pillNumHidden]}>
                  <Text style={sx.pillNumText}>{index + 1}</Text>
                </View>
                <Text style={[sx.pillText, isHidden && sx.pillTextHidden]} numberOfLines={1}>
                  {SECTION_LABELS[key]}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Reset */}
      <Pressable
        style={sx.resetBtn}
        onPress={handleReset}
        disabled={locked || isAtDefault}
        accessibilityRole="button"
        accessibilityLabel={tr('passport.resetToClassicLayout')}
      >
        <RotateCcw size={14} color={PP.inkMuted} />
        <Text style={sx.resetText}>{tr('passport.resetToClassicLayout')}</Text>
      </Pressable>

      <SaveBar
        state={saveState}
        onPress={handleSave}
        disabled={!dirty}
        error={saveError}
        label={tr('passport.saveLayout')}
      />
    </SettingsScreen>
  );
}

const sx = StyleSheet.create({
  loading: { paddingVertical: space.xxxl, alignItems: 'center' },
  errorText: { ...t.body, color: PP.inkMuted, textAlign: 'center' },

  row: {
    position: 'absolute', left: 0, right: 0, height: ROW_HEIGHT,
    flexDirection: 'row', alignItems: 'center', gap: 2,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PP.borderLight,
    backgroundColor: '#FFFDF7',
  },
  rowHidden: { opacity: 0.45 },

  rowLabel: { ...t.bodyStrong, color: PP.ink, fontSize: 15, flex: 1 },
  rowLabelHidden: { color: PP.inkMuted },

  previewBlock: { gap: space.sm },
  previewLabel: {
    fontFamily: 'Courier', fontSize: 11, fontWeight: '700',
    color: PP.inkMuted, letterSpacing: 1.4, textTransform: 'uppercase',
  },
  previewStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: PP.paperDeep, borderRadius: radius.pill,
    borderWidth: 1, borderColor: PP.borderLight,
    paddingStart: 5, paddingEnd: space.md, paddingVertical: 4,
  },
  pillHidden: { opacity: 0.4 },
  pillNum: {
    width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2,
    backgroundColor: PP.ink, alignItems: 'center', justifyContent: 'center',
  },
  pillNumHidden: { backgroundColor: PP.inkMuted },
  pillNumText: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: PP.paper },
  pillText: { ...t.small, color: PP.ink, fontSize: 12, fontWeight: '600' },
  pillTextHidden: { color: PP.inkMuted },

  resetBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 12, minHeight: 44,
    borderRadius: radius.pill, borderWidth: 1, borderColor: PP.borderLight,
  },
  resetText: { ...t.small, color: PP.inkMuted, fontWeight: '600', flexShrink: 1 },
});
