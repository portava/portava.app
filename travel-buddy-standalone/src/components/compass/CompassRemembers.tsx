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
import { color, space, radius, type as t } from '../../theme/tokens.ts';

const SCOPE_LABELS: Record<string, string> = {
  long_term: 'Long-term preference',
  trip:      'This trip',
  session:   'This session',
  circle:    'Circle memory',
};

const SOURCE_LABELS: Record<string, string> = {
  taught:     'You taught this',
  compressed: 'Learned from your chats',
  inferred:   'Inferred from activity',
};

/** Scope filter tabs. `null` = all scopes. */
const SCOPE_FILTERS: Array<{ key: CompassMemoryScope | null; label: string; a11yLabel: string }> = [
  { key: null,        label: 'All',       a11yLabel: 'Show all memories' },
  { key: 'long_term', label: 'Long-term', a11yLabel: 'Show long-term memories' },
  { key: 'trip',      label: 'This trip', a11yLabel: "Show this trip's memories" },
  { key: 'circle',    label: 'Circles',   a11yLabel: 'Show memories from circles' },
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
  onTeach:   (statement: string, circleOwnerId?: string) => void;
  onEdit:    (memoryId: string, content: string) => void;
  onForget:  (memoryId: string) => void;
}

export function CompassRemembers({
  memories, loading, teaching, scope, onScopeChange, circles, teachConfirmation, loadError, onRetry, onTeach, onEdit, onForget,
}: CompassRemembersProps) {
  const [teachText, setTeachTextState] = useState('');
  // Ref mirror so the submit handler always sees the latest draft even if a
  // stale closure fires (also required by the RNTL React-19 renderer budget).
  const teachDraft = useRef('');
  const setTeachText = (v: string) => { teachDraft.current = v; setTeachTextState(v); };
  const [editingId, setEditingId]   = useState<string | null>(null);
  const [editText, setEditText]     = useState('');
  // Teach target: null = just me; otherwise the circle owner id.
  const [teachCircleId, setTeachCircleIdState] = useState<string | null>(null);
  const teachCircleRef = useRef<string | null>(null);
  const setTeachCircleId = (v: string | null) => { teachCircleRef.current = v; setTeachCircleIdState(v); };

  const circleNameByOwner: Record<string, string> = {};
  for (const c of circles ?? []) circleNameByOwner[c.ownerId] = c.name;
  // Who a new memory is for is only ever a target the chips show. A chosen
  // circle that is no longer offered (the list reloaded without it, or came
  // back empty) falls back to "Just me", on screen and in what is sent.
  const offeredCircles = useRef(circles);
  useLayoutEffect(() => {
    offeredCircles.current = circles;
    // A circle that returns later requires a new explicit selection.
    if (teachCircleRef.current && !circles?.some(c => c.ownerId === teachCircleRef.current)) {
      setTeachCircleId(null);
    }
  }, [circles]);
  const offered = (ownerId: string | null) =>
    ownerId !== null && (offeredCircles.current ?? []).some((c) => c.ownerId === ownerId);
  const teachTarget = circles?.some(c => c.ownerId === teachCircleId) ? teachCircleId : null;

  function scopeMetaLabel(m: CompassMemory): string {
    if (m.scope === 'circle') {
      const name = m.circleOwnerId ? circleNameByOwner[m.circleOwnerId] : undefined;
      return name ? `Circle · ${name}` : (SCOPE_LABELS.circle ?? 'Circle memory');
    }
    return SCOPE_LABELS[m.scope] ?? m.scope;
  }

  function submitTeach() {
    const statement = teachDraft.current.trim();
    if (!statement || teaching) return;
    setTeachText('');
    // Only pass the second arg when a circle is targeted, so existing
    // single-arg call expectations stay valid.
    const target = teachCircleRef.current;
    if (target && offered(target)) onTeach(statement, target);
    else onTeach(statement);
  }

  function startEdit(m: CompassMemory) {
    setEditingId(m.id);
    setEditText(m.content);
  }

  function submitEdit() {
    const content = editText.trim();
    if (editingId && content) onEdit(editingId, content);
    setEditingId(null);
  }

  return (
    <View style={{ gap: space.md }}>
      {/* Teach My Compass */}
      <View style={styles.teachCard} testID="teach-my-compass">
        <View style={styles.head}>
          <GraduationCap size={16} color={color.signal} />
          <Text style={styles.headText}>Teach My Compass</Text>
        </View>
        <Text style={styles.teachHint}>
          Tell Compass a preference in plain words — it becomes a structured memory you control.
        </Text>
        <View style={styles.teachRow}>
          <TextInput
            style={styles.teachInput}
            testID="teach-input"
            accessibilityLabel="Preference to remember"
            placeholder='e.g. "I\u2019m vegetarian" or "I prefer quiet places"'
            placeholderTextColor={color.faint}
            value={teachText}
            onChangeText={setTeachText}
            onSubmitEditing={submitTeach}
            editable={!teaching}
            returnKeyType="done"
          />
          <Pressable
            style={[styles.teachBtn, (teaching || !teachText.trim()) && styles.btnDisabled]}
            testID="teach-submit"
            disabled={!!teaching}
            onPress={submitTeach}
            accessibilityRole="button"
            accessibilityLabel="Remember"
            accessibilityState={{ busy: !!teaching }}
          >
            {teaching ? <ActivityIndicator size="small" color={color.onInk} /> : <Text style={styles.teachBtnText}>Remember</Text>}
          </Pressable>
        </View>
        {teachConfirmation ? (
          <View style={styles.confirmRow} testID="teach-confirmation">
            <Check size={13} color={color.signal} />
            <Text style={styles.confirmText}>{teachConfirmation}</Text>
          </View>
        ) : null}
        {circles && circles.length > 0 ? (
          // One choice: who a new memory is for. Not a list filter.
          <View style={styles.targetRow} testID="teach-target-row" accessibilityRole="radiogroup">
            <Text style={styles.targetLabel}>Remember for:</Text>
            <Pressable
              style={[styles.targetChip, teachTarget === null && styles.targetChipActive]}
              testID="teach-target-me"
              onPress={() => setTeachCircleId(null)}
              accessibilityRole="radio"
              accessibilityLabel="Remember for just me"
              accessibilityState={{ selected: teachTarget === null }}
            >
              <Text style={[styles.targetChipText, teachTarget === null && styles.targetChipTextActive]}>Just me</Text>
            </Pressable>
            {circles.map((c) => (
              <Pressable
                key={c.ownerId}
                style={[styles.targetChip, teachTarget === c.ownerId && styles.targetChipActive]}
                testID={`teach-target-${c.ownerId}`}
                onPress={() => setTeachCircleId(c.ownerId)}
                accessibilityRole="radio"
                accessibilityLabel={`Remember for ${c.name}`}
                accessibilityState={{ selected: teachTarget === c.ownerId }}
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
        <Text style={styles.headText}>Compass Remembers</Text>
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

      {loading ? (
        <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.lg }} />
      ) : loadError ? (
        <View testID="memories-error" accessibilityRole="alert" style={{ gap: space.sm }}>
          <Text style={styles.empty}>Your Compass memories could not be loaded. They are still saved.</Text>
          {onRetry ? (
            <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel="Try loading memories again" hitSlop={8}>
              <Text style={styles.retry}>Try again</Text>
            </Pressable>
          ) : null}
        </View>
      ) : memories.length === 0 ? (
        <Text style={styles.empty} testID="memories-empty">
          {(scope ?? null) !== null
            ? 'Nothing remembered in this scope yet.'
            : 'Nothing remembered yet. Teach Compass above, or just chat — durable preferences are distilled automatically.'}
        </Text>
      ) : (
        memories.map((m, i) => (
          <View key={m.id} style={styles.memCard} testID={`memory-${m.id}`}>
            <Text style={styles.memMeta}>
              {scopeMetaLabel(m).toUpperCase()}
              {m.category && m.category !== 'general' ? ` · ${m.category.toUpperCase()}` : ''}
            </Text>
            {editingId === m.id ? (
              <View style={styles.editRow}>
                <TextInput
                  style={styles.editInput}
                  testID={`edit-input-${m.id}`}
                  value={editText}
                  onChangeText={setEditText}
                  autoFocus
                  multiline
                  accessibilityLabel="Memory text"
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
                  accessibilityLabel="Save changes"
                >
                  <Check size={16} color={color.signal} />
                </Pressable>
                <Pressable
                  style={styles.iconBtn}
                  testID={`edit-cancel-${m.id}`}
                  onPress={() => setEditingId(null)}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 12 }}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel editing"
                >
                  <X size={16} color={color.mute} />
                </Pressable>
              </View>
            ) : (
              <Text style={styles.memContent}>{m.content}</Text>
            )}
            <View style={styles.memFoot}>
              <Text style={styles.memSource}>{SOURCE_LABELS[m.source] ?? m.source}</Text>
              {editingId !== m.id ? (
                <View style={{ flexDirection: 'row', gap: space.sm }}>
                  <Pressable
                    style={styles.iconBtn}
                    testID={`memory-edit-${m.id}`}
                    onPress={() => startEdit(m)}
                    hitSlop={{ top: 9, bottom: 9, left: 13, right: 4 }}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit memory ${i + 1} of ${memories.length}`}
                  >
                    <Pencil size={15} color={color.mute} />
                  </Pressable>
                  <Pressable
                    style={styles.iconBtn}
                    testID={`memory-forget-${m.id}`}
                    onPress={() => onForget(m.id)}
                    hitSlop={{ top: 9, bottom: 9, left: 4, right: 13 }}
                    accessibilityRole="button"
                    accessibilityLabel={`Forget memory ${i + 1} of ${memories.length}`}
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
  headText:     { ...t.heading, color: color.ink },
  teachCard:    { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  teachHint:    { ...t.small, color: color.mute },
  teachRow:     { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  teachInput:   { flex: 1, ...t.body, color: color.ink, backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm },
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
