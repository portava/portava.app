import { historyRowChanged } from '../features/telegraph/sharing/historyVisibility.ts'; import { showAlert } from '../lib/showAlert.ts';
import { useConversationTyping } from '../features/telegraph/lifecycle/useConversationTyping.ts';
/**
 * useGroupChat — fetch and send messages in trip or circle group threads.
 *
 * Handles all 5 states:
 *   loading, empty (no messages), no-access (left/removed), pending-invite, error
 *
 * Translation display hook: shows translated body when available;
 * otherwise shows original_body. No-op until Task #7 populates translation rows.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useThreadOutbox } from '../features/telegraph/outbox/useThreadOutbox.ts';
import { mergePendingMessages, recoverPendingMessages, withoutPendingMessages } from '../features/telegraph/outbox/pendingMessages.ts'; import { takeBackIfRefused } from '../features/telegraph/outbox/refusedCard.ts';
import {
  getTripChat,
  getCircleChat,
  sendMessage, cancelPendingMessage,
  editThreadMessage,
  deleteMessage,
  getThreadMessages, checkThreadAccess,
  type MsgResult,
  type GroupChatResult,
  type GroupThread,
  type Message,
} from '../services/messaging.ts';
import { useSession } from '../context/SessionContext.tsx'; import { SIGN_IN_UNCHECKED } from '../services/signInMissing.ts';
import {
  telegraphRealtime,
  type TelegraphEvent,
} from '../services/telegraphRealtimeService.ts';
import { useReconnectCatchUp } from '../features/telegraph/hooks/useReconnectCatchUp.ts'; import { isAccessLoss, useCompactPlaybackSource } from '../features/telegraph/media/useCompactPlaybackSource.ts'; // §6.3 T62
import { editErrorCopy } from '../features/telegraph/messageActions/messageActionRules.ts'; import { sendFailureFrom } from '../features/telegraph/lifecycle/readState.ts'; import { errorCopy } from '../lib/errorCopy.ts';

function makeClientId(): string {
  return `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}



export type GroupChatState =
  | 'loading'
  | 'active'
  | 'no_access'
  | 'pending_invite'
  | 'error';

export interface GroupChatData {
  state: GroupChatState;
  thread: GroupThread | null;
  messages: Message[];
  sending: boolean;
  errorMessage: string | null;
  typingUserIds: string[];
  reload: () => void;
  /** `clientId`: the message in `messages` that this send made. */ send: (body: string, replyToId?: string) => Promise<{ ok: boolean; clientId?: string }>;
  retrySend: (clientId: string) => Promise<void>;
  cancelSend: (clientId: string) => Promise<void>;
  notifyTyping: (isTyping: boolean) => void;
  /** Resolves `ok: true` only when the server accepted the edit; otherwise carries the copy to show. */
  edit: (messageId: string, body: string) => Promise<{ ok: boolean; message?: string }>;
  remove: (messageId: string) => Promise<void>;
  loadMore: () => Promise<void>;
}

export function useGroupChat(
  type: 'trip' | 'circle',
  id: string | null | undefined,
): GroupChatData {
  const { userId, sessionRevision } = useSession();
  const [state, setState] = useState<GroupChatState>('loading');
  const [thread, setThread] = useState<GroupThread | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [sending, setSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { typingUserIds, notifyTyping } = useConversationTyping(state === 'active' ? thread?.id ?? null : null, userId);
  const threadIdRef = useRef<string | null>(null);
  threadIdRef.current = thread?.id ?? null;
  const sendingRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const identity = JSON.stringify([type, id, userId, sessionRevision]);
  const identityRef = useRef(identity); identityRef.current = identity;
  useEffect(() => { setMessages([]); setThread(null); setState('loading'); setSending(false); sendingRef.current = false; loadingOlderRef.current = false; }, [identity]);

  const readScope = useRef({ key: identity, epoch: 0, issued: 0, applied: 0, open: false, historyRevision: undefined as string | undefined });
  if (readScope.current.key !== identity) readScope.current = { key: identity, epoch: readScope.current.epoch + 1, issued: 0, applied: 0, open: false, historyRevision: undefined as string | undefined };
  useEffect(() => () => { readScope.current.epoch += 1; }, []);

  // A denied read ends the current interval even if the viewer, trip and
  // thread IDs all stay the same. Invalidate callbacks before clearing state.
  const closeAccess = useCallback((reason: 'pending_invite'|'no_access') => {
    readScope.current.epoch += 1; readScope.current.open = false;
    threadIdRef.current = null;
    loadingOlderRef.current = false;
    sendingRef.current = false;
    setSending(false);
    setThread(null);
    setMessages([]);
    setErrorMessage(null);
    setState(reason);
  }, []);
  const interval = readScope.current.epoch;
  const canAct = useCallback(() => state === 'active' && !!thread && threadIdRef.current === thread.id
    && identityRef.current === identity && readScope.current.epoch === interval,
    [identity, interval, state, thread]);

  const load = useCallback(async () => {
    if (!id) return;
    setState('loading');
    setErrorMessage(null);

    const scope = readScope.current; const request = ++scope.issued; const epoch = scope.epoch;
    const res = type === 'trip'
      ? await getTripChat(id)
      : await getCircleChat(id);

    if (identityRef.current !== identity || readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    scope.applied = request;
    if (!res.ok) {
      if (res.errorKind === SIGN_IN_UNCHECKED && scope.open) { setState('active'); return; } // nothing was asked: an open chat stays, and its poll asks again
      if (isAccessLoss(res) || res.errorKind === 'unauthenticated') {
        const errMsg = (res as any).message ?? '';
        if (errMsg.includes('pending') || errMsg.includes('invite')) {
          closeAccess('pending_invite');
        } else {
          closeAccess('no_access');
        }
        return;
      }
      setState('error');
      setErrorMessage(errorCopy(res.message, 'Failed to load chat'));
      return;
    }

    // Guard: apiGet can resolve {ok:true, data:null} (e.g. unconfigured builds)
    const d = res.data as
      | ({ thread?: GroupThread; messages?: Message[] } & Partial<GroupChatResult> & Record<string, any>)
      | null;

    if (d?.thread) {
      // Nested shape: { thread, messages } — thread + first page in one call.
      if (d.thread.memberAccess === 'removed') { closeAccess('no_access'); return; }
      scope.historyRevision = d.historyRevision;
      setThread(d.thread); scope.open = true;
      setMessages((previous) => mergePendingMessages(d.messages ?? [], previous));
      setState('active');
      return;
    }

    if (d?.threadId) {
      // Flat shape: the winning GET /trips/:tripId/chat (and circle) handler
      // returns { threadId, threadType, title, tripId, circleOwnerId } with no
      // thread object and no messages. Synthesize the GroupThread and fetch
      // the first message page via the thread-messages endpoint.
      const synthesized: GroupThread = {
        id: d.threadId,
        threadType: (d.threadType as GroupThread['threadType']) ?? type,
        tripId: d.tripId ?? (type === 'trip' ? id : null),
        circleOwnerId: d.circleOwnerId ?? (type === 'circle' ? id : null),
        title: d.title ?? '',
        status: (d as any).status ?? 'active',
        lastMessageAt: (d as any).lastMessageAt ?? null,
        createdAt: (d as any).createdAt ?? null,
        // The flat handler only responds 200 to accepted members; removed
        // members get a forbidden error handled above.
        memberAccess: 'active',
      };
      const msgRes = await getThreadMessages(d.threadId, undefined, 'group_chat'); // census-telegraph T431: GroupChatScreen draws only shared cards as themselves
      if (identityRef.current !== identity || readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
      scope.applied = request;
      // DV-83: a first page that could not be read is NOT an empty chat. It
      // used to open as 'active' with no messages, which told a member their
      // trip chat was silent when the read had simply failed.
      if (!msgRes.ok || !msgRes.data) { if (msgRes.errorKind === SIGN_IN_UNCHECKED && scope.open) { setState('active'); return; }
        if (isAccessLoss(msgRes) || msgRes.errorKind === 'unauthenticated') { closeAccess('no_access'); return; }
        setState('error');
        setErrorMessage(errorCopy(msgRes.message, 'Failed to load messages'));
        return;
      }
      scope.historyRevision = msgRes.data.historyRevision;
      setThread(synthesized); scope.open = true;
      // Endpoint returns newest-first; reverse into chronological order
      // (same convention as useThreadMessages / loadMore).
      const confirmed = [...(msgRes.data.messages ?? [])].reverse();
      setMessages((previous) => mergePendingMessages(confirmed, previous));
      setState('active');
      return;
    }

    setState('error');
    setErrorMessage('Failed to load chat');
  }, [type, id, identity, closeAccess]);

  useEffect(() => {
    if (id) load();
  }, [load, id]);

  // Silent refetch — merges new/updated messages without flipping to 'loading'.
  const silentRefresh = useCallback(async () => {
    const tid = threadIdRef.current;
    if (!tid || AppState.currentState !== 'active') return;
    const key = identityRef.current;
    const scope = readScope.current; const request = ++scope.issued; const epoch = scope.epoch;
    const res = await getThreadMessages(tid, undefined, 'group_chat');
    if (readScope.current !== scope || scope.epoch !== epoch || request < scope.applied) return;
    scope.applied = request;
    if (identityRef.current !== key || threadIdRef.current !== tid) return;
    // The server re-authorizes every read. A member removed while this screen
    // was open (or while the device was away) is told so, rather than left
    // looking at a conversation they are no longer in.
    if (isAccessLoss(res) || res.errorKind === 'unauthenticated') { closeAccess('no_access'); return; }
    if (!res.ok || !res.data) return;
    const incoming = res.data.messages ?? [];
    if (scope.historyRevision !== res.data.historyRevision) {
      // A smaller membership window is not another page. Retire older reads as well.
      scope.historyRevision = res.data.historyRevision;
      scope.epoch++;
      loadingOlderRef.current = false;
      sendingRef.current = false;
      setSending(false);
      setMessages(prev => mergePendingMessages([...incoming].reverse(), prev));
      return;
    }
    setMessages((prev) => {
      if (!incoming.length) return prev.some(row => row.deliveryStatus !== 'sending' && row.deliveryStatus !== 'failed')
        ? mergePendingMessages([], prev) : prev;
      // Replace any confirmed incoming messages; keep still-pending optimistic ones
      const confirmedIds = new Set(incoming.map((m) => m.id));
      const confirmedClients = new Set(incoming.map((m) => m.clientId).filter(Boolean));
      const byId = new Map<string, Message>();
      for (const m of prev) {
        // Drop optimistic 'sending'/'failed' messages that were confirmed server-side
        if (!m.clientId || (!confirmedIds.has(m.id) && !((m.deliveryStatus === 'sending' || m.deliveryStatus === 'failed') && confirmedClients.has(m.clientId)))) byId.set(m.id, m);
      }
      let changed = false;
      for (const m of incoming) {
        const had = byId.get(m.id);
        if (!had || historyRowChanged(had, m)) changed = true;
        byId.set(m.id, m);
      }
      if (!changed && byId.size === prev.length) return prev;
      return Array.from(byId.values()).sort((a, b) =>
        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
      );
    });
  }, [closeAccess]);

  useThreadOutbox(canAct() ? thread?.id ?? null : null, userId, (pending) => {
    if (canAct()) setMessages(previous => recoverPendingMessages(previous, pending));
  }, () => { if (canAct()) void silentRefresh(); }, message => { if (canAct()) setErrorMessage(message); }, ids => { if (canAct()) setMessages(previous => withoutPendingMessages(previous, ids)); });

  // TEL-F10 — a member who was offline or backgrounded catches up on return.
  // See useReconnectCatchUp for why this is a re-read and not the owner-only
  // `/chat/sync` repair endpoint.
  useReconnectCatchUp(() => { void silentRefresh(); }, !!id);
  useCompactPlaybackSource(thread?.id ?? null, messages, state === 'active' || state === 'loading', silentRefresh); // §6.3 T62: no access / pending / error stops compact playback; while a video plays, the chat is re-read on a bound (a REMOVED member gets no event)
  // Realtime: refresh on message events; handle typing events
  useEffect(() => {
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => {
      const tid = threadIdRef.current;
      if (!tid || evt.threadId !== tid) return;

      if (
        evt.type === 'member.left' ||
        evt.type === 'message.created' ||
        evt.type === 'message.updated' ||
        evt.type === 'message.translated'
      ) {
        void silentRefresh();
        return;
      }

    });
    return unsub;
  }, [silentRefresh]);

  const verifySeat = useCallback(async () => {
    const tid = threadIdRef.current;
    if (!tid || AppState.currentState !== 'active') return;
    const scope = readScope.current;
    const epoch = scope.epoch;
    const request = ++scope.issued;
    const res = await checkThreadAccess(tid);
    if (readScope.current !== scope || scope.epoch !== epoch || threadIdRef.current !== tid || request < scope.applied) return;
    // A positive probe must never supplant a message read or resurrect a closed interval.
    if (isAccessLoss(res) || res.errorKind === 'unauthenticated') closeAccess('no_access');
  }, [closeAccess]);

  // A dropped removal event can leave a healthy stream open. Reserve time for the round trip.
  useEffect(() => {
    if (state !== 'active') return;
    const timer = setInterval(() => {
      if (AppState.currentState !== 'active' || !threadIdRef.current) return;
      if (telegraphRealtime.getStatus() === 'open') void verifySeat(); else void silentRefresh();
    }, 3_000);
    return () => clearInterval(timer);
  }, [state, silentRefresh, verifySeat]);

  const send = useCallback(async (body: string, replyToId?: string): Promise<{ ok: boolean; clientId?: string }> => {
    if (!canAct() || !thread || !body.trim() || sendingRef.current) return { ok: false };
    const requestIdentity = identityRef.current;
    sendingRef.current = true;
    const clientId = makeClientId();
    const optimistic: Message = {
      id: clientId,
      clientId,
      threadId: thread.id,
      senderId: userId ?? '',
      body: body.trim(),
      originalBody: body.trim(),
      displayBody: body.trim(),
      createdAt: new Date().toISOString(),
      editedAt: null,
      deleted: false,
      msgType: 'text',
      subtype: null,
      replyToId: replyToId ?? null,
      deliveryStatus: 'sending',
      translationStatus: null,
      translationLabel: null,
      translated: false,
      canShowOriginal: false,
      senderName: null,
      senderHandle: null,
      senderAvatarUrl: null,
    } as unknown as Message;
    setSending(true);
    setMessages((prev) => [...prev, optimistic]);
    let res: MsgResult<Message>;
    try { res = await sendMessage(thread.id, body.trim(), { clientId, ...(replyToId ? { replyToId } : {}) }); }
    catch (error) { res = { ok: false, data: null, errorKind: 'db_error', message: errorCopy(error, 'Message could not be sent.') }; }
    if (!canAct() || identityRef.current !== requestIdentity) return { ok: false, clientId };
    sendingRef.current = false;
    if (res.ok && res.data) {
      setMessages((prev) => {
        const withoutOptimistic = prev.filter((m) => m.clientId !== clientId);
        return withoutOptimistic.some((message) => message.id === res.data?.id) ? withoutOptimistic : [...withoutOptimistic, { ...(res.data as Message), deliveryStatus: 'sent' as const }];
      });
    } else {
      setMessages((prev) =>
        prev.map((m) =>
          m.clientId === clientId ? { ...m, deliveryStatus: 'failed' as const, sendFailure: sendFailureFrom(res) } : m,
        ),
      );
    }
    setSending(false);
    return { ok: res.ok, clientId };
    // userId must be a dep: a stale null senderId makes the optimistic
    // message render as incoming instead of outgoing.
  }, [thread, userId, canAct]);

  const cancelSend = useCallback(async (clientId: string) => {
    if (!canAct()) return;
    const identity = identityRef.current;
    await cancelPendingMessage(clientId);
    if (!canAct() || identityRef.current !== identity) return;
    setMessages((previous) => previous.filter((message) => message.clientId !== clientId || message.deliveryStatus === 'sent'));
  }, [canAct]);

  const retrySend = useCallback(async (clientId: string) => {
    const failed = messages.find((m) => m.clientId === clientId);
    if (!canAct() || !failed || !thread || sendingRef.current || failed.deliveryStatus !== 'failed') return;
    const requestIdentity = identityRef.current;
    sendingRef.current = true; setSending(true);
    setMessages((prev) =>
      prev.map((m) =>
        m.clientId === clientId ? { ...m, deliveryStatus: 'sending' as const, sendFailure: null } : m,
      ),
    );
    let res: MsgResult<Message>;
    try { res = await sendMessage(thread.id, failed.body ?? '', { clientId, replyToId: failed.replyToId ?? undefined, msgType: failed.msgType, subtype: failed.subtype ?? undefined }); }
    catch (error) { res = { ok: false, data: null, errorKind: 'db_error', message: errorCopy(error, 'Message could not be sent.') }; }
    if (!canAct() || identityRef.current !== requestIdentity) return;
    sendingRef.current = false; setSending(false);
    if (res.ok && res.data) {
      setMessages((prev) => {
        const withoutOptimistic = prev.filter((m) => m.clientId !== clientId);
        return withoutOptimistic.some((message) => message.id === res.data?.id) ? withoutOptimistic : [...withoutOptimistic, { ...(res.data as Message), deliveryStatus: 'sent' as const }];
      });
    } else if (!takeBackIfRefused(clientId, res, (ids) => setMessages((prev) => withoutPendingMessages(prev, ids)))) {
      setMessages((prev) =>
        prev.map((m) =>
          m.clientId === clientId ? { ...m, deliveryStatus: 'failed' as const, sendFailure: sendFailureFrom(res) } : m,
        ),
      );
    }
  }, [messages, thread, canAct]);

  const edit = useCallback(async (messageId: string, body: string) => {
    const tid = threadIdRef.current;
    if (!tid || !canAct()) return { ok: false, message: editErrorCopy(undefined, 'This conversation is not open yet.') };
    // The canonical edit route: it keeps the previous body as a version and
    // refuses on an end-to-end encrypted thread (WP-08, TM-TEL-D2).
    const key = identityRef.current; const scope = readScope.current; const epoch = scope.epoch;
    const res = await editThreadMessage(tid, messageId, body);
    if (identityRef.current !== key || threadIdRef.current !== tid || readScope.current !== scope || scope.epoch !== epoch) return { ok: false };
    if (res.ok && res.data) {
      scope.applied = ++scope.issued; // A confirmed edit supersedes any older in-flight page.
      const updated = res.data;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...m, ...updated, originalBody: updated.body, displayBody: updated.body, translated: false, translationStatus: 'pending' as const, translationLabel: null, canShowOriginal: false }
            : m,
        ),
      );
      return { ok: true };
    }
    // The edit sheet shows this in place and keeps the typed text; an Alert
    // on top of it would stack a second surface over the one that failed.
    return { ok: false, message: editErrorCopy(res.code, res.message) };
  }, [canAct]);

  const remove = useCallback(async (messageId: string) => {
    if (!canAct()) return;
    const scope = readScope.current; const epoch = scope.epoch;
    const res = await deleteMessage(messageId);
    if (readScope.current !== scope || scope.epoch !== epoch) return;
    if (res.ok) {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, deleted: true, body: null, displayBody: null, originalBody: null, mediaUrl: null, mediaThumbnailUrl: null } : m)),
      );
    } else {
      showAlert('Could not delete message', errorCopy(res.message, 'Please try again.'));
    }
  }, [canAct]);

  // In-flight guard for loadMore — rapid scroll-to-top events would otherwise
  // fire overlapping fetches for the same page and prepend duplicates.

  const loadMore = useCallback(async () => {
    if (!canAct() || !thread || messages.length === 0) return;
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    const scope = readScope.current; const epoch = scope.epoch; const applied = scope.applied;
    try {
      const oldest = messages[0];
      const res = await getThreadMessages(thread.id, oldest.createdAt, 'group_chat', oldest.sequence);
      if (readScope.current !== scope || scope.epoch !== epoch || scope.applied !== applied) return;
      if (isAccessLoss(res) || res.errorKind === 'unauthenticated') { closeAccess('no_access'); return; }
      if (res.ok && res.data) {
        if (scope.historyRevision !== res.data.historyRevision) {
          closeAccess('no_access');
          void load();
          return;
        }
        const older = [...(res.data.messages ?? [])].reverse();
        setMessages((prev) => {
          // De-dupe against what's already rendered (silentRefresh or a
          // concurrent fetch may have delivered some of these messages).
          const existingIds = new Set(prev.map((m) => m.id));
          const fresh = older.filter((m) => !existingIds.has(m.id));
          return fresh.length > 0 ? [...fresh, ...prev] : prev;
        });
      }
    } finally {
      if (readScope.current === scope && scope.epoch === epoch) loadingOlderRef.current = false;
    }
  }, [thread, messages, canAct, closeAccess, load]);

  return { state, thread, messages, sending, errorMessage, typingUserIds, reload: load, send, retrySend, cancelSend, notifyTyping, edit, remove, loadMore };
}
