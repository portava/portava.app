/**
 * ActiveSafeReturnCard
 *
 * Persistent banner showing the active Safe Return session countdown,
 * status, and action buttons. Render on the plan detail screen.
 * Tapping it expands to a full-screen modal.
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Alert, ActivityIndicator,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { closeThenNavigate, closeThenRun } from '../../lib/deferredNavigate.ts'; import { showAlert } from '../../lib/showAlert.ts';
import { router as appRouter, useRouter } from 'expo-router';
// NOTE — deliberate exception to the app-wide Portava share icon.
// The Share2 usages below are Safe Return *live-location* actions ("Share
// Location" / "Share Location Now"): a safety broadcast of the traveller's
// position to their emergency contacts. They are NOT Portava content sharing
// (posts, media, trips, events, places, stamps), which is the documented scope
// of PortavaShareIcon. Keeping the generic Lucide glyph here is intentional —
// it visually separates a safety action from an ordinary share affordance.
// Do not swap these for PortavaShareIcon in a global share-icon audit.
import { Shield, CheckCircle, Clock, X, PhoneCall, MapPin, ChevronRight, Share2, MessageCircle } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import {
  confirmSafe,
  cancelSession,
  extendTimer,
  getActiveSession,
  startLiveShare,
  getSessionContacts,
  type SafeReturnSession,
  type SessionContact,
} from '../../services/safeReturn.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { useOneAtATime } from '../../hooks/useOneAtATime.ts';
import { captureMessagingLogin, captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { forgetShareStarts } from '../../services/safeReturnShareReceipt.ts';
import { SessionShares } from './LiveShareStatusCard.tsx';
import { EmergencyHelpSheet } from './EmergencyHelpSheet.tsx'; import { liveShareNoticeCopy, LIVE_SHARE_NOT_STARTED } from '../../lib/liveShareRecipient.ts';
import { SafeReturnPendingReview } from './SafeReturnPendingReview.tsx';
import { LayoverNote } from './LayoverNote.tsx';
import { tellTimerAnswer, type TimerAnswer } from './timerAnswers.ts';
import { ARRIVED, layoverRule, SAFE, useLayoverArrival, withinArrivalLimit, withKnownLayover, type ArrivalResult } from './timerLayover.ts';
import { readTimerNow, refusalWords } from './timerRefusal.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  session: SafeReturnSession;
  onSessionEnded?: (timerId: string) => void;
  onSessionUpdated?: (session: SafeReturnSession) => void;
  compact?: boolean;
  /** Both for the layover's own page. Everywhere else the timer says itself whether it belongs to a layover. */
  deadlineLocked?: boolean; onConfirmArrival?: () => Promise<ArrivalResult>;
}

// ── Countdown hook ────────────────────────────────────────────────────────────

function useCountdown(timerEndAt: string | null): string {
  const [display, setDisplay] = useState('');

  useEffect(() => {
    function tick() {
      if (!timerEndAt) { setDisplay(''); return; }
      const ms = new Date(timerEndAt).getTime() - Date.now();
      if (ms <= 0) { setDisplay('Expired'); return; }
      const totalSec = Math.floor(ms / 1000);
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;
      if (h > 0) setDisplay(`${h}h ${String(m).padStart(2, '0')}m`);
      else setDisplay(`${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
    }
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [timerEndAt]);

  return display;
}

// ── Status helpers ────────────────────────────────────────────────────────────

const STATUS_COLOR: Record<string, string> = {
  pending: '#F5A623',
  active:  color.deep,
  missed:  color.signal,
  safe:    color.success,
  cancelled: color.mute,
};

const STATUS_LABEL: Record<string, string> = {
  pending:   'Setting up',
  active:    'Active',
  missed:    'Check-in missed',
  safe:      'Safe ✓',
  cancelled: 'Cancelled',
};

const CANCEL_NOT_CONFIRMED = ['Not cancelled', 'Safe Return could not confirm the cancellation. Your timer may still be running. Check it and try again.'] as const;
const CLOSED_AFTER_ALL = ['Timer closed', 'This timer is closed. There is nothing more to cancel.'] as const;
const ALREADY_CLOSED = ['Timer already closed', 'This timer was already closed, so there was nothing to cancel.'] as const;

/** From its end time on a timer counts as missed, also before the server has recorded that. The countdown draws the card again at that moment. */ export const statusAt = ({ status, timerEndAt }: SafeReturnSession, now: number) => (status === 'active' && timerEndAt !== null && Date.parse(timerEndAt) <= now ? 'missed' : status); const statusNow = (session: SafeReturnSession) => statusAt(session, Date.now());
/** The server closes a missed timer only by "I'm Safe". A cancellation of it is always refused. */ const canCancel = (session: SafeReturnSession) => statusNow(session) !== 'missed';

// ── Component ─────────────────────────────────────────────────────────────────

export function ActiveSafeReturnCard(props: Props) {
  const scope = usePrivateSurfaceKey();
  const { id, status, liveShareEnabled } = props.session;
  const key = JSON.stringify([scope, id, status, liveShareEnabled]);
  // A pending timer is not being monitored: no countdown, no "I'm Safe" and no
  // extension. The traveler reviews it and explicitly starts or cancels it.
  if (status === 'pending') return <PendingCard key={key} {...props} />;
  return <RunningTimer key={id} cardKey={key} {...props} />;
}

interface TimerActions {
  /** One of the writes below is on its way. */
  loading: boolean;
  submitTimer: (action: 'safe' | 'extend', onEnded: () => void) => void;
  cancelTimer: (onEnded: () => void) => void;
}

/**
 * Holds "I'm Safe", "+15 min" and "Cancel" above the card. A failed token refresh makes Discovery
 * anonymous, not the person, so these three go by the login. The card starts over when the Discovery
 * viewer comes back, which the press itself can cause by renewing the token. Its write and the answer
 * must survive that, also on a page that puts this card away then: a press goes out and its failure is
 * told as long as the login lasts. Only the page is not called any more once the card has gone: it hears
 * of the answer by itself (timerAnswers.ts).
 */
function RunningTimer({ cardKey, ...props }: Props & { cardKey: string }) {
  const { session, onSessionEnded, onSessionUpdated } = props;
  const layoverArrival = useLayoverArrival(session);
  const onConfirmArrival = props.onConfirmArrival ?? layoverArrival;
  const [loading, setLoading] = useState(false);
  const live = React.useRef(true);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  // One lock for all three: a late answer of one must not contradict what another has done since.
  const timerOnce = useOneAtATime();
  // Confirmed closed. A question about it can still be open.
  const closed = React.useRef(false);
  const submitTimer: TimerActions['submitTimer'] = (action, onEnded) => void timerOnce(async () => {
    const owner = captureMessagingLogin();
    // Asked for the answer. A token that cannot be had ends `owner`, and the person must still be told.
    const login = captureMessagingLogin();
    if (!owner || !login) {
      showAlert('Sign in required', 'Reopen Safe Return to check your timer.');
      return;
    }
    const isCurrent = () => login.isCurrent();
    setLoading(true);
    let reason: string | undefined;
    try {
      if (action === 'safe') {
        const confirm = async (): Promise<ArrivalResult> => {
          const r: ArrivalResult = await (onConfirmArrival ? onConfirmArrival() : confirmSafe(session.id, {owner, isCurrent})).catch(() => ({ok:false}));
          // confirmSafe does this itself. An arrival may already have closed this card.
          if (r.ok && onConfirmArrival) void forgetShareStarts(owner.ownerId, session.id);
          if (r.ok && isCurrent()) {
            closed.current = true;
            if (live.current) { onEnded(); onSessionEnded?.(session.id); }
            if (onConfirmArrival) tellTimerAnswer(login, { kind: 'closed', timerId: session.id });
          }
          return r;
        };
        const answer = await (onConfirmArrival ? withinArrivalLimit(confirm()) : confirm());
        if (answer.ok || !isCurrent()) return;
        reason = answer.reason;
      } else {
        const r = await extendTimer(session.id, 15, {owner, isCurrent});
        if (!isCurrent()) return;
        if (r.ok && r.session) {
          if (live.current) onSessionUpdated?.(withKnownLayover(r.session, session));
          return;
        }
        reason = r.reason;
      }
      const now = await readTimerNow(session, isCurrent, reason);
      // An arrival can also have been answered late, while the timer was read.
      if (!isCurrent() || closed.current) return;
      if (now.state === 'closed') {
        closed.current = true;
        if (live.current) { onEnded(); onSessionEnded?.(session.id); }
      } else if (now.state === 'open' && live.current) onSessionUpdated?.(now.session);
      showAlert(...refusalWords(action, now, reason, session));
    } finally {
      if (live.current) setLoading(false);
    }
  });

  /** The server does not cancel a timer whose check-in was missed, or one that is closed already. */
  const tellNotOpen = async (context: { owner: MessagingOwnerRequest; isCurrent: () => boolean }, onEnded: () => void) => {
    const { session: now, unavailable, featureEnabled } = await getActiveSession(context);
    if (!context.isCurrent()) return;
    // Safe Return is switched off for now: that was the refusal, and it says nothing about this timer.
    if (featureEnabled === false) { showAlert(...CANCEL_NOT_CONFIRMED); return; }
    const known = now?.id === session.id ? withKnownLayover(now, session) : session;
    const answer = props.onConfirmArrival || layoverRule(known) === 'live' ? ARRIVED : SAFE;
    if (now?.id === session.id) {
      if (live.current) onSessionUpdated?.(known);
      tellTimerAnswer(context.owner, { kind: 'open', session: known });
      // From its end time on a timer counts as missed, also in the minute before the server has recorded it.
      if (now.status === 'missed' || (now.timerEndAt !== null && Date.parse(now.timerEndAt) <= Date.now())) showAlert('Not cancelled', `The check-in time has passed, so this timer can no longer be cancelled. Press "${answer}" to close it. Until then your contacts may be alerted.`);
      // This phone's clock can be behind the server's, so it is not said that the timer still runs.
      else showAlert('Not cancelled', 'This timer could not be cancelled. Check it before you try again.');
    } else if (unavailable) {
      showAlert('Not cancelled', `This timer can no longer be cancelled. If its check-in was missed, press "${answer}" to close it. Until then your contacts may be alerted.`);
    } else {
      closed.current = true;
      if (live.current) { onEnded(); onSessionEnded?.(session.id); }
      tellTimerAnswer(context.owner, { kind: 'closed', timerId: session.id });
      if (now) tellTimerAnswer(context.owner, { kind: 'open', session: now });
      showAlert(...ALREADY_CLOSED);
    }
  };

  const cancelTimer: TimerActions['cancelTimer'] = (onEnded) => {
    // The login that is asked. Another one cannot answer for it.
    const owner = captureMessagingLogin();
    const login = captureMessagingLogin();
    const isCurrent = () => login?.isCurrent() === true;
    showAlert(
      'Cancel Safe Return?',
      'Your trusted contacts will not be notified and the session will end.',
      [
        { text: 'Keep active', style: 'cancel' },
        {
          text: 'Cancel session', style: 'destructive',
          onPress: async () => {
            if (!owner || !isCurrent()) { showAlert('Sign in required', 'Sign in again to cancel Safe Return.'); return; }
            if (closed.current) { showAlert('Timer already closed', 'This timer was already closed, so nothing more was sent.'); return; }
            if (!live.current) { showAlert('Not cancelled', 'This question was out of date, so nothing was sent. Check your timer and try again.'); return; }
            let sent = false;
            await timerOnce(async () => {
              sent = true;
              setLoading(true);
              try {
                const r = await cancelSession(session.id, { owner, isCurrent });
                if (!isCurrent()) return;
                if (r.ok) {
                  closed.current = true;
                  if (live.current) { onEnded(); onSessionEnded?.(session.id); }
                } else if (closed.current) showAlert(...ALREADY_CLOSED); // By an arrival whose answer came late.
                else if (r.error === 'not_open') await tellNotOpen({ owner, isCurrent }, onEnded);
                // A failed cancel must not look like one that worked: the timer may still alert people.
                else {
                  const now = await readTimerNow(session, isCurrent);
                  if (!isCurrent()) return;
                  if (now.state === 'closed') {
                    closed.current = true;
                    if (live.current) { onEnded(); onSessionEnded?.(session.id); }
                  }
                  if (closed.current) showAlert(...CLOSED_AFTER_ALL); else showAlert(...CANCEL_NOT_CONFIRMED);
                }
              } finally {
                if (live.current) setLoading(false);
              }
            });
            if (!sent) showAlert('Still waiting', 'Your last change to this timer has no answer yet, so nothing more was sent. Check your timer in a moment.');
          },
        },
      ],
    );
  };

  return <ActiveCard key={cardKey} {...props} onConfirmArrival={onConfirmArrival} deadlineLocked={props.deadlineLocked || layoverRule(session) !== 'none'}
    ownPage={!!props.onConfirmArrival || !!props.deadlineLocked} loading={loading} submitTimer={submitTimer} cancelTimer={cancelTimer} />;
}

function PendingCard({ session, onSessionEnded, onSessionUpdated, compact = false, onConfirmArrival }: Props) {
  const [expanded, setExpanded] = useState(false);
  const layoverArrival = useLayoverArrival(session);
  const arrive = onConfirmArrival ?? layoverArrival;
  /** For every other place that shows this timer. `login` is the one that acted. */
  const tell = (login: MessagingOwnerRequest | null, answer: TimerAnswer) => { if (login?.isCurrent()) tellTimerAnswer(login, answer); };
  // The review itself leaves an arrival to its page.
  const arrival = arrive && (async () => {
    const login = captureMessagingLogin();
    const result = await arrive();
    if (result.ok && login?.isCurrent()) {
      if (!onConfirmArrival) onSessionEnded?.(session.id);
      tell(login, { kind: 'closed', timerId: session.id });
    }
    return result;
  });
  const review = (
    <>
      <SafeReturnPendingReview
        session={session}
        linkedCard
        onStarted={(started) => {
          const open = withKnownLayover(started, session);
          onSessionUpdated?.(open);
          tell(captureMessagingLogin(), { kind: 'open', session: open });
        }}
        onEnded={() => {
          onSessionEnded?.(session.id);
          tell(captureMessagingLogin(), { kind: 'closed', timerId: session.id });
        }}
        onConfirmArrival={arrival}
      />
      {!onConfirmArrival && layoverRule(session) === 'live'
        ? <LayoverNote session={session} onOpenLayover={(path) => closeThenNavigate(() => setExpanded(false), path)} /> : null}
    </>
  );
  if (!compact) return review;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="Open Safe Return, monitoring not started" style={[styles.banner, { borderLeftColor: STATUS_COLOR.pending }]} onPress={() => setExpanded(true)}>
        <Shield size={16} color={STATUS_COLOR.pending} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.bannerStatus, { color: STATUS_COLOR.pending }]}>Monitoring not started</Text>
        </View>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>
      {expanded ? (
        <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setExpanded(false)}><ClockRoom sheet />
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Shield size={20} color={STATUS_COLOR.pending} />
              <Text style={styles.modalTitle}>Safe Return</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close Safe Return" onPress={() => setExpanded(false)} hitSlop={12}><X size={22} color={color.mute} /></Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalBody}>{review}</ScrollView>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

function ActiveCard({ session, compact = false, deadlineLocked = false, onConfirmArrival, ownPage, loading, submitTimer, cancelTimer }: Props & TimerActions & { /** On the layover's own page, which explains itself. */ ownPage: boolean }) {
  'use no memo'; const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [showEmergency, setShowEmergency] = useState(false);
  const [shareLoading, setShareLoading] = useState(false);
  const countdown = useCountdown(session.timerEndAt);
  const collapse = () => setExpanded(false);
  const handleConfirmSafe = () => submitTimer('safe', collapse);
  const handleExtend = () => submitTimer('extend', collapse);
  const handleCancel = () => cancelTimer(collapse);

  const [focused, setFocused] = useState(false);
  const [shareRevision, setShareRevision] = useState(0);
  const attempt = React.useRef(0);
  const sending = React.useRef(false);
  usePrivateFocusEffect(useCallback(() => {
    setFocused(true);
    return () => {
      ++attempt.current;
      sending.current = false;
      setShareLoading(false);
      setFocused(false);
    };
  }, []));

  const handleShareLocation = useCallback(async () => {
    if (!focused || sending.current) return;
    if (!session.liveShareEnabled) {
      Alert.alert('Not configured', 'Enable "Share my approximate area" in Safe Return settings to use this feature.');
      return;
    }
    const owner = captureMessagingOwnerRequest();
    if (!owner) {
      Alert.alert('Sign in required', 'Sign in again to share your approximate area.');
      return;
    }
    const ticket = ++attempt.current;
    const isCurrent = () => ticket === attempt.current && owner.isCurrent();
    const context = {owner, isCurrent};
    sending.current = true;
    setShareLoading(true);
    const contacts = await getSessionContacts(session.id, context);
    if (!isCurrent()) return;
    sending.current = false;
    setShareLoading(false);
    if (contacts === null) {
      Alert.alert('Error', "Could not load this session's contacts. Please try again.");
      return;
    }

    const eligible = contacts.filter(c => c.contactUserId && c.canReceiveLiveLocation);
    if (!eligible.length) {
      Alert.alert('No contacts', 'No contacts in this session have location sharing enabled.');
      return;
    }

    async function send(contact: SessionContact) {
      if (!isCurrent() || sending.current) return;
      sending.current = true;
      setShareLoading(true);
      const result = await startLiveShare(session.id, {
        recipientContactId: contact.id, reviewedRecipientUserId: contact.contactUserId, receipt: contact.shareReceipts,
      }, context);
      if (!isCurrent()) return;
      ++attempt.current;
      sending.current = false;
      setShareLoading(false);
      // A dropped acknowledgement can still leave a valid grant to withdraw.
      setShareRevision(value => value + 1);
      if (result.error === 'share_changed') {
        Alert.alert('Check your shares', 'We could not confirm the earlier share. Check who can see your area before starting a new share.');
        return;
      } else if (result.error === 'recipient_changed') {
        Alert.alert('Contact changed', 'Choose Share Location again to review your current contacts.');
        return;
      }
      if (result.error === 'not_started') return Alert.alert(...LIVE_SHARE_NOT_STARTED); if (!result.ok) {
        Alert.alert('Sharing unconfirmed', 'Check your location shares before trying again. Sharing may already be active, and an earlier share to this contact may have ended. They may not have been told.');
        return;
      }
      const notice = liveShareNoticeCopy(result, contact.contactName);
      if (notice) Alert.alert(result.replayed ? 'Sharing confirmed' : 'Contact not notified', notice);
      else Alert.alert('Sharing started', `${contact.contactName ?? 'Your contact'} can open your approximate area for 1 hour. See below what they see.`);
    }

    if (eligible.length === 1) return send(eligible[0]!);
    Alert.alert('Share with…', 'Choose a contact to share your approximate area with.', [
      ...eligible.map(c => ({ text: c.contactName ?? 'Contact', onPress: () => send(c) })),
      { text: 'Cancel', style: 'cancel', onPress: () => { if (isCurrent()) ++attempt.current; } },
    ]);
  }, [session.id, session.liveShareEnabled, focused]);

  const handleMessageCircle = useCallback(() => {
    closeThenRun(() => {
      setShowEmergency(false);
      setExpanded(false);
    }, () => router.push('/(tabs)/messages' as any));
  }, [router]);

  const shareControls = focused && session.liveShareEnabled && ['pending', 'active', 'missed'].includes(session.status)
    ? <SessionShares key={shareRevision} sessionId={session.id} /> : null;
  const layoverNote = ownPage ? null : (
    <LayoverNote session={session} disabled={loading} onOpenLayover={(path) => { if (expanded) closeThenNavigate(collapse, path); else appRouter.push(path as never); }} />
  );
  const statusColor = STATUS_COLOR[statusNow(session)] ?? color.mute;
  const statusLabel = STATUS_LABEL[statusNow(session)] ?? session.status;

  // ── Compact banner ────────────────────────────────────────────────────────

  if (compact) {
    return (
      <>
        <Pressable accessibilityRole="button" accessibilityLabel={`Open Safe Return, ${statusLabel}`} accessibilityValue={spokenValue(countdown && session.timerEndAt && (countdown === 'Expired' ? countdown : `Timer ends at ${new Date(session.timerEndAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`))} style={[styles.banner, { borderLeftColor: statusColor }]} onPress={() => setExpanded(true)}>
          <Shield size={16} color={statusColor} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.bannerStatus, { color: statusColor }]}>{statusLabel}</Text>
            {countdown ? <Text style={styles.bannerCountdown}>{countdown === 'Expired' ? countdown : `${countdown} remaining`}</Text> : null}
          </View>
          <ChevronRight size={16} color={color.mute} />
        </Pressable>
        {expanded && (
          <SafeReturnModal
            session={session}
            countdown={countdown}
            statusLabel={statusLabel}
            statusColor={statusColor}
            loading={loading}
            shareLoading={shareLoading}
            shareControls={shareControls}
            onClose={() => setExpanded(false)}
            onConfirmSafe={handleConfirmSafe}
            onExtend={handleExtend} deadlineLocked={deadlineLocked} confirmationLabel={onConfirmArrival ? ARRIVED : SAFE} layoverNote={layoverNote}
            onCancel={handleCancel}
            onEmergency={() => setShowEmergency(true)}
            onShareLocation={handleShareLocation}
            onMessageCircle={handleMessageCircle}
          >
            {/* Inside, and drawn only while open: iOS shows no sheet beside an open one. */}
            {showEmergency ? <EmergencyHelpSheet visible onClose={() => setShowEmergency(false)} tripId={session.tripId} onShareLocation={handleShareLocation} onMessageTrustedCircle={handleMessageCircle} /> : null}
          </SafeReturnModal>
        )}
      </>
    );
  }

  // ── Full card ─────────────────────────────────────────────────────────────

  return (
    <>
      <View style={[styles.card, { borderColor: statusColor }]}>
        <View style={styles.cardHeader}>
          <Shield size={18} color={statusColor} />
          <Text style={[styles.cardStatus, { color: statusColor }]}>{statusLabel}</Text>
          {countdown ? (
            <View style={styles.countdownBadge}>
              <Clock size={12} color={color.mute} />
              <Text style={styles.countdownText}>{countdown}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={onConfirmArrival ? ARRIVED : SAFE}
            accessibilityState={{ busy: Boolean(loading) }}
            style={styles.primaryBtn} onPress={handleConfirmSafe} disabled={loading}>
            {loading ? <ActivityIndicator color="#fff" size="small" /> : (
              <>
                <CheckCircle size={16} color="#fff" />
                <Text style={styles.primaryBtnText}>{onConfirmArrival ? ARRIVED : SAFE}</Text>
              </>
            )}
          </Pressable>
          {!deadlineLocked ? <Pressable accessibilityRole="button" style={styles.secondaryBtn} onPress={handleExtend} disabled={loading}>
            <Text style={styles.secondaryBtnText}>+15 min</Text>
          </Pressable> : null}
          <Pressable hitSlop={{ top: 3, bottom: 3 }} style={styles.emergencyBtn} onPress={() => setShowEmergency(true)} accessibilityRole="button" accessibilityLabel="Emergency help" testID="safe-return-emergency">
            <PhoneCall size={14} color={color.signal} />
          </Pressable>
        </View>

        {layoverNote}
        {/* Quick-action row */}
        <View style={styles.quickActions}>
          <Pressable accessibilityRole="button" accessibilityLabel="Share Location" accessibilityState={{busy:shareLoading,disabled:shareLoading}}
            style={styles.quickBtn} onPress={handleShareLocation} disabled={shareLoading}>
            {shareLoading
              ? <ActivityIndicator size="small" color={color.deep} />
              : <>
                  {/* Safety live-location action — generic glyph on purpose, not PortavaShareIcon. See note at import. */}
                  <Share2 size={13} color={color.deep} />
                  <Text style={styles.quickBtnText}>Share Location</Text>
                </>
            }
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.quickBtn} onPress={handleMessageCircle}>
            <MessageCircle size={13} color={color.deep} />
            <Text style={styles.quickBtnText}>Message Circle</Text>
          </Pressable>
        </View>

        {shareControls}
        {canCancel(session) ? <Pressable accessibilityRole="button" style={styles.cancelLink} onPress={handleCancel} disabled={loading}>
          <Text style={styles.cancelLinkText}>Cancel Safe Return</Text>
        </Pressable> : null}
      </View>
      <EmergencyHelpSheet visible={showEmergency} onClose={() => setShowEmergency(false)} tripId={session.tripId} onShareLocation={handleShareLocation} onMessageTrustedCircle={handleMessageCircle} />
    </>
  );
}

// ── Full-screen expand modal ──────────────────────────────────────────────────

function SafeReturnModal({ session, countdown, statusLabel, statusColor, loading, shareLoading, shareControls, onClose, onConfirmSafe, onExtend, onCancel, onEmergency, onShareLocation, onMessageCircle, deadlineLocked, confirmationLabel, layoverNote, children }: {
  session: SafeReturnSession; layoverNote?: React.ReactNode; deadlineLocked?: boolean; confirmationLabel?: string;
  countdown: string;
  statusLabel: string;
  statusColor: string;
  loading: boolean;
  shareLoading: boolean;
  shareControls: React.ReactNode;
  onClose: () => void;
  onConfirmSafe: () => void;
  onExtend: () => void;
  onCancel: () => void;
  onEmergency: () => void;
  onShareLocation: () => void;
  onMessageCircle: () => void;
  children?: React.ReactNode;
}) {
  'use no memo'; const audiences = [
    session.trustedCircleEnabled && 'trusted contacts',
    session.notifyHostEnabled && 'trip host',
    session.notifyTripCrewEnabled && 'trip crew',
  ].filter(Boolean);
  return (
    <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <View style={styles.modalRoot}>
        <View style={styles.modalHeader}>
          <Shield size={20} color={statusColor} />
          <Text style={styles.modalTitle}>Safe Return</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close Safe Return" onPress={onClose} hitSlop={12}><X size={22} color={color.mute} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.modalBody}>
          <View style={[styles.statusBox, { borderColor: statusColor }]}>
            <Text style={[styles.statusBoxLabel, { color: statusColor }]}>{statusLabel}</Text>
            {countdown ? <Text style={styles.statusBoxCountdown}>{countdown}</Text> : null}
          </View>

          <View style={styles.infoRow}>
            <MapPin size={14} color={color.mute} />
            <Text style={styles.infoText}>
              {audiences.length ? `Missed check-in alerts enabled for ${audiences.join(', ')}.` : 'Missed check-in alerts are set for you only.'}
            </Text>
          </View>
          {session.liveShareEnabled && (
            <View style={styles.infoRow}>
              <MapPin size={14} color={color.deep} />
              <Text style={styles.infoText}>Approximate area sharing enabled</Text>
            </View>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmationLabel ?? "I'm Safe"}
            accessibilityState={{ busy: Boolean(loading) }}
            style={styles.modalPrimaryBtn} onPress={onConfirmSafe} disabled={loading}>
            {loading ? <ActivityIndicator color="#fff" /> : (
              <>
                <CheckCircle size={18} color="#fff" />
                <Text style={styles.modalPrimaryBtnText}>{confirmationLabel ?? "I'm Safe"}</Text>
              </>
            )}
          </Pressable>
          {!deadlineLocked ? <Pressable accessibilityRole="button" style={styles.modalSecondaryBtn} onPress={onExtend} disabled={loading}>
            <Text style={styles.modalSecondaryBtnText}>Extend 15 minutes</Text>
          </Pressable> : null}
          {layoverNote}
          <Pressable accessibilityRole="button" accessibilityLabel="Share Location Now" accessibilityState={{busy:shareLoading,disabled:shareLoading}}
            style={[styles.modalSecondaryBtn, styles.modalActionBtn]} onPress={onShareLocation} disabled={shareLoading}>
            {shareLoading
              ? <ActivityIndicator size="small" color={color.deep} />
              : <>
                  {/* Safety live-location action — generic glyph on purpose, not PortavaShareIcon. See note at import. */}
                  <Share2 size={16} color={color.deep} />
                  <Text style={[styles.modalSecondaryBtnText, { color: color.deep }]}>Share Location Now</Text>
                </>
            }
          </Pressable>
          <Pressable accessibilityRole="button" style={[styles.modalSecondaryBtn, styles.modalActionBtn]} onPress={onMessageCircle}>
            <MessageCircle size={16} color={color.deep} />
            <Text style={[styles.modalSecondaryBtnText, { color: color.deep }]}>Message Trusted Circle</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.modalSecondaryBtn} onPress={onEmergency}>
            <Text style={[styles.modalSecondaryBtnText, { color: color.signal }]}>Emergency Help</Text>
          </Pressable>
          {shareControls}
          {canCancel(session) ? <Pressable accessibilityRole="button" style={styles.modalCancelLink} onPress={onCancel} disabled={loading}>
            <Text style={styles.cancelLinkText}>Cancel Safe Return</Text>
          </Pressable> : null}
        </ScrollView>
      </View>
      {children}
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderLeftWidth: 3, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.sm,
    marginVertical: space.sm,
  },
  bannerStatus: { ...t.bodyStrong, fontSize: 13 },
  bannerCountdown: { ...t.small, color: color.mute, fontSize: 11 },
  card: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, padding: space.md, marginVertical: space.sm,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.md },
  cardStatus: { ...t.bodyStrong, fontSize: 14, flex: 1 },
  countdownBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: color.haze, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3,
  },
  countdownText: { ...t.small, color: color.mute, fontSize: 12 },
  actions: { flexDirection: 'row', gap: space.sm, marginBottom: space.sm },
  primaryBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, backgroundColor: color.deep, borderRadius: radius.md, padding: space.md,
  },
  primaryBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 14 },
  secondaryBtn: {
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, padding: space.md, alignItems: 'center', justifyContent: 'center',
  },
  secondaryBtnText: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  emergencyBtn: {
    borderRadius: radius.md, borderWidth: 1, borderColor: color.signal,
    backgroundColor: '#FFF0EE', padding: space.md, alignItems: 'center', justifyContent: 'center',
    width: 44,
  },
  cancelLink: { alignItems: 'center', paddingVertical: space.sm },
  cancelLinkText: { ...t.small, color: color.mute, fontSize: 12 },
  modalRoot: { flex: 1, backgroundColor: color.paper },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    justifyContent: 'space-between', padding: space.lg,
    borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised,
  },
  modalTitle: { ...t.bodyStrong, color: color.ink, fontSize: 17, flex: 1 },
  modalBody: { padding: space.lg, gap: space.md },
  statusBox: {
    borderWidth: 2, borderRadius: radius.lg, padding: space.xl, alignItems: 'center',
    backgroundColor: color.paperRaised,
  },
  statusBoxLabel: { ...t.bodyStrong, fontSize: 16 },
  statusBoxCountdown: { ...t.stamp, fontSize: 32, color: color.ink, marginTop: space.sm },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  infoText: { ...t.small, color: color.mute, fontSize: 12, flex: 1 },
  modalPrimaryBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, backgroundColor: color.deep, borderRadius: radius.md, padding: space.lg,
  },
  modalPrimaryBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 16 },
  modalSecondaryBtn: {
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, padding: space.md, alignItems: 'center',
  },
  modalSecondaryBtnText: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  modalCancelLink: { alignItems: 'center', paddingVertical: space.md },
  modalActionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  quickActions: { flexDirection: 'row', gap: space.sm, marginBottom: space.xs },
  quickBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 4, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, paddingVertical: space.sm,
  },
  quickBtnText: { ...t.small, color: color.deep, fontSize: 12 },
});
