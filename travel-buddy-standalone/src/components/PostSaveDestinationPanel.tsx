import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx'; import { DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { PostSharePreview } from './PostReferenceCard.tsx';
import { useSession } from '../context/SessionContext.tsx'; import { errorCopy } from '../lib/errorCopy.ts'; import { showAlert } from '../lib/showAlert.ts'; import { accountShareAttempts } from '../features/telegraph/sharing/shareAttempts.ts';
import type { MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts'; import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import type { Memory } from '../services/memories.ts';
import { capturePostDestinationOwner, listPostDestinationMemories, newPostDestinationOperation, savePostToDestination,
  type PostDestination, type PostDestinationResult } from '../services/postDestinations.ts';
import { space } from '../theme/tokens.ts';
import { brand, voice } from '../theme/brand.ts';
import { fieldBox, RadioMark } from './settings/SettingsUI.tsx';
import { SheetButton } from './ui/SheetParts.tsx'; import { webState } from '../lib/spokenOnWeb.ts';

export interface PostSaveDestinationPanelProps {
  postId: string; destination: PostDestination; active: boolean;
  showTitle?: boolean;
  onCancel: () => void;
  /** Also when the panel is gone by then. */
  onSaved: (result: PostDestinationResult) => void;
}

export function PostSaveDestinationPanel({ postId, destination, active, showTitle = true, onCancel, onSaved }: PostSaveDestinationPanelProps) {
  const { userId } = useSession();
  const ownerRef = useRef<MessagingOwnerRequest | null>(null);
  const busyRef = useRef(false);
  const operation = useRef({ id: '' });
  const [memories, setMemories] = useState<Memory[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [publicAudience, setPublicAudience] = useState(destination !== 'memory');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  async function load(owner: MessagingOwnerRequest, after?: string | null, signal?: AbortSignal) {
    setLoading(true); setListError(null);
    const result = await listPostDestinationMemories(owner, after, signal);
    if (!owner.isCurrent() || signal?.aborted || ownerRef.current !== owner) return;
    if (result.ok) {
      const items = result.data.memories.filter(m => m.ownerId === owner.ownerId && !['deleted', 'removed', 'archived'].includes(m.state));
      setMemories(previous => after ? [...previous, ...items.filter(m => !previous.some(p => p.id === m.id))] : items);
      setCursor(result.data.nextCursor);
    } else setListError(errorCopy(result.message, 'Your Memories could not be loaded. Please try again.'));
    setLoading(false);
  }
  useEffect(() => {
    const owner = active ? capturePostDestinationOwner({ loginOnly: true }) : null;
    const abort = new AbortController(); ownerRef.current = owner;
    busyRef.current = false;
    setMemories([]); setCursor(null); setSelected(null); setTitle(''); setNote(''); setError(null); setListError(null); setBusy(false);
    setPublicAudience(destination !== 'memory'); setLoading(false);
    if (active && (!owner || owner.ownerId !== userId)) setError('Sign in again to save this post.');
    else if (owner && destination === 'memory') void load(owner, null, abort.signal);
    // The owner stays valid: the answer to a save is told also when the panel is gone.
    return () => { abort.abort(); if (ownerRef.current === owner) ownerRef.current = null; };
  }, [active, destination, postId, userId]);

  async function save() {
    const owner = ownerRef.current;
    if (!owner?.isCurrent() || busyRef.current) return;
    if (destination === 'memory' && !selected && !title.trim()) { setError('Name your new Memory first.'); return; }
    const intent = { destination, memoryId: destination === 'memory' ? selected : null, title: selected ? null : title.trim() || null,
      note: note.trim() || null, visibility: publicAudience ? 'public' as const : destination === 'memory' ? 'only_me' as const : 'private' as const };
    // Another try of the same carries the same number, so that the server does not save twice. The tries outlive the panel: an
    // unfollow can take it away with its page before the answer is in.
    const tries = accountShareAttempts(currentAccountKey()), attempt = tries.of('', destination, postId, JSON.stringify(intent));
    attempt.operationId ??= newPostDestinationOperation();
    operation.current = { id: attempt.operationId };
    busyRef.current = true; setBusy(true); setError(null);
    const result = await savePostToDestination(postId, { ...intent, operationId: operation.current.id }, owner);
    if (!owner.isCurrent()) return;
    if (result.ok) tries.confirm(attempt); else if (result.missing) tries.end(attempt);
    const here = ownerRef.current === owner;
    if (here) { busyRef.current = false; setBusy(false); }
    if (result.ok) { onSaved(result.data); return; }
    // Another try of the same was answered meanwhile, and "Saved" was told: this one has nothing more to say.
    if (attempt.confirmed) { if (here) onCancel(); return; }
    const why = errorCopy(result.message, 'This post was not saved. Please try again.', 'We could not confirm this. Check your connection and try again.');
    if (here) setError(why); else showAlert('Save not confirmed', why);
  }
  if (!active) return null;
  const memory = memories.find(m => m.id === selected);
  return <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={s.container} testID="post-save-destination-panel">
    {showTitle && <Text accessibilityRole="header" style={s.title}>{destination === 'memory' ? 'Save to Memories' : destination === 'profile' ? 'Share to my profile' : 'Share to Highlights'}</Text>}
    <Text style={s.description}>The original author controls who can see this post.</Text>
    {destination === 'profile' && <PostSharePreview target={{ legacyPostId: postId }} />}
    {destination === 'memory' && <>
      <Pressable accessibilityRole="radio" accessibilityState={{ checked: !selected }} {...webState({ checked: !selected }, 'radio')} disabled={busy} onPress={() => setSelected(null)} style={s.option}><Text style={[s.label, s.words]}>Create a Memory</Text><RadioMark on={!selected} /></Pressable>
      {!selected && <DraftInput accessibilityLabel="Memory name" placeholder="Name your Memory" value={title} onChangeText={setTitle} maxLength={120} editable={!busy} placeholderTextColor={brand.secondary} style={s.input} />}
      {memories.map(m => <Pressable key={m.id} accessibilityRole="radio" accessibilityState={{ checked: selected === m.id }} {...webState({ checked: selected === m.id }, 'radio')} disabled={busy}
        onPress={() => setSelected(m.id)} style={s.option}><View style={s.words}><Text style={s.label}>{m.title || 'Untitled Memory'}</Text><Text style={s.description}>{m.visibility.replaceAll('_', ' ')}</Text></View><RadioMark on={selected === m.id} /></Pressable>)}
      {loading && <ActivityIndicator accessible accessibilityLabel="Loading Memories" />}
      {listError && <><Text accessibilityRole="alert" style={s.error}>{listError}</Text><Pressable accessibilityRole="button" onPress={() => { const owner=ownerRef.current; if(owner?.isCurrent()) void load(owner); }}><Text style={s.link}>Retry Memories</Text></Pressable></>}
      {cursor && !loading && <Pressable accessibilityRole="button" onPress={() => { const owner=ownerRef.current; if(owner?.isCurrent()) void load(owner,cursor); }}><Text style={s.link}>Load more Memories</Text></Pressable>}
    </>}
    <DraftInput accessibilityLabel="Add a note" placeholder="Add a note (optional)" value={note} onChangeText={setNote} maxLength={500} multiline editable={!busy} placeholderTextColor={brand.secondary} style={[s.input, s.note]} />
    {selected ? <Text style={s.description}>Uses this Memory’s existing audience: {memory?.visibility.replaceAll('_', ' ') ?? 'unchanged'}.</Text> : <View>
      <Text accessibilityRole="header" style={s.heading}>Audience</Text>
      {[[false, 'Only me'], [true, 'Public']].map(([value,label]) => <Pressable key={String(value)} accessibilityRole="radio" accessibilityState={{ checked: publicAudience === value }} {...webState({ checked: publicAudience === value }, 'radio')} disabled={busy}
        onPress={() => setPublicAudience(Boolean(value))} style={s.option}><Text style={[s.label, s.words]}>{label}</Text><RadioMark on={publicAudience === value} /></Pressable>)}
    </View>}
    {destination === 'highlight' && <Text style={s.description}>This Highlight lasts 24 hours. You can pin, archive, or delete it from its viewer.</Text>}
    {error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    <SheetButton accessibilityLabel={destination === 'memory' ? 'Save post to Memory' : destination === 'profile' ? 'Publish repost' : 'Publish Highlight'} accessibilityState={{ busy }} busy={busy} disabled={busy || !ownerRef.current?.isCurrent()} onPress={() => void save()}
      label={destination === 'memory' ? 'Save to Memory' : destination === 'profile' ? 'Publish repost' : 'Publish Highlight'} style={s.save} />
    <DraftDismiss accessibilityRole="button" disabled={busy} onPress={onCancel} style={s.back}><Text style={s.backText}>Back</Text></DraftDismiss>
  </FormScrollView>;
}
const s = StyleSheet.create({
  container: { paddingHorizontal: 20, paddingTop: space.sm, paddingBottom: space.md, gap: space.md },
  title: { ...voice.section, color: brand.ink },
  heading: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink, marginTop: space.xs, marginBottom: 2 },
  description: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  label: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  words: { flex: 1 },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 54, paddingVertical: space.sm },
  input: { ...fieldBox },
  note: { minHeight: 84, paddingTop: 14, textAlignVertical: 'top' },
  error: { color: brand.strong, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  link: { color: brand.ink, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, paddingVertical: 11 },
  save: { marginTop: space.xs },
  back: { minHeight: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 27, backgroundColor: brand.soft },
  backText: { ...voice.button, color: brand.ink },
});
