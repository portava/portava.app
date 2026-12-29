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
  Pressable,
  Share,
  StyleSheet,
  Platform,
  Alert,
  ScrollView,
  ToastAndroid,
  TextInput,
  Image,
  ActivityIndicator,
  FlatList,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import {
  Link,
  MessageCircle,
  Send,
  Globe,
  Users,
  PlusCircle,
  X,
  Search,
  Bookmark,
  Star,
} from 'lucide-react-native';
import { PortavaShareIcon } from './icons/PortavaShareIcon.tsx';
import { closeThenNavigate, closeThenRun } from '../lib/deferredNavigate.ts'; import { primaryIdentityText, handleUnderName } from '../lib/displayIdentity.ts';
import { canonicalUrl, canonicalOrigin } from '../constants/canonicalUrl.ts'; import { withLink } from '../lib/shareLink.ts';
import { color, space, radius, shadow, avatar, icon } from '../theme/tokens.ts';
import { PortavaSheet } from './ui/PortavaSheet.tsx'; import { DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { SectionHeader } from './ui/SectionHeader.tsx';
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
            <View style={s.header}>
              <Text style={s.title}>{shareTitle}</Text>
              <DraftDismiss onPress={handleClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
                <X size={20} color={color.ink} />
              </DraftDismiss>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              bounces={false}
              contentContainerStyle={s.scrollContent}
            >
              {shareUrl === null ? <Text style={s.emptyLabel}>This link is unavailable.</Text> : <ShareOption
                iconBg="#EEF1FF"
                icon={<PortavaShareIcon size={20} color="#4A6CF7" />}
                label={linkOnly ? 'Share Link' : 'Share Post'}
                sub="Open share menu"
                onPress={handleNativeShare}
              />}

              <ShareOption
                iconBg="#EDF7EE"
                icon={<Link size={20} color={color.success} />}
                label="Copy Link"
                sub={linkOnly ? 'Copy the link' : 'Share the post URL'}
                onPress={handleCopyLink}
              />

              <SectionHeader>Share in app</SectionHeader>

              {!linkOnly && <ShareOption
                iconBg="#EEF1FF"
                icon={<Globe size={20} color="#4A6CF7" />}
                label="Share to my profile"
                sub="Repost with your own note and audience"
                onPress={openProfileComposer}
              />}

              {!linkOnly && <ShareOption
                iconBg="#EDF7EE"
                icon={<Bookmark size={20} color={color.success} />}
                label="Add to Memories"
                sub="Choose a Memory or create one"
                onPress={() => { if (isCurrent()) setMode('memory'); }}
              />}
              {!linkOnly && <ShareOption
                iconBg="#FFF3EE"
                icon={<Star size={20} color="#F97316" />}
                label="Add to Highlights"
                sub="Choose who can see it"
                onPress={() => { if (isCurrent()) setMode('highlight'); }}
              />}

              <ShareOption
                iconBg="#FFF3EE"
                icon={<MessageCircle size={20} color="#F97316" />}
                label="Send in a chat"
                sub={linkOnly ? 'Send the link to a Telegraph chat, trip crew, or circle' : 'Send this post to a Telegraph chat, trip crew, or circle'}
                onPress={openPicker}
              />
            </ScrollView>

            <DraftDismiss accessibilityRole="button" style={s.cancel} onPress={handleClose}>
              <Text style={s.cancelText}>Cancel</Text>
            </DraftDismiss>
          </>
        ) : (
          <>
            <View style={s.header}>
              <Pressable accessibilityRole="button" onPress={closePicker} hitSlop={10}>
                <Text style={s.backText}>‹ Back</Text>
              </Pressable>
              <Text style={s.title}>Send to</Text>
              <DraftDismiss onPress={handleClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
                <X size={20} color={color.ink} />
              </DraftDismiss>
            </View>

            <DraftInput saved=""
              style={s.captionInput}
              accessibilityLabel="Note (optional)" placeholder="Add a note (optional)…"
              placeholderTextColor={color.mute}
              value={caption}
              onChangeText={setCaption}
              maxLength={200}
              multiline
            />

            <Text style={s.chooseLabel}>CHOOSE A CHAT OR PERSON</Text>

            {someMissing && !loadingThreads && <ChatsNotLoaded onRetry={() => { void loadThreads(); }} />}
            {threadsFailed && !someMissing && (
              <View style={s.loadingRow}>
                <Text style={s.emptyLabel}>Couldn't load your chats.</Text>
                <Pressable onPress={() => { void loadThreads(); }} accessibilityRole="button" accessibilityLabel="Retry loading chats" hitSlop={8}>
                  <Text style={s.startChatText}>Try again</Text>
                </Pressable>
              </View>
            )}

            {/* Search input */}
            <View style={s.searchRow}>
              <Search size={14} color={color.mute} style={{ flexShrink: 0 }} />
              <TextInput
                style={s.searchInput}
                accessibilityLabel="Search chats or find someone" placeholder="Search chats or find someone…"
                placeholderTextColor={color.mute}
                value={threadSearch}
                onChangeText={handleSearchChange}
                editable={!sending}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
              />
              {threadSearch.length > 0 && (
                <Pressable onPress={() => handleSearchChange('')} hitSlop={{ top: 16, right: 23, bottom: 16, left: 8 }} accessibilityRole="button" accessibilityLabel="Clear search">
                  <X size={13} color={color.mute} />
                </Pressable>
              )}
            </View>

            {/* New Telegraph — only when not in search mode */}
            {!threadSearch.trim() && (
              <DraftDismiss accessibilityRole="button"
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
                  <Text style={s.newThreadLabel}>New Telegraph</Text>
                  <Text style={s.newThreadSub}>Start a new conversation</Text>
                </View>
              </DraftDismiss>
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
              if (loadingThreads) {
                return (
                  <View style={s.loadingRow}>
                    <ActivityIndicator size="small" color={color.signal} />
                  </View>
                );
              }

              if (!isSearchActive) {
                if (filteredThreads.length === 0) {
                  if (threadsFailed || someMissing) return null;
                  return (
                    <View style={s.loadingRow}>
                      <MessageCircle size={24} color={color.mute} />
                      <Text style={s.emptyLabel}>No existing chats yet.</Text>
                    </View>
                  );
                }
                return (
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
                    ItemSeparatorComponent={() => (
                      <View style={{ height: 1, backgroundColor: color.haze }} />
                    )}
                  />
                );
              }

              // Search active — show threads and user results together
              const noneFound = filteredThreads.length === 0 && !searchingUsers && !userSearchFailed && userResults.length === 0;
              if (noneFound) {
                return (
                  <View style={s.loadingRow}>
                    <MessageCircle size={24} color={color.mute} />
                    <Text style={s.emptyLabel}>{someMissing || threadsFailed ? `No people found for "${threadSearch.trim()}". Not all of your chats could be searched.` : `No people or chats found for "${threadSearch.trim()}".`}</Text>
                    <Text style={s.emptyLabel}>Try another name or @username. Your own account is not included.</Text>
                  </View>
                );
              }

              return (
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
                  {filteredThreads.length > 0 && <View style={{ height: 1, backgroundColor: color.haze }} />}
                  <View style={s.peopleDividerRow}>
                    <Text style={s.peopleDividerText}>PEOPLE</Text>
                  </View>
                  {searchingUsers ? (
                    <View style={s.loadingRow}>
                      <ActivityIndicator size="small" color={color.signal} />
                    </View>
                  ) : userSearchFailed ? (<View style={s.loadingRow}><Text style={s.emptyLabel}>We couldn't search people just now.</Text><Pressable onPress={() => handleSearchChange(threadSearch)} accessibilityRole="button" accessibilityLabel="Retry" hitSlop={8}><Text style={s.startChatText}>Try again</Text></Pressable></View>) : userResults.length > 0 ? (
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
                      <MessageCircle size={20} color={color.mute} />
                      <Text style={s.emptyLabel}>No people found.</Text>
                    </View>
                  )}
                </ScrollView>
              );
            })()}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              accessibilityState={{ busy: Boolean(sending) }}
              style={[s.sendBtn, (!selectedId || sending) && s.sendBtnDisabled]}
              onPress={handleSend}
              disabled={!selectedId || sending || !shareUrl}
            >
              {sending ? (
                <ActivityIndicator size="small" color={color.onInk} />
              ) : (
                <>
                  <Send size={15} color={color.onInk} />
                  <Text style={s.sendLabel}>Send</Text>
                </>
              )}
            </Pressable>
          </>
        )}
    </PortavaSheet>
  );
}

/** What the line under the name says of a chat; any other is a direct message. */
const THREAD_KIND: Record<string, string> = {
  trip: 'Trip chat', circle: 'Circle', group: 'Group chat', rent_buddy_booking: 'Travel partner chat',
};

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
  const displayName = thread.title ?? (isDirect && other ? other.name : 'Chat');
  const avatarUrl = isDirect && other ? other.avatarUrl : null;
  const kind = THREAD_KIND[thread.threadType] ?? 'Direct message';
  return (
    <Pressable style={[s.threadRow, selected && s.threadRowSelected]} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Select ${displayName}`} accessibilityValue={{ text: kind }} accessibilityState={{ selected }}>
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
          {kind}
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
  const handle = handleUnderName(user); // beside a shown name only
  const displayName = primaryIdentityText(user, 'Unknown');

  return (
    <Pressable accessibilityRole="button" style={s.threadRow} onPress={onPress}>
      <Avatar uri={user.avatarUrl} name={displayName} kind="person" size={36} />
      <View style={{ flex: 1 }}>
        <Text style={s.threadName} numberOfLines={1}>{displayName}</Text>
        {handle ? <Text style={s.threadSub} numberOfLines={1}>{handle}</Text> : null}
      </View>
      <View style={s.startChatBadge}>
        <Text style={s.startChatText}>Send</Text>
      </View>
    </Pressable>
  );
}

function ShareOption({
  iconBg,
  icon,
  label,
  sub,
  onPress,
}: {
  iconBg: string;
  icon: React.ReactNode;
  label: string;
  sub: string;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" style={s.option} onPress={onPress}>
      <View style={[s.iconWrap, { backgroundColor: iconBg }]}>{icon}</View>
      <View style={s.optionText}>
        <Text style={s.optionLabel}>{label}</Text>
        <Text style={s.optionSub}>{sub}</Text>
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: color.ink,
  },
  backText: {
    fontSize: 15,
    fontWeight: '600',
    color: color.signalStrong,
  },
  scrollContent: {
    gap: 0,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionText: {
    flex: 1,
    gap: 2,
  },
  optionLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: color.ink,
  },
  optionSub: {
    fontSize: 12,
    color: color.mute,
  },
  cancel: {
    marginHorizontal: space.lg,
    marginTop: space.sm,
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: color.haze,
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 15,
    fontWeight: '600',
    color: color.ink,
  },

  // Picker
  captionInput: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    backgroundColor: color.paper,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    fontSize: 14,
    color: color.ink,
    minHeight: 42,
    maxHeight: 80,
  },
  chooseLabel: {
    fontSize: 10,
    fontFamily: 'Courier',
    color: color.mute,
    letterSpacing: 0.5,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.sm,
  },
  newThreadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.lg,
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
  newThreadLabel: { fontSize: 14, fontWeight: '700', color: color.signalStrong },
  newThreadSub: { fontSize: 11, color: color.mute, marginTop: 1 },

  loadingRow: { alignItems: 'center', justifyContent: 'center', paddingVertical: space.xl, gap: space.sm },
  emptyLabel: { fontSize: 13, color: color.mute, textAlign: 'center' },

  list: {
    maxHeight: 240,
    marginHorizontal: space.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    marginBottom: space.md,
  },
  threadRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: 12 },
  threadRowSelected: { backgroundColor: color.signal + '0A' },
  threadName: { fontSize: 14, fontWeight: '700', color: color.ink },
  threadNameSelected: { color: color.signalStrong },
  threadSub: { fontSize: 11, color: color.mute, marginTop: 1 },
  checkBadge: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, backgroundColor: color.signalStrong, alignItems: 'center', justifyContent: 'center' },
  checkText: { fontSize: 12, color: color.onInk, fontWeight: '700' },

  sendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    backgroundColor: color.signalStrong,
    borderRadius: radius.md,
    paddingVertical: 14,
  },
  sendBtnDisabled: { opacity: 0.45 },
  sendLabel: { fontSize: 15, fontWeight: '700', color: color.onInk },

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
    marginHorizontal: space.lg,
    marginBottom: space.sm,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: color.ink,
    padding: 0,
  },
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

  startChatBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: color.signal + '15',
    borderWidth: 1,
    borderColor: color.signal + '40',
  },
  startChatText: { fontSize: 12, fontWeight: '700', color: color.signalStrong },
});

const UNAVAILABLE = { title: 'Sharing unavailable', message: 'This post could not be shared. Check your connection or reopen the post.' };
