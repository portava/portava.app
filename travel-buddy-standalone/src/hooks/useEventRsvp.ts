/**
 * useEventRsvp — manages the full RSVP / join / waitlist / leave state machine
 * for a single event, decoupled from any particular screen.
 *
 * OUTCOME REPORTING (spec §7 / signal-audit §3a)
 * ---------------------------------------------
 * This hook is the chokepoint every event RSVP passes through, so outcome
 * emission lives here rather than at each screen — the same reason the shared
 * admin guard and openDirectThread exist. Wire it once and no caller can
 * forget it.
 *
 * Why this matters: the signal audit found that attribution, not capture, is
 * the gap. Every outcome table exists, but none carries a reference back to
 * rank_events, so the funnel query ("of the impressions served in session X,
 * which led to a join?") has no key to join on. On this tree exactly ONE
 * outcome was being emitted anywhere — `save`, from SaveButton — which means
 * the instrumentation was biased toward precisely the passive-engagement
 * metric the spec rejects.
 *
 * WHAT EMITS, AND WHAT DELIBERATELY DOES NOT
 * ------------------------------------------
 * The outcome enum is tap | save | join | rsvp | attended. It has no way to
 * express degrees of intent, so anything ambiguous is left unemitted. Under-
 * reporting is recoverable later; over-reporting silently poisons the data the
 * v2 weights get fitted on, and nobody would ever see it.
 *
 *   handleRsvp('going')   → 'rsvp'   a definite commitment to attend
 *   handleAcceptOffer     → 'join'   waitlist offer accepted; now confirmed
 *
 *   handleRsvp('maybe' | 'interested')
 *       NOT emitted. Both are real but much weaker than 'going' — in the
 *       spec's hierarchy they sit below "saved place/plan", and the enum
 *       cannot say so. Emitting 'rsvp' for them would rank a shrug equal to a
 *       commitment.
 *   handleRsvp('cant_go')
 *       NOT emitted. It is a negative signal; recording it as an outcome
 *       would invert its meaning.
 *   handleRequestJoin
 *       NOT emitted. A request awaits host approval — it is intent, not an
 *       outcome. It becomes one only if the host accepts, which happens
 *       elsewhere.
 *   handleJoinWaitlist
 *       NOT emitted. Joining a queue is not joining an event.
 *   handleJoinChat
 *       NOT emitted. Genuine engagement, but the closest hierarchy rung is
 *       "Telegraph conversation" and no enum value expresses it. Left for a
 *       future outcome value rather than mapped onto a wrong one.
 *   handleLeave / handleLeaveWaitlist
 *       NOT emitted. Negative outcomes.
 *
 * Every emission is gated on the API call actually succeeding, so a failed
 * RSVP never reports one. fireRankOutcome is fire-and-forget and swallows its
 * own errors, so this can never block or break an RSVP.
 *
 * sessionId is optional and threads through from the feed that served the
 * impression. When absent the row still lands with (user_id, item_id), which
 * supports the time-window heuristic attribution described in signal-audit
 * §3a option 3 — less precise, but not nothing.
 *
 * A WAITLIST OFFER CAN GO AWAY WHILE IT IS ON SCREEN
 * --------------------------------------------------
 * A host lowering capacity withdraws the surplus live offers (4359), and an
 * offer lapses or is filled. So every Accept answer ends in a fresh read
 * (`onRefresh`) while the screen is open:
 *   seat receipt     → 'join' once, "You're in!", read.
 *   refusal (4xx)    → the server's own words, read. Nothing here calls it a
 *                      capacity change; the server's message is the evidence.
 *   uncertain        → no alert, no outcome, never resent. `seatUnconfirmed`
 *                      holds the seat actions until a read that starts after
 *                      the answer replaces the event on screen.
 * After the screen is gone (navigation, or an account change, which remounts
 * it) a late answer shows nothing and reads nothing; a seat receipt still
 * records its one 'join'. A Leave confirmation acts only for the account and
 * the screen that opened it.
 */
import { useState, useCallback, useLayoutEffect, useRef } from 'react';
import { Alert } from 'react-native';
import {
  rsvpEvent, leaveEvent, joinWaitlist, leaveWaitlist,
  acceptWaitlistOffer, requestToJoinEvent, joinEventChat,
  type EventDetail, type EventRsvpStatus,
} from '../services/events.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fireRankOutcome } from './useRankOutcome.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { tr } from '../i18n/index.ts';

interface UseEventRsvpReturn {
  busy: boolean;
  handleRsvp: (status: EventRsvpStatus) => Promise<void>;
  handleLeave: () => Promise<void>;
  handleJoinWaitlist: () => Promise<void>;
  handleLeaveWaitlist: () => Promise<void>;
  handleAcceptOffer: () => Promise<void>;
  handleRequestJoin: (message?: string) => Promise<boolean>;
  handleJoinChat: (onThreadId: (threadId: string) => void) => Promise<void>;
}

interface UseEventRsvpOptions {
  /**
   * Session UUID from the feed response that served this event's impression.
   * Narrows outcome attribution to a specific feed load. Omit when the event
   * was reached directly (deep link, search, notification) — the outcome still
   * records and remains attributable heuristically.
   */
  sessionId?: string | null;
  /** Hold admission controls until a fresh read confirms the viewer's current status. */
  onUnconfirmed?: () => Promise<void>;
}

export function useEventRsvp(
  event: EventDetail | null,
  onRefresh: () => Promise<void>,
  onEventChange?: (updater: (e: EventDetail) => EventDetail) => void,
  options: UseEventRsvpOptions = {},
): UseEventRsvpReturn {
  const [busy, setBusy] = useState(false);
  const sessionId = options.sessionId ?? null;

  const reconcile = options.onUnconfirmed ?? onRefresh;
  const alive = useRef(true);
  const shown = useRef(event);
  useLayoutEffect(() => {
    alive.current = true;
    shown.current = event;
    return () => { alive.current = false; };
  }, [event]);

  const submitting = useRef(false);
  const requestSeat = useCallback(async (id: string, status?: EventRsvpStatus) => {
    if (submitting.current) return null;
    submitting.current = true;
    setBusy(true);
    try {
      return status ? await rsvpEvent(id, status) : await acceptWaitlistOffer(id);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }, []);

  const handleRsvp = useCallback(async (status: EventRsvpStatus) => {
    if (!event) return;
    const res = await requestSeat(event.id, status);
    if (!res) return;
    if (!res.ok) {
      if (!alive.current) return;
      if (res.uncertain) { await reconcile(); return; }
      Alert.alert(tr('events.rsvpFailed'), errorCopy(res.message, tr('events.couldNotUpdateRsvp')));
      return;
    }

    const data = res.data;
    if (data?.status === 'waitlisted') {
      if (!alive.current) return;
      Alert.alert(tr('events.addedToWaitlist'), errorCopy(data.message, tr('events.youNowWaitlist')));
      await onRefresh();
      return;
    }
    if (status === 'going' && event.myRsvp !== 'going') {
      fireRankOutcome(event.id, 'events', 'rsvp', sessionId);
    }
    if (!alive.current) return;
    if (onEventChange) {
      onEventChange((e) => e.id !== event.id || e.myRsvp === status ? e : ({
        ...e,
        myRsvp: status,
        counts: {
          ...e.counts,
          going: status === 'going' ? e.counts.going + 1
            : e.myRsvp === 'going' ? e.counts.going - 1
            : e.counts.going,
        },
      }));
    }
    await onRefresh();
  }, [event, onRefresh, onEventChange, sessionId, requestSeat, reconcile]);

  const confirmLeave = useCallback(async (waitlist: boolean) => {
    if (!event || submitting.current) return;
    const owner = captureMessagingOwnerRequest();
    let answered = false;
    const question = waitlist ? tr('events.leaveWaitlistQuestion') : tr('events.leaveEventQuestion');
    Alert.alert(question, waitlist ? tr('events.yourPositionQueueWillRemoved') : tr('events.yourRsvpWillRemoved'), [
      { text: tr('common.cancel'), style: 'cancel', onPress: () => { answered = true; } },
      {
        text: tr('common.leave'), style: 'destructive',
        onPress: async () => {
          if (answered || submitting.current || !alive.current || shown.current !== event || !owner?.isCurrent()) return;
          answered = true;
          submitting.current = true;
          setBusy(true);
          try {
            const leave = waitlist ? leaveWaitlist : leaveEvent;
            const res = await leave(event.id, { owner, isCurrent: () => alive.current && shown.current === event });
            if (!alive.current || !owner.isCurrent()) return;
            if (!res.ok) { await reconcile(); return; }
            await onRefresh();
          } finally {
            submitting.current = false;
            if (alive.current) setBusy(false);
          }
        },
      },
    ]);
  }, [event, onRefresh, reconcile]);

  const handleLeave = useCallback(() => confirmLeave(false), [confirmLeave]);
  const handleLeaveWaitlist = useCallback(() => confirmLeave(true), [confirmLeave]);

  const handleJoinWaitlist = useCallback(async () => {
    if (!event || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      const res = await joinWaitlist(event.id);
      if (!alive.current) return;
      if (res.uncertain) { await reconcile(); return; }
      if (!res.ok) { Alert.alert(tr('common.error'), errorCopy(res.message, tr('events.couldNotJoinWaitlist'))); return; }
      Alert.alert(tr('events.addedToWaitlist'), tr('events.youQueue', { position: res.data?.position ?? '' }));
      await onRefresh();
    } finally {
      submitting.current = false;
      if (alive.current) setBusy(false);
    }
  }, [event, onRefresh, reconcile]);

  const handleAcceptOffer = useCallback(async () => {
    if (!event) return;
    // A suspended app can deliver the tap before its countdown callback.
    if (event.myWaitlistOfferExpiresAt && Date.parse(event.myWaitlistOfferExpiresAt) <= Date.now()) {
      await onRefresh();
      return;
    }
    const res = await requestSeat(event.id);
    if (!res) return;
    if (res.ok) {
      // Accepting a waitlist offer converts a queue position into a confirmed
      // attendance — the strongest rung this hook can observe. The receipt is
      // this account's and this event's, so it counts even if the screen has
      // since been left.
      fireRankOutcome(event.id, 'events', 'join', sessionId);
      if (!alive.current) return;
      Alert.alert(tr('events.youreIn'), tr('events.yourRsvpHasBeenConfirmed'));
      await onRefresh();
      return;
    }
    if (!alive.current) return;
    if (res.uncertain) {
      // The seat may have been taken. Never resend: hold the actions and read.
      await reconcile();
      return;
    }
    // A definite refusal: the offer was withdrawn, filled, lapsed or closed.
    // The server's message is the only evidence of which; show it as sent,
    // then replace the stale offer on screen with a fresh read.
    Alert.alert(tr('common.error'), errorCopy(res.message, tr('events.couldNotAcceptOffer')));
    await onRefresh();
  }, [event, onRefresh, sessionId, requestSeat, reconcile]);

  const handleRequestJoin = useCallback(async (message?: string): Promise<boolean> => {
    if (!event) return false;
    setBusy(true);
    const res = await requestToJoinEvent(event.id, message);
    setBusy(false);
    if (!res.ok) { Alert.alert(tr('common.error'), errorCopy(res.message, tr('events.couldNotSendRequest'))); return false; }
    Alert.alert(tr('events.requestSent'), tr('events.theHostWillReviewRequest'));
    return true;
  }, [event]);

  const handleJoinChat = useCallback(async (onThreadId: (id: string) => void) => {
    if (!event) return;
    setBusy(true);
    const res = await joinEventChat(event.id);
    setBusy(false);
    if (!res.ok) { Alert.alert(tr('common.error'), errorCopy(res.message, tr('events.couldNotJoinChat'))); return; }
    if (res.data?.threadId) onThreadId(res.data.threadId);
  }, [event]);

  return {
    busy,
    handleRsvp,
    handleLeave,
    handleJoinWaitlist,
    handleLeaveWaitlist,
    handleAcceptOffer,
    handleRequestJoin,
    handleJoinChat,
  };
}
