/**
 * MemoryShareSheet — share a Memory into a Telegraph chat (HM-F13).
 *
 * 1. `POST /memories/:id/share` is the gate. It answers the Telegraph §5
 *    MEMORY reference only when this person may read the Memory; otherwise
 *    the sheet says so and offers nothing.
 * 2. The share is the REFERENCE, posted with `POST /threads/:id/share`. Each
 *    reader's card is resolved at read time (services/telegraph/shareables.ts),
 *    so a Memory later narrowed, blocked or deleted stops showing in the chat —
 *    no snapshot of it is copied into the thread.
 * 3. "Share link" appears only for a PUBLIC Memory: a link outside Portava
 *    opens nothing for a private one, so offering it would be a false promise.
 */
import { detailSession, type MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts'; import { showAlert } from '../../../lib/showAlert.ts';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Share, StyleSheet, Text, View} from 'react-native';
import { Link as LinkIcon } from 'lucide-react-native';
import { PortavaSheet } from '../../../components/ui/PortavaSheet.tsx'; import { DraftInput } from '../../../components/ui/Modal.tsx';
import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { prepareMemoryShare, type MemoryShareReference } from '../../../services/memorySocial.ts';
import { getMyThreads, type ThreadSummary } from '../../../services/messaging.ts'; import { ChatsNotLoaded } from '../../../components/ChatsNotLoaded.tsx';
import { CHAT_NOT_CHECKED, chatIsEncrypted, sendSharedCard, sendSharedReference } from '../../telegraph/sharing/sendSharedCard.ts'; import { tellAlreadyThere, tellNotSent } from '../../telegraph/sharing/tellNotSent.ts'; import { listedEncryption } from '../../telegraph/sharing/listedEncryption.ts'; import { accountShareAttempts } from '../../telegraph/sharing/shareAttempts.ts'; import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { canonicalUrl } from '../../../constants/canonicalUrl.ts'; import { withLink } from '../../../lib/shareLink.ts'; import { primaryIdentityText } from '../../../lib/displayIdentity.ts';

type Phase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string }
  | { kind: 'ready'; share: MemoryShareReference; threads: ThreadSummary[] | null; threadsError: string | null; someMissing?: boolean };

function threadLabel(th: ThreadSummary): string {
  if (th.title) return th.title;
  const names = th.otherMembers.map((m) => primaryIdentityText(m, '')).filter(Boolean);
  return names.length ? names.join(', ') : 'Chat';
}

export function MemoryShareSheet({ memoryId, access, onClose }: {
  memoryId: string; access: MemoryDetailAccess; onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [note, setNote] = useState('');
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const active = useRef<MemoryDetailAccess | null>(null);
  const sending = useRef(false);
  const showing = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const current = useRef<Phase | null>(null);
  /** Set by the person alone. A mute, the background or a new screen also takes the sheet away, but nobody wished for that. */
  const dismissed = useRef(false);

  const retire = useCallback(() => {
    showing.current = false;
    active.current = null;
    controller.current?.abort();
  }, []);
  const close = () => {
    retire();
    onClose();
  };
  const dismiss = () => {
    dismissed.current = true;
    close();
  };
  const load = useCallback(async () => {
    if (!showing.current || sending.current || !access.isCurrent()) return;
    const before = current.current;
    current.current = null;
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const session: MemoryDetailAccess = {
      viewerId: access.viewerId, signal: next.signal,
      isCurrent: () => active.current === session && !next.signal.aborted && access.isCurrent(),
    };
    active.current = session;
    setPhase({ kind: 'loading' });
    const gate = await prepareMemoryShare(memoryId, session);
    if (!session.isCurrent()) return;
    if (!gate.ok) {
      setPhase({ kind: 'refused', message: 'Sharing is unavailable. Check access and try again.' });
      return;
    }
    let ready: Phase = { kind: 'ready', share: gate.share, threads: null, threadsError: 'Your chats could not be loaded.' };
    // Another try that fails takes the chats that came before not away.
    if (before?.kind === 'ready' && before.threads?.length) ready = { ...before, share: gate.share, someMissing: true };
    try {
      const owner = detailSession(session);
      const result = await getMyThreads({ ...owner, isCurrent: () => session.isCurrent() && owner.isCurrent() });
      if (!session.isCurrent()) return;
      const threads = result.ok && result.data?.threads;
      if (Array.isArray(threads) && threads.every(thread => typeof thread?.id === 'string' && thread.id.trim()
        && Array.isArray(thread.otherMembers)) && new Set(threads.map(thread => thread.id)).size === threads.length) {
        ready = { kind: 'ready', share: gate.share, threads, threadsError: null, someMissing: !!result.data?.degraded?.length };
      }
    } catch {
      // A valid public link can be rechecked independently of the chat list.
    }
    if (session.isCurrent()) {
      current.current = ready;
      setPhase(ready);
    }
  }, [memoryId, access]);

  useLayoutEffect(() => {
    showing.current = true;
    access.signal.addEventListener('abort', retire, { once: true });
    void load();
    return () => {
      access.signal.removeEventListener('abort', retire);
      retire(); current.current = null; // the chats of one login are never carried to another
    };
  }, [load, retire, access]);

  async function share(thread?: ThreadSummary) {
    const session = active.current;
    if (!session?.isCurrent() || phase.kind !== 'ready' || current.current !== phase || sending.current) return;
    if (thread ? !phase.threads?.includes(thread) : !phase.share.public) return;
    sending.current = true;
    setSendingTo(thread?.id ?? 'link');
    const account = currentAccountKey();
    /** Nothing has left the phone. That is said unless the person took the share back, or is no longer the one using the phone. */
    const stoppedBeforeSending = () => {
      if (dismissed.current || currentAccountKey() !== account) return;
      if (thread) showAlert('Could not send', 'Nothing was sent. Please try again.'); else showAlert('Could not open sharing', 'Please try again.');
    };
    try {
      // A previously public Memory may have been narrowed while the sheet was open.
      const gate = await prepareMemoryShare(memoryId, session);
      if (!session.isCurrent()) { stoppedBeforeSending(); return; }
      if (!gate.ok || gate.share.public !== phase.share.public) {
        current.current = null;
        setNote('');
        setPhase({ kind: 'refused', message: 'Sharing access changed. Check again before sharing.' });
        return;
      }
      if (!thread) {
        const url = canonicalUrl(gate.share.deepLink);
        await Share.share(withLink('', url));
        return;
      }
      // The share route reads what it is given, so an encrypted chat gets an encrypted link or nothing.
      let why: { title: string; message: string } = CHAT_NOT_CHECKED; const encrypted = await chatIsEncrypted(thread.id, listedEncryption(thread), (words) => { why = words; });
      if (!session.isCurrent()) { stoppedBeforeSending(); return; }
      if (encrypted === null) {
        showAlert(why.title, why.message);
        return;
      }
      if (encrypted) {
        if (!gate.share.public) {
          showAlert("Couldn't share", 'This chat is encrypted. Only a public memory can be shared there, as a link. Nothing was sent.');
          return;
        }
        const link = [note.trim(), canonicalUrl(gate.share.deepLink)].filter(Boolean).join('\n');
        const sent = await sendSharedCard(thread.id, link, {}, { encrypted });
        if (session.isCurrent() && (sent.state === 'sent' || sent.state === 'waiting')) close();
        if (sent.state !== 'sent') tellNotSent(sent, thread.id); // also after the sheet was closed
        else if (!dismissed.current) showAlert('Shared', `Memory link shared to ${threadLabel(thread)}.`);
        return;
      }
      detailSession(session); // throws when the login is not the one this sheet was opened with
      // From here on only the login ends it (CB124). The sheet can be gone when the answer is in, and
      // another try from a new one must carry the same id, so the tries are kept outside of it.
      const sent = await sendSharedReference(thread.id, { objectType: 'MEMORY', objectId: memoryId }, note.trim() || null, accountShareAttempts(account));
      if (session.isCurrent()) close();
      if (sent.state === 'unconfirmed') tellNotSent({ ...sent, title: 'Sharing unconfirmed', message: 'Check the chat before trying again.' }, thread.id);
      else if (sent.state !== 'sent') tellNotSent(sent, thread.id);
      else if (sent.earlier) tellAlreadyThere(sent.earlier);
      else if (!dismissed.current) showAlert('Shared', `Memory shared to ${threadLabel(thread)}.`);
    } catch {
      if (session.isCurrent()) showAlert('Could not open sharing', 'Please try again.');
    } finally {
      sending.current = false;
      if (session.isCurrent()) setSendingTo(null);
    }
  }

  return (
    <PortavaSheet visible dirty={note.trim() ? true : undefined} onClose={dismiss} avoidKeyboard accessibilityLabel="Share memory" testID="memory-share-sheet">
      <Text style={s.title}>Share memory</Text>
      {phase.kind === 'loading' ? (
        <ActivityIndicator color={color.signal} style={s.pad} />
      ) : phase.kind === 'refused' ? (
        <View style={s.pad}>
          <Text style={s.body} testID="memory-share-refused" accessibilityRole="alert">{phase.message}</Text>
          <Pressable onPress={load} style={s.retry} accessibilityRole="button"><Text style={s.retryText}>Try again</Text></Pressable>
        </View>
      ) : (
        <View style={s.content}>
          {phase.share.public ? (
            <Pressable onPress={() => { void share(); }} disabled={sendingTo !== null} accessibilityLabel="Share link" accessibilityState={{ busy: sendingTo === 'link' }} style={s.linkRow} accessibilityRole="button" testID="memory-share-link">
              <LinkIcon size={18} color={color.ink} />
              <Text style={s.bodyStrong}>Share link</Text>
            </Pressable>
          ) : (
            <Text style={s.caption}>This memory is not public, so it can be shared into a chat but not as a link.</Text>
          )}
          <DraftInput
            editable={sendingTo === null}
            value={note}
            onChangeText={setNote}
            placeholder="Add a note (optional)" accessibilityLabel="Note (optional)"
            placeholderTextColor={color.mute}
            style={s.input}
            maxLength={500}
          />
          <Text style={s.section}>Send in a chat</Text>
          <Text style={s.caption}>People in the chat see it only if they are allowed to see this memory.</Text>
          {phase.someMissing && <ChatsNotLoaded onRetry={() => { void load(); }} />}
          {phase.threads === null ? (
            <View>
              <Text style={s.body}>{phase.threadsError}</Text>
              <Pressable onPress={load} style={s.retry} accessibilityRole="button"><Text style={s.retryText}>Try again</Text></Pressable>
            </View>
          ) : phase.threads.length === 0 ? phase.someMissing ? null : (
            <Text style={s.body}>You have no chats yet.</Text>
          ) : (
            <FlatList keyboardShouldPersistTaps="handled"
              data={phase.threads}
              keyExtractor={(th) => th.id}
              style={s.list}
              renderItem={({ item }) => (
                <Pressable
                  onPress={() => { void share(item); }}
                  disabled={sendingTo !== null}
                  style={s.threadRow}
                  accessibilityRole="button" accessibilityLabel={`${threadLabel(item)}, Send`} accessibilityState={{ busy: sendingTo === item.id }}
                  testID={`memory-share-thread-${item.id}`}
                >
                  <Text style={s.bodyStrong} numberOfLines={1}>{threadLabel(item)}</Text>
                  {sendingTo === item.id ? <ActivityIndicator size="small" color={color.signal} /> : <Text style={s.send}>Send</Text>}
                </Pressable>
              )}
            />
          )}
        </View>
      )}
    </PortavaSheet>
  );
}

const s = StyleSheet.create({
  title: { ...(t.heading as object), color: color.ink, marginBottom: space.md },
  pad: { paddingVertical: space.lg, gap: space.sm },
  content: { gap: space.sm, flexShrink: 1 }, // above a keyboard the list gets shorter, not cut off
  body: { ...(t.body as object), color: color.mute },
  bodyStrong: { ...(t.bodyStrong as object), color: color.ink, flexShrink: 1 },
  caption: { ...(t.small as object), color: color.mute },
  section: { ...(t.bodyStrong as object), color: color.ink, marginTop: space.sm },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  input: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, ...(t.body as object), lineHeight: undefined, minHeight: 44, color: color.ink },
  list: { maxHeight: 280 },
  threadRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.md, borderBottomWidth: 1, borderColor: color.haze, gap: space.md },
  send: { ...(t.small as object), color: color.deep, fontWeight: '700' },
  retry: { alignSelf: 'flex-start', paddingVertical: space.sm },
  retryText: { ...(t.bodyStrong as object), color: color.deep },
});
