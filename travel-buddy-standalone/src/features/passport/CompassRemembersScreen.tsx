/**
 * CompassRemembersScreen — "Compass remembers" (§12 What Portava Remembers),
 * the owner's private view of what Portava holds about them, with Forget and
 * Correct (testing-mode WP-12, flow COMP-F16).
 *
 * Reads GET /compass/me/passport/remembers. Owner-only: the server scopes it
 * to the session, and this surface is never part of the public Passport.
 *
 * HONEST STATES. Loading; a failed request is an error with Try again (never
 * an empty list); a group the server could not read is marked "Couldn't load"
 * — it is not empty; a group that answered with nothing says so plainly.
 * Forget and Correct report the server's own message on success and an alert
 * on failure; the list changes only after the server accepted the change.
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, TextInput, Alert, StyleSheet } from 'react-native'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { router } from 'expo-router';
import { MemoryCollection } from '../memories/social/MemoryCollection.tsx';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import { History } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { color } from '../../theme/tokens.ts';
import { DANGER, field } from '../../components/ui/formKit.tsx';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { Pill } from '../../components/compass/compassLook.tsx';
import { BookPage, BookRow, BookSection } from './book.tsx';
import {
  fetchRemembered, forgetRemembered, correctRemembered,
  type RememberedSurface, type RememberedItem, type MemorySurfaceError,
} from '../../services/compassMemorySurfaces.ts';
import { MemoryLoading, MemoryError, UnavailableNotice, errorCopy, ms } from './memorySurfaceParts.tsx';

type Load =
  | { state: 'loading' }
  | { state: 'error'; error: MemorySurfaceError; message?: string }
  | { state: 'ready'; surface: RememberedSurface };

export function CompassRemembersScreen() {
  return <MemoryCollection page>{access => <RememberedVisit access={access} />}</MemoryCollection>;
}

function RememberedVisit({ access }: { access: MemoryDetailAccess }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const seq = useRef(0);

  const writing = useRef(false);
  const reload = useCallback(async () => {
    if (!access.isCurrent() || writing.current) return;
    const mine = ++seq.current;
    setLoad({ state: 'loading' });
    setEditing(null);
    setDraft('');
    setConfirmation(null);
    const r = await fetchRemembered(access);
    if (mine !== seq.current || !access.isCurrent()) return;
    setLoad(r.ok ? { state: 'ready', surface: r.data } : { state: 'error', error: r.error, message: r.message });
  }, [access]);

  React.useEffect(() => { void reload(); return () => { seq.current += 1; }; }, [reload]);

  // A native alert can outlive its list, even when the same item returns.
  const version = seq.current;
  const current = () => access.isCurrent() && seq.current === version && !writing.current;
  const submit = async (item: RememberedItem, correction?: string) => {
    if (!current() || load.state !== 'ready' || !load.surface.groups.some(group => group.items.includes(item))) return;
    writing.current = true;
    setBusy(item.id);
    setConfirmation(null);
    try {
      const r = correction === undefined
        ? await forgetRemembered(item, access)
        : await correctRemembered(item, correction, access);
      if (!access.isCurrent() || seq.current !== version) return;
      seq.current += 1;
      if (!r.ok) {
        Alert.alert(correction === undefined ? 'Could not forget this' : 'Could not save your correction', errorCopy(r.error, r.message));
        return;
      }
      if (editing === item.id) { setEditing(null); setDraft(''); }
      setLoad(prev => prev.state !== 'ready' ? prev : {
        state: 'ready',
        surface: { ...prev.surface, groups: prev.surface.groups.map(group => ({
          ...group, items: group.items.filter(row => row !== item),
        })) },
      });
      setConfirmation(r.data.message);
    } finally {
      writing.current = false;
      if (access.isCurrent()) setBusy(null);
    }
  };

  const forget = (item: RememberedItem) => {
    if (!current() || !item.canForget) return;
    Alert.alert('Forget this?', item.group === 'derived_memory'
      ? 'Rumazi will stop showing this and will not work it out again.'
      : 'This hides it from this view. The original you created is not deleted.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Forget', style: 'destructive', onPress: () => submit(item) },
    ]);
  };

  const saveCorrection = (item: RememberedItem) => {
    const value = draft.trim();
    if (item.canCorrect && editing === item.id && value) return submit(item, value);
  };

  let body: React.ReactNode;
  if (load.state === 'loading') {
    body = <BookSection><MemoryLoading label="Loading what Rumazi remembers" /></BookSection>;
  } else if (load.state === 'error') {
    body = <BookSection><MemoryError testID="remembers-error" title="Couldn't load what Rumazi remembers" message={errorCopy(load.error, load.message)} onRetry={reload} /></BookSection>;
  } else if (load.surface.groups.length > 0 && load.surface.groups.every((g) => g.availability === 'unavailable')) {
    body = <BookSection><MemoryError testID="remembers-error" title="Couldn't load what Rumazi remembers" message="None of it could be read right now. Nothing has been deleted." onRetry={reload} /></BookSection>;
  } else {
    const { surface } = load;
    body = (
      <>
        <View style={s.news}>
          {surface.unavailable.length > 0 ? (
            <UnavailableNotice testID="remembers-partial" text="Some sections couldn't be loaded right now. They're marked below. They are not empty." onRetry={reload} />
          ) : null}
          {busy ? <Text accessibilityLiveRegion="polite" style={ms.text}>Saving change…</Text> : null}
          {confirmation ? <Text style={s.confirmation} testID="remembers-confirmation">{confirmation}</Text> : null}
        </View>
        {surface.groups.map((g) => (
          <BookSection key={g.group} title={g.label} note={g.description || null} testID={`remembers-group-${g.group}`}>
            {g.availability === 'unavailable' ? (
              <Text style={s.unavailable} testID={`remembers-unavailable-${g.group}`}>Couldn&apos;t load this section right now.</Text>
            ) : g.items.length === 0 ? (
              <Text style={ms.text}>Nothing here.</Text>
            ) : g.items.map((item) => (
              <View key={item.id} style={s.item} testID={`remembers-item-${item.id}`}>
                <Text style={ms.title}>{item.title}</Text>
                {item.detail ? <Text style={ms.text}>{item.detail}</Text> : null}
                {item.isInferred ? <Text style={ms.inferred}>{item.inferredNote ?? 'Inferred. Rumazi worked this out; you did not tell it.'}</Text> : null}
                {editing === item.id ? (
                  <View style={s.editor}>
                    <TextInput
                      editable={busy === null}
                      value={draft}
                      onChangeText={setDraft}
                      placeholder="What is right?"
                      placeholderTextColor={brand.secondary}
                      style={[field.box, field.typed, field.on]}
                      maxLength={400}
                      accessibilityLabel="Corrected value"
                      testID="remembers-correct-input"
                    />
                    <View style={s.actions}>
                      <Pill tone="main" label="Save correction" onPress={() => void saveCorrection(item)} disabled={busy !== null || !draft.trim()} accessibilityState={{ disabled: busy !== null || !draft.trim() }} testID="remembers-correct-save" />
                      <SettingsButton small label="Cancel" disabled={busy !== null} onPress={() => { setEditing(null); setDraft(''); }} />
                    </View>
                  </View>
                ) : (
                  <View style={s.actions}>
                    {item.canCorrect ? (
                      <SettingsButton small label="Correct" onPress={() => { setEditing(item.id); setDraft(''); }} disabled={busy !== null} testID={`remembers-correct-${item.id}`} />
                    ) : null}
                    {item.canForget ? (
                      <SettingsButton small tone="danger" label="Forget" onPress={() => forget(item)} disabled={busy !== null} testID={`remembers-forget-${item.id}`} />
                    ) : null}
                    {!item.canCorrect && item.correctNote ? <Text style={s.hint}>{item.correctNote}</Text> : null}
                  </View>
                )}
              </View>
            ))}
          </BookSection>
        ))}
        <BookSection>
          <BookRow icon={History} title="Recaps & On this day" onPress={() => { if (current()) router.push('/passport/recaps' as never); }} testID="remembers-open-recaps" />
          {surface.notes.map((n) => <Text key={n} style={s.note}>{n}</Text>)}
        </BookSection>
      </>
    );
  }

  return (
    <BookPage
      name="Compass remembers" lead="What Rumazi" accent="remembers"
      note="What Rumazi remembers about you. Private to you, never on your public Passport."
      onBack={() => returnToPreviousScreen('/(tabs)/passport')} form
    >
      {body}
    </BookPage>
  );
}

const s = StyleSheet.create({
  news: { paddingHorizontal: 20, paddingTop: 20, marginBottom: -20 },
  item: { gap: 3, paddingVertical: 13 },
  unavailable: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.2, color: DANGER },
  confirmation: { ...voice.button, color: color.success, borderRadius: corner.ticket },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 9 },
  hint: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, flexShrink: 1 },
  editor: { gap: 2, marginTop: 10 },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 14 },
});

export default CompassRemembersScreen;
