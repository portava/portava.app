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
  TextInput,
  Pressable,
  Modal,
  FlatList,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { showAlert } from '../lib/showAlert.ts';
import { Avatar } from './ui/Avatar.tsx';
import {
  X,
  Compass,
  MapPin,
  MessageCircle,
  PlusCircle,
  Search,
} from 'lucide-react-native';
import { Send } from './icons/directional.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { color, space, radius, type as t, avatar, icon } from '../theme/tokens.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { getMyThreads, openDirectThread } from '../services/messaging.ts'; import { ChatsNotLoaded } from './ChatsNotLoaded.tsx';
import type { ThreadSummary } from '../services/messaging.ts';
import { sendSharedCard } from '../features/telegraph/sharing/sendSharedCard.ts'; import { tellNotSent } from '../features/telegraph/sharing/tellNotSent.ts'; import { encryptedShareText } from '../features/telegraph/sharing/encryptedShareText.ts'; import { chatShareRef } from '../features/telegraph/sharing/shareApi.ts'; import { useShareOpening } from '../features/telegraph/sharing/useShareOpening.ts';
import { chatNotOpened, hasListedChat } from '../features/telegraph/sharing/chatNotOpened.ts'; import { listedEncryption } from '../features/telegraph/sharing/listedEncryption.ts';
import { searchUsers } from '../services/follows.ts';
import type { TravelerSearchResult } from '../services/follows.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { createInputRequestScheduler } from '../platform/input-assistance/services/inputRequestScheduler.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts'; import { tr } from '../i18n/index.ts'; import { foundIn } from '../lib/foundIn.ts';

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

function ThreadRow({
  thread,
  selected,
  onPress,
}: {
  thread: ThreadSummary;
  selected: boolean;
  onPress: () => void;
}) {
  const isDirect = thread.threadType === 'direct' || thread.threadType === 'rent_buddy_booking';
  const other = thread.otherMembers[0];
  const displayName = thread.title ?? (isDirect && other ? other.name : tr('discovery.chat'));
  const avatarUrl = isDirect && other ? other.avatarUrl : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(selected) }}
      style={[s.threadRow, selected && s.threadRowSelected]} onPress={onPress}>
      <Avatar
        uri={avatarUrl}
        name={displayName}
        kind={thread.threadType === 'trip' ? 'trip' : thread.threadType === 'circle' ? 'circle' : 'person'}
        size={36}
        selected={selected}
      />
      <View style={{ flex: 1 }}>
        <Text style={[s.threadName, selected && s.threadNameSelected]} numberOfLines={1}>
          {displayName}
        </Text>
        <Text style={s.threadSub} numberOfLines={1}>
          {thread.threadType === 'trip' ? tr('discovery.tripChat') : thread.threadType === 'circle' ? tr('discovery.circle') : tr('discovery.directMessage')}
        </Text>
      </View>
      {selected && (
        <View style={s.checkBadge}>
          <Text style={s.checkText}>✓</Text>
        </View>
      )}
    </Pressable>
  );
}

function UserResultRow({
  user,
  onPress,
}: {
  user: TravelerSearchResult;
  onPress: () => void;
}) {
  const handle = user.username ? `@${user.username}` : null;
  const displayName = user.displayName ?? handle ?? tr('common.unknown');

  return (
    <Pressable style={s.threadRow} onPress={onPress}>
      <Avatar uri={user.avatarUrl} name={displayName} size={36} />
      <View style={{ flex: 1 }}>
        <Text style={s.threadName} numberOfLines={1}>{displayName}</Text>
        {handle ? <Text style={s.threadSub} numberOfLines={1}>{handle}</Text> : null}
      </View>
      <View style={s.startChatBadge}>
        <Text style={s.startChatText}>{tr('common.send')}</Text>
      </View>
    </Pressable>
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
    opening.close();
    currentContext.current.active = false;
    resetSearch();
    setThreads([]);
    onClose();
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
        if (opening.stillHere()) showAlert(tr('discovery.couldNotSend'), tr('discovery.nothingSentPleaseTryAgain'));
        return;
      }
      if (!threadRes.ok || !threadRes.data) {
        showAlert(tr('discovery.couldNotSend'), chatNotOpened(threadRes, { inList: hasListedChat(threads, user.id) }));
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
      const here = opening.stillHere();
      if (here && (sent.state === 'sent' || sent.state === 'waiting')) closeOpening();
      if (sent.state !== 'sent') tellNotSent(sent, threadId); // also after the sheet was closed
      else if (here) showAlert(tr('discovery.sent'), tr('discovery.discoveryPlaceSharedChat'));
    } catch {
      if (opening.stillHere()) showAlert(tr('discovery.couldNotSend'), tr('common.somethingWentWrongPleaseTryAgain'));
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
        const q = threadSearch;
        if (foundIn(q, thread.title)) return true;
        return thread.otherMembers.some(
          (m) =>
            foundIn(q, m.name,
              m.handle),
        );
      })
    : threads;

  const isSearchActive = threadSearch.trim().length > 0;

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
      const here = opening.stillHere();
      if (here && (sent.state === 'sent' || sent.state === 'waiting')) closeOpening();
      if (sent.state !== 'sent') tellNotSent(sent, selectedId); // also after the sheet was closed
      else if (here) showAlert(tr('discovery.sent'), tr('discovery.discoveryPlaceSharedChat'));
    } catch {
      if (opening.stillHere()) showAlert(tr('discovery.couldNotSend'), tr('common.somethingWentWrongPleaseTryAgain'));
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
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={handleClose} />
      <View style={s.sheet}>
        <View style={s.handle} />

        {/* Header */}
        <View style={s.header}>
          <View style={s.headerLeft}>
            <View style={s.compassBadge}>
              <Compass size={14} color={color.onInk} />
            </View>
            <Text style={s.title}>{tr('discovery.shareToTelegraph')}</Text>
          </View>
          <Pressable onPress={handleClose} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('discovery.closeShareSheet')}>
            <X size={18} color={color.mute} />
          </Pressable>
        </View>

        {/* Item preview */}
        {item && (
          <View style={s.preview}>
            <View style={s.previewChip}>
              <Text style={s.previewChipText}>{codeWords(item.category)}</Text>
            </View>
            <Text style={s.previewTitle} numberOfLines={1}>{item.title}</Text>
            <View style={s.previewLocRow}>
              <MapPin size={11} color={color.mute} />
              <Text style={s.previewLoc} numberOfLines={1}>{item.city}</Text>
            </View>
          </View>
        )}

        {/* Caption */}
        <TextInput
          style={s.captionInput}
          placeholder={tr('discovery.addANoteOptional2')}
          placeholderTextColor={color.faint}
          value={caption}
          onChangeText={setCaption}
          maxLength={200}
          multiline
        />

        {/* Thread list */}
        <Text style={s.sectionLabel}>{tr('discovery.chooseAChat')}</Text>

        {/* Search input */}
        <View style={s.searchRow}>
          <Search size={14} color={color.mute} style={{ flexShrink: 0 }} />
          <TextInput
            style={s.searchInput}
            placeholder={tr('discovery.searchChatsFindSomeone')}
            placeholderTextColor={color.faint}
            value={threadSearch}
            onChangeText={handleSearchChange}
            editable={!sending}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
          />
          {threadSearch.length > 0 && (
            <Pressable onPress={() => handleSearchChange('')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('discovery.clearSearch')}>
              <X size={13} color={color.mute} />
            </Pressable>
          )}
        </View>

        {/* New Telegraph option — shown when not actively searching */}
        {!isSearchActive && (
          <Pressable
            style={s.newThreadRow}
            onPress={() => {
              // BUG CC/CD fix: defer navigation until after the sheet close animation.
              closeThenNavigate(handleClose, '/(tabs)/messages');
            }}
          >
            <View style={s.newThreadIcon}>
              <PlusCircle size={16} color={color.signal} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.newThreadLabel}>{tr('discovery.newTelegraph')}</Text>
              <Text style={s.newThreadSub}>{tr('discovery.startANewConversation')}</Text>
            </View>
          </Pressable>
        )}

        {missing && !loadingThreads && <ChatsNotLoaded text={missing === 'all' && !threads.length ? tr('discovery.yourChatsCouldNotLoaded') : undefined} onRetry={() => { setLoadingThreads(true); void loadThreads(); }} />}
        {loadingThreads ? (
          <View style={s.loadingRow}>
            <ActivityIndicator size="small" color={color.signal} />
          </View>
        ) : !isSearchActive ? (
          filteredThreads.length === 0 ? missing ? null : (
            <View style={s.loadingRow}>
              <MessageCircle size={24} color={color.faint} />
              <Text style={s.emptyLabel}>{tr('discovery.noExistingChatsYet')}</Text>
            </View>
          ) : (
            <FlatList keyboardShouldPersistTaps="handled"
              data={filteredThreads}
              keyExtractor={(th) => th.id}
              style={s.list}
              renderItem={({ item: thread }) => (
                <ThreadRow
                  thread={thread}
                  selected={selectedId === thread.id}
                  onPress={() => selectThread(thread)}
                />
              )}
              ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: color.haze }} />}
            />
          )
        ) : filteredThreads.length === 0 && !searchingUsers && !userSearchFailed && userResults.length === 0 ? (
          <View style={s.loadingRow}>
            <MessageCircle size={24} color={color.faint} />
            <Text style={s.emptyLabel}>{missing ? tr('discovery.noPeopleFoundNotAllChatsCould', { threadSearch }) : tr('discovery.noResultsFor', { threadSearch })}</Text>
          </View>
        ) : (
          // Search active — threads first, then People section below
          <ScrollView style={s.list} keyboardShouldPersistTaps="handled">
            {filteredThreads.map((thread, i) => (
              <View key={thread.id}>
                <ThreadRow
                  thread={thread}
                  selected={selectedId === thread.id}
                  onPress={() => selectThread(thread)}
                />
                {i < filteredThreads.length - 1 && (
                  <View style={{ height: 1, backgroundColor: color.haze }} />
                )}
              </View>
            ))}
            {filteredThreads.length > 0 && (
              <View style={{ height: 1, backgroundColor: color.haze }} />
            )}
            <View style={s.peopleDividerRow}>
              <Text style={s.peopleDividerText}>{tr('discovery.people')}</Text>
            </View>
            {searchingUsers ? (
              <View style={s.loadingRow}>
                <ActivityIndicator size="small" color={color.signal} />
              </View>
            ) : userSearchFailed ? (<View style={s.loadingRow}><Text style={s.emptyLabel}>{tr('discovery.weCouldntSearchPeopleJustNow')}</Text><Pressable onPress={() => handleSearchChange(threadSearch)} accessibilityRole="button" accessibilityLabel={tr('common.retry')} hitSlop={8}><Text style={s.startChatText}>{tr('common.tryAgain')}</Text></Pressable></View>) : userResults.length > 0 ? (
              userResults.map((user, i) => (
                <View key={user.id}>
                  <UserResultRow user={user} onPress={() => handleUserResultPress(user)} />
                  {i < userResults.length - 1 && (
                    <View style={{ height: 1, backgroundColor: color.haze }} />
                  )}
                </View>
              ))
            ) : (
              <View style={s.loadingRow}>
                <MessageCircle size={20} color={color.faint} />
                <Text style={s.emptyLabel}>{tr('discovery.noPeopleFound')}</Text>
              </View>
            )}
          </ScrollView>
        )}

        {/* Send button */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('common.send')}
          accessibilityState={{ busy: Boolean(sending) }}
          style={[s.sendBtn, (!selectedId || sending) && s.sendBtnDisabled]}
          onPress={handleSend}
          disabled={!selectedId || sending}
        >
          {sending ? (
            <ActivityIndicator size="small" color={color.onInk} />
          ) : (
            <>
              <Send size={15} color={color.onInk} />
              <Text style={s.sendLabel}>{tr('common.send')}</Text>
            </>
          )}
        </Pressable>
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 40,
    paddingTop: space.sm,
    maxHeight: '85%',
  },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginBottom: space.md },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.md },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexShrink: 1 },
  compassBadge: { width: 28, height: 28, borderRadius: 8, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  title: { ...t.bodyStrong, color: color.ink, fontWeight: '700', fontSize: 16, flexShrink: 1 },

  preview: {
    backgroundColor: color.signal + '0A',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.signal + '30',
    padding: space.md,
    gap: 4,
    marginBottom: space.md,
  },
  previewChip: { alignSelf: 'flex-start', backgroundColor: color.signal + '22', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  previewChipText: { ...t.stamp, fontFamily: 'Courier', fontSize: 10, color: color.signal, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  previewTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  previewLocRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  previewLoc: { ...t.small, color: color.mute, fontSize: 11 },

  captionInput: {
    backgroundColor: color.paper,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    ...t.body,
    color: color.ink,
    minHeight: 42,
    maxHeight: 80,
    marginBottom: space.md,
  },

  sectionLabel: { ...t.stamp, fontFamily: 'Courier', fontSize: 10, color: color.mute, letterSpacing: 0.5, marginBottom: space.sm },

  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.paper,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    marginBottom: space.sm,
  },
  searchInput: {
    flex: 1,
    ...t.body, lineHeight: undefined, minHeight: 22,
    color: color.ink,
    fontSize: 14,
    padding: 0,
  },

  loadingRow: { alignItems: 'center', justifyContent: 'center', paddingVertical: space.xl, gap: space.sm },
  emptyLabel: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18 },

  list: { maxHeight: 220, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, marginBottom: space.md },
  threadRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: 12 },
  threadRowSelected: { backgroundColor: color.signal + '0A' },
  threadName: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  threadNameSelected: { color: color.signal },
  threadSub: { ...t.small, color: color.mute, fontSize: 11, marginTop: 1 },
  checkBadge: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  checkText: { fontSize: 12, color: color.onInk, fontWeight: '700' },

  startChatBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: color.signal + '15',
    borderWidth: 1,
    borderColor: color.signal + '40',
  },
  startChatText: { fontSize: 12, fontWeight: '700', color: color.signal },

  newThreadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.signal + '40',
    backgroundColor: color.signal + '07',
    marginBottom: space.sm,
  },
  newThreadIcon: {
    width: avatar.s36, height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    backgroundColor: color.signal + '15',
    alignItems: 'center',
    justifyContent: 'center',
  },
  newThreadLabel: { ...t.bodyStrong, color: color.signal, fontWeight: '700', fontSize: 14 },
  newThreadSub: { ...t.small, color: color.mute, fontSize: 11, marginTop: 1 },

  peopleDividerRow: {
    paddingHorizontal: space.md,
    paddingVertical: 6,
    backgroundColor: color.paper,
  },
  peopleDividerText: {
    fontSize: 10,
    fontFamily: 'Courier',
    fontWeight: '700',
    color: color.mute,
    letterSpacing: 0.5,
    textTransform: 'uppercase' as const,
  },

  sendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: 14,
    marginTop: space.sm,
  },
  sendBtnDisabled: { opacity: 0.45 },
  sendLabel: { ...t.bodyStrong, color: color.onInk, fontWeight: '700', fontSize: 15 },
});
