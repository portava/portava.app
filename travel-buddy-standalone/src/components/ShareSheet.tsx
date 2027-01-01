/**
 * ShareSheet — share options for a post.
 *
 * Targets and how they're recorded:
 *   Share Post   → native OS share sheet        → target='external'
 *   Copy Link    → copies URL only              → target='copy_link'
 *   Send in a chat → real recipient picker; sends the post as a post_card
 *                    system message into the chosen Telegraph thread.
 *                    target derived from thread type:
 *                      direct → 'dm', trip → 'trip_crew', circle → 'circle'
 *
 * Chats carry a reference and the sender's caption. The recipient resolves current
 * content, media and attribution. Encrypted conversations send an encrypted permalink.
 *
 * The parent (PostEngagementBar) calls recordShare(postId, target) via
 * onShareSuccess so the correct target is always persisted.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { showAlert } from '../lib/showAlert.ts';
import {
  View,
  Text,
  Share,
  StyleSheet,
  Platform,
  Alert,
  ScrollView,
  ToastAndroid,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import {
  BookHeart,
  Link,
  MessageCircle,
  Repeat2,
  SearchX,
  Send,
  Sparkles,
  WifiOff,
} from 'lucide-react-native';
import { PortavaShareIcon } from './icons/PortavaShareIcon.tsx';
import { closeThenNavigate, closeThenRun } from '../lib/deferredNavigate.ts'; import { primaryIdentityText, handleUnderName } from '../lib/displayIdentity.ts';
import { canonicalUrl, canonicalOrigin } from '../constants/canonicalUrl.ts'; import { withLink } from '../lib/shareLink.ts';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { PortavaSheet } from './ui/PortavaSheet.tsx';
import { ActionShareIcon } from './ui/ActionRowIcon.tsx';
import { SHEET_PAD, SheetButton, SheetFoot, SheetHeader, SheetLabel, SheetMessage, SheetRow, SheetSkeleton } from './ui/SheetParts.tsx';
import { ChatFaces, FacesLoading, FoundChats, FoundPerson, NewTelegraphRow, SearchPeople, ShareNote } from './share/ShareFaces.tsx';
import { getMyThreads, openDirectThread } from '../services/messaging.ts'; import { ChatsNotLoaded } from './ChatsNotLoaded.tsx';
import type { ThreadSummary } from '../services/messaging.ts';
import { chatIsEncrypted, sendSharedCard, sendSharedReference, CHAT_NOT_CHECKED, type SharedCardSend } from '../features/telegraph/sharing/sendSharedCard.ts';
import { capturePostShare } from '../services/posts.ts';
import { canonicalMediaLink } from '../features/telegraph/sharing/canonicalMediaLink.ts';
import { searchUsers } from '../services/follows.ts';
import type { TravelerSearchResult } from '../services/follows.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { createInputRequestScheduler } from '../platform/input-assistance/services/inputRequestScheduler.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts'; import { captureSameLogin, currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import { tellAlreadyThere, tellNotSent } from '../features/telegraph/sharing/tellNotSent.ts'; import { useShareOpening } from '../features/telegraph/sharing/useShareOpening.ts';
import { chatNotOpened, hasListedChat } from '../features/telegraph/sharing/chatNotOpened.ts'; import { listedEncryption } from '../features/telegraph/sharing/listedEncryption.ts';
import { PostSaveDestinationPanel } from './PostSaveDestinationPanel.tsx';
import { PostSharePreview } from './PostReferenceCard.tsx';

export type ShareTarget = 'external' | 'copy_link' | 'dm' | 'group_chat' | 'trip_crew' | 'circle';

interface CommonProps {
  visible: boolean;
  onClose: () => void;
  onShareSuccess?: (target: ShareTarget) => void;
  /**
   * When set (the media action rail's Share through Telegraph, census-media
   * §21), the in-app send writes a Telegraph §5 object REFERENCE into the
   * chosen thread via POST /threads/:id/share — the server resolves the post
   * for each reader at read time, so a later privacy change or deletion is
   * honoured — instead of the post_card snapshot. Unset: unchanged behaviour.
   */
  telegraphObject?: { objectType: 'POST' | 'MEDIA'; objectId: string } | null;
}
type Props = CommonProps & (
  | { postId: string; canonicalLink?: never }
  | { postId?: never; canonicalLink: { url: string; title: string } }
);

/** By the link of an item: when its share sheet came up last, wherever that was. What was pressed in it before ends with that. */
const lastShown = new Map<string | null, object>();

function postPermalink(postId: string): string {
  return canonicalUrl(`/posts/${postId}`);
}

function targetForThread(threadType: ThreadSummary['threadType']): ShareTarget {
  if (threadType === 'trip') return 'trip_crew';
  if (threadType === 'circle') return 'circle';
  if (threadType === 'group') return 'group_chat';
  return 'dm';
}

export function ShareSheet({ visible, postId = '', canonicalLink, onClose, onShareSuccess, telegraphObject }: Props) {
  const linkOnly = canonicalLink !== undefined;
  const shareTitle = canonicalLink?.title ?? 'Share Post';
  const shareUrl = useMemo(() => {
    if (!canonicalLink) return postPermalink(postId);
    try {
      const url = new URL(canonicalLink.url);
      return url.origin === new URL(canonicalOrigin()).origin && !url.username && !url.password ? url.toString() : null;
    } catch { return null; }
  }, [postId, canonicalLink?.url]);
  const [mode, setMode] = useState<'menu' | 'picker' | 'memory' | 'highlight'>('menu');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [threadsFailed, setThreadsFailed] = useState(false); const [someMissing, setSomeMissing] = useState(false); // the server left chats out
  const threadLoadVersion = useRef(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);

  // Thread search
  const [threadSearch, setThreadSearch] = useState('');
  const [userResults, setUserResults] = useState<TravelerSearchResult[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [userSearchFailed, setUserSearchFailed] = useState(false);
  const accountEpoch = useInputAccountEpoch();
  const item = useMemo(() => ({ postId, url: canonicalLink?.url, type: telegraphObject?.objectType, id: telegraphObject?.objectId }),
    [postId, canonicalLink?.url, telegraphObject?.objectType, telegraphObject?.objectId]);
  const context = useMemo(() => ({ active: false, item, scope: currentDiscoveryScope() }), [visible, accountEpoch, item]);
  const account = currentAccountKey(); const opening = useShareOpening(visible, item), lastOpening = useRef(opening.id); const currentContext = useRef(context);
  const scheduler = useMemo(createInputRequestScheduler, []);
  const pickerVersionRef = useRef(0);
  const pickerVersion = pickerVersionRef.current;
  const pickerActive = useRef(false);
  const actionVersionRef = useRef(0);
  const actionVersion = actionVersionRef.current;
  const sendingRef = useRef(false);
  const nativeSharePending = useRef<(() => void) | null>(null);
  // An unfollow builds the page anew and takes the sheet out while it goes down. The phone then never reports that it is gone.
  useEffect(() => () => {
    const pending = nativeSharePending.current;
    nativeSharePending.current = null;
    if (pending) closeThenRun(() => {}, pending);
  }, []);
  const isCurrent = () => context.active && currentContext.current === context && isCurrentDiscoveryScope(context.scope);
  const isCurrentPicker = () => isCurrent() && pickerActive.current && pickerVersion === pickerVersionRef.current;
  const isCurrentAction = () => isCurrentPicker() && actionVersion === actionVersionRef.current;

  useLayoutEffect(() => {
    if (visible) lastShown.set(shareUrl, {});
  }, [context]);

  function prepareShare() {
    const shown = lastShown.get(shareUrl);
    const link = linkOnly ? canonicalMediaLink(shareUrl) : null;
    const source = linkOnly ? (link?.objectType === 'POST' ? link.objectId : null) : postId;
    const reference = telegraphObject?.objectType === 'POST' ? telegraphObject.objectId : null;
    const conflict = !!reference && source !== reference;
    const capture = () => (source && !conflict ? capturePostShare(source) : null);
    let scope = context.scope, permission = capture();
    const sameLogin = captureSameLogin();
    /** Neither this item's sheet came up again nor another login, also when the page with the sheet was built anew meanwhile.
     * A sheet that was given another item ends it too. */
    const here = () => lastShown.get(shareUrl) === shown && currentContext.current.item === item && sameLogin();
    const current = () => here() && isCurrentDiscoveryScope(scope) && (!permission || permission.isCurrent());
    const allowed = async (repost: boolean) => {
      if (!current() || conflict) return false;
      if (!source) return linkOnly;
      return !!permission && await permission.check(repost) && current();
    };
    /** For a row of the menu. An unfollow, block or mute answered meanwhile makes the answer stale: the server is asked once more. */
    const allowedNow = async (repost: boolean) => {
      if (await allowed(repost)) return true;
      if (current() || !here()) return false;
      scope = currentDiscoveryScope(); permission = capture();
      return allowed(repost);
    };
    return {current, allowed, here, allowedNow};
  }

  function shareUnavailable() {
    showAlert(UNAVAILABLE.title, UNAVAILABLE.message);
  }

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
    pickerActive.current = false;
    pickerVersionRef.current++;
    resetSearch();
    setThreads([]);
    if (shown) onClose();
  }

  function closePicker() {
    if (!isCurrentPicker() || sendingRef.current) return;
    pickerActive.current = false;
    pickerVersionRef.current++;
    resetSearch();
    setThreads([]);
    setLoadingThreads(false);
    setThreadsFailed(false);
    setMode('menu');
  }

  useLayoutEffect(() => {
    currentContext.current = context;
    context.active = visible;
    const sameOpening = lastOpening.current === opening.id;
    lastOpening.current = opening.id;
    // Only Discovery changed. While a share is on its way the sheet waits for the answer with its choice intact, and the
    // form of a save keeps its words.
    if (opening.isSending() || (sameOpening && (mode === 'memory' || mode === 'highlight'))) {
      setUserResults([]);
      setSearchingUsers(false);
      findPeople(threadSearch); // who may be found can have changed
      if (loadingThreads) void loadThreads();
    } else {
      pickerActive.current = false;
      pickerVersionRef.current++;
      resetSearch();
      setMode('menu');
      setCaption('');
      setThreads([]);
      setLoadingThreads(false);
      setThreadsFailed(false);
      if (visible) nativeSharePending.current = null;
    }
    return () => {
      context.active = false;
      scheduler.cancel();
    };
  }, [context]);

  function openPicker() {
    if (!isCurrent() || pickerActive.current) return;
    pickerActive.current = true;
    const version = ++pickerVersionRef.current;
    resetSearch();
    setMode('picker');
    setThreads([]); setSomeMissing(false);
    void loadThreads(version);
  }

  async function loadThreads(version = pickerVersionRef.current) {
    if (!isCurrent() || !pickerActive.current || version !== pickerVersionRef.current) return;
    const request = ++threadLoadVersion.current;
    const isCurrentHydration = () => isCurrent() && pickerActive.current && version === pickerVersionRef.current && request === threadLoadVersion.current;
    setLoadingThreads(true);
    setThreadsFailed(false);
    try {
      const res = await getMyThreads();
      if (!isCurrentHydration()) return;
      const listed = res.ok && Array.isArray(res.data?.threads) ? res.data.threads : null; if (!listed) { setThreadsFailed(true); return; }
      setThreads(listed); setSomeMissing(!!res.data?.degraded?.length); setSelectedId((id) => (listed.some((thread) => thread.id === id) ? id : null));
    } catch {
      if (isCurrentHydration()) setThreadsFailed(true);
    } finally {
      if (isCurrentHydration()) setLoadingThreads(false);
    }
  }

  function handleSearchChange(text: string) {
    // A new search would unlock Send while the first message is still on its way.
    if (!isCurrentPicker() || sendingRef.current) return;
    resetSearch();
    setThreadSearch(text);
    findPeople(text);
  }

  function findPeople(text: string) {
    const query = text.trim().replace(/^@/, '').trim();
    if (!query) return;
    setSearchingUsers(true);
    setUserSearchFailed(false);
    scheduler.schedule(async (request) => {
      const isCurrentRequest = () => isCurrentPicker() && request.isCurrent();
      if (!isCurrentRequest()) return;
      try {
        const res = await searchUsers(query, 10, { ...request, isCurrent: isCurrentRequest, scope: context.scope });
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

  /** Search and Back are locked during a send, so while the sheet is open nothing the person did explains the stop: a mute elsewhere, or a sign-in that could not be renewed. */
  function stoppedBeforeSending() {
    if (opening.notClosed()) showAlert('Could not send', 'Nothing was sent. Please try again.');
  }

  async function sendToChat(threadId: string, knownEncryption: boolean | undefined, source: ReturnType<typeof prepareShare>): Promise<SharedCardSend> {
    // Closing the sheet before anything went out takes the share back; nothing more is said then.
    let why: SharedCardSend = CHAT_NOT_CHECKED; const encrypted = await chatIsEncrypted(threadId, knownEncryption, (words) => { why = words; });
    if (!isCurrentAction() || !shareUrl) { stoppedBeforeSending(); return { state: 'ended' }; }
    if (encrypted === null) return why;
    const allowed = await source.allowed(false); if (!isCurrentAction() || !source.current()) { stoppedBeforeSending(); return { state: 'ended' }; }
    if (!allowed) return { state: 'failed', ...UNAVAILABLE };
    const note = caption.trim(); const link = [note, shareUrl].filter(Boolean).join('\n');
    if (encrypted) return sendSharedCard(threadId, link, {}, { encrypted });
    const reference = telegraphObject ?? (linkOnly ? canonicalMediaLink(shareUrl) : null);
    if (reference) return sendSharedReference(threadId, reference, note || null, opening.attempts);
    if (linkOnly) return sendSharedCard(threadId, link, {}, { encrypted });
    // Legacy readers understand post_card. Only the reference and sender's note belong in history.
    return sendSharedCard(threadId, JSON.stringify({postId, caption: note || undefined}), {msgType: 'system', subtype: 'post_card'}, { encrypted });
  }

  async function handleUserResultPress(user: TravelerSearchResult) {
    if (!isCurrentAction() || sendingRef.current || !userResults.includes(user) || !shareUrl) return;
    sendingRef.current = true;
    setSending(true);
    const endSend = opening.beginSend();
    try {
      const source = prepareShare();
      // Opening a direct chat can create it. Check before creation and again
      // at send time in case the audience changes while the room opens.
      if (!await source.allowed(false)) {
        if (isCurrentAction() && source.current()) shareUnavailable(); else stoppedBeforeSending();
        return;
      }
      if (!isCurrentAction() || !source.current()) { stoppedBeforeSending(); return; }
      const threadRes = await openDirectThread(user.id);
      if (!isCurrentAction() || !source.current()) { stoppedBeforeSending(); return; }
      if (!threadRes.ok || !threadRes.data) {
        showAlert('Could not send', chatNotOpened(threadRes, { inList: hasListedChat(threads, user.id) }));
        return;
      }
      const threadId = threadRes.data.threadId;
      const msgRes = await sendToChat(threadId, undefined, source); // the list may be from before this chat was encrypted
      const here = opening.notClosed();
      if (here && msgRes.state === 'sent') {
        onShareSuccess?.('dm');
        closeOpening();
        if (!msgRes.earlier) showAlert('Sent!', linkOnly ? 'Link shared to your chat.' : 'Post shared to your chat.');
      } else if (here && msgRes.state === 'waiting') closeOpening();
      if (msgRes.state !== 'sent') tellNotSent(msgRes, threadId); else if (msgRes.earlier) tellAlreadyThere(msgRes.earlier); // also after the sheet was closed
    } catch {
      if (opening.notClosed()) showAlert('Could not send', 'Something went wrong. Please try again.');
    } finally {
      if (endSend()) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  }

  async function handleNativeShare() {
    if (!isCurrent() || !shareUrl) return;
    const source = prepareShare();
    const present = async () => {
      if (!await source.allowedNow(false)) {
        if (source.here()) shareUnavailable();
        return;
      }
      // The pages behind are not held for so long: an iPhone says nothing when an app was chosen in its sheet and left again.
      try {
        const result = await Share.share(withLink(linkOnly ? '' : 'Check out this post on Rumazi!', shareUrl));
        if (source.here() && result.action === Share.sharedAction) onShareSuccess?.('external');
      } catch {
        if (source.here()) showAlert('Could not open sharing', 'Please try again, or use Copy Link.');
      }
    };
    // UIKit cannot present a second controller while this sheet is dismissing.
    // Use the actual native dismissal event, rather than guessing an animation delay.
    if (Platform.OS === 'ios') nativeSharePending.current = () => { void present(); };
    handleClose();
    if (Platform.OS !== 'ios') void present();
  }

  function handleDismiss() {
    const present = nativeSharePending.current;
    nativeSharePending.current = null;
    present?.();
  }

  function openProfileComposer() {
    if (!isCurrent() || linkOnly) return;
    const source = prepareShare();
    const navigate = async () => {
      if (!await source.allowedNow(true)) {
        if (source.here()) shareUnavailable();
        return;
      }
      router.push({ pathname: '/create', params: { sharePostId: postId } });
    };
    if (Platform.OS === 'ios') nativeSharePending.current = navigate;
    handleClose();
    if (Platform.OS !== 'ios') navigate();
  }

  async function handleCopyLink() {
    if (!isCurrent() || !shareUrl) return;
    const source = prepareShare();
    handleClose();
    if (!await source.allowedNow(false)) {
      if (source.here()) shareUnavailable();
      return;
    }
    try {
      await Clipboard.setStringAsync(shareUrl);
      if (!source.here()) return;
      onShareSuccess?.('copy_link');
      if (Platform.OS === 'android') {
        ToastAndroid.show('Link copied', ToastAndroid.SHORT);
      } else {
        showAlert('Copied', linkOnly ? 'Link copied to clipboard.' : 'Post link copied to clipboard.');
      }
    } catch (_) {
      if (source.here()) showAlert('Error', 'Could not copy link. Please try again.');
    }
  }

  async function handleSend() {
    if (!selectedId || !isCurrentAction() || sendingRef.current || !shareUrl) return;
    const thread = threads.find((t) => t.id === selectedId);
    if (!thread) return;
    sendingRef.current = true;
    setSending(true);
    const endSend = opening.beginSend();
    try {
      const source = prepareShare();
      const res = await sendToChat(selectedId, listedEncryption(thread), source);
      const here = opening.notClosed();
      if (here && res.state === 'sent') {
        onShareSuccess?.(targetForThread(thread.threadType));
        closeOpening();
        if (!res.earlier) showAlert('Sent!', linkOnly ? 'Link shared to your chat.' : 'Post shared to your chat.');
      } else if (here && res.state === 'waiting') closeOpening();
      if (res.state !== 'sent') tellNotSent(res, selectedId); else if (res.earlier) tellAlreadyThere(res.earlier); // also after the sheet was closed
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
    <PortavaSheet
      visible={visible} dirty={caption.trim() ? true : undefined}
      onClose={handleClose}
      onDismiss={handleDismiss}
      avoidKeyboard={mode !== 'menu'}
      accessibilityLabel={linkOnly ? shareTitle : 'Share post'}
      closeAccessibilityLabel="Close share sheet"
      testID="share-sheet"
    >
        {(mode === 'memory' || mode === 'highlight') && !linkOnly ? <PostSaveDestinationPanel
          key={`${account}:${postId}:${mode}`}
          postId={postId}
          destination={mode}
          active={visible && opening.stillHere()}
          onCancel={() => { if (isCurrent()) setMode('menu'); }}
          onSaved={(result) => {
            if (currentAccountKey() !== account) return;
            const destination = mode === 'memory' ? 'Memory' : 'Highlight';
            const sameLogin = captureSameLogin();
            const confirm = () => {
              if (!sameLogin()) return;
              if (result.memoryId) {
                Alert.alert('Saved', 'Added to your Memory.', [
                  { text: 'Done', style: 'cancel' },
                  { text: 'Open Memory', onPress: () => {
                    if (sameLogin()) router.push(`/memory/${result.memoryId}` as never);
                  } },
                ]);
              } else showAlert('Saved', `Added to your ${destination}.`);
            };
            // Told also when the sheet was closed or taken out meanwhile.
            const waits = Platform.OS === 'ios' && opening.stillHere();
            if (waits) nativeSharePending.current = confirm;
            if (opening.stillHere()) closeOpening();
            if (!waits) confirm();
          }}
        /> : mode === 'menu' ? (
          <>
            <SheetHeader title={shareTitle} onClose={handleClose} />

            <ScrollView
              style={s.scroll}
              showsVerticalScrollIndicator={false}
              bounces={false}
            >
              {/* What the people it goes to will see: the server's own answer, not a copy of this page. */}
              {!linkOnly && <View style={s.postcard}><PostSharePreview postcard target={{ legacyPostId: postId }} active={visible} /></View>}

              {shareUrl === null ? <Text style={s.unavailable}>This link is unavailable.</Text> : <SheetRow
                mark={<View style={s.mark}><ActionShareIcon color={brand.ink} /></View>}
                label={linkOnly ? 'Share Link' : 'Share Post'}
                sub="Open share menu"
                onPress={handleNativeShare}
              />}

              <SheetRow
                icon={Link}
                label="Copy Link"
                sub={linkOnly ? 'Copy the link' : 'Share the post URL'}
                onPress={handleCopyLink}
              />

              {!linkOnly && <SheetLabel>Share in app</SheetLabel>}

              {!linkOnly && <SheetRow
                icon={Repeat2}
                label="Share to my profile"
                sub="Repost with your own note and audience"
                onPress={openProfileComposer}
              />}

              {!linkOnly && <SheetRow
                icon={BookHeart}
                label="Add to Memories"
                sub="Choose a Memory or create one"
                onPress={() => { if (isCurrent()) setMode('memory'); }}
              />}
              {!linkOnly && <SheetRow
                icon={Sparkles}
                label="Add to Highlights"
                sub="Choose who can see it"
                onPress={() => { if (isCurrent()) setMode('highlight'); }}
              />}
            </ScrollView>

            <SheetFoot>
              <SheetButton
                icon={MessageCircle}
                label="Send in a chat"
                accessibilityHint={linkOnly ? 'Send the link to a Telegraph chat, trip crew, or circle' : 'Send this post to a Telegraph chat, trip crew, or circle'}
                onPress={openPicker}
              />
            </SheetFoot>
          </>
        ) : (
          <>
            <SheetHeader title="Send to" onBack={closePicker} onClose={handleClose} />

            <SearchPeople value={threadSearch} onChangeText={handleSearchChange} editable={!sending} />

            {someMissing && !loadingThreads && <ChatsNotLoaded onRetry={() => { void loadThreads(); }} />}
            {threadsFailed && !someMissing && (
              <SheetMessage icon={WifiOff} failed title="Couldn't load your chats." action={{ label: 'Try again', accessibilityLabel: 'Retry loading chats', onPress: () => { void loadThreads(); } }} />
            )}

            {(() => {
              const query = threadSearch.trim().replace(/^@/, '').trim().toLowerCase();
              const isSearchActive = query.length > 0;
              const filteredThreads = isSearchActive
                ? threads.filter((thread) => {
                    const q = query;
                    if (thread.title?.toLowerCase().includes(q)) return true;
                    return thread.otherMembers.some(
                      (m) =>
                        m.name?.toLowerCase().includes(q) ||
                        m.handle?.toLowerCase().includes(q),
                    );
                  })
                : threads;
              // BUG CC/CD fix: defer navigation until after the sheet close animation.
              const startNew = () => closeThenNavigate(handleClose, '/(tabs)/messages');
              if (loadingThreads) return <>{!threadSearch.trim() && <NewTelegraphRow onPress={startNew} />}<FacesLoading /></>;

              if (!isSearchActive) {
                if (filteredThreads.length === 0) {
                  return (
                    <>
                      {!threadSearch.trim() && <NewTelegraphRow onPress={startNew} />}
                      {threadsFailed || someMissing ? null : <SheetMessage icon={MessageCircle} title="No existing chats yet." />}
                    </>
                  );
                }
                return <ChatFaces threads={filteredThreads} selectedId={selectedId} onSelect={selectThread} onNew={startNew} named />;
              }

              // Search active — show threads and user results together
              const noneFound = filteredThreads.length === 0 && !searchingUsers && !userSearchFailed && userResults.length === 0;
              if (noneFound) {
                return (
                  <SheetMessage
                    icon={SearchX}
                    title={someMissing || threadsFailed ? `No people found for "${threadSearch.trim()}". Not all of your chats could be searched.` : `No people or chats found for "${threadSearch.trim()}".`}
                    text="Try another name or @username. Your own account is not included."
                  />
                );
              }

              return (
                <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                  {filteredThreads.length > 0 && <FoundChats threads={filteredThreads} selectedId={selectedId} onSelect={selectThread} named />}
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
              );
            })()}

            <ShareNote saved="" value={caption} onChangeText={setCaption} />

            <SheetFoot>
              <SheetButton
                icon={Send}
                label="Send"
                onPress={handleSend}
                busy={sending}
                disabled={!selectedId || sending || !shareUrl}
              />
            </SheetFoot>
          </>
        )}
    </PortavaSheet>
  );
}

const s = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  postcard: { paddingHorizontal: SHEET_PAD, paddingBottom: space.sm },
  mark: { width: 28, alignItems: 'center' },
  unavailable: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, paddingHorizontal: SHEET_PAD, paddingVertical: space.md },
  nobody: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: SHEET_PAD, paddingBottom: space.lg },
});

const UNAVAILABLE = { title: 'Sharing unavailable', message: 'This post could not be shared. Check your connection or reopen the post.' };
