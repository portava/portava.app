import { readStoredTelegraphRecommendation } from '../services/storedTelegraphRecommendation.ts';
import { onTagDisplayRevision } from '../services/tagDisplayWatch.ts';
import { useConversationTyping } from '../features/telegraph/lifecycle/useConversationTyping.ts';
/**
 * Messaging hooks — same {data, loading, error, reload} shape as other hooks.
 * All reads/writes go through src/services/messaging.ts → API server.
 *
 * Polling:
 *   - useMyThreads    — refreshes the inbox every 7 s while the app is active.
 *   - useThreadMessages — merges new messages every 3 s while the app is active.
 *   Both hooks pause polling when AppState leaves 'active' and resume on return.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useThreadOutbox } from '../features/telegraph/outbox/useThreadOutbox.ts';
import { mergePendingMessages } from '../features/telegraph/outbox/pendingMessages.ts';
import { cursorOf, mergeResumed, resumeFromCursor } from '../features/telegraph/connection/sequenceResume.ts'; import { useCompactPlaybackSource, isAccessLoss } from '../features/telegraph/media/useCompactPlaybackSource.ts'; // §6.3 T62 — on this line so no cited line moves
import { noteThreadCursor } from '../features/telegraph/connection/sequenceCursorStore.ts';
import { AppState, type AppStateStatus } from 'react-native';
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
  type MessageVerdict,
  type MessagePermissionResult,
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
import { useSnapshotCache } from './useSnapshotCache.ts'; import { sendFailureFrom } from '../features/telegraph/lifecycle/readState.ts';

// When realtime is connected we lean on pushed events and poll only as a slow
// safety net. When realtime is unavailable the service reports 'polling' and
// these intervals carry the full load.
const THREAD_POLL_MS = 3_000;
const INBOX_POLL_MS = 7_000;
const UNREAD_POLL_MS = 15_000;

/** How long a peer is shown as "typing" before we auto-clear it. */


function makeClientId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// ── Message permission (for profile / passport) ───────────────────────────────

export function useMessagePermission(userId: string | null | undefined) {
  const [verdict, setVerdict] = useState<MessageVerdict | null>(null);
  const [result, setResult] = useState<MessagePermissionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(null);
    const res = await getMessagePermission(userId);
    if (res.ok && res.data) {
      setResult(res.data as MessagePermissionResult);
      setVerdict((res.data as MessagePermissionResult).verdict);
    } else {
      setError(res.message ?? 'Failed to load message permission');
    }
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    reload();
  }, [reload]);

  const send = useCallback(
    async (previewText?: string) => {
      if (!userId) return { ok: false, data: null, errorKind: 'config_error' as const };
      const res = await sendMessageRequest(userId, previewText);
      return res;
    },
    [userId],
  );

  return { verdict, result, loading, error, reload, send };
}

// ── Outgoing request status (for sender-side "Waiting for reply" state) ───────

export function useOutgoingRequestStatus(otherUserId: string | null | undefined) {
  const [pending, setPending] = useState<boolean | null>(null); const [requestId, setRequestId] = useState<string | null>(null); // WP-08 TEL-F03: the id a Cancel needs
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    if (!otherUserId) return;
    setLoading(true);
    const res = await getOutgoingRequestStatus(otherUserId);
    if (res.ok && res.data) { setPending(res.data.pending); setRequestId(res.data.pending ? res.data.requestId ?? null : null); }
    setLoading(false);
  }, [otherUserId]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { pending, requestId, loading, reload };
}

// ── Incoming message requests (for Request Inbox) ─────────────────────────────

export function useIncomingMessageRequests() {
  const [data, setData] = useState<MessageRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getIncomingMessageRequests();
    if (res.ok) setData((res.data as any)?.requests ?? []);
    else setError(res.message ?? 'Failed to load message requests');
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const accept = useCallback(async (requestId: string) => {
    const res = await acceptMessageRequest(requestId);
    if (res.ok) setData((prev) => prev.filter((r) => r.requestId !== requestId));
    return res;
  }, []);

  const decline = useCallback(async (requestId: string) => {
    const res = await declineMessageRequest(requestId);
    if (res.ok) setData((prev) => prev.filter((r) => r.requestId !== requestId));
    return res;
  }, []);

  return { data, loading, error, reload, accept, decline };
}

// ── Threads list (with inbox polling) ─────────────────────────────────────────

export function useMyThreads() {
  // Cache key bumped to v2: pre-fix snapshots could carry threads whose
  // otherMembers profile join silently failed (BP), painting "Unknown" from
  // a locally-cached copy even after the server-side fix shipped. The v2 key
  // makes every client fetch fresh data once instead of trusting old bytes.
  const { snapshot, save: saveSnapshot, clear: clearSnapshot } = useSnapshotCache<ThreadSummary[]>('messages_v2');
  const [data, setData] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  // True once the first network response has been applied; prevents snapshot
  // from overwriting fresher network data if AsyncStorage is unusually slow.
  const networkFetchedRef = useRef(false);
  const mountedAtRef = useRef(Date.now());

  // Paint snapshot immediately when AsyncStorage read completes (second open).
  useEffect(() => {
    if (snapshot === null) return;
    if (networkFetchedRef.current) return; // network already painted fresher data
    setData(snapshot);
    setLoading(false);
    if (__DEV__) {
      const elapsed = Date.now() - mountedAtRef.current;
      // eslint-disable-next-line no-console
      console.log(`[PerfTiming] Messages second=${elapsed}ms`);
    }
  }, [snapshot]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getMyThreads();
    if (res.ok) {
      const threads: ThreadSummary[] = (res.data as any)?.threads ?? [];
      setData(threads);
      saveSnapshot(threads); // persist first page for next open
    } else {
      setError(res.message ?? 'Failed to load threads');
    }
    networkFetchedRef.current = true;
    setLoading(false);
  }, [saveSnapshot]);

  /**
   * Pull-to-refresh: wipe the snapshot so the next mount starts fresh, then
   * do a full network reload.
   */
  const refresh = useCallback(async () => {
    clearSnapshot();
    networkFetchedRef.current = false;
    setRefreshing(true);
    setError(null);
    const res = await getMyThreads();
    if (res.ok) {
      const threads: ThreadSummary[] = (res.data as any)?.threads ?? [];
      setData(threads);
      saveSnapshot(threads);
    } else {
      setError(res.message ?? 'Failed to load threads');
    }
    networkFetchedRef.current = true;
    setRefreshing(false);
  }, [clearSnapshot, saveSnapshot]);

  const lastInboxSigRef = useRef<string | null>(null); const silentPoll = useCallback(async () => {
    if (appStateRef.current !== 'active') return;
    const res = await getMyThreads();
    if (res.ok && res.data) {
      const threads: ThreadSummary[] = (res.data as any).threads ?? []; const sig = JSON.stringify(threads); if (sig === lastInboxSigRef.current) return; lastInboxSigRef.current = sig; // unchanged inbox: no re-render and no AsyncStorage write (this polls every 7 s, app-wide)
      setData(threads);
      saveSnapshot(threads);
    }
  }, [saveSnapshot]);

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
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => {
      if (
        evt.type === 'message.created' ||
        evt.type === 'thread.updated' ||
        evt.type === 'member.left' ||
        evt.type === 'request.accepted'
      ) {
        void silentPoll();
      }
    });
    return unsub;
  }, [silentPoll]);

  return { data, loading, refreshing, error, reload, refresh };
}

// ── Thread chat (with message polling) ────────────────────────────────────────

export function useThreadMessages(threadId: string | null) {
  const { userId } = useSession();
  // Use a stable placeholder key when threadId is null so the hook call is unconditional.
  const snapshotKey = threadId ? `messages:tag-safe-thread:${threadId}` : 'messages:tag-safe-thread:__none__';
  const { snapshot, save: saveSnapshot, clear: clearSnapshot } = useSnapshotCache<Message[]>(snapshotKey);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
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

  const readScope = useRef({ key: `${userId}:${threadId}`, epoch: 0, issued: 0, applied: 0 });
  if (readScope.current.key !== `${userId}:${threadId}`) readScope.current = { key: `${userId}:${threadId}`, epoch: readScope.current.epoch + 1, issued: 0, applied: 0 };
  useEffect(() => () => { readScope.current.epoch += 1; }, []);

  // Reset per-thread tracking whenever the thread changes.
  useEffect(() => {
    networkFetchedRef.current = false;
    mountedAtRef.current = Date.now();
    // Clear the previous thread's messages immediately — otherwise they stay
    // visible (and mergeable) until the new thread's fetch resolves.
    setMessages([]);
    setLoading(true);
    setError(null); setAccessLost(false);
    sendingRef.current = false; setSending(false);
  }, [threadId, userId]);

  // Paint snapshot immediately when AsyncStorage read completes (second open).
  useEffect(() => {
    if (snapshot === null) return;
    if (networkFetchedRef.current) return; // network already painted fresher data
    setMessages(snapshot.map(tagSafeMessageSnapshot));
    setLoading(false);
    if (__DEV__) {
      const elapsed = Date.now() - mountedAtRef.current;
      // eslint-disable-next-line no-console
      console.log(`[PerfTiming] Thread second=${elapsed}ms`);
    }
  }, [snapshot]);

  const reload = useCallback(async () => {
    if (!threadId) return;
    setLoading(true);
    setError(null);
    const scope = readScope.current; const request = ++scope.issued; const epoch = scope.epoch;
    const res = await getThreadMessages(threadId);
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    scope.applied = request;
    // Fence: the user switched threads while this fetch was in flight — the
    // result belongs to the old thread, so drop it.
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (res.ok && res.data) {
      const msgs = [...(res.data.messages ?? [])].reverse();
      setMessages((previous) => mergePendingMessages(msgs, previous)); setAccessLost(false);
      // Only cache confirmed server messages — exclude optimistic entries.
      const toCache = msgs.filter(
        (m) => m.deliveryStatus !== 'sending' && m.deliveryStatus !== 'failed',
      );
      saveSnapshot(toCache.map(tagSafeMessageSnapshot));
    } else {
      setError(res.message ?? 'Failed to load messages'); if (isAccessLoss(res)) setAccessLost(true);
    }
    networkFetchedRef.current = true;
    setLoading(false);
  }, [threadId, userId, saveSnapshot]);

  const silentPoll = useCallback(async () => {
    if (!threadId || appStateRef.current !== 'active' || sendingRef.current) return;
    const scope = readScope.current; const request = ++scope.issued; const epoch = scope.epoch;
    const res = await getThreadMessages(threadId);
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    // Fence: discard results that arrive after the user switched threads.
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (!res.ok || !res.data) { if (isAccessLoss(res)) setAccessLost(true); return; } // §6.3 T62: a refused poll is an access loss, not silence
    scope.applied = request; networkFetchedRef.current = true; setLoading(false);
    const incoming = [...(res.data.messages ?? [])].reverse();
    if (incoming.length === 0) return;
    setMessages((prev) => {
      const incomingById = new Map(incoming.map((m) => [m.id, m]));
      const existingIds = new Set(prev.map((m) => m.id));
      const fresh = incoming.filter((m) => !existingIds.has(m.id));

      // Merge translation updates for existing messages whose status resolved
      // since the last render (pending → translated/failed/skipped).
      // Only replace the entry when status actually changes to avoid flicker.
      let hasTranslationUpdate = false;
      const confirmedClients = new Set(incoming.map((message) => message.clientId).filter(Boolean));
      const updated = prev.filter((message) => !(message.deliveryStatus === 'sending' || message.deliveryStatus === 'failed') || !confirmedClients.has(message.clientId)).map((m) => {
        const edited = incomingById.get(m.id); if (edited && (edited.editedAt !== m.editedAt || edited.deleted !== m.deleted || JSON.stringify(edited.tags ?? []) !== JSON.stringify(m.tags ?? []))) { hasTranslationUpdate = true; return edited; } // WP-08 TEL-F07: an edit or delete replaces the stale copy
        if (m.translationStatus === 'pending') { const refreshed = incomingById.get(m.id);
          if (refreshed && refreshed.translationStatus !== 'pending') {
            hasTranslationUpdate = true;
            return refreshed;
          }
        }
        return m;
      });

      if (fresh.length === 0 && !hasTranslationUpdate) return prev;
      if (fresh.length === 0) return updated;
      return [...updated, ...fresh];
    });
  }, [threadId, userId]);

  const hasUserMentions = messages.some(message => message.tags?.some(tag => tag.type === 'user'));
  useEffect(() => hasUserMentions ? onTagDisplayRevision(silentPoll) : undefined, [hasUserMentions, silentPoll]);

  useThreadOutbox(threadId, userId, (pending) => setMessages((previous) => mergePendingMessages(previous, pending)), () => { void reload(); }, setError);

  // T233 (§17.2): catch up from the last acknowledged sequence before the ordinary poll, so a gap longer
  // than one page is closed instead of skipped. No cursor (server capability OFF) ⇒ no request at all.
  const messagesRef = useRef<Message[]>(messages); messagesRef.current = messages; useCompactPlaybackSource(threadId, messages, !accessLost); // §6.3 T62: compact playback stops when its message leaves this thread, or the thread leaves the viewer
  useEffect(() => { noteThreadCursor(threadId, cursorOf(messages)); }, [threadId, messages]); // §71: the stream's reconnect replays from here
  const resumeThenPoll = useCallback(async () => {
    if (!threadId || appStateRef.current !== 'active' || sendingRef.current) return;
    const scope = readScope.current; const epoch = scope.epoch;
    const outcome = await resumeFromCursor(cursorOf(messagesRef.current), async (after) => {
      const r = await resumeThreadMessages(threadId, after);
      return { ok: r.ok, status: r.errorKind === 'rate_limited' ? 429 : undefined, retryAfterSeconds: r.retryAfterSeconds ?? null, messages: r.data?.messages, resume: r.data?.resume ?? null };
    });
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (readScope.current !== scope || scope.epoch !== epoch) return;
    if (outcome.messages.length > 0) setMessages((prev) => mergeResumed(prev, outcome.messages));
    if (outcome.kind === 'fallback' && outcome.reason === 'backpressure') return; // the server is shedding: the interval poll comes back
    void silentPoll();
  }, [threadId, userId, silentPoll]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      const was = appStateRef.current; appStateRef.current = next; if (was !== 'active' && next === 'active') void resumeThenPoll(); // WP-08 TEL-F10: catch up on return, not on the next tick; T233: from the sequence cursor first
    });
    const timer = setInterval(silentPoll, THREAD_POLL_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [silentPoll, resumeThenPoll]);

  // Realtime: react to events scoped to this thread.
  useEffect(() => {
    if (!threadId) return;
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => {
      if (evt.type !== 'stream.resumed' && evt.threadId !== threadId) return;

      switch (evt.type) {
        case 'message.created':
        case 'message.updated':
        case 'message.translated':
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
  }, [threadId, silentPoll, resumeThenPoll]);

  /** Optimistically append a message, then reconcile with the server response. */
  const send = useCallback(
    async (body: string, opts?: { msgType?: string; subtype?: string; replyToId?: string; replyToBody?: string | null; replyToSenderName?: string | null; isE2ee?: boolean }) => {
      const trimmed = body.trim();
      if (!threadId || !trimmed || sendingRef.current) return;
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
      catch (error) { res = { ok: false, data: null, errorKind: 'db_error', message: error instanceof Error ? error.message : 'The message could not be sent.' }; }
      if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return res;
      if (res.ok && res.data) {
        const server = res.data as Message;
        setMessages((prev) => {
          // Replace the optimistic placeholder; drop if the real one already
          // arrived via realtime/poll to avoid duplicates.
          const withoutTemp = prev.filter((m) => m.clientId !== clientId);
          if (withoutTemp.some((m) => m.id === server.id)) return withoutTemp;
          return [...withoutTemp, { ...server, deliveryStatus: 'sent' as const }];
        });
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === clientId ? { ...m, deliveryStatus: 'failed' as const, sendFailure: sendFailureFrom(res) } : m,
          ),
        );
      }
      setSending(false);
      sendingRef.current = false;
      return res;
    },
    // userId must be a dep: a stale null senderId makes the optimistic
    // message render as incoming instead of outgoing.
    [threadId, userId],
  );

  /** Resend a previously-failed optimistic message (matched by its clientId). */
  const cancelSend = useCallback(async (clientId: string) => {
    await cancelPendingMessage(clientId);
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    setMessages((previous) => previous.filter((message) => message.clientId !== clientId || message.deliveryStatus === 'sent'));
  }, [threadId, userId]);

  const retrySend = useCallback(
    async (clientId: string) => {
      if (!threadId || sendingRef.current) return;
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
      }); } catch (error) { res = { ok: false, data: null, errorKind: 'db_error', message: error instanceof Error ? error.message : 'The message could not be sent.' }; }
      if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return res;
      sendingRef.current = false; setSending(false);
      if (res.ok && res.data) {
        const server = res.data as Message;
        setMessages((prev) => {
          const withoutTemp = prev.filter((m) => m.clientId !== clientId);
          if (withoutTemp.some((m) => m.id === server.id)) return withoutTemp;
          return [...withoutTemp, { ...server, deliveryStatus: 'sent' as const }];
        });
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === clientId ? { ...m, deliveryStatus: 'failed' as const, sendFailure: sendFailureFrom(res) } : m,
          ),
        );
      }
      return res;
    },
    [threadId, messages, userId],
  );

  const retry = useCallback(
    async (messageId: string) => {
      const res = await retryTranslation(messageId);
      if (res.ok) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? { ...m, translationStatus: 'pending' as const, translationLabel: null }
              : m,
          ),
        );
      }
      return res;
    },
    [],
  );

  /**
   * Pull-to-refresh: wipe the per-thread snapshot so the next mount starts
   * fresh, then do a full network reload.
   */
  const refresh = useCallback(async () => {
    if (!threadId) return;
    clearSnapshot();
    networkFetchedRef.current = false;
    setLoading(true);
    setError(null);
    const scope = readScope.current; const request = ++scope.issued; const epoch = scope.epoch;
    const res = await getThreadMessages(threadId);
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    scope.applied = request;
    // Fence: discard results that arrive after the user switched threads.
    if (activeThreadIdRef.current !== threadId || activeOwnerIdRef.current !== userId) return;
    if (res.ok && res.data) {
      const msgs = [...(res.data.messages ?? [])].reverse();
      setMessages((previous) => mergePendingMessages(msgs, previous)); setAccessLost(false);
      const toCache = msgs.filter(
        (m) => m.deliveryStatus !== 'sending' && m.deliveryStatus !== 'failed',
      );
      saveSnapshot(toCache.map(tagSafeMessageSnapshot));
    } else {
      setError(res.message ?? 'Failed to load messages'); if (isAccessLoss(res)) setAccessLost(true);
    }
    networkFetchedRef.current = true;
    setLoading(false);
  }, [threadId, userId, clearSnapshot, saveSnapshot]);

  return {
    messages,
    loading,
    error,
    sending,
    typingUserIds,
    reload,
    refresh,
    send,
    retrySend, cancelSend,
    notifyTyping,
    retry,
  };
}

// ── Unread counts (for tab badge) ─────────────────────────────────────────────

/**
 * Each useUnreadCounts() caller holds independent state (the tab badge in
 * (tabs)/_layout.tsx is its own instance), so a screen that stamps counts as
 * viewed (e.g. the Activity Center calling markNotificationsRead) cannot reach
 * the badge's state directly. This module-level broadcast lets it optimistically
 * patch every mounted instance (pass a partial counts object) or ask them all
 * to refetch from the server (pass null).
 */
type UnreadCountsPatch = Partial<{
  messages: number;
  notifications: number;
  meetups: number;
  newHighlights: number;
}>;
const unreadCountsListeners = new Set<(patch: UnreadCountsPatch | null) => void>();

export function broadcastUnreadCounts(patch: UnreadCountsPatch | null): void {
  unreadCountsListeners.forEach((listener) => listener(patch));
}

export function useUnreadCounts() {
  const [messages, setMessages] = useState(0);
  const [notifications, setNotifications] = useState(0);
  const [meetups, setMeetups] = useState(0);
  const [newHighlights, setNewHighlights] = useState(0);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  const refresh = useCallback(async () => {
    const res = await getUnreadCounts(); // `degraded` names a bucket the server could NOT count: keep what was last measured for it, never a false zero (TELEGRAPH lane 2026-10-03)
    if (res.ok && res.data) { const unknown = new Set(res.data.degraded ?? []);
      if (!unknown.has('messages')) setMessages(res.data.messages ?? 0);
      if (!unknown.has('notifications')) setNotifications(res.data.notifications ?? 0);
      if (!unknown.has('meetups')) setMeetups(res.data.meetups ?? 0);
      if (!unknown.has('newHighlights')) setNewHighlights(res.data.newHighlights ?? 0);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Cross-instance sync: apply optimistic patches / refetch requests sent via
  // broadcastUnreadCounts (e.g. the Activity Center zeroing the notifications
  // badge the moment it gains focus).
  useEffect(() => {
    const listener = (patch: UnreadCountsPatch | null) => {
      if (patch === null) {
        void refresh();
        return;
      }
      if (patch.messages !== undefined) setMessages(patch.messages);
      if (patch.notifications !== undefined) setNotifications(patch.notifications);
      if (patch.meetups !== undefined) setMeetups(patch.meetups);
      if (patch.newHighlights !== undefined) setNewHighlights(patch.newHighlights);
    };
    unreadCountsListeners.add(listener);
    return () => { unreadCountsListeners.delete(listener); };
  }, [refresh]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
      if (next === 'active') refresh();
    });
    const timer = setInterval(() => {
      if (appStateRef.current === 'active') refresh();
    }, UNREAD_POLL_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [refresh]);

  return { messages, notifications, meetups, newHighlights, refresh };
}

export { markThreadRead, markHighlightsViewed };

// ── Language settings ─────────────────────────────────────────────────────────

export function useLanguageSettings() {
  const [data, setData] = useState<LanguageSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getMyLanguageSettings();
    if (res.ok && res.data) setData(res.data as LanguageSettings);
    else setError(res.message ?? 'Failed to load language settings');
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const update = useCallback(
    async (patch: Partial<Omit<LanguageSettings, 'translation_updated_at'>>) => {
      const res = await updateMyLanguageSettings(patch);
      if (res.ok && res.data) setData(res.data as LanguageSettings);
      return res;
    },
    [],
  );

  return { data, loading, error, reload, update };
}

import { redactCachedMentions, withoutCachedUserTags } from '../services/tagDisplayPrivacy.ts';

function tagSafeMessageSnapshot(message: Message): Message {
  if (message.replyToTags?.length) message = { ...message, replyToBody: redactCachedMentions(message.replyToBody, message.replyToTags), replyToTags: undefined };
  if (message.msgType === 'ai_recommendation') {
    const card = readStoredTelegraphRecommendation(message.body);
    const body = card ? JSON.stringify(card) : '';
    return { ...message, body, displayBody: body, originalBody: body, translated: false, tags: [] };
  }
  if (!message.tags?.some(tag => tag.type === 'user')) return message;
  // Translations have different coordinates. Cache the sanitized original
  // when its annotations cannot certify a separate translated string.
  const body = redactCachedMentions(message.body, message.tags);
  return { ...message, body, displayBody: body, originalBody: body, translated: false,
    tags: withoutCachedUserTags(message.tags) };
}
