import { useNotificationScope, useNotificationState, type NotificationScope } from './useNotificationScope.ts';
import { historyRowChanged, offlineHistory, offlineInbox } from '../features/telegraph/sharing/historyVisibility.ts';
import { before, confirmed } from '../features/telegraph/lifecycle/useConversationViewport.ts'; import { useConversationTyping } from '../features/telegraph/lifecycle/useConversationTyping.ts';
/**
 * Messaging hooks — same {data, loading, error, reload} shape as other hooks.
 * All reads/writes go through src/services/messaging.ts → API server.
 *
 * Polling:
 *   - useMyThreads    — refreshes the inbox every 7 s while the app is active.
 *   - useThreadMessages — merges new messages every 3 s while the app is active.
 *   Both hooks pause polling when AppState leaves 'active' and resume on return.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { captureObservedOwnerSnapshot } from '../services/observedOwnerSnapshot.ts'; import { SIGN_IN_UNCHECKED } from '../services/signInMissing.ts';
import { useSocialVersion, currentSocialVersion } from './useSocialVersion.ts';
import { useThreadOutbox } from '../features/telegraph/outbox/useThreadOutbox.ts';
import { mergePendingMessages, recoverPendingMessages, withoutPendingMessages } from '../features/telegraph/outbox/pendingMessages.ts'; import { takeBackIfRefused } from '../features/telegraph/outbox/refusedCard.ts';
import { cursorOf, mergeResumed, resumeFromCursor } from '../features/telegraph/connection/sequenceResume.ts'; import { useCompactPlaybackSource, isAccessLoss } from '../features/telegraph/media/useCompactPlaybackSource.ts'; // §6.3 T62 — on this line so no cited line moves
import { noteThreadCursor } from '../features/telegraph/connection/sequenceCursorStore.ts';
import { AppState, type AppStateStatus } from 'react-native';
import { denyNotifications } from '../services/notificationEvents.ts';
import {
  getMessagePermission,
  sendMessageRequest,
  getIncomingMessageRequests,
  getOutgoingRequestStatus,
  acceptMessageRequest,
  declineMessageRequest,
  getMyThreads,
  getUnreadCounts,
  markThreadRead,
  markHighlightsViewed,
  getThreadMessages, resumeThreadMessages,
  sendMessage, cancelPendingMessage,

  retryTranslation,
  getMyLanguageSettings,
  updateMyLanguageSettings,
  type MsgResult,
  type MessageRequest,
  type ThreadSummary,
  type Message,
  type LanguageSettings,
} from '../services/messaging.ts';
import {
  telegraphRealtime,
  type TelegraphEvent,
} from '../services/telegraphRealtimeService.ts';
import { useSession } from '../context/SessionContext.tsx';
import { useSnapshotCache } from './useSnapshotCache.ts'; import { recordScreen } from '../lib/perf/deviceTiming.ts'; import { forgetThreadLeft, forgetUnlistedThreads, savedCopyGuard, withoutLostSince } from '../features/telegraph/sharing/savedConversations.ts'; import { wasAlreadyAccepted, isNoLongerAvailable, NO_LONGER_AVAILABLE } from '../features/telegraph/requests/alreadyAccepted.ts'; import { sendFailureFrom } from '../features/telegraph/lifecycle/readState.ts'; import { errorCopy } from '../lib/errorCopy.ts';

// When realtime is connected we lean on pushed events and poll only as a slow
// safety net. When realtime is unavailable the service reports 'polling' and
// these intervals carry the full load.
const THREAD_POLL_MS = 3_000;
const REFUSED_THREAD_POLL_MS = 30_000; // refused: only to notice that the viewer was let in again, which the stream also tells
const INBOX_POLL_MS = 7_000;
// The tab badge shares one poll across foreground readers.
const UNREAD_POLL_MS = 15_000;

function makeClientId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// Request pages belong to one viewer, session and destination. Keep the observed
// owner through the entire interaction, including any delayed confirmation.
const unavailableRequest = { ok: false, data: null, errorKind: 'unauthenticated' } as const;
const uncertainRequest = { ok: false, data: null, errorKind: 'db_error', message: 'Request status not confirmed.' } as const;

function useRequestPage<T>(target: string | null | undefined, read: (id: string) => Promise<MsgResult<T>>,
  auto = true, pendingId?: (rows: T) => string | null) {
  const { userId, sessionRevision } = useSession();
  const social = useSocialVersion();
  const [revision, invalidate] = useState(0);
  const scope = useMemo(() => {
    const owner = captureObservedOwnerSnapshot({ loginOnly: true }); // a mute or a missing token ends Discovery's answers, not this page; a block comes as an event
    const state = {
      mounted: false, generation: 0, rows: null as T | null, pending: new Set<string>(), answered: new Set<string>(), withdrawn: new Set<string>(),
      reading: false, polling: false, refused: false, unchecked: false, withdrawal: null as { id: string; read: Promise<void> } | null,
      current: (): boolean => state.mounted && !!owner && owner.ownerId === userId
        && owner.isCurrent() && currentSocialVersion() === social,
    };
    return state;
  }, [userId, sessionRevision, target, social, revision]);
  useLayoutEffect(() => {
    scope.mounted = true;
    return () => { scope.mounted = false; scope.generation++; };
  }, [scope]);
  const [page, setPage] = useState({ scope, loading: !!target, error: null as string | null, data: null as T | null });
  const publish = useCallback((data: T | null, error: string | null = null) => {
    if (!scope.current()) return;
    ++scope.generation;
    scope.reading = false;
    scope.withdrawal = null;
    scope.rows = data;
    setPage({scope, loading:false, error, data});
  }, [scope]);
  const reload = useCallback(async () => {
    if (!target || !scope.current()) return;
    const gen = ++scope.generation;
    scope.reading = true;
    scope.withdrawal = null;
    setPage({scope, loading:true, error:null, data:scope.rows});
    const result = await read(target).catch(() => uncertainRequest);
    if (!scope.current() || gen !== scope.generation) return;
    scope.refused = !!pendingId && requestRefused(result); scope.unchecked = signInUnchecked(result);
    if (result.ok && result.data) publish(result.data); else if (signInUnchecked(result)) publish(scope.rows, scope.rows && !pendingId ? null : errorCopy(result.message, 'Could not check message requests. Try again.')); // nothing was asked: what is known stays
    else publish(null, 'Could not check message requests. Try again.');
  }, [scope, target, read, publish, pendingId]);
  // HTTP confirmation and the sender's own stream can arrive in either order.
  const recheckWithdrawal = useCallback((id: string) => {
    if (!scope.current() || !pendingId) return Promise.resolve();
    if (scope.withdrawal?.id === id) return scope.withdrawal.read;
    if (!scope.reading && scope.rows && pendingId(scope.rows) !== id) return Promise.resolve();
    const read = reload();
    scope.withdrawal = { id, read };
    return read;
  }, [scope, pendingId, reload]);
  useEffect(() => {
    if (auto) void reload();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void reload();
    });
    const unsubscribe = telegraphRealtime.subscribe(evt => {
      if (!target || !scope.current() || (scope.refused && evt.type !== 'stream.resumed')) return;
      if (evt.type === 'user.blocked' || evt.type === 'access.revoked') {
        scope.mounted = false;
        invalidate(n => n + 1);
      } else if (pendingId && evt.type === 'request.cancelled') {
        const id = evt.payload?.requestId;
        if (typeof id === 'string' && id.trim()) void recheckWithdrawal(id); } else if (target === 'inbox' && evt.type === 'request.cancelled') { /* taken back by its sender: it goes at once, also out of a list that was asked for before */ const id = evt.payload?.requestId; if (typeof id === 'string' && id) { scope.withdrawn.add(id); setPage(p => ({ ...p })); } } else if (target === 'inbox' && evt.type === 'stream.resumed') { void catchUpInbox(scope, target, read, reload, publish);
      } else if (pendingId && evt.type === 'stream.resumed') {
        // A request has no thread sequence to replay. Catch up after a missed
        // commit even if an older status read is still in flight.
        if (scope.reading || !scope.rows || pendingId(scope.rows)) void reload(); } else if (target === 'inbox' && evt.type === 'request.accepted' && evt.payload?.byUserId === userId && typeof evt.payload.requestId === 'string') { /* accepted by this person: here, where the reply decides, or on another phone */ if (!scope.pending.has(evt.payload.requestId)) { scope.answered.add(evt.payload.requestId); setPage(p => ({ ...p })); }
      } else if (evt.type === 'request.accepted' || evt.type === 'request.declined'
        || (target === 'inbox' && evt.type === 'request.created')) void reload();
    });
    return () => { unsubscribe(); listener.remove(); };
  }, [auto, reload, scope, target, pendingId, recheckWithdrawal]); useRequestPoll(scope, target, read, publish, pendingId);
  const current = page.scope === scope && scope.current();
  return { scope, publish, reload, recheckWithdrawal, data: current ? page.data : null, loading: current && page.loading,
    error: current ? page.error : target ? 'Message requests are unavailable.' : null };
}

export function useMessagePermission(userId: string | null | undefined) {
  const { scope, data: result, loading, error, reload } = useRequestPage(userId, getMessagePermission);
  const send = useCallback(async (previewText?: string): Promise<MsgResult<{ requestId: string; status: string }>> => {
    if (!userId || !scope.current() || scope.rows?.verdict !== 'requires_request' || scope.pending.size) return unavailableRequest;
    scope.pending.add(userId);
    try {
      const res = await sendMessageRequest(userId, previewText).catch(() => uncertainRequest);
      if (!scope.current()) return unavailableRequest;
      if (!res.ok) return res;
      if (!res.data?.requestId || !['pending','accepted'].includes(res.data.status)) return uncertainRequest;
      if (res.data.status === 'accepted') void reload();
      return res;
    } finally { scope.pending.delete(userId); }
  }, [userId, scope, reload]);
  return { verdict: result?.verdict ?? null, result, loading, error, reload, send, isCurrent: scope.current };
}

const outgoingId = (row: {pending: boolean; requestId: string | null}) => row.pending ? row.requestId : null;

export function useOutgoingRequestStatus(otherUserId: string | null | undefined) {
  const { data, loading, reload, recheckWithdrawal, error, scope } =
    useRequestPage(otherUserId, getOutgoingRequestStatus, true, outgoingId);
  const pending = typeof data?.pending === 'boolean' ? data.pending : null;
  const requestId = pending ? data?.requestId ?? null : null;
  const refresh = useCallback(() => requestId ? recheckWithdrawal(requestId) : reload(),
    [requestId, recheckWithdrawal, reload]);
  return { pending, requestId, loading, reload: refresh, error, isCurrent: scope.current };
}

async function readRequestInbox() {
  const page = await getIncomingMessageRequests();
  if (page.ok && !Array.isArray(page.data?.requests)) return uncertainRequest;
  return page;
}

export function useIncomingMessageRequests(auto = true) {
  const { data, scope, loading, error, reload, publish } = useRequestPage('inbox', readRequestInbox, auto);
  const respond = useCallback(async <T extends {requestId:string; status:string; threadId?:string}>(
    requestId: string, status: 'accepted' | 'declined', submit: (id:string) => Promise<MsgResult<T>>,
  ): Promise<MsgResult<T>> => {
    if (scope.current() && scope.withdrawn.has(requestId)) return { ...unavailableRequest, reason: NO_LONGER_AVAILABLE }; if (!scope.current() || !scope.rows?.requests.some(r => r.requestId === requestId)
        || scope.pending.has(requestId)) return unavailableRequest;
    scope.pending.add(requestId);
    try {
      const res: MsgResult<T> = await submit(requestId).catch(() => uncertainRequest);
      if (!scope.current()) return unavailableRequest; // a row that another read took off the list since does not make this answer untrue
      if (!res.ok || res.data?.requestId !== requestId || res.data.status !== status
        || (status === 'accepted' && (typeof res.data.threadId !== 'string' || !res.data.threadId))) {
        const elsewhere = wasAlreadyAccepted(res); if (elsewhere) scope.answered.add(requestId); if (isNoLongerAvailable(res)) scope.withdrawn.add(requestId); await reload();
        return !scope.current() ? unavailableRequest : elsewhere ? { ...uncertainRequest, reason: res.reason } : scope.withdrawn.has(requestId) ? { ...uncertainRequest, reason: NO_LONGER_AVAILABLE } : uncertainRequest;
      }
      if (scope.rows) publish({requests: scope.rows.requests.filter(r => r.requestId !== requestId)});
      return res;
    } finally { scope.pending.delete(requestId); }
  }, [scope, publish, reload]);
  const accept = useCallback((id: string) => respond(id, 'accepted', acceptMessageRequest), [respond]);
  const decline = useCallback((id: string) => respond(id, 'declined', declineMessageRequest), [respond]);
  return { data: (data?.requests ?? []).filter(r => !scope.withdrawn.has(r.requestId)).map(r => scope.answered.has(r.requestId) ? { ...r, acceptedElsewhere: true } : r), loading, error, reload, accept, decline, isCurrent: scope.current };
}

// ── Threads list (with inbox polling) ─────────────────────────────────────────

export function useMyThreads() {
  const { userId } = useSession();
  // Older snapshots may contain source projections and historical preview text.
  const { snapshot, save: saveSnapshot, clear: clearSnapshot } = useSnapshotCache<ThreadSummary[]>('messages_v3');
  const clearRef = useRef(clearSnapshot);
  clearRef.current = clearSnapshot;
  const inbox = useRef({ userId, issued: 0, applied: 0, signature: '' });
  if (inbox.current.userId !== userId) inbox.current = { userId, issued: 0, applied: 0, signature: '' };
  const scope = inbox.current;
  const [visibleScope, setVisibleScope] = useState(scope);
  const [data, setData] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false); const [incomplete, setIncomplete] = useState(false); // the server could not check some conversations and left them out
  const [error, setError] = useState<string | null>(null); const [unchecked, setUnchecked] = useState<string | null>(null); // no token could be had, so nothing was asked: told only while there is no list to show
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  // True once the first network response has been applied; prevents snapshot
  // from overwriting fresher network data if AsyncStorage is unusually slow.
  const networkFetchedRef = useRef(false);
  const mountedAtRef = useRef(Date.now());

  useEffect(() => {
    setData([]);
    setVisibleScope(scope);
    setRefreshing(false); setIncomplete(false);
    setError(null); setUnchecked(null);
    setLoading(!!userId);
    mountedAtRef.current = Date.now();
    networkFetchedRef.current = false;
    return () => { scope.applied = ++scope.issued; };
  }, [scope, userId]);

  useEffect(() => {
    if (!snapshot || networkFetchedRef.current) return;
    setData(offlineInbox(snapshot));
    setLoading(false); recordScreen('Inbox', 'cold', 'saved', mountedAtRef.current);
    if (__DEV__) console.log(`[PerfTiming] Messages second=${Date.now() - mountedAtRef.current}ms`);
  }, [snapshot]);

  const pending = useRef(false);
  const readInbox = useCallback(async (mode: 'load' | 'refresh' | 'poll') => {
    if (!userId || inbox.current !== scope || (mode === 'poll' && appStateRef.current !== 'active')) return;
    if (mode === 'refresh') {
      scope.signature = '';
      setRefreshing(true);
    }
    if (mode === 'load') setLoading(true);
    if (mode !== 'poll') { pending.current = true; setError(null); setUnchecked(null); }
    const request = ++scope.issued; const askedAt = Date.now(); const mayKeep = savedCopyGuard(userId), stillTheirs = withoutLostSince(userId);
    const res = await getMyThreads();
    if (inbox.current !== scope || request <= scope.applied) return; if (mode === 'refresh' && !signInUnchecked(res) && (!res.ok || !res.data || res.data.degraded?.length)) clearRef.current(); // a refresh drops the offline list, but not when nothing could be asked
    if (res.ok && res.data) {
      const threads = stillTheirs(res.data.threads ?? []); // not what they left while this was on its way
      const missing = !!res.data.degraded?.length; const signature = JSON.stringify(missing ? [threads, 'incomplete'] : threads);
      scope.applied = request;
      networkFetchedRef.current = true;
      if (mode !== 'poll' || scope.signature !== signature) {
        scope.signature = signature;
        setData(threads); setIncomplete(missing);
        if (!missing && mayKeep()) { saveSnapshot(offlineInbox(threads)); void forgetUnlistedThreads(userId, res.data.threads, askedAt); } // a list with conversations missing does not replace the offline one, and proves no conversation lost
      } else if (!pending.current) return;
      setError(null); setUnchecked(null);
    } else if (isAccessLoss(res) || res.errorKind === 'unauthenticated') {
      scope.applied = request;
      networkFetchedRef.current = true;
      scope.signature = '';
      clearRef.current();
      setData([]); setIncomplete(false);
      setError('Inbox unavailable.'); setUnchecked(null);
    } else if (mode !== 'poll') {
      scope.signature = '';
      (signInUnchecked(res) ? setUnchecked : setError)(errorCopy(res.message, 'Failed to load threads'));
    } else return;
    pending.current = false;
    setLoading(false);
    setRefreshing(false);
  }, [scope, userId, saveSnapshot]);
  const reload = useCallback(() => readInbox('load'), [readInbox]);
  const refresh = useCallback(() => readInbox('refresh'), [readInbox]);
  const silentPoll = useCallback(() => readInbox('poll'), [readInbox]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
    });
    const timer = setInterval(silentPoll, INBOX_POLL_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [silentPoll]);

  // Realtime: refresh the inbox immediately when a relevant event arrives.
  useEffect(() => {
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => { forgetThreadLeft(userId, evt);
      if (
        evt.type === 'message.created' ||
        evt.type === 'thread.updated' ||
        evt.type === 'member.left' || evt.type === 'access.revoked' || // it names no conversation: the list says which are left
        evt.type === 'request.accepted'
      ) {
        void silentPoll();
      }
    });
    return unsub;
  }, [silentPoll, userId]);

  return { data: visibleScope === scope && userId ? data : [], incomplete: visibleScope === scope && !!userId && incomplete, loading, refreshing, error: error ?? (visibleScope === scope && data.length ? null : unchecked), reload, refresh };
}

// ── Thread chat (with message polling) ────────────────────────────────────────

/** How far one search for a message goes back before it asks: 12 pages of 50. */
const SEEK_PAGES = 12;
/** `further`: not in what was read, there is more. `left`: nobody is waiting for the answer any more, or the conversation says itself what is wrong. */
export type MessageSeek = 'found' | 'missing' | 'further' | 'failed' | 'left';

export function useThreadMessages(threadId: string | null) {
  const { userId, sessionRevision } = useSession();
  // Use a stable placeholder key when threadId is null so the hook call is unconditional.
  const snapshotKey = threadId ? `messages:thread:v2:${threadId}` : 'messages:thread:v2:__none__';
  const { snapshot, save: saveSnapshot, clear: clearSnapshot } = useSnapshotCache<Message[]>(snapshotKey);
  const [history, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null); const [unchecked, setUnchecked] = useState<string | null>(null); // no token could be had, so nothing was asked: told only while there is no message to show
  const [sending, setSending] = useState(false); const [fetched, setFetched] = useState(false); // the server answered, and no answer that is still to come replaces what is shown
  const [accessLost, setAccessLost] = useState(false); // §6.3 T62: the server refused this thread to the viewer (no longer a member)
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const sendingRef = useRef(false);
  const { typingUserIds, notifyTyping } = useConversationTyping(accessLost ? null : threadId, userId);
  // True once the first network response has been applied for the current thread;
  // prevents the snapshot from overwriting fresher network data if AsyncStorage is slow.
  const networkFetchedRef = useRef(false);
  const mountedAtRef = useRef(Date.now());
  // Tracks the thread currently on screen so fetches started for a previous
  // thread can discard their results instead of interleaving two conversations.
  const activeThreadIdRef = useRef(threadId);
  activeThreadIdRef.current = threadId;
  const activeOwnerIdRef = useRef(userId);
  activeOwnerIdRef.current = userId;

  const scopeKey = JSON.stringify([userId, sessionRevision, threadId]);
  const readScope = useRef({ key: scopeKey, epoch: 0, issued: 0, reloaded: 0, applied: 0, changed: new Set<string>(), older: null as object | null, historyRevision: undefined as string | undefined });
  if (readScope.current.key !== scopeKey) readScope.current = { key: scopeKey, epoch: readScope.current.epoch + 1, issued: 0, reloaded: 0, applied: 0, changed: new Set<string>(), older: null as object | null, historyRevision: undefined as string | undefined };
  const retrying = useRef(new Map<string, Message>());
  const [retryFeedback, setRetryFeedback] = useState<Record<string, { row: Message; pending: boolean }>>({});
  const clearRetries = useCallback(() => { retrying.current.clear(); setRetryFeedback({}); }, []);
  useEffect(() => () => { readScope.current.epoch += 1; }, []);

  const [visibleScope, setVisibleScope] = useState(readScope.current);
  const messages = visibleScope === readScope.current && userId && threadId && !accessLost ? history : [];
  const clearRef = useRef(clearSnapshot);
  clearRef.current = clearSnapshot;
  const denyHistory = useCallback(() => {
    // Invalidate pre-refusal polls, optimistic acknowledgements and partial resumes.
    readScope.current.epoch += 1;
    networkFetchedRef.current = true;
    clearRef.current();
    clearRetries();
    setAccessLost(true);
    setMessages([]);
    setLoading(false);
    setError('Conversation unavailable.'); setUnchecked(null);
    sendingRef.current = false;
    setSending(false);
  }, [clearRetries]);

  // Reset per-thread tracking whenever the thread changes.
  useEffect(() => {
    networkFetchedRef.current = false;
    mountedAtRef.current = Date.now();
    // Clear the previous thread's messages immediately — otherwise they stay
    // visible (and mergeable) until the new thread's fetch resolves.
    setVisibleScope(readScope.current);
    setMessages([]);
    setLoading(!!threadId && !!userId);
    setError(null); setUnchecked(null); setAccessLost(false); setFetched(false);
    sendingRef.current = false; setSending(false);
    clearRetries();
  }, [threadId, userId, sessionRevision, clearRetries]);

  // Paint snapshot immediately when AsyncStorage read completes (second open).
  useEffect(() => {
    if (snapshot === null) return;
    if (networkFetchedRef.current) return; // network already painted fresher data
    setMessages(previous => mergePendingMessages(offlineHistory(snapshot), previous)); // a request that failed at once may have left time to write a message
    setLoading(false); recordScreen('Conversation', 'cold', 'saved', mountedAtRef.current);
    if (__DEV__) {
      const elapsed = Date.now() - mountedAtRef.current;
      // eslint-disable-next-line no-console
      console.log(`[PerfTiming] Thread second=${elapsed}ms`);
    }
  }, [snapshot]);

  const checkOlder = useCallback((id = '') => { readScope.current.changed.add(id); if (seekWalk.current) seekWalk.current.changed = true; }, []); // rows outside the last page may have changed: this one, or any. The next poll sees to it
  const reload = useCallback(async () => { // puts the last page in place of all rows (`reloaded`: still to be done). Until then the conversation is loading; a later poll does it if this answer is late or lost
    if (!threadId || !userId) return;
    setLoading(true);
    setError(null); setUnchecked(null);
    const scope = readScope.current; const request = scope.reloaded = ++scope.issued; const epoch = scope.epoch; const mayKeep = savedCopyGuard(userId, threadId);
    const res = await getThreadMessages(threadId);
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    scope.applied = request;
    // Fence: the user switched threads while this fetch was in flight — the
    // result belongs to the old thread, so drop it.
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (res.ok && res.data) {
      scope.historyRevision = res.data.historyRevision;
      const msgs = [...(res.data.messages ?? [])].reverse();
      setMessages((previous) => mergePendingMessages(msgs, previous)); setAccessLost(false); scope.older = null; scope.changed.clear(); if (request === scope.reloaded) scope.reloaded = 0;
      // Only cache confirmed server messages — exclude optimistic entries.
      if (mayKeep()) saveSnapshot(offlineHistory(msgs));
      networkFetchedRef.current = true; // without an answer the stored copy, which may still be on its way, is all there is
    } else if (isAccessLoss(res) || res.errorKind === 'unauthenticated') { denyHistory(); return; }
    if (request < scope.reloaded) return; setLoading(false); if (signInUnchecked(res)) { scope.reloaded = 0; checkOlder(); } // the rows stay on screen: the next poll puts them right where they are
    if (res.ok && res.data) setFetched(true); else (signInUnchecked(res) ? setUnchecked : setError)(errorCopy(res.message, 'Failed to load messages'));
  }, [threadId, userId, sessionRevision, saveSnapshot, denyHistory, checkOlder]);

  const readOlder = useCallback((from: Message) => readHeldAgain(readScope, messagesRef.current, from, (m) => getThreadMessages(threadId!, m.createdAt, 'conversation', m.sequence), denyHistory, setMessages), [threadId, denyHistory]);
  const silentPoll = useCallback(async () => {
    if (!threadId || !userId || appStateRef.current !== 'active') return;
    // A pending send must not postpone a membership refusal by another polling interval.
    const sendingAtRead = sendingRef.current;
    const scope = readScope.current; const request = ++scope.issued; const epoch = scope.epoch; const mayKeep = savedCopyGuard(userId, threadId);
    const res = await getThreadMessages(threadId);
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    // Fence: discard results that arrive after the user switched threads.
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (!res.ok || !res.data) {
      if (isAccessLoss(res) || res.errorKind === 'unauthenticated') denyHistory();
      return;
    }
    // Do not let a successful read racing a send replace its optimistic row or acknowledgement.
    if (sendingAtRead || sendingRef.current) return;
    scope.applied = request; networkFetchedRef.current = true; setUnchecked(null);
    const incoming = [...(res.data.messages ?? [])].reverse(), renewed = accessLost || scope.historyRevision !== res.data.historyRevision;
    if (renewed || request > scope.reloaded) { setFetched(true); setLoading(false); }
    if (renewed) { // no request that is still open counts any more
      scope.historyRevision = res.data.historyRevision; scope.epoch++; clearRetries();
      sendingRef.current = false; setSending(false);
    }
    if (renewed || (scope.reloaded && request > scope.reloaded)) { // or it does what a read was to do that it has overtaken, or that was lost
      setMessages(prev => mergePendingMessages(incoming, prev)); scope.older = null; scope.changed.clear(); scope.reloaded = 0;
      setAccessLost(false); setError(null);
      if (mayKeep()) saveSnapshot(offlineHistory(incoming)); return;
    }
    if ([...scope.changed].every(id => incoming.some(m => m.id === id))) scope.changed.clear(); else if (!scope.older && incoming.length) void readOlder(incoming[0]!);
    if (incoming.length === 0) {
      if (messagesRef.current.some(m => m.deliveryStatus !== 'sending' && m.deliveryStatus !== 'failed')) {
        setMessages(previous => mergePendingMessages([], previous));
        clearRef.current();
      }
      return;
    }
    const incomingById = new Map(incoming.map((m) => [m.id, m]));
    const changed = (m: Message) => {
      const next = incomingById.get(m.id);
      if (!next) return false;
      return historyRowChanged(m, next);
    };
    // Update the cached page on a correction, never on an unchanged poll.
    if (messagesRef.current.some(changed) && mayKeep()) saveSnapshot(offlineHistory(incoming));
    setMessages((prev) => {
      const existingIds = new Set(prev.map((m) => m.id));
      const fresh = incoming.filter((m) => !existingIds.has(m.id));

      // A retry may finish before its receipt arrives. Apply corrections even without a pending event.
      let hasCorrection = false;
      const confirmedClients = new Set(incoming.map((message) => message.clientId).filter(Boolean));
      const updated = prev.filter((message) => !(message.deliveryStatus === 'sending' || message.deliveryStatus === 'failed') || !confirmedClients.has(message.clientId)).map((m) => {
        if (changed(m)) {
          hasCorrection = true;
          return incomingById.get(m.id)!;
        }
        return m;
      });

      if (fresh.length === 0 && !hasCorrection && prev.length === updated.length) return prev;
      if (fresh.length === 0) return updated;
      return [...updated, ...fresh];
    });
  }, [threadId, userId, denyHistory, accessLost, saveSnapshot, clearRetries, sessionRevision, readOlder]);

  // Walk the same permission-filtered pages as the conversation. Never insert a search snippet or a saved preview
  // into history. A withdrawal, another login or another conversation invalidates the walk. One call reads at most
  // SEEK_PAGES pages: a link can name any message, so going on is for the reader to ask. It then starts where it stopped.
  const seekWalk = useRef<{ key: string; older: Message[]; seen: Set<string>; cursor: Message; changed?: boolean } | null>(null);
  const seekMessage = useCallback(async (target: string, stillHere: () => boolean, wanted = stillHere): Promise<MessageSeek> => { // no longer `wanted`: only whether it is there, and nothing comes in above the reader
    const scope = readScope.current;
    const { epoch, historyRevision } = scope;
    if (!userId || !threadId || accessLost || !networkFetchedRef.current) return 'left';
    const sameChat = () => scope === readScope.current && scope.epoch === epoch &&
      historyRevision === scope.historyRevision && activeOwnerIdRef.current === userId && activeThreadIdRef.current === threadId;
    const loaded = messagesRef.current.find(m => m.id === target);
    if (loaded) return loaded.deleted ? 'missing' : 'found';
    const oldest = messagesRef.current.find(m => !m.deliveryStatus || !['sending', 'failed'].includes(m.deliveryStatus));
    if (!oldest) return 'missing';
    const key = JSON.stringify([target, epoch, historyRevision, oldest.id]);
    const walk = seekWalk.current?.key === key ? seekWalk.current
      : { key, older: [], seen: new Set(messagesRef.current.map(m => m.id)), cursor: oldest };
    seekWalk.current = walk;
    const end = (result: MessageSeek) => { if (seekWalk.current === walk) seekWalk.current = null; return result; };
    for (let page = 0; page < SEEK_PAGES; page++) {
      const result = await getThreadMessages(threadId, walk.cursor.createdAt, 'conversation', walk.cursor.sequence);
      if (!stillHere() || !sameChat()) return 'left'; // what was read so far is kept for coming back to the same conversation
      if (!result.ok || !result.data) {
        if (isAccessLoss(result) || result.errorKind === 'unauthenticated') { denyHistory(); return end('left'); }
        return 'failed';
      }
      if (result.data.historyRevision !== historyRevision || result.data.threadId !== threadId) return end('failed');
      const rows = result.data.messages.filter(m => m.threadId === threadId && !walk.seen.has(m.id));
      if (!rows.length) return end('missing');
      for (const row of rows) walk.seen.add(row.id);
      walk.cursor = rows[rows.length - 1];
      walk.older.unshift(...rows.reverse());
      const match = rows.find(m => m.id === target);
      if (match) {
        if (match.deleted) return end('missing'); if (!wanted()) return end('found');
        setMessages(previous => {
          if (!sameChat()) return previous; // runs later, when the caller may already be done with the search
          const existing = new Set(previous.map(m => m.id));
          return [...walk.older.filter(m => !existing.has(m.id)), ...previous];
        });
        if (walk.changed) scope.changed.add(''); return end('found');
      }
    }
    return 'further';
  }, [userId, threadId, sessionRevision, denyHistory, accessLost]);

  useThreadOutbox(accessLost ? null : threadId, userId, (pending) => setMessages((previous) => recoverPendingMessages(previous, pending)), () => { void reload(); }, setError, (ids) => setMessages((previous) => withoutPendingMessages(previous, ids)));

  // T233 (§17.2): catch up from the last acknowledged sequence before the ordinary poll, so a gap longer
  // than one page is closed instead of skipped. No cursor (server capability OFF) ⇒ no request at all.
  const messagesRef = useRef<Message[]>(messages); messagesRef.current = messages; useCompactPlaybackSource(threadId, messages, !accessLost); // §6.3 T62: compact playback stops when its message leaves this thread, or the thread leaves the viewer
  useEffect(() => { noteThreadCursor(threadId, cursorOf(messages)); }, [threadId, messages]); // §71: the stream's reconnect replays from here
  const resumeThenPoll = useCallback(async () => {
    checkOlder(); if (!threadId || !userId || appStateRef.current !== 'active' || sendingRef.current) return;
    const scope = readScope.current; const epoch = scope.epoch; const request = ++scope.issued;
    const outcome = await resumeFromCursor(cursorOf(messagesRef.current), async (after) => {
      if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return { ok: false };
      const r = await resumeThreadMessages(threadId, after);
      if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return { ok: false };
      if (isAccessLoss(r) || r.errorKind === 'unauthenticated') {
        denyHistory();
        return { ok: false };
      }
      if (r.ok && r.data && r.data.historyRevision !== scope.historyRevision) {
        // Forward pages cannot establish the current window's oldest visible rows.
        denyHistory();
        void reload();
        return { ok: false };
      }
      return { ok: r.ok, status: r.errorKind === 'rate_limited' ? 429 : undefined, retryAfterSeconds: r.retryAfterSeconds ?? null, messages: r.data?.messages, resume: r.data?.resume ?? null };
    });
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    if (outcome.messages.length > 0) setMessages((prev) => mergeResumed(prev, outcome.messages));
    if (outcome.kind === 'fallback' && outcome.reason === 'backpressure') return; // the server is shedding: the interval poll comes back
    void silentPoll();
  }, [threadId, userId, silentPoll, denyHistory, reload, checkOlder]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      const was = appStateRef.current; appStateRef.current = next; if (was !== 'active' && next === 'active') void resumeThenPoll(); // WP-08 TEL-F10: catch up on return, not on the next tick; T233: from the sequence cursor first
    });
    const timer = setInterval(silentPoll, accessLost ? REFUSED_THREAD_POLL_MS : THREAD_POLL_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [silentPoll, resumeThenPoll, accessLost]);

  // Realtime: react to events scoped to this thread.
  useEffect(() => {
    if (!threadId || !userId) return;
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => { forgetThreadLeft(userId, evt);
      if (evt.type !== 'stream.resumed' && evt.type !== 'access.revoked' && evt.threadId !== threadId) return;
      if (CHANGES_A_MESSAGE.has(evt.type)) {
        checkOlder(String(evt.payload?.messageId ?? '')); void silentPoll(); return;
      }
      switch (evt.type) {
        case 'access.revoked': case 'member.left':
        case 'message.created':
        case 'read.updated':
          void silentPoll();
          break;
        case 'stream.resumed': // T233: every (re)connection — catch up from the sequence cursor
          void resumeThenPoll();
          break;
        default:
          break;
      }
    });

    return unsub;
  }, [threadId, userId, silentPoll, resumeThenPoll, checkOlder]);

  /** Optimistically append a message, then reconcile with the server response. */
  const send = useCallback(
    async (body: string, opts?: { msgType?: string; subtype?: string; replyToId?: string; replyToBody?: string | null; replyToSenderName?: string | null; isE2ee?: boolean }) => {
      const trimmed = body.trim();
      if (!threadId || !userId || accessLost || !trimmed || sendingRef.current) return;
      const scope = readScope.current; const epoch = scope.epoch;
      const clientId = makeClientId();
      const optimistic: Message = {
        id: clientId,
        clientId,
        threadId,
        senderId: userId ?? '',
        senderHandle: null,
        senderName: null,
        senderAvatarUrl: null,
        body: trimmed,
        deleted: false,
        createdAt: new Date().toISOString(),
        editedAt: null,
        displayBody: trimmed,
        originalBody: trimmed,
        originalLanguage: null,
        translated: false,
        translationStatus: null,
        translationLabel: null,
        canShowOriginal: false,
        msgType: opts?.msgType ?? 'text',
        subtype: opts?.subtype ?? null,
        replyToId: opts?.replyToId ?? null,
        replyToBody: opts?.replyToBody ?? null,
        replyToSenderName: opts?.replyToSenderName ?? null,
        deliveryStatus: 'sending',
        pendingIsE2ee: opts?.isE2ee === true,
      };

      sendingRef.current = true;
      setSending(true);
      setMessages((prev) => [...prev, optimistic]);

      let res: MsgResult<Message>;
      try { res = await sendMessage(threadId, trimmed, { ...opts, clientId }); }
      catch (error) { res = { ok: false, data: null, errorKind: 'db_error', message: errorCopy(error, 'The message could not be sent.') }; }
      if (readScope.current !== scope || scope.epoch !== epoch || activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return { ...res, clientId };
      if (res.ok && res.data) {
        const server = res.data as Message;
        setMessages((prev) => {
          // Replace the optimistic placeholder; drop if the real one already
          // arrived via realtime/poll to avoid duplicates.
          const withoutTemp = prev.filter((m) => m.clientId !== clientId);
          if (withoutTemp.some((m) => m.id === server.id)) return withoutTemp;
          return [...withoutTemp, { ...server, deliveryStatus: 'sent' as const }];
        });
      } else if (!takeBackIfRefused(clientId, res, (ids) => setMessages((prev) => withoutPendingMessages(prev, ids)))) {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === clientId ? { ...m, deliveryStatus: 'failed' as const, sendFailure: sendFailureFrom(res) } : m,
          ),
        );
      }
      setSending(false);
      sendingRef.current = false;
      return { ...res, clientId }; // the message in `messages` that this send made
    },
    // userId must be a dep: a stale null senderId makes the optimistic
    // message render as incoming instead of outgoing.
    [threadId, userId, accessLost],
  );

  /** Resend a previously-failed optimistic message (matched by its clientId). */
  const cancelSend = useCallback(async (clientId: string) => {
    await cancelPendingMessage(clientId);
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    setMessages((previous) => previous.filter((message) => message.clientId !== clientId || message.deliveryStatus === 'sent'));
  }, [threadId, userId]);

  const retrySend = useCallback(
    async (clientId: string) => {
      if (!threadId || !userId || accessLost || sendingRef.current) return;
      const scope = readScope.current; const epoch = scope.epoch;
      const failed = messages.find((m) => m.clientId === clientId);
      if (!failed || !failed.body || failed.deliveryStatus !== 'failed') return;
      sendingRef.current = true; setSending(true);
      setMessages((prev) =>
        prev.map((m) =>
          m.clientId === clientId ? { ...m, deliveryStatus: 'sending' as const, sendFailure: null } : m,
        ),
      );
      let res: MsgResult<Message>;
      try { res = await sendMessage(threadId, failed.body, {
        msgType: failed.msgType, subtype: failed.subtype ?? undefined,
        clientId, replyToId: failed.replyToId ?? undefined, isE2ee: failed.pendingIsE2ee === true,
      }); } catch (error) { res = { ok: false, data: null, errorKind: 'db_error', message: errorCopy(error, 'The message could not be sent.') }; }
      if (readScope.current !== scope || scope.epoch !== epoch || activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return res;
      sendingRef.current = false; setSending(false);
      if (res.ok && res.data) {
        const server = res.data as Message;
        setMessages((prev) => {
          const withoutTemp = prev.filter((m) => m.clientId !== clientId);
          if (withoutTemp.some((m) => m.id === server.id)) return withoutTemp;
          return [...withoutTemp, { ...server, deliveryStatus: 'sent' as const }];
        });
      } else if (!takeBackIfRefused(clientId, res, (ids) => setMessages((prev) => withoutPendingMessages(prev, ids)))) {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === clientId ? { ...m, deliveryStatus: 'failed' as const, sendFailure: sendFailureFrom(res) } : m,
          ),
        );
      }
      return res;
    },
    [threadId, messages, userId, accessLost],
  );

  const retry = useCallback(async (messageId: string) => {
    const scope = readScope.current;
    const epoch = scope.epoch;
    if (!userId || !threadId || accessLost || visibleScope !== scope || retrying.current.has(messageId)) return;
    const row = messagesRef.current.find(m => m.id === messageId && m.threadId === threadId);
    if (!row || row.deleted || row.senderId === userId || row.translationStatus !== 'failed') return;
    retrying.current.set(messageId, row);
    setRetryFeedback(previous => ({ ...previous, [messageId]: { row, pending: true } }));
    const result = await retryTranslation(messageId, userId).catch(() => ({
      ok: false as const, data: null, errorKind: 'network_unreachable' as const,
    }));
    if (readScope.current !== scope || scope.epoch !== epoch) return;
    retrying.current.delete(messageId);
    if (isAccessLoss(result) || result.errorKind === 'unauthenticated') {
      denyHistory();
      return;
    }
    const queued = result.ok && result.data?.status === 'retry_queued' && result.data.messageId === messageId;
    setRetryFeedback(previous => {
      const next = { ...previous };
      if (!queued && messagesRef.current.includes(row)) next[messageId] = { row, pending: false };
      else delete next[messageId];
      return next;
    });
    if (queued) {
      setMessages(prev => prev.map(m => m === row
        ? { ...m, translationStatus: 'pending' as const, translationLabel: null } : m));
    }
    return result;
  }, [threadId, userId, accessLost, visibleScope, denyHistory]);

  const translationRetryState = (row: Message) => {
    const feedback = retryFeedback[row.id];
    return feedback?.row !== row ? undefined : feedback.pending ? 'pending' as const : 'failed' as const;
  };

  /**
   * Pull-to-refresh: wipe the per-thread snapshot so the next mount starts
   * fresh, then do a full network reload.
   */
  const refresh = useCallback(async () => {
    if (!threadId || !userId) return;
    clearSnapshot();
    await reload();
  }, [threadId, userId, clearSnapshot, reload]);

  return {
    messages,
    loading,
    error: error ?? (messages.some(m => m.deliveryStatus !== 'sending' && m.deliveryStatus !== 'failed') ? null : unchecked),
    sending,
    typingUserIds,
    reload,
    refresh,
    send,
    retrySend, cancelSend, seekMessage, checkOlder, fetched,
    notifyTyping,
    retry, translationRetryState,
  };
}

// ── Unread counts (for tab badge) ─────────────────────────────────────────────

const EMPTY_COUNTS = { messages: 0, notifications: 0, meetups: 0, newHighlights: 0 };
type UnreadCounts = typeof EMPTY_COUNTS;
type UnreadCountsPatch = Partial<UnreadCounts>;

// A current scope checks the observed login, Discovery, social and access revisions.
// Per-hook visibility counters can differ for a tab mounted after foregrounding.
class UnreadPoll {
  readonly readers = new Map<NotificationScope, (counts: UnreadCounts) => void>();
  private counts = EMPTY_COUNTS;
  private lifetime = new AbortController();
  private pending?: Promise<void>;
  private queued = false;
  private revision = 0;
  private timer = setInterval(() => {
    if (!this.pending && this.current()) void this.refresh();
  }, UNREAD_POLL_MS);

  current() {
    for (const scope of this.readers.keys()) if (scope.isCurrent()) return scope;
  }

  private async read() {
    try {
      do {
        this.queued = false;
        const owner = this.current()?.owner;
        if (!owner) return;
        const ticket = this.revision;
        const res = await getUnreadCounts(owner, this.lifetime.signal).catch(() => null);
        if (!this.current()) return;
        if (res && requestRefused(res)) { denyNotifications(owner); return; }
        const data = res?.ok && res.data;
        if (!data || ticket !== this.revision || (data.degraded != null && !Array.isArray(data.degraded))) continue;
        const unknown = new Set(data.degraded ?? []);
        const next = { ...this.counts };
        for (const key of Object.keys(next) as (keyof UnreadCounts)[]) {
          // Preserve the last measurement when the server supplied a placeholder.
          if (!unknown.has(key) && Number.isSafeInteger(data[key]) && data[key] >= 0) next[key] = data[key];
        }
        this.publish(next);
      } while (this.queued);
    } finally {
      this.pending = undefined;
    }
  }

  refresh() {
    // Only explicit events invalidate a busy read. A timer tick just skips it.
    if (this.pending) {
      this.revision++;
      this.queued = true;
    } else {
      this.pending = this.read();
    }
    return this.pending;
  }

  private publish(counts: UnreadCounts) {
    this.counts = counts;
    for (const update of this.readers.values()) update(counts);
  }

  patch(patch: UnreadCountsPatch) {
    // A broadcast can come from a thread screen. Only aggregate counts
    // belong in a snapshot shared across screens.
    const next = { ...this.counts };
    let changed = false;
    for (const key of Object.keys(EMPTY_COUNTS) as (keyof UnreadCounts)[]) {
      const value = patch[key];
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) continue;
      next[key] = value;
      changed = true;
    }
    if (!changed) return;
    this.revision++;
    this.publish(next);
  }

  subscribe(scope: NotificationScope, update: (counts: UnreadCounts) => void) {
    this.readers.set(scope, update);
    if (this.readers.size === 1) void this.refresh();
    else update(this.counts);
    return () => this.readers.delete(scope);
  }

  stop() {
    clearInterval(this.timer);
    this.readers.clear();
    this.lifetime.abort();
  }
}

let unreadPoll: UnreadPoll | undefined;

/** Apply a local read or request one fresh snapshot for all visible readers. */
export function broadcastUnreadCounts(patch: UnreadCountsPatch | null): void {
  if (!unreadPoll?.current()) return;
  if (patch === null) void unreadPoll.refresh();
  else unreadPoll.patch(patch);
}

export function useUnreadCounts() {
  const scope = useNotificationScope();
  const [counts, update] = useNotificationState(scope, EMPTY_COUNTS);
  useLayoutEffect(() => {
    if (!scope.isCurrent()) return;
    if (!unreadPoll?.current()) {
      unreadPoll?.stop();
      unreadPoll = new UnreadPoll();
    }
    const poll = unreadPoll;
    const unsubscribe = poll.subscribe(scope, value => update(() => value));
    return () => {
      unsubscribe();
      if (poll === unreadPoll && !poll.readers.size) {
        poll.stop();
        unreadPoll = undefined;
      }
    };
  }, [scope, update]);

  const refresh = useCallback(async () => {
    if (scope.isCurrent() && unreadPoll?.readers.has(scope)) await unreadPoll.refresh();
  }, [scope]);

  return { ...counts, refresh };
}

export { markThreadRead, markHighlightsViewed };

// ── Language settings ─────────────────────────────────────────────────────────

export function useLanguageSettings() {
  const { userId, sessionRevision } = useSession();
  const key = JSON.stringify([userId, sessionRevision]);
  const owner = useRef({ key, sequence: 0 });
  if (owner.current.key !== key) owner.current = { key, sequence: 0 };
  const scope = owner.current;
  const [settings, setSettings] = useState<{ scope: typeof scope; data: LanguageSettings | null } | null>(null);
  const data = settings?.scope === scope ? settings.data : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const request = useCallback(async (patch?: Partial<Omit<LanguageSettings, 'translation_updated_at'>>): Promise<MsgResult<LanguageSettings>> => {
    if (!userId || owner.current !== scope) return { ok: false, data: null, errorKind: 'unauthenticated' };
    const sequence = ++scope.sequence;
    const reader = { userId, isCurrent: () => owner.current === scope };
    setLoading(true);
    setError(null);
    const res = await (patch ? updateMyLanguageSettings(patch, reader) : getMyLanguageSettings(reader))
      .catch(() => ({ ok: false, data: null, message: 'Could not load language settings.' }));
    if (!reader.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    if (sequence === scope.sequence) {
      if (res.ok && res.data) setSettings({ scope, data: res.data });
      else setError(errorCopy(res.message, 'Could not load language settings.'));
      setLoading(false);
    }
    return res;
  }, [scope, userId]);

  const reload = useCallback(async () => { await request(); }, [request]);
  useEffect(() => {
    if (userId) void reload();
    else { setSettings(null); setError(null); setLoading(false); }
    return () => { scope.sequence++; };
  }, [reload, scope, userId]);
  const update = useCallback((patch: Partial<Omit<LanguageSettings, 'translation_updated_at'>>) => request(patch), [request]);

  return { data, loading, error, reload, update };
}

// ── Pending request poll ──────────────────────────────────────────────────────

// The stream can discover the same revocation after a poll already cleared
// the request. Recheck on foreground, stream resume, retry or a new session.
// A missing request or a temporary outage is not a refused session.
function requestRefused(result: { ok: boolean; errorKind?: string | null }) {
  return !result.ok && (result.errorKind === 'unauthenticated' || result.errorKind === 'forbidden');
}

const signInUnchecked = (result: { ok: boolean; errorKind?: string | null }) => !result.ok && result.errorKind === SIGN_IN_UNCHECKED;

interface RequestPollScope<T> { refused: boolean; /** The last read could not be asked: read again, also without a known request. */ unchecked: boolean; current: () => boolean; generation: number; rows: T | null; reading: boolean; polling: boolean }

/**
 * useRequestPage's safety net. A worker can commit a change and die before
 * announcing it; the stream stays open, so neither an event nor a reconnect
 * follows. Reread a pending request quietly: an unchanged answer must not
 * retire an open prompt, and any read that started later supersedes this one.
 * At the foot because lines above are cited by line.
 */
function useRequestPoll<T>(scope: RequestPollScope<T>, target: string | null | undefined,
  read: (id: string) => Promise<MsgResult<T>>, publish: (data: T | null, error?: string | null) => void,
  pendingId?: (rows: T) => string | null) {
  useEffect(() => {
    if (!target || !pendingId) return;
    const timer = setInterval(async () => {
      if (AppState.currentState !== 'active' || !scope.current() || scope.reading || scope.polling) return;
      const known = scope.rows && pendingId(scope.rows);
      if (!known && !scope.unchecked) return;
      const gen = scope.generation;
      scope.polling = true;
      const result = await read(target).catch(() => uncertainRequest);
      scope.polling = false;
      if (!scope.current() || gen !== scope.generation) return;
      if (result.ok && result.data) {
        const waited = scope.unchecked; scope.unchecked = false;
        if (waited || pendingId(result.data) !== known) publish(result.data);
      } else if (isAccessLoss(result) || result.errorKind === 'unauthenticated') {
        scope.refused = requestRefused(result); scope.unchecked = false;
        publish(null, 'Could not check message requests. Try again.');
      }
    }, INBOX_POLL_MS);
    return () => clearInterval(timer);
  }, [scope, target, read, publish, pendingId]);
}

const CHANGES_A_MESSAGE: ReadonlySet<string> = new Set(['message.updated', 'message.translated', 'message.deleted', 'message.unsent']);

/**
 * A poll reads only the last page. This reads the pages before it (`from` is its oldest message) once more, as far back
 * as the rows go now, and puts those right: changed ones are replaced, and one that is not there any more goes. Nothing
 * is added. It is over when the last page takes the place of all rows; after a page that could not be had, the next poll tries again.
 */
async function readHeldAgain(
  current: { current: { epoch: number; changed: Set<string>; older: object | null; historyRevision: string | undefined } }, rows: Message[], from: Message,
  read: (cursor: Message) => ReturnType<typeof getThreadMessages>, refused: () => void, put: (next: (previous: Message[]) => Message[]) => void,
): Promise<void> {
  const scope = current.current, { epoch } = scope, mine = scope.older = {};
  scope.changed.clear();
  let left = rows.filter(m => confirmed(m) && before(m, from));
  for (let cursor = from; left.length > 0;) {
    const res = await read(cursor).catch(() => null);
    if (current.current !== scope || scope.epoch !== epoch || scope.older !== mine) return;
    if (res && (isAccessLoss(res) || res.errorKind === 'unauthenticated')) { refused(); return; }
    if (!res?.ok || !res.data || res.data.historyRevision !== scope.historyRevision) { scope.changed.add(''); break; }
    const now = new Map(res.data.messages.map(m => [m.id, m])), end = res.data.messages.at(-1);
    if (end && !before(end, cursor)) break; // it goes no further back
    const answered = new Set(left.filter(m => !end || now.has(m.id) || before(end, m)).map(m => m.id));
    const right = (m: Message) => { const next = answered.has(m.id) ? now.get(m.id) : m; return next && historyRowChanged(m, next) ? next : next && m; };
    put(previous => previous.every(m => right(m) === m) ? previous : previous.flatMap(m => right(m) ?? []));
    left = left.filter(m => !answered.has(m.id));
    if (end) cursor = end;
  }
  scope.older = null;
}

/**
 * After the connection was gone, the list of requests to this person is read once more: a request can have been taken back
 * meanwhile, and that is said only once. It is a quiet read, because a "loading" would take the cards away from under a
 * prompt that is open. A read on its way is older than the connection, so it is asked again, and so is one that failed.
 */
async function catchUpInbox<T>(scope: RequestPollScope<T>, target: string, read: (id: string) => Promise<MsgResult<T>>,
  reload: () => Promise<void>, publish: (data: T | null) => void): Promise<void> {
  if (scope.reading || !scope.rows) return reload();
  const gen = scope.generation;
  const result = await read(target).catch(() => uncertainRequest);
  if (scope.current() && gen === scope.generation && result.ok && result.data) publish(result.data);
}
