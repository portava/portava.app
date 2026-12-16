/**
 * Telegraph §7.2 / §7.3 / §30A.15 — read state that works while you look at it.
 *
 * WHAT WAS BROKEN (TELEGRAPH lane, 2026-10-03)
 * ============================================
 *   1. SEEN WAS STAMPED ONCE. The thread screen called `POST /threads/:id/read`
 *      from a mount effect and never again, and the trip/circle chat never
 *      called it at all. A message that arrived while the person was looking
 *      at the conversation stayed unread: their badge counted it, and its
 *      sender's receipt said "Sent" for a message that had been read.
 *   2. RECEIPTS WERE READ ONCE. Both screens read every member's
 *      `last_read_at` from `message_thread_members` when the thread opened and
 *      never refreshed it, although the server publishes `read.updated` and
 *      `message.seen` the moment a read lands. "Seen" appeared only after the
 *      sender left the conversation and came back.
 *   3. A FAILED RECEIPT READ SAID "SENT". The read's error was never looked at,
 *      so an outage produced an empty copy and every message read "Sent" — a
 *      claim that nobody had read it, which nobody had measured.
 *
 * WHAT THIS DOES
 * ==============
 *   - Marks SEEN with the newest message actually rendered (`seenThreshold`),
 *     through the message-anchored `POST /threads/:id/seen`, and only while the
 *     screen is FOCUSED and the app is in the FOREGROUND — §7.2's "push
 *     delivery, app launch and background rendering do not count as seen". It
 *     re-marks whenever a newer message is rendered, never repeats a mark that
 *     succeeded, and does not hammer one that failed: it retries when the
 *     threshold changes or the screen comes back into view.
 *   - Reads receipts for the caller's own messages from
 *     `GET /threads/:id/receipts` (the server applies the §14.3 window and only
 *     ever reports who read the caller's OWN messages), and reads again when
 *     the server says a read happened, when a new message of theirs is
 *     accepted, when the app returns to the foreground, and — only while the
 *     realtime stream is not open — on a slow timer.
 *   - Keeps a failed read DISTINCT: `receiptsState: 'unavailable'`, which the
 *     status renders as "read status unavailable", not "Sent".
 *   - Observes the server's live `message.delivered` receipts for this thread.
 *
 * Stale responses are fenced by a generation counter: a receipts answer that
 * arrives after a newer request was issued, or after the thread changed, is
 * dropped rather than painted over the newer one.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { telegraphRealtime, type TelegraphEvent } from '../../../services/telegraphRealtimeService.ts';
import { useSocialVersion } from '../../../hooks/useSocialVersion.ts';
import { broadcastUnreadCounts } from '../../../hooks/useMessaging.ts';
import { fetchReceipts, markSeen, markDelivered, type MessageReceipt } from './lifecycleApi.ts'; import { readerFacesFor, receiptPage } from './readerFaces.ts'; // T295: the chips' faces come with the receipt
import {
  deliveryFromPayload,
  isServerMessageId,
  ownMessageStatus,
  seenThreshold,
  type DeliveryObservation,
  type OwnMessageStatus,
  type ReceiptsState,
} from './readState.ts';

/** The server refuses more than this many ids per receipts call (`RECEIPTS_MAX_IDS`). */
export const RECEIPTS_MAX_IDS = 100;
/** Several read events in a burst cost one refetch. */
export const RECEIPTS_REFRESH_DEBOUNCE_MS = 400;
/** The safety net while no realtime stream is open to say a read happened. */
export const RECEIPTS_FALLBACK_POLL_MS = 20_000;

/** What the hook needs from a message. `Message` from services/messaging satisfies it. */
export interface ReadStateMessage {
  id: string;
  senderId: string;
  createdAt: string;
  sequence?: number | null;
  deliveryAcknowledgementRequired?: boolean;
  deleted?: boolean;
  deliveryStatus?: 'sending' | 'sent' | 'failed' | null;
}

export interface ThreadReadState {
  /** Null for a message that is not the caller's, or whose receipt has not been read yet. */
  statusFor: (m: ReadStateMessage) => OwnMessageStatus | null;
  /** The receipt for the long-press sheet. Null when unknown — never a guessed SENT. */
  receiptFor: (m: ReadStateMessage) => MessageReceipt | null;
  /** Who has read one of the caller's messages, for the reader chips. */
  readersFor: (m: ReadStateMessage) => string[];
  readerFaces: ReadonlyMap<string, string>;
  receiptsState: ReceiptsState;
  refreshReceipts: () => void;
}

function isForeground(s: AppStateStatus | null | undefined): boolean {
  return s === 'active';
}

export function useThreadReadState(args: {
  threadId: string | null | undefined;
  messages: readonly ReadStateMessage[];
  viewerId: string | null | undefined;
  sessionRevision?: number;
  /** Only IDs reported viewable by the list; absence is not evidence of seeing. */
  visibleMessageIds?: readonly string[];
}): ThreadReadState {
  const { threadId, messages, viewerId, visibleMessageIds = [] } = args;

  // ── Is the person looking? ────────────────────────────────────────────────
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const [foreground, setForeground] = useState(isForeground(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => setForeground(isForeground(next)));
    return () => { sub?.remove?.(); };
  }, []);
  const looking = focused && foreground;

  const social = useSocialVersion();
  const identity = JSON.stringify([viewerId, threadId, args.sessionRevision, social]);
  // Delivery is acknowledged after receipt of a concrete sequenced message.
  // Visibility still controls SEEN separately. Older servers expose no sequence.
  const deliveryThreshold = useMemo(() => seenThreshold(messages.filter(m => m.deliveryAcknowledgementRequired === true && Number.isSafeInteger(m.sequence))), [messages]);
  useEffect(() => {
    if (!threadId || !viewerId || !deliveryThreshold) return;
    void markDelivered(threadId, deliveryThreshold);
  }, [threadId, viewerId, deliveryThreshold, args.sessionRevision]);

  // ── SEEN ──────────────────────────────────────────────────────────────────
  const threshold = useMemo(() => { const visible = new Set(visibleMessageIds); return seenThreshold(messages.filter(message => visible.has(message.id))); }, [messages, visibleMessageIds]);
  const scope = useMemo(() => ({ active: false }), [identity]);
  useLayoutEffect(() => { scope.active = true; return () => { scope.active = false; }; }, [scope]);
  const marked = useRef<{ threadId: string; id: string } | null>(null);
  const failed = useRef<{ threadId: string; id: string } | null>(null);
  const marking = useRef<symbol | null>(null);
  const [markTick, setMarkTick] = useState(0);

  useEffect(() => { marked.current = null; failed.current = null; marking.current = null; }, [identity]);

  // Coming back into view is a fresh chance for a mark that failed.
  useEffect(() => { if (looking) failed.current = null; }, [looking]);

  useEffect(() => {
    if (!threadId || !viewerId || !threshold || !looking || marking.current) return;
    const same = (r: { threadId: string; id: string } | null) => r?.threadId === threadId && r.id === threshold;
    if (same(marked.current) || same(failed.current)) return;
    const mark = Symbol(); marking.current = mark;
    const target = { threadId, id: threshold };
    void markSeen(threadId, threshold).then((r) => {
      if (!scope.active || marking.current !== mark) return;
      if (marking.current === mark) marking.current = null;
      if (r.ok) {
        marked.current = target;
        // The badge reads unread counts from the server; ask it again now that
        // this read has landed rather than on its next 15-second tick.
        broadcastUnreadCounts(null);
      } else {
        failed.current = target;
      }
      // A newer message may have been rendered while this was in flight.
      setMarkTick((n) => n + 1);
    });
  }, [threadId, viewerId, threshold, looking, markTick, scope]);

  // ── RECEIPTS ──────────────────────────────────────────────────────────────
  const ownIds = useMemo(() => {
    if (!viewerId) return [] as string[];
    return messages
      .filter((m) => m.senderId === viewerId && !m.deleted && isServerMessageId(m.id)
        && m.deliveryStatus !== 'sending' && m.deliveryStatus !== 'failed')
      .slice()
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, RECEIPTS_MAX_IDS)
      .map((m) => m.id);
  }, [messages, viewerId]);
  const idsKey = ownIds.join(',');
  const ownIdSet = useMemo(() => new Set(ownIds), [idsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Use object identity so A → B → A cannot restore an older A response.
  const page = useMemo(() => ({ scope, ownIdSet, active: false, generation: 0 }), [scope, ownIdSet]);
  useLayoutEffect(() => {
    page.active = true;
    return () => { page.active = false; page.generation++; };
  }, [page]);
  const empty = useMemo(() => ({
    page, receipts: new Map<string, MessageReceipt>(), readerFaces: readerFacesFor([]),
    deliveries: new Map<string, DeliveryObservation>(), receiptsState: 'idle' as ReceiptsState,
  }), [page]);
  const [saved, save] = useState(empty);
  const { receipts, readerFaces, deliveries, receiptsState } = saved.page === page ? saved : empty;

  const refreshReceipts = useCallback(() => {
    if (!page.active || !threadId || !viewerId || !ownIdSet.size) return;
    const gen = ++page.generation;
    save(prev => prev.page === page && prev.receiptsState !== 'idle' ? prev : { ...empty, receiptsState: 'loading' });
    void fetchReceipts(threadId, [...ownIdSet]).then(r => {
      if (!page.active || gen !== page.generation) return;
      const rows = r.ok && r.data?.threadId === threadId ? receiptPage(r.data.receipts, ownIdSet, viewerId) : null;
      if (r.ok && rows) {
        const faces = readerFacesFor(rows.values(), r.data.readerFacesDegraded ? undefined : r.data.readerFaces);
        save(prev => ({ ...(prev.page === page ? prev : empty), receipts: rows, readerFaces: faces, receiptsState: 'ready' }));
      } else if (!r.ok && ['network', 'db_error', '500', '502', '503', '504'].includes(r.error)) {
        // A transient outage leaves the proven count, never a list of identities or a stale Unsend.
        save(prev => {
          const seen = new Map<string, MessageReceipt>();
          if (prev.page === page) for (const [id, row] of prev.receipts) {
            if (row.status === 'SEEN') seen.set(id, { ...row, seenByUserIds: [] });
          }
          return { ...empty, receipts: seen, receiptsState: 'unavailable' };
        });
      } else {
        save({ ...empty, receiptsState: 'unavailable' });
      }
    });
  }, [page, threadId, viewerId, ownIdSet, empty]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback((delay = RECEIPTS_REFRESH_DEBOUNCE_MS) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; refreshReceipts(); }, delay);
  }, [refreshReceipts]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, [page]);

  // Coalesce initial focus and load, then refresh on foreground or new messages.
  useEffect(() => {
    if (threadId && ownIdSet.size && looking) {
      if (timer.current) clearTimeout(timer.current);
      refreshReceipts();
    }
  }, [threadId, ownIdSet, looking, refreshReceipts]);

  // The server says a read or a delivery happened in THIS thread.
  useEffect(() => {
    if (!threadId || !viewerId) return;
    const unsub = telegraphRealtime.subscribe((evt: TelegraphEvent) => {
      if (!page.active || (evt.threadId && evt.threadId !== threadId)) return;
      if (evt.type === 'member.left' || evt.type === 'user.blocked' || evt.type === 'access.revoked') {
        ++page.generation;
        save(empty);
        scheduleRefresh();
        return;
      }
      if (evt.type === 'stream.resumed') { scheduleRefresh(); return; }
      if (evt.threadId !== threadId) return;
      if (evt.type === 'message.delivered') {
        const d = deliveryFromPayload(evt.payload ?? null);
        if (d && ownIdSet.has(d.messageId)) save(prev => {
          const current = prev.page === page ? prev : empty;
          return { ...current, deliveries: new Map(current.deliveries).set(d.messageId, d.observation) };
        });
        return;
      }
      if (evt.type === 'read.updated') {
        // A timestamp alone cannot prove this reader was eligible for a given
        // message (membership window, blocks, and zero-recipient threads).
        scheduleRefresh();
        return;
      }
      if (evt.type === 'message.seen') scheduleRefresh();
    });
    return unsub;
  }, [threadId, viewerId, scheduleRefresh, page, ownIdSet, empty]);

  // The safety net: with no open stream nobody will say a read happened.
  useEffect(() => {
    if (!threadId || !looking) return;
    const id = setInterval(() => {
      if (telegraphRealtime.getStatus() !== 'open') refreshReceipts();
    }, RECEIPTS_FALLBACK_POLL_MS);
    return () => clearInterval(id);
  }, [threadId, looking, refreshReceipts]);

  // ── Answers ───────────────────────────────────────────────────────────────
  const statusFor = useCallback((m: ReadStateMessage): OwnMessageStatus | null => {
    if (!viewerId || m.senderId !== viewerId || m.deleted || !page.active) return null;
    if (m.deliveryStatus === 'sending' || m.deliveryStatus === 'failed') {
      return ownMessageStatus({ deliveryStatus: m.deliveryStatus, receiptsState });
    }
    const receipt = receipts.get(m.id) ?? null;
    const delivery = deliveries.get(m.id) ?? null;
    if (receipt || m.deliveryStatus === 'sent' || delivery) {
      return ownMessageStatus({ deliveryStatus: m.deliveryStatus ?? null, receipt, receiptsState, delivery });
    }
    // Not read yet (or outside the newest RECEIPTS_MAX_IDS): say nothing rather
    // than a "Sent" that would read as "unread" — unless the read failed.
    if (receiptsState === 'unavailable' && ownIdSet.has(m.id)) return { kind: 'receipt_unavailable' };
    return null;
  }, [viewerId, receipts, deliveries, receiptsState, ownIdSet, page]);

  const receiptFor = useCallback((m: ReadStateMessage): MessageReceipt | null => {
    if (!viewerId || m.senderId !== viewerId || m.deleted || !page.active) return null;
    const r = receipts.get(m.id) ?? null;
    if (!r) return null;
    // A failed refresh leaves only SEEN trustworthy; a SENT copy may be stale.
    if (receiptsState === 'unavailable' && r.status !== 'SEEN') return null;
    return r;
  }, [viewerId, receipts, receiptsState, page]);

  const readersFor = useCallback((m: ReadStateMessage): string[] => {
    const r = receiptFor(m);
    return r && r.status === 'SEEN' ? r.seenByUserIds : [];
  }, [receiptFor]);

  return { statusFor, receiptFor, readersFor, readerFaces, receiptsState, refreshReceipts };
}
