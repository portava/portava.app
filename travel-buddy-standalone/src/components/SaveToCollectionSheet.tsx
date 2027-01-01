/**
 * SaveToCollectionSheet — bottom sheet for picking or creating a collection.
 *
 * Shows the user's collections. Tapping one saves the item there.
 * "New collection" shows an inline name field and creates on confirm.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, ScrollView,
  StyleSheet,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { Bookmark, BookmarkX, Check, Plus } from 'lucide-react-native';
import type { EntityType, Collection } from '../services/collections.ts';
import {
  readCollections, checkSaved, createCollection, saveItem, unsaveItem,
} from '../services/collections.ts';
import { space, radius } from '../theme/tokens.ts';
import { brand, voice } from '../theme/brand.ts';
import { CachedImage } from './CachedImage.tsx';
import { fieldBox } from './settings/SettingsUI.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetRow, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';

interface SaveToCollectionSheetProps {
  visible: boolean;
  entityType: EntityType;
  entityId: string;
  onClose: () => void;
  onSaved: (collectionId: string | null) => void;
  isSaved?: boolean;
  onUnsaved?: () => void;
  onStatusRead?: (saved: boolean) => void;
  /** Render in an existing native modal, avoiding two simultaneous iOS presenters. */
  embedded?: boolean;
  /** Existing wishlist/provider entries can be filed without a collection-item UUID. */
  savedPlace?: { collectionIds: string[]; fileInto: (collectionId: string) => Promise<boolean>; remove: () => Promise<boolean> };
}

const SUGGESTED_NAMES = ['Food', 'Nightlife', 'Beaches', 'Hidden Gems', 'Future Trips'];

/** The cover of a collection; without one, the letter it begins with. */
function CollectionTile({ name, coverUrl }: { name: string; coverUrl: string | null }) {
  if (coverUrl) return <CachedImage source={{ uri: coverUrl }} style={s.tile} thumbnailWidth={TILE * 3} />;
  return <View style={[s.tile, s.tileLetter]}><Text style={s.letter} maxFontSizeMultiplier={1.2}>{[...name.trim()][0]?.toUpperCase() ?? ''}</Text></View>;
}

export function SaveToCollectionSheet({
  visible,
  entityType,
  entityId,
  onClose,
  onSaved,
  isSaved = false,
  onUnsaved,
  onStatusRead,
  embedded = false,
  savedPlace,
}: SaveToCollectionSheetProps) {
  const statusCallback = useRef(onStatusRead);
  statusCallback.current = onStatusRead;
  const [collections, setCollections]   = useState<Collection[]>([]);
  const [loading, setLoading]           = useState(true);
  const [saving, setSaving]             = useState<string | null>(null);
  const [creating, setCreating]         = useState(false);
  const [newName, setNewName]           = useState('');
  const [createLoading, setCreateLoading] = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [loadFailed, setLoadFailed]     = useState(false);
  const [statusFailed, setStatusFailed] = useState(false);
  const [savedCollectionIds, setSavedCollectionIds] = useState<string[]>([]);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [savedForLater, setSavedForLater] = useState(false);
  const [removing, setRemoving] = useState(false);
  const busy = useRef(false);
  const generation = useRef(0);
  const owner = useRef<MessagingOwnerRequest | null>(null);
  const pending = saving !== null || createLoading || removing;
  const savedAnywhere = isSaved || savedForLater || savedCollectionIds.length > 0;

  const load = useCallback(async () => {
    const request = ++generation.current;
    owner.current = captureMessagingOwnerRequest();
    setLoading(true);
    setStatusFailed(false);
    try {
      const [read, savedState] = await Promise.all([
        readCollections(), savedPlace ? Promise.resolve({ok:true, saved:true, collectionIds:savedPlace.collectionIds}) : checkSaved(entityType, entityId),
      ]);
      if (request !== generation.current) return;
      if (!owner.current?.isCurrent()) { setLoadFailed(true); return; }
      setCollections(read.data);
      setSavedCollectionIds(savedState.collectionIds);
      setSavedForLater(savedState.ok !== false && savedState.saved);
      setLoadFailed(!read.ok);
      setStatusFailed(savedState.ok === false);
      if (savedState.ok !== false) statusCallback.current?.(savedState.saved);
    } catch {
      if (request === generation.current) setLoadFailed(true);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [entityType, entityId, savedPlace]);

  useEffect(() => {
    let mounted = true;
    const changed = () => {
      if (!mounted || !visible || !owner.current || owner.current.isCurrent()) return;
      generation.current += 1;
      owner.current = null;
      busy.current = false;
      setSaving(null); setCreateLoading(false); setRemoving(false);
      setCollections([]); setSavedCollectionIds([]); setSavedForLater(false);
      setLoading(false); setLoadFailed(true); setCreating(false);
      onClose();
    };
    const stop = onDiscoveryScopeChange(changed);
    const subscription = isSupabaseConfigured ? supabase.auth.onAuthStateChange(() => { queueMicrotask(changed); }).data.subscription : null;
    return () => { mounted = false; stop(); subscription?.unsubscribe(); };
  }, [visible, onClose]);

  useEffect(() => {
    if (visible) {
      busy.current = false;
      setSaving(null);
      setCreateLoading(false);
      setRemoving(false);
      setError(null);
      setConfirmation(null);
      setSavedForLater(false);
      setCreating(false);
      setNewName('');
      setCollections([]);
      setSavedCollectionIds([]);
      void load();
    }
    return () => { generation.current += 1; };
  }, [visible, load]);

  const finishSave = (col: Collection) => {
    setSavedCollectionIds((ids) => [...new Set([...ids, col.id])]);
    setCollections((cols) => cols.map((c) => c.id === col.id ? { ...c, itemCount: c.itemCount + 1 } : c));
    setConfirmation(`Saved to “${col.name}”.`);
    onSaved(col.id);
  };

  const handlePick = async (col: Collection | null) => {
    if (!owner.current?.isCurrent() || busy.current || (col ? savedCollectionIds.includes(col.id) : savedAnywhere)) return;
    busy.current = true;
    const request = generation.current;
    setSaving(col?.id ?? 'unfiled');
    setError(null);
    setConfirmation(null);
    try {
      const ok = savedPlace && col ? await savedPlace.fileInto(col.id) : await saveItem(entityType, entityId, col?.id);
      if (request !== generation.current || !owner.current?.isCurrent()) return;
      if (!ok) { setError(col ? `Couldn't save to “${col.name}”. Please try again.` : "Couldn't save this item. Please try again."); return; }
      if (col) finishSave(col);
      else {
        setSavedForLater(true);
        setConfirmation('Saved. You can add it to a collection anytime.');
        onSaved(null);
      }
    } catch {
      if (request === generation.current) setError(col ? `Couldn't save to “${col.name}”. Please try again.` : "Couldn't save this item. Please try again.");
    } finally {
      if (request === generation.current) { busy.current = false; setSaving(null); }
    }
  };

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name || !owner.current?.isCurrent() || busy.current) return;
    busy.current = true;
    const request = generation.current;
    setCreateLoading(true);
    setError(null);
    setConfirmation(null);
    let created: Collection | null = null;
    try {
      const col = await createCollection(name);
      if (request !== generation.current || !owner.current?.isCurrent()) return;
      if (!col) { setError(`Couldn't create “${name}”. Please try again.`); return; }
      created = col;
      // Keep the created collection visible even if saving the item fails.
      setCollections((prev) => [...prev, col]);
      setCreating(false);
      setNewName('');
      const ok = savedPlace ? await savedPlace.fileInto(col.id) : await saveItem(entityType, entityId, col.id);
      if (request !== generation.current || !owner.current?.isCurrent()) return;
      if (!ok) { setError(`Created “${col.name}” but couldn't save to it. Please try again.`); return; }
      finishSave(col);
    } catch {
      if (request === generation.current) setError(created
        ? `Created “${created.name}” but couldn't save to it. Please try again.`
        : `Couldn't create “${name}”. Please try again.`);
    } finally {
      if (request === generation.current) { busy.current = false; setCreateLoading(false); }
    }
  };

  const handleRemove = async () => {
    if (!owner.current?.isCurrent() || busy.current) return;
    busy.current = true;
    const request = generation.current;
    setRemoving(true);
    setError(null);
    setConfirmation(null);
    try {
      const ok = await (savedPlace ? savedPlace.remove() : unsaveItem(entityType, entityId));
      if (request !== generation.current || !owner.current?.isCurrent()) return;
      if (!ok) { setError("Couldn't remove this saved item. Please try again."); return; }
      setSavedCollectionIds([]);
      setSavedForLater(false);
      onUnsaved?.();
    } catch {
      if (request === generation.current) setError("Couldn't remove this saved item. Please try again.");
    } finally {
      if (request === generation.current) { busy.current = false; setRemoving(false); }
    }
  };

  const close = () => { if (!busy.current) onClose(); };

  const contents = (
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
      <DraftDismiss accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={close} disabled={pending} />
      <View style={[sheetLook.page, s.sheet]}>
        <SheetHandle />
        <SheetHeader title="Save to collections" subtitle="Choose a collection or create one. You can save to more than one." onClose={close} closeDisabled={pending} closeLabel="Close collections" />

        {loading ? (
          <SheetSkeleton rows={4} face={56} round={false} label="Loading your collections" />
        ) : (
          <>
          <ScrollView
            style={s.scroll}
            contentContainerStyle={s.list}
            keyboardShouldPersistTaps="handled"
          >
            {confirmation ? (
              <View style={s.said}>
                <Check size={20} color={brand.ink} strokeWidth={2.6} />
                <Text style={s.saidText} accessibilityLiveRegion="polite">{confirmation}</Text>
              </View>
            ) : null}
            {/* A failed read is not "you have no collections": say so, and keep the new-collection row. */}
            {loadFailed ? (
              <Pressable style={s.retry} disabled={pending} onPress={() => void load()} accessibilityRole="button" accessibilityLabel="Try loading your collections again" testID="save-to-collection-load-error">
                <Text style={s.retryText}>Your collections could not be loaded. Tap to try again.</Text>
              </Pressable>
            ) : null}
            {statusFailed && !loadFailed ? <Pressable style={s.retry} disabled={pending} onPress={() => void load()} accessibilityRole="button" accessibilityLabel="Try checking saved status again">
              <Text style={s.retryText}>Your collections loaded, but we could not check where this item is saved. Tap to try again.</Text>
            </Pressable> : null}
            {!savedAnywhere && !loadFailed && !statusFailed ? (
              <SheetRow
                mark={<View style={[s.tile, s.tileNow]}><Bookmark size={24} color={brand.ink} strokeWidth={2.2} /></View>}
                label="Save for later" sub="Choose a collection anytime"
                onPress={() => handlePick(null)} disabled={pending} busy={saving === 'unfiled'}
                accessibilityLabel="Save for later" accessibilityHint="Choose a collection anytime" accessibilityState={{ busy: saving === 'unfiled' }}
              />
            ) : null}
            {collections.map((col) => {
              const saved = savedCollectionIds.includes(col.id);
              const off = pending || loadFailed || statusFailed || saved;
              return (
                <SheetRow
                  key={col.id}
                  mark={<CollectionTile name={col.name} coverUrl={col.coverUrl} />}
                  label={col.name}
                  sub={`${col.itemCount} ${col.itemCount === 1 ? 'item' : 'items'}`}
                  onPress={() => handlePick(col)}
                  disabled={off}
                  busy={saving === col.id}
                  // What is saved already is off as well, and still the clearest row of the list.
                  style={saved ? s.savedRow : undefined}
                  accessibilityLabel={`${saved ? 'Saved to' : 'Save to'} ${col.name}`} accessibilityValue={{ text: `${col.itemCount} ${col.itemCount === 1 ? 'item' : 'items'}` }}
                  accessibilityState={{ busy: saving === col.id, selected: saved, disabled: off }}
                  trailing={saved ? <View style={s.tick}><Check size={18} color={brand.ink} strokeWidth={2.8} /></View> : null}
                />
              );
            })}

            {/* New collection */}
            {creating ? (
              <View style={s.createBox}>
                <DraftInput
                  style={s.createInput}
                  value={newName}
                  onChangeText={setNewName}
                  placeholder="Collection name"
                  placeholderTextColor={brand.secondary}
                  autoFocus
                  maxLength={120}
                  returnKeyType="done"
                  onSubmitEditing={() => { void handleCreate(); }}
                  editable={!pending}
                  accessibilityLabel="Collection name"
                />
                <View style={s.suggestRow}>
                  {SUGGESTED_NAMES.filter((n) => !collections.some((c) => c.name === n)).map((n) => (
                    <Pressable accessibilityRole="button" key={n} disabled={pending} style={({ pressed }) => [s.suggestChip, pressed && s.pressed]} onPress={() => setNewName(n)}>
                      <Text style={s.suggestLabel}>{n}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : (
              <SheetRow
                mark={<View style={[s.tile, s.tileNew]}><Plus size={26} color={brand.paper} strokeWidth={2.4} /></View>}
                label="New collection" accessibilityLabel="New collection" onPress={() => setCreating(true)} disabled={pending}
              />
            )}
            {savedAnywhere && onUnsaved ? (
              <SheetRow
                danger label="Remove from saved and all collections" accessibilityLabel="Remove from saved and all collections"
                mark={<View style={s.tile}><BookmarkX size={24} color={brand.strong} strokeWidth={2.1} /></View>}
                onPress={handleRemove} disabled={pending} busy={removing} accessibilityState={{ busy: removing }}
              />
            ) : null}
          </ScrollView>
          {error ? (
            <Text style={s.errorText} accessibilityRole="alert" testID="save-to-collection-error">{error}</Text>
          ) : null}
          {/* While a collection is named its own two buttons stand here, in sight above the keyboard. The cross still closes the sheet, and asks first. */}
          <SheetFoot>
            {creating ? (
              <View style={s.createActions}>
                <SheetButton tone="quiet" label="Cancel" onPress={() => { setCreating(false); setNewName(''); }} disabled={pending} style={s.createCancel} />
                <SheetButton
                  label="Create & Save" accessibilityLabel="Create and save"
                  onPress={() => { void handleCreate(); }}
                  busy={createLoading}
                  disabled={!newName.trim() || pending}
                  accessibilityState={{ busy: createLoading }}
                  style={s.createGo}
                />
              </View>
            ) : <SheetButton tone={savedAnywhere ? 'main' : 'ink'} label="Done" onPress={close} disabled={pending} />}
          </SheetFoot>
          </>
        )}
        <SheetEnd />
      </View>
      </KeyboardSafeScrollView>
  );
  if (embedded) return visible ? contents : null;
  return <Modal visible={visible} dirty={pending ? false : undefined} animationType="slide" transparent statusBarTranslucent onRequestClose={close}>{contents}</Modal>;
}

const TILE = 56;

const s = StyleSheet.create({
  sheet: { maxHeight: '86%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { paddingBottom: space.xs },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  tile: { width: TILE, height: TILE, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  tileLetter: { backgroundColor: brand.tint },
  tileNow: { backgroundColor: brand.orange },
  tileNew: { backgroundColor: brand.ink },
  letter: { ...voice.section, color: brand.ink },
  savedRow: { opacity: 1 },
  tick: { width: 34, height: 26, borderRadius: 9, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-7deg' }] },
  said: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: SHEET_PAD, marginBottom: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: 18, backgroundColor: brand.tint },
  saidText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  errorText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.strong, paddingHorizontal: SHEET_PAD, paddingTop: space.sm },
  retry: { marginHorizontal: SHEET_PAD, marginBottom: space.sm, padding: space.lg, minHeight: 44, justifyContent: 'center', borderRadius: 18, backgroundColor: brand.soft },
  retryText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  createBox: { gap: space.md, paddingHorizontal: SHEET_PAD, paddingVertical: space.md },
  createInput: { ...fieldBox },
  suggestRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  suggestChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: brand.soft },
  suggestLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  createActions: { flexDirection: 'row', gap: 10 },
  createCancel: { flex: 1, paddingHorizontal: space.md },
  createGo: { flex: 2, paddingHorizontal: space.md },
});
