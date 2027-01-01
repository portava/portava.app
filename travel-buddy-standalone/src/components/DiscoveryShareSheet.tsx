/**
 * DiscoveryShareSheet — bottom sheet for sending a Discovery item to a Telegraph thread.
 *
 * Usage: open with an item payload (title, category, city, blurb, sourceId, sourceType).
 * The user picks a recent thread and optionally adds a caption.
 * Sends the card as msgType='system', subtype='discovery_card'.
 */
import { codeWords } from '../lib/codeWords.ts';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { Modal, DraftDismiss } from './ui/Modal.tsx';
import { showAlert } from '../lib/showAlert.ts';
import { MessageCircle, SearchX, Send, WifiOff } from 'lucide-react-native';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { space } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { CachedImage } from './CachedImage.tsx';
import { ChatFaces, FacesLoading, FoundChats, FoundPerson, NewTelegraphRow, SearchPeople, ShareNote } from './share/ShareFaces.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetLabel, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { TicketTear } from './ui/Ticket.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { getMyThreads, openDirectThread } from '../services/messaging.ts'; import { ChatsNotLoaded } from './ChatsNotLoaded.tsx';
import type { ThreadSummary } from '../services/messaging.ts';
import { sendSharedCard } from '../features/telegraph/sharing/sendSharedCard.ts'; import { tellNotSent } from '../features/telegraph/sharing/tellNotSent.ts'; import { encryptedShareText } from '../features/telegraph/sharing/encryptedShareText.ts'; import { chatShareRef } from '../features/telegraph/sharing/shareApi.ts'; import { useShareOpening } from '../features/telegraph/sharing/useShareOpening.ts';
import { chatNotOpened, hasListedChat } from '../features/telegraph/sharing/chatNotOpened.ts'; import { listedEncryption } from '../features/telegraph/sharing/listedEncryption.ts';
import { searchUsers } from '../services/follows.ts';
import type { TravelerSearchResult } from '../services/follows.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { createInputRequestScheduler } from '../platform/input-assistance/services/inputRequestScheduler.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts';

export interface DiscoverySharePayload {
  sourceId: string;
  sourceType: 'hidden_gem' | 'traveler_pick' | 'for_you' | 'place' | 'event' | 'trip' | 'post';
  title: string;
  category: string;
  city: string;
  blurb?: string;
  imageUrl?: string;
  priceLevel?: string;
}

interface Props {
  visible: boolean;
  item: DiscoverySharePayload | null;
  onClose: () => void;
}

/** What is sent, as the ticket the chat will show. */
function SharedTicket({ item }: { item: DiscoverySharePayload }) {
  return (
    <View style={s.ticket}>
      {item.imageUrl ? (
        <>
          <CachedImage source={{ uri: item.imageUrl }} style={s.photo} thumbnailWidth={300} />
          <TicketTear vertical ground={brand.paper} line="rgba(20,20,22,0.32)" size={18} />
        </>
      ) : null}
      <View style={[s.ticketWords, !item.imageUrl && s.ticketAlone]}>
        <Text style={s.ticketTitle} numberOfLines={2}>{item.title}</Text>
        <Text style={s.ticketPrint} numberOfLines={1}>{[codeWords(item.category), item.city].filter(Boolean).join(', ')}</Text>
      </View>
    </View>
  );
}

export function DiscoveryShareSheet({ visible, item, onClose }: Props) {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false); const [missing, setMissing] = useState<'some' | 'all' | null>(null); const threadLoads = useRef(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);

  // Search
  const [threadSearch, setThreadSearch] = useState('');
  const [userResults, setUserResults] = useState<TravelerSearchResult[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [userSearchFailed, setUserSearchFailed] = useState(false);
  const accountEpoch = useInputAccountEpoch();
  const context = useMemo(() => ({ active: false, scope: currentDiscoveryScope() }), [visible, accountEpoch, item?.sourceId, item?.sourceType]);
  const opening = useShareOpening(visible, item && `${item.sourceType}:${item.sourceId}`);
  const currentContext = useRef(context);
  const scheduler = useMemo(createInputRequestScheduler, []);
  const actionVersionRef = useRef(0);
  const actionVersion = actionVersionRef.current;
  const sendingRef = useRef(false);
  const isCurrent = () => context.active && currentContext.current === context && isCurrentDiscoveryScope(context.scope);
  const isCurrentAction = () => isCurrent() && actionVersion === actionVersionRef.current;

  function resetSearch() {
    actionVersionRef.current++;
    scheduler.cancel();
    setThreadSearch('');
    setUserResults([]);
    setSearchingUsers(false);
    setUserSearchFailed(false);
    setSelectedId(null);
    sendingRef.current = false;
    setSending(false);
  }

  function handleClose() {
    if (isCurrent()) closeOpening();
  }

  /** Also from a send that began before Discovery changed, as long as it is still this opening. */
  function closeOpening() {
    const shown = opening.stillHere();
    opening.close();
    currentContext.current.active = false;
    resetSearch();
    setThreads([]);
    if (shown) onClose();
  }

  useLayoutEffect(() => {
    currentContext.current = context;
    context.active = visible;
    // Only Discovery changed while a share is on its way: the sheet waits for the answer with its choice intact.
    if (opening.isSending()) {
      setUserResults([]);
      setSearchingUsers(false);
      findPeople(threadSearch); // who may be found can have changed
    } else {
      resetSearch();
      setCaption('');
      setThreads([]); setMissing(null);
      setLoadingThreads(visible);
    }
    if (visible) void loadThreads();
    return () => {
      threadLoads.current++;
      context.active = false;
      scheduler.cancel();
    };
  }, [context]);

  async function loadThreads() {
    const request = ++threadLoads.current;
    const isCurrentLoad = () => isCurrent() && request === threadLoads.current;
    const res = await getMyThreads().catch(() => null);
    if (!isCurrentLoad()) return;
    if (res?.ok && Array.isArray(res.data?.threads)) {
      const listed = res.data.threads; // all of them: the search below looks only here
      setThreads(listed);
      setMissing(res.data.degraded?.length ? 'some' : null);
      // The chosen one can be gone since.
      setSelectedId((id) => (listed.some((thread) => thread.id === id) ? id : null));
    } else setMissing((was) => was ?? 'all');
    setLoadingThreads(false);
  }

  function handleSearchChange(text: string) {
    // A new search would unlock Send while the first message is still on its way.
    if (!isCurrent() || sendingRef.current) return;
    resetSearch();
    setThreadSearch(text);
    findPeople(text);
  }

  function findPeople(text: string) {
    if (!text.trim()) return;
    setSearchingUsers(true);
    setUserSearchFailed(false);
    scheduler.schedule(async (request) => {
      const isCurrentRequest = () => isCurrent() && request.isCurrent();
      if (!isCurrentRequest()) return;
      try {
        const res = await searchUsers(text.trim(), 10, { ...request, isCurrent: isCurrentRequest, scope: context.scope });
        if (!isCurrentRequest()) return;
        if (res.ok && res.data) {
          setUserResults(res.data);
        } else {
          setUserResults([]);
          setUserSearchFailed(true);
        }
      } catch {
        if (isCurrentRequest()) {
          setUserResults([]);
          setUserSearchFailed(true);
        }
      } finally {
        if (isCurrentRequest()) setSearchingUsers(false);
      }
    }, 350);
  }

  function selectThread(thread: ThreadSummary) {
    if (!isCurrentAction() || sendingRef.current || !threads.includes(thread) || selectedId === thread.id) return;
    actionVersionRef.current++;
    setSelectedId(thread.id);
  }

  /** An encrypted chat gets the place as an encrypted link: the server refuses a card there, and would have read it by then. */
  const forChat = (encrypted: boolean | undefined, payload: DiscoverySharePayload & { caption?: string }) => ({
    encrypted,
    encryptedText: () => encryptedShareText(chatShareRef(payload), payload.title, payload.caption),
  });

  async function handleUserResultPress(user: TravelerSearchResult) {
    if (!item || !isCurrentAction() || sendingRef.current || !userResults.includes(user)) return;
    sendingRef.current = true;
    setSending(true);
    const endSend = opening.beginSend();
    try {
      const threadRes = await openDirectThread(user.id);
      if (!isCurrentAction()) {
        if (opening.notClosed()) showAlert('Could not send', 'Nothing was sent. Please try again.');
        return;
      }
      if (!threadRes.ok || !threadRes.data) {
        showAlert('Could not send', chatNotOpened(threadRes, { inList: hasListedChat(threads, user.id) }));
        return;
      }
      const threadId = threadRes.data.threadId;
      const payload = {
        sourceId: item.sourceId,
        sourceType: item.sourceType,
        title: item.title,
        category: item.category,
        city: item.city,
        blurb: item.blurb,
        imageUrl: item.imageUrl,
        priceLevel: item.priceLevel,
        caption: caption.trim() || undefined,
      };
      const sent = await sendSharedCard(threadId, JSON.stringify(payload), { msgType: 'system', subtype: 'discovery_card' }, forChat(undefined, payload)); // the list may be from before this chat was encrypted
      const here = opening.notClosed();
      if (here && (sent.state === 'sent' || sent.state === 'waiting')) closeOpening();
      if (sent.state !== 'sent') tellNotSent(sent, threadId); // also after the sheet was closed
      else if (here) showAlert('Sent!', 'Discovery place shared to your chat.');
    } catch {
      if (opening.notClosed()) showAlert('Could not send', 'Something went wrong. Please try again.');
    } finally {
      if (endSend()) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  }

  // Filter threads by search text (name or handle of members)
  const filteredThreads = threadSearch.trim()
    ? threads.filter((thread) => {
        const q = threadSearch.toLowerCase();
        if (thread.title?.toLowerCase().includes(q)) return true;
        return thread.otherMembers.some(
          (m) =>
            m.name?.toLowerCase().includes(q) ||
            m.handle?.toLowerCase().includes(q),
        );
      })
    : threads;

  const isSearchActive = threadSearch.trim().length > 0;
  // BUG CC/CD fix: defer navigation until after the sheet close animation.
  const startNew = () => closeThenNavigate(handleClose, '/(tabs)/messages');

  async function handleSend() {
    const thread = threads.find(({ id }) => id === selectedId);
    if (!selectedId || !item || !isCurrentAction() || sendingRef.current || !thread) return;
    sendingRef.current = true;
    setSending(true);
    const endSend = opening.beginSend();
    try {
      const payload = {
        sourceId: item.sourceId,
        sourceType: item.sourceType,
        title: item.title,
        category: item.category,
        city: item.city,
        blurb: item.blurb,
        imageUrl: item.imageUrl,
        priceLevel: item.priceLevel,
        caption: caption.trim() || undefined,
      };
      const sent = await sendSharedCard(selectedId, JSON.stringify(payload), { msgType: 'system', subtype: 'discovery_card' }, forChat(listedEncryption(thread), payload));
      const here = opening.notClosed();
      if (here && (sent.state === 'sent' || sent.state === 'waiting')) closeOpening();
      if (sent.state !== 'sent') tellNotSent(sent, selectedId); // also after the sheet was closed
      else if (here) showAlert('Sent!', 'Discovery place shared to your chat.');
    } catch {
      if (opening.notClosed()) showAlert('Could not send', 'Something went wrong. Please try again.');
    } finally {
      if (endSend()) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={handleClose}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
      <DraftDismiss accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={handleClose} />
      <View style={[sheetLook.page, s.sheet]}>
        <SheetHandle />
        <SheetHeader title="Share to Telegraph" onClose={handleClose} closeLabel="Close share sheet" />

        {item && <SharedTicket item={item} />}

        <SearchPeople value={threadSearch} onChangeText={handleSearchChange} editable={!sending} />

        {missing && !loadingThreads && <ChatsNotLoaded text={missing === 'all' && !threads.length ? 'Your chats could not be loaded.' : undefined} onRetry={() => { setLoadingThreads(true); void loadThreads(); }} />}
        {loadingThreads ? (
          <>
            {!isSearchActive && <NewTelegraphRow onPress={startNew} />}
            <FacesLoading />
          </>
        ) : !isSearchActive ? (
          filteredThreads.length === 0 ? (
            <>
              <NewTelegraphRow onPress={startNew} />
              {missing ? null : <SheetMessage icon={MessageCircle} title="No existing chats yet." />}
            </>
          ) : <ChatFaces threads={filteredThreads} selectedId={selectedId} onSelect={selectThread} onNew={startNew} />
        ) : filteredThreads.length === 0 && !searchingUsers && !userSearchFailed && userResults.length === 0 ? (
          <SheetMessage icon={SearchX} title={missing ? `No people found for "${threadSearch}". Not all of your chats could be searched.` : `No results for "${threadSearch}".`} />
        ) : (
          // Search active — threads first, then People section below
          <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {filteredThreads.length > 0 && <FoundChats threads={filteredThreads} selectedId={selectedId} onSelect={selectThread} />}
            <SheetLabel>People</SheetLabel>
            {searchingUsers ? (
              <SheetSkeleton rows={3} face={56} label="Searching people" />
            ) : userSearchFailed ? (
              <SheetMessage icon={WifiOff} failed title="We couldn't search people just now." action={{ label: 'Try again', accessibilityLabel: 'Retry', onPress: () => handleSearchChange(threadSearch) }} />
            ) : userResults.length > 0 ? (
              userResults.map((user) => <FoundPerson key={user.id} user={user} onPress={() => handleUserResultPress(user)} />)
            ) : (
              <Text style={s.nobody}>No people found.</Text>
            )}
          </ScrollView>
        )}

        <ShareNote value={caption} onChangeText={setCaption} />

        <SheetFoot>
          <SheetButton
            icon={Send}
            label="Send"
            onPress={handleSend}
            busy={sending}
            disabled={!selectedId || sending}
          />
        </SheetFoot>
        <SheetEnd />
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  ticket: { flexDirection: 'row', overflow: 'hidden', marginHorizontal: SHEET_PAD, marginBottom: space.md, borderRadius: corner.ticket, backgroundColor: brand.tint },
  photo: { width: 84, height: 84, margin: 10, marginRight: 0, borderRadius: 14 },
  ticketWords: { flex: 1, justifyContent: 'center', gap: 3, paddingVertical: 14, paddingRight: 18 },
  ticketAlone: { paddingLeft: 18 },
  ticketTitle: { fontSize: 19, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  ticketPrint: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1, color: brand.ink },
  nobody: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: SHEET_PAD, paddingBottom: space.lg },
});
