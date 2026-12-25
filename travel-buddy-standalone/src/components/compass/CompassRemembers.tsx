/**
 * CompassRemembers — Phase 6 memory-control surface.
 *
 * Pure presentational component: shows the user's layered Compass memories
 * (view / edit / forget) plus a "Teach My Compass" input. All mutations go
 * through the callbacks — nothing here talks to the network directly, which
 * keeps it component-testable.
 *
 * Scope filters (All / Long-term / This trip / Circles) let the user audit
 * exactly what each layer knows; circle memories show the circle's display
 * name, and Teach My Compass can optionally target a circle the user belongs
 * to.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Brain, GraduationCap, Pencil, Trash2, Check, X, Users } from 'lucide-react-native';
import type { CompassMemory, CompassMemoryScope } from '../../services/compass.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { codeText, tr } from '../../i18n/index.ts'; import { sideSlop } from '../../i18n/direction.ts';

const SCOPE_LABELS: Record<string, string> = {
  long_term: tr('compass.longTermPreference'),
  trip:      tr('compass.thisTrip'),
  session:   tr('compass.thisSession'),
  circle:    tr('compass.circleMemory'),
};

const SOURCE_LABELS: Record<string, string> = {
  taught:     tr('compass.youTaughtThis'),
  compressed: tr('compass.learnedFromYourChats'),
  inferred:   tr('compass.inferredFromActivity'),
};

/** Scope filter tabs. `null` = all scopes. */
const SCOPE_FILTERS: Array<{ key: CompassMemoryScope | null; label: string; a11yLabel: string }> = [
  { key: null,        label: tr('common.all'), a11yLabel: tr('compass.showAllMemories') },
  { key: 'long_term', label: tr('compass.longTerm'), a11yLabel: tr('compass.showLongTermMemories') },
  { key: 'trip',      label: tr('compass.thisTrip'), a11yLabel: tr('compass.showThisTripsMemories') },
  { key: 'circle',    label: tr('compass.circles'),   a11yLabel: tr('compass.showMemoriesFromCircles') },
];

/** A circle the user can target when teaching. */
export interface CompassCircleOption {
  /** Owner user id — matches CompassMemory.circleOwnerId. */
  ownerId: string;
  name:    string;
}

export interface CompassRemembersProps {
  memories:  CompassMemory[];
  loading?:  boolean;
  teaching?: boolean;
  writing?: { id: string; action: 'edit' | 'forget' } | null;
  circleError?: boolean;
  onRetryCircles?: () => void;
  reviewRequired?: boolean;
  onReview?: () => void;
  /** Active scope filter (null = all). When provided with onScopeChange, filter tabs render. */
  scope?:         CompassMemoryScope | null;
  onScopeChange?: (scope: CompassMemoryScope | null) => void;
  /** Circles the user belongs to — enables circle targeting for teach + name display. */
  circles?:  CompassCircleOption[];
  /** Transient confirmation shown after a successful teach (e.g. "Remembered for Lisbon Crew"). */
  teachConfirmation?: string | null;
  /** The list could not be read. Said as such, with a retry, never as "Nothing remembered". */
  loadError?: boolean;
  onRetry?: () => void;
  onTeach:   (statement: string, circleOwnerId?: string) => void | Promise<boolean>;
  onEdit:    (memoryId: string, content: string) => void | Promise<boolean>;
  onForget:  (memoryId: string) => void;
}

export function CompassRemembers({
  memories, loading, teaching, writing, scope, onScopeChange, circles, circleError, onRetryCircles,
  reviewRequired, onReview, teachConfirmation, loadError, onRetry, onTeach, onEdit, onForget,
}: CompassRemembersProps) {
  const [teachText, setTeachTextState] = useState('');
  // Ref mirror so the submit handler always sees the latest draft even if a
  // stale closure fires (also required by the RNTL React-19 renderer budget).
  const teachDraft = useRef('');
  const setTeachText = (v: string) => { teachDraft.current = v; setTeachTextState(v); };
  const [editing, setEditing] = useState<CompassMemory | null>(null);
  const editingId = editing && memories.some(m => m.id === editing.id && m.updatedAt === editing.updatedAt
    && m.userId === editing.userId && m.scope === editing.scope && m.circleOwnerId === editing.circleOwnerId)
    ? editing.id : null;
  useLayoutEffect(() => {
    if (editing && !loading && !loadError && !editingId) {
      setEditing(null);
      setEditText('');
    }
  }, [editing, editingId, loading, loadError]);
  const [editText, setEditText]     = useState('');
  // Teach target: null = just me; otherwise the circle owner id.
  const [teachCircleId, setTeachCircleIdState] = useState<string | null>(null);
  const teachCircleRef = useRef<string | null>(null);
  const [needsTarget, setNeedsTarget] = useState(false);
  const setTeachCircleId = (v: string | null) => {
    teachCircleRef.current = v;
    setTeachCircleIdState(v);
    setNeedsTarget(false);
  };

  const circleNameByOwner: Record<string, string> = {};
  for (const c of circles ?? []) circleNameByOwner[c.ownerId] = c.name;
  // A new, blank statement defaults to personal. Never silently convert a
  // draft for a vanished circle into a personal memory, even if it returns.
  const offeredCircles = useRef(circles);
  useLayoutEffect(() => {
    offeredCircles.current = circles;
    // A circle that returns later requires a new explicit selection.
    if (teachCircleRef.current && !circles?.some(c => c.ownerId === teachCircleRef.current)) {
      setTeachCircleId(null);
      if (teachDraft.current.trim()) setNeedsTarget(true);
    }
  }, [circles]);
  const offered = (ownerId: string | null) =>
    ownerId !== null && (offeredCircles.current ?? []).some((c) => c.ownerId === ownerId);
  const teachTarget = needsTarget ? undefined : circles?.some(c => c.ownerId === teachCircleId) ? teachCircleId : null;
  const locked = !!teaching || !!writing || !!reviewRequired;
  const blocked = locked || needsTarget || !teachText.trim();

  function scopeMetaLabel(m: CompassMemory): string {
    if (m.scope === 'circle') {
      const name = m.circleOwnerId ? circleNameByOwner[m.circleOwnerId] : undefined;
      return name ? tr('compass.circle', { name }) : (SCOPE_LABELS.circle ?? tr('compass.circleMemory'));
    }
    return SCOPE_LABELS[m.scope] ?? m.scope;
  }

  function submitTeach() {
    const statement = teachDraft.current.trim();
    if (!statement || locked || needsTarget) return;
    const target = teachCircleRef.current;
    if (target && !offered(target)) return;
    const result = target ? onTeach(statement, target) : onTeach(statement);
    const clear = () => {
      if (teachDraft.current.trim() === statement) setTeachText('');
    };
    if (!result) clear();
    else void result.then(saved => { if (saved) clear(); });
  }

  function startEdit(m: CompassMemory) {
    setEditing(m);
    setEditText(m.content);
  }

  function submitEdit() {
    const content = editText.trim();
    if (!editingId || !content || locked) return;
    const result = onEdit(editingId, content);
    if (!result) setEditing(null);
    else void result.then(saved => { if (saved) setEditing(current => current === editing ? null : current); });
  }

  return (
    <View style={{ gap: space.md }}>
      {/* Teach My Compass */}
      <View style={styles.teachCard} testID="teach-my-compass">
        <View style={styles.head}>
          <GraduationCap size={16} color={color.signal} />
          <Text style={styles.headText}>{tr('compass.teachMyCompass')}</Text>
        </View>
        <Text style={styles.teachHint}>
          {tr('compass.tellCompassPreferencePlainWordsBecomes')}
        </Text>
        <View style={styles.teachRow}>
          <TextInput
            style={styles.teachInput}
            testID="teach-input"
            accessibilityLabel={tr('compass.preferenceToRemember')}
            placeholder={tr('compass.eGIU2019mVegetarianIPrefer')}
            placeholderTextColor={color.faint}
            value={teachText}
            onChangeText={setTeachText}
            onSubmitEditing={submitTeach}
            editable={!teaching}
            returnKeyType="done"
          />
          <Pressable
            style={[styles.teachBtn, blocked && styles.btnDisabled]}
            testID="teach-submit"
            disabled={blocked}
            onPress={submitTeach}
            accessibilityRole="button"
            accessibilityLabel={tr('compass.remember')}
            accessibilityState={{ busy: !!teaching, disabled: blocked }}
          >
            {teaching ? <ActivityIndicator size="small" color={color.onInk} /> : <Text style={styles.teachBtnText}>{tr('compass.remember')}</Text>}
          </Pressable>
        </View>
        {teachConfirmation ? (
          <View style={styles.confirmRow} testID="teach-confirmation">
            <Check size={13} color={color.signal} />
            <Text style={styles.confirmText}>{teachConfirmation}</Text>
          </View>
        ) : null}
        {circleError ? (
          <View>
            <Text accessibilityRole="alert" style={styles.teachHint}>{tr('compass.yourCirclesCouldNotLoaded')}</Text>
            <Pressable onPress={onRetryCircles} accessibilityRole="button" accessibilityLabel={tr('compass.tryLoadingCirclesAgain')}>
              <Text style={styles.retry}>{tr('common.tryAgain')}</Text>
            </Pressable>
          </View>
        ) : null}
        {needsTarget ? <Text accessibilityRole="alert" style={styles.teachHint}>{tr('compass.chooseWhoDraftBeforeSaving')}</Text> : null}
        {needsTarget || circles?.length ? (
          // One choice: who a new memory is for. Not a list filter.
          <View style={styles.targetRow} testID="teach-target-row" accessibilityRole="radiogroup">
            <Text style={styles.targetLabel}>{tr('compass.rememberFor')}</Text>
            <Pressable
              style={[styles.targetChip, teachTarget === null && styles.targetChipActive]}
              testID="teach-target-me"
              onPress={() => setTeachCircleId(null)}
              accessibilityRole="radio"
              accessibilityLabel={tr('compass.rememberForJustMe')}
              disabled={!!teaching}
              accessibilityState={{ selected: teachTarget === null, disabled: !!teaching }}
            >
              <Text style={[styles.targetChipText, teachTarget === null && styles.targetChipTextActive]}>{tr('compass.justMe')}</Text>
            </Pressable>
            {circles?.map((c) => (
              <Pressable
                key={c.ownerId}
                style={[styles.targetChip, teachTarget === c.ownerId && styles.targetChipActive]}
                testID={`teach-target-${c.ownerId}`}
                onPress={() => setTeachCircleId(c.ownerId)}
                accessibilityRole="radio"
                accessibilityLabel={tr('compass.rememberFor2', { name: c.name })}
                disabled={!!teaching}
                accessibilityState={{ selected: teachTarget === c.ownerId, disabled: !!teaching }}
              >
                <Users size={12} color={teachTarget === c.ownerId ? color.onInk : color.mute} />
                <Text style={[styles.targetChipText, teachTarget === c.ownerId && styles.targetChipTextActive]}>{c.name}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      {/* Memory list */}
      <View style={styles.head}>
        <Brain size={16} color={color.signal} />
        <Text style={styles.headText}>{tr('compass.compassRemembers')}</Text>
      </View>

      {onScopeChange ? (
        // Filters which memories are listed. Never chooses who a new memory is for.
        <View style={styles.filterRow} testID="scope-filter-row" accessibilityRole="tablist">
          {SCOPE_FILTERS.map((f) => {
            const active = (scope ?? null) === f.key;
            return (
              <Pressable
                key={f.key ?? 'all'}
                style={[styles.filterChip, active && styles.filterChipActive]}
                testID={`scope-filter-${f.key ?? 'all'}`}
                onPress={() => onScopeChange(f.key)}
                accessibilityRole="tab"
                accessibilityLabel={f.a11yLabel}
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {reviewRequired ? (
        <View>
          <Text accessibilityRole="alert" style={styles.teachHint}>{tr('compass.checkSavedMemoriesBeforeTryingAgain')}</Text>
          <Pressable onPress={onReview} disabled={loading} accessibilityRole="button" accessibilityLabel={tr('compass.checkSavedMemories')}>
            <Text style={styles.retry}>{tr('compass.checkSavedMemories')}</Text>
          </Pressable>
        </View>
      ) : null}
      {loading ? (
        <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.lg }} />
      ) : loadError ? (
        <View testID="memories-error" accessibilityRole="alert" style={{ gap: space.sm }}>
          <Text style={styles.empty}>{tr('compass.yourCompassMemoriesCouldNotLoaded')}</Text>
          {onRetry ? (
            <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel={tr('compass.tryLoadingMemoriesAgain')} hitSlop={8}>
              <Text style={styles.retry}>{tr('common.tryAgain')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : memories.length === 0 ? (
        <Text style={styles.empty} testID="memories-empty">
          {(scope ?? null) !== null
            ? tr('compass.nothingRememberedScopeYet')
            : tr('compass.nothingRememberedYetTeachCompassAbove')}
        </Text>
      ) : (
        memories.map((m, i) => (
          <View key={m.id} style={styles.memCard} testID={`memory-${m.id}`}>
            <Text style={styles.memMeta}>
              {scopeMetaLabel(m).toUpperCase()}
              {m.category && m.category !== 'general' ? ` · ${codeText(m.category).toUpperCase()}` : ''}
            </Text>
            {editingId === m.id ? (
              <View style={{ gap: space.sm }}>
                <Text style={styles.memContent}>{m.content}</Text>
                <View style={styles.editRow}>
                  <TextInput
                    style={styles.editInput}
                    testID={`edit-input-${m.id}`}
                    value={editText}
                    onChangeText={setEditText}
                    editable={!writing}
                    autoFocus
                    multiline
                    accessibilityLabel={tr('compass.memoryText')}
                  />
                  {/* Names carry no memory text or id. The slop stays inside half the
                      gap to the neighbouring control, so no tap lands on the wrong one;
                      Save is 8 points wider than the icon button to reach 44. */}
                  <Pressable
                    style={styles.saveBtn}
                    testID={`edit-save-${m.id}`}
                    onPress={submitEdit}
                    hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    accessibilityRole="button"
                    accessibilityLabel={tr('compass.saveChanges')}
                    disabled={locked || !editText.trim()}
                    accessibilityState={{ disabled: locked || !editText.trim(), busy: writing?.action === 'edit' && writing.id === m.id }}
                  >
                    <Check size={16} color={color.signal} />
                  </Pressable>
                  <Pressable
                    style={styles.iconBtn}
                    testID={`edit-cancel-${m.id}`}
                    onPress={() => setEditing(null)}
                    disabled={!!writing}
                    hitSlop={{ top: 8, bottom: 8, ...sideSlop(4, 12) }}
                    accessibilityRole="button"
                    accessibilityLabel={tr('compass.cancelEditing')}
                  >
                    <X size={16} color={color.mute} />
                  </Pressable>
                </View>
              </View>
            ) : (
              <Text style={styles.memContent}>{m.content}</Text>
            )}
            <View style={styles.memFoot}>
              <Text style={styles.memSource}>{writing?.id === m.id
                ? writing.action === 'edit' ? tr('compass.savingChanges') : tr('compass.forgetting')
                : SOURCE_LABELS[m.source] ?? m.source}</Text>
              {editingId !== m.id ? (
                <View style={{ flexDirection: 'row', gap: space.sm }}>
                  <Pressable
                    style={styles.iconBtn}
                    testID={`memory-edit-${m.id}`}
                    onPress={() => startEdit(m)}
                    disabled={locked}
                    accessibilityState={{ disabled: locked }}
                    hitSlop={{ top: 9, bottom: 9, ...sideSlop(13, 4) }}
                    accessibilityRole="button"
                    accessibilityLabel={tr('compass.editMemoryOf', { i: i + 1, count: memories.length })}
                  >
                    <Pencil size={15} color={color.mute} />
                  </Pressable>
                  <Pressable
                    style={styles.iconBtn}
                    testID={`memory-forget-${m.id}`}
                    onPress={() => onForget(m.id)}
                    disabled={locked}
                    accessibilityState={{ disabled: locked, busy: writing?.action === 'forget' && writing.id === m.id }}
                    hitSlop={{ top: 9, bottom: 9, ...sideSlop(4, 13) }}
                    accessibilityRole="button"
                    accessibilityLabel={tr('compass.forgetMemoryOf', { i: i + 1, count: memories.length })}
                  >
                    <Trash2 size={15} color={color.mute} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          </View>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  head:         { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headText:     { ...t.heading, color: color.ink, flexShrink: 1 },
  teachCard:    { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  teachHint:    { ...t.small, color: color.mute },
  teachRow:     { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  teachInput:   { flex: 1, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm },
  teachBtn:     { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: color.signal },
  teachBtnText: { ...t.small, fontWeight: '700', color: color.onInk },
  btnDisabled:  { opacity: 0.45 },
  confirmRow:   { flexDirection: 'row', alignItems: 'center', gap: 5 },
  confirmText:  { ...t.small, color: color.signal, fontWeight: '700' },
  targetRow:    { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  targetLabel:  { ...t.stamp, color: color.faint },
  targetChip:   { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  targetChipActive:     { backgroundColor: color.signal, borderColor: color.signal },
  targetChipText:       { ...t.small, color: color.mute },
  targetChipTextActive: { color: color.onInk, fontWeight: '700' },
  filterRow:    { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  filterChip:   { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  filterChipActive:     { backgroundColor: color.signal, borderColor: color.signal },
  filterChipText:       { ...t.small, color: color.mute },
  filterChipTextActive: { color: color.onInk, fontWeight: '700' },
  empty:        { ...t.small, color: color.mute, lineHeight: 19 },
  retry:        { ...t.small, color: color.signal, fontWeight: '600' },
  memCard:      { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, gap: 6 },
  memMeta:      { ...t.stamp, fontFamily: 'Courier', color: color.signal },
  memContent:   { ...t.body, color: color.ink },
  memFoot:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  memSource:    { ...t.stamp, color: color.faint },
  editRow:      { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  editInput:    { flex: 1, ...t.body, color: color.ink, backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm },
  iconBtn:      { padding: 6 },
  saveBtn:      { paddingVertical: 6, paddingHorizontal: 10 },
});
