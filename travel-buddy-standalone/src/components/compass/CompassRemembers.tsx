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
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Pencil, Trash2, Check, X, Users } from 'lucide-react-native';
import type { CompassMemory, CompassMemoryScope } from '../../services/compass.ts';
import { avatar, radius, space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SettingsButton, SettingsDivider, SettingsNote, TextField } from '../settings/SettingsUI.tsx';
import { RowsWaiting } from './CompassPage.tsx';
import { Pill } from './compassLook.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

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
  /** The page says "Compass Remembers" above it already. */
  titled?: boolean;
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
  titled, memories, loading, teaching, writing, scope, onScopeChange, circles, circleError, onRetryCircles,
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
      return name ? `Circle · ${name}` : (SCOPE_LABELS.circle ?? 'Circle memory');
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
    <View style={styles.page}>
      {/* Teach My Compass */}
      <View style={styles.teach} testID="teach-my-compass">
        <Text accessibilityRole="header" style={styles.heading}>Teach My Compass</Text>
        <Text style={styles.words}>
          Tell Compass a preference in plain words. It becomes a structured memory you control.
        </Text>
        <TextField
          style={styles.teachInput}
          testID="teach-input"
          accessibilityLabel="Preference to remember"
          placeholder={'e.g. "I\u2019m vegetarian"'}
          value={teachText}
          onChangeText={setTeachText}
          onSubmitEditing={submitTeach}
          editable={!teaching}
          returnKeyType="done"
        />
        {circleError ? (
          <View style={styles.trouble}>
            <Text accessibilityRole="alert" style={styles.words}>Your circles could not be loaded.</Text>
            <SettingsButton small label="Try again" accessibilityLabel="Try loading circles again" onPress={() => onRetryCircles?.()} />
          </View>
        ) : null}
        {needsTarget ? <Text accessibilityRole="alert" style={styles.strongWords}>Choose who this draft is for before saving.</Text> : null}
        {needsTarget || circles?.length ? (
          // One choice: who a new memory is for. Not a list filter.
          <View style={styles.chips} testID="teach-target-row" accessibilityRole="radiogroup">
            <Text style={styles.targetLabel}>Remember for:</Text>
            <Pressable
              style={[styles.chip, teachTarget === null && styles.chipOn]}
              testID="teach-target-me"
              onPress={() => setTeachCircleId(null)}
              accessibilityRole="radio"
              accessibilityLabel="Remember for just me"
              disabled={!!teaching}
              accessibilityState={{ selected: teachTarget === null, disabled: !!teaching }} {...webState({ selected: teachTarget === null, disabled: !!teaching }, 'radio')}
            >
              <Text style={[styles.chipText, teachTarget === null && styles.chipTextOn]}>Just me</Text>
            </Pressable>
            {circles?.map((c) => (
              <Pressable
                key={c.ownerId}
                style={[styles.chip, teachTarget === c.ownerId && styles.chipOn]}
                testID={`teach-target-${c.ownerId}`}
                onPress={() => setTeachCircleId(c.ownerId)}
                accessibilityRole="radio"
                accessibilityLabel={`Remember for ${c.name}`}
                disabled={!!teaching}
                accessibilityState={{ selected: teachTarget === c.ownerId, disabled: !!teaching }} {...webState({ selected: teachTarget === c.ownerId, disabled: !!teaching }, 'radio')}
              >
                <Users size={16} strokeWidth={2.2} color={teachTarget === c.ownerId ? brand.paper : brand.ink} />
                <Text style={[styles.chipText, teachTarget === c.ownerId && styles.chipTextOn]}>{c.name}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <Pill tone="main" large label="Remember" accessibilityLabel="Remember" onPress={submitTeach} busy={!!teaching} disabled={blocked} accessibilityState={{ disabled: blocked, busy: !!teaching }} testID="teach-submit" />
        {teachConfirmation ? (
          <View style={styles.confirmRow} testID="teach-confirmation">
            <Check size={19} strokeWidth={2.6} color={brand.ink} />
            <Text style={styles.strongWords}>{teachConfirmation}</Text>
          </View>
        ) : null}
      </View>

      {/* Memory list */}
      <View style={styles.list}>
        {titled ? null : <Text accessibilityRole="header" style={styles.heading}>Compass Remembers</Text>}

        {onScopeChange ? (
          // Filters which memories are listed. Never chooses who a new memory is for.
          <View style={styles.chips} testID="scope-filter-row" accessibilityRole="tablist">
            {SCOPE_FILTERS.map((f) => {
              const active = (scope ?? null) === f.key;
              return (
                <Pressable
                  key={f.key ?? 'all'}
                  style={[styles.chip, active && styles.chipOn]}
                  testID={`scope-filter-${f.key ?? 'all'}`}
                  onPress={() => onScopeChange(f.key)}
                  accessibilityRole="tab"
                  accessibilityLabel={f.a11yLabel}
                  accessibilityState={{ selected: active }} {...webState({ selected: active }, 'tab')}
                >
                  <Text style={[styles.chipText, active && styles.chipTextOn]}>{f.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {reviewRequired ? (
          <View style={styles.trouble}>
            <SettingsNote alert tone="on">Check your saved memories before trying again.</SettingsNote>
            <SettingsButton small tone="ink" label="Check saved memories" disabled={loading} onPress={() => onReview?.()} />
          </View>
        ) : null}
        <View style={styles.panel}>
          {loading ? (
            <RowsWaiting label="Loading your memories" />
          ) : loadError ? (
            <View testID="memories-error" accessibilityRole="alert" style={styles.message}>
              <Text style={styles.strongWords}>Your Compass memories could not be loaded.</Text>
              {onRetry ? <SettingsButton small tone="ink" label="Try again" accessibilityLabel="Try loading memories again" onPress={onRetry} /> : null}
            </View>
          ) : memories.length === 0 ? (
            <View style={styles.message}>
              <Text style={styles.strongWords} testID="memories-empty">
                {(scope ?? null) !== null
                  ? 'Nothing remembered in this scope yet.'
                  : 'Nothing remembered yet. Teach Compass above, or just chat: durable preferences are distilled automatically.'}
              </Text>
            </View>
          ) : (
            memories.map((m, i) => (
              <View key={m.id} testID={`memory-${m.id}`}>
                {i ? <SettingsDivider /> : null}
                <View style={styles.memory}>
                  <View style={styles.memoryRow}>
                    <View style={styles.memoryWords}>
                      <Text style={styles.memoryText}>{m.content}</Text>
                      <Text style={styles.memoryNote}>
                        {scopeMetaLabel(m)}
                        {m.category && m.category !== 'general' ? ` · ${m.category.replace(/_/g, ' ')}` : ''}
                      </Text>
                      <Text style={styles.memoryNote}>{writing?.id === m.id
                        ? writing.action === 'edit' ? 'Saving changes…' : 'Forgetting…'
                        : SOURCE_LABELS[m.source] ?? m.source}</Text>
                    </View>
                    {/* Names carry no memory text or id. */}
                    {editingId !== m.id ? (
                      <View style={styles.memoryActions}>
                        <Pressable
                          style={({ pressed }) => [styles.round, locked && styles.off, pressed && styles.pressed]}
                          testID={`memory-edit-${m.id}`}
                          onPress={() => startEdit(m)}
                          disabled={locked}
                          accessibilityState={{ disabled: locked }}
                          accessibilityRole="button"
                          accessibilityLabel={`Edit memory ${i + 1} of ${memories.length}`}
                        >
                          <Pencil size={18} strokeWidth={2.2} color={brand.ink} />
                        </Pressable>
                        <Pressable
                          style={({ pressed }) => [styles.round, locked && styles.off, pressed && styles.pressed]}
                          testID={`memory-forget-${m.id}`}
                          onPress={() => onForget(m.id)}
                          disabled={locked}
                          accessibilityState={{ disabled: locked, busy: writing?.action === 'forget' && writing.id === m.id }}
                          accessibilityRole="button"
                          accessibilityLabel={`Forget memory ${i + 1} of ${memories.length}`}
                        >
                          <Trash2 size={18} strokeWidth={2.2} color={brand.ink} />
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                  {editingId === m.id ? (
                    <View style={styles.edit}>
                      <TextField
                        testID={`edit-input-${m.id}`}
                        value={editText}
                        onChangeText={setEditText}
                        editable={!writing}
                        autoFocus
                        multiline
                        accessibilityLabel="Memory text"
                      />
                      <View style={styles.editRow}>
                        <Pressable
                          style={({ pressed }) => [styles.save, (locked || !editText.trim()) && styles.saveOff, pressed && styles.pressed]}
                          testID={`edit-save-${m.id}`}
                          onPress={submitEdit}
                          accessibilityRole="button"
                          accessibilityLabel="Save changes"
                          disabled={locked || !editText.trim()}
                          accessibilityState={{ disabled: locked || !editText.trim(), busy: writing?.action === 'edit' && writing.id === m.id }}
                        >
                          <Text style={[styles.saveText, (locked || !editText.trim()) && styles.saveOffText]}>Save changes</Text>
                        </Pressable>
                        <Pressable
                          style={({ pressed }) => [styles.round, styles.cancel, !!writing && styles.off, pressed && styles.pressed]}
                          testID={`edit-cancel-${m.id}`}
                          onPress={() => setEditing(null)}
                          disabled={!!writing}
                          accessibilityRole="button"
                          accessibilityLabel="Cancel editing"
                        >
                          <X size={20} strokeWidth={2.3} color={brand.ink} />
                        </Pressable>
                      </View>
                    </View>
                  ) : null}
                </View>
              </View>
            ))
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: space.xxxl },
  heading: { ...voice.section, color: brand.ink },
  words: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  strongWords: { flexShrink: 1, fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  teach: { gap: space.md },
  teachInput: { minHeight: 58 },
  trouble: { gap: space.md, alignItems: 'flex-start' },
  confirmRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  targetLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, width: '100%' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, maxWidth: '100%', paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: brand.soft },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  chipTextOn: { color: brand.paper },
  list: { gap: space.lg },
  panel: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
  message: { padding: space.xl, gap: space.lg, alignItems: 'flex-start' },
  memory: { paddingLeft: space.lg, paddingRight: space.md, paddingVertical: space.lg, gap: space.md },
  memoryRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  memoryWords: { flex: 1, gap: 2 },
  memoryText: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.45, color: brand.ink, marginBottom: 2 },
  memoryNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  memoryActions: { flexDirection: 'row', gap: space.sm },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: radius.pill, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  cancel: { width: avatar.s48, height: avatar.s48 },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.95 }] },
  edit: { gap: space.md, paddingRight: space.xs },
  editRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  save: { alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.ink, paddingVertical: 14, paddingHorizontal: 22 },
  saveOff: { backgroundColor: brand.line },
  saveOffText: { color: brand.secondary },
  saveText: { fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
});
