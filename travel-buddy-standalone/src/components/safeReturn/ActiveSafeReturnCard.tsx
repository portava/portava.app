/**
 * ActiveSafeReturnCard
 *
 * Persistent banner showing the active Safe Return session countdown,
 * status, and action buttons. Render on the plan detail screen.
 * Tapping it expands to a full-screen modal.
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Alert, useWindowDimensions,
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
import { Shield, ShieldAlert, Check, Clock, X, PhoneCall, MapPin, ChevronRight, Share2, MessageCircle, Bell } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { SafetyButton, safety } from './safetyKit.tsx';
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
import { readTimerNow, refusalWords } from './timerRefusal.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { webName } from '../../lib/spokenOnWeb.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  session: SafeReturnSession;
  onSessionEnded?: (timerId: string) => void;
  onSessionUpdated?: (session: SafeReturnSession) => void;
  compact?: boolean;
  /** Both for the layover's own page. Everywhere else the timer says itself whether it belongs to a layover. */
  deadlineLocked?: boolean; onConfirmArrival?: () => Promise<ArrivalResult>;
  /** The country of a layover's airport. Such a timer has no trip that would name one for the emergency numbers. */
  countryCode?: string | null;
  /** The zone of that airport, whose clock the layover's page shows. */
  timeZone?: string | null;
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

const STATUS_LABEL: Record<string, string> = {
  pending:   'Setting up',
  active:    'Active',
  missed:    'Check-in missed',
  safe:      'Safe',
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

function PendingCard({ session, onSessionEnded, onSessionUpdated, compact = false, onConfirmArrival, timeZone }: Props) {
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
        timeZone={timeZone}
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
      <Pressable accessibilityRole="button" accessibilityLabel="Open Safe Return, monitoring not started" style={({ pressed }) => [styles.banner, styles.bannerWaiting, pressed && safety.pressed]} onPress={() => setExpanded(true)}>
        <Shield size={28} strokeWidth={2.2} color={brand.ink} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.bannerStatus, styles.inkWords]}>Monitoring not started</Text>
        </View>
        <ChevronRight size={24} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
      {expanded ? (
        <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setExpanded(false)}><ClockRoom sheet />
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text accessibilityRole="header" style={styles.modalTitle}>Safe Return</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close Safe Return" onPress={() => setExpanded(false)} hitSlop={12} style={({ pressed }) => [styles.modalClose, pressed && safety.pressed]}><X size={22} strokeWidth={2.4} color={brand.ink} /></Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalBody}>{review}</ScrollView>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

function ActiveCard({ session, compact = false, deadlineLocked = false, onConfirmArrival, countryCode, ownPage, loading, submitTimer, cancelTimer }: Props & TimerActions & { /** On the layover's own page, which explains itself. */ ownPage: boolean }) {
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
      Alert.alert('There was a problem', "Could not load this session's contacts. Please try again.");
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
  /** The one state that needs an answer. It is orange wherever it is drawn, and says so in words. */
  const missed = statusNow(session) === 'missed';
  const statusLabel = STATUS_LABEL[statusNow(session)] ?? session.status;

  // ── Compact banner ────────────────────────────────────────────────────────

  if (compact) {
    const ends = countdown && session.timerEndAt && (countdown === 'Expired' ? countdown : `Timer ends at ${new Date(session.timerEndAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    return (
      <>
        <Pressable accessibilityRole="button" accessibilityLabel={`Open Safe Return, ${statusLabel}`} accessibilityValue={spokenValue(ends)} {...webName(`Open Safe Return, ${statusLabel}`, ends)} style={({ pressed }) => [styles.banner, missed && styles.bannerMissed, pressed && safety.pressed]} onPress={() => setExpanded(true)}>
          {missed ? <ShieldAlert size={28} strokeWidth={2.3} color={brand.ink} /> : <Shield size={28} strokeWidth={2.2} color={brand.paper} />}
          <View style={{ flex: 1 }}>
            <Text style={[styles.bannerStatus, missed && styles.inkWords]}>{statusLabel}</Text>
            {countdown ? <Text style={[styles.bannerCountdown, missed && styles.inkWords]}>{countdown === 'Expired' ? countdown : `${countdown} remaining`}</Text> : null}
          </View>
          <ChevronRight size={24} strokeWidth={2.4} color={missed ? brand.ink : brand.paper} />
        </Pressable>
        {expanded && (
          <SafeReturnModal
            session={session}
            countdown={countdown}
            statusLabel={statusLabel}
            missed={missed}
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
            {showEmergency ? <EmergencyHelpSheet visible onClose={() => setShowEmergency(false)} tripId={session.tripId} countryCode={countryCode} onShareLocation={handleShareLocation} onMessageTrustedCircle={handleMessageCircle} /> : null}
          </SafeReturnModal>
        )}
      </>
    );
  }

  // ── Full card ─────────────────────────────────────────────────────────────

  return (
    <>
      <View style={styles.card}>
        {/* What is running and until when, the answer, and help: all three before anything can be scrolled to. */}
        <View style={styles.cardTop}>
          <TimerState statusLabel={statusLabel} countdown={countdown} missed={missed} beside={ownPage ? 124 : 84} />
          <View style={styles.actions}>
            <SafetyButton tone="paper" icon={Check} label={onConfirmArrival ? ARRIVED : SAFE} busy={Boolean(loading)} disabled={loading} style={styles.safeBtn} textStyle={styles.safeText} onPress={handleConfirmSafe} />
            {!deadlineLocked ? <SafetyButton tone="dim" label="+15 min" disabled={loading} style={styles.extendBtn} onPress={handleExtend} /> : null}
          </View>
          <SafetyButton tone="emergency" icon={PhoneCall} label="Emergency help" testID="safe-return-emergency" onPress={() => setShowEmergency(true)} />
        </View>

        <View style={styles.cardRest}>
        {layoverNote}
        {/* Quick-action row */}
        <View style={styles.quickActions}>
          {/* Safety live-location action — generic glyph on purpose, not PortavaShareIcon. See note at import. */}
          <SafetyButton tone="soft" icon={Share2} label="Share Location" busy={shareLoading} disabled={shareLoading} style={styles.quickBtn} textStyle={styles.quickBtnText} onPress={handleShareLocation} />
          <SafetyButton tone="soft" icon={MessageCircle} label="Message Circle" style={styles.quickBtn} textStyle={styles.quickBtnText} onPress={handleMessageCircle} />
        </View>

        {shareControls}
        {canCancel(session) ? <Pressable accessibilityRole="button" style={({ pressed }) => [styles.cancelLink, pressed && safety.pressed]} onPress={handleCancel} disabled={loading}>
          <Text style={styles.cancelLinkText}>Cancel Safe Return</Text>
        </Pressable> : null}
        </View>
      </View>
      <EmergencyHelpSheet visible={showEmergency} onClose={() => setShowEmergency(false)} tripId={session.tripId} countryCode={countryCode} onShareLocation={handleShareLocation} onMessageTrustedCircle={handleMessageCircle} />
    </>
  );
}

/** The state in words and the time that is left, as large as it goes. An expired timer stands on orange. */
function TimerState({ statusLabel, countdown, missed, most = 76, beside = 84 }: { statusLabel: string; countdown: string; missed: boolean; most?: number; /** What the page and the card leave free at the sides: more on the layover's page, where the card stands inside another one. */ beside?: number }) {
  const { width, fontScale } = useWindowDimensions();
  // Measured with the longest form of a timer, so that its figures do not change size while it runs.
  const words = countdown && countdown.length < 7 ? '00h 00m' : countdown;
  const size = countdown ? Math.min(most, Math.floor((Math.min(width, 560) - beside) / displayWidth(words) / Math.max(1, fontScale))) : 0;
  return (
    <View style={styles.state}>
      <View style={[styles.statusRow, missed && styles.statusMissed]}>
        {missed ? <ShieldAlert size={22} strokeWidth={2.4} color={brand.ink} style={{ flexShrink: 0 }} /> : <Shield size={22} strokeWidth={2.3} color={brand.paper} />}
        <Text style={[styles.status, missed && styles.inkWords]}>{statusLabel}</Text>
      </View>
      {countdown ? (
        <View style={styles.countdownRow}>
          <Text accessibilityLabel={countdown === 'Expired' ? countdown : `${countdown} remaining`} style={[displayText(size), styles.countdown, missed && styles.countdownMissed]}>{countdown}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── Full-screen expand modal ──────────────────────────────────────────────────

function SafeReturnModal({ session, countdown, statusLabel, missed, loading, shareLoading, shareControls, onClose, onConfirmSafe, onExtend, onCancel, onEmergency, onShareLocation, onMessageCircle, deadlineLocked, confirmationLabel, layoverNote, children }: {
  session: SafeReturnSession; layoverNote?: React.ReactNode; deadlineLocked?: boolean; confirmationLabel?: string;
  countdown: string;
  statusLabel: string;
  missed: boolean;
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
          <Text accessibilityRole="header" style={styles.modalTitle}>Safe Return</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close Safe Return" onPress={onClose} hitSlop={12} style={({ pressed }) => [styles.modalClose, pressed && safety.pressed]}><X size={22} strokeWidth={2.4} color={brand.ink} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.modalBody}>
          <View style={styles.modalInk}>
            <TimerState statusLabel={statusLabel} countdown={countdown} missed={missed} most={96} />
            <SafetyButton tone="paper" icon={Check} label={confirmationLabel ?? "I'm Safe"} busy={Boolean(loading)} disabled={loading} style={styles.modalSafe} textStyle={styles.safeText} onPress={onConfirmSafe} />
            {!deadlineLocked ? <SafetyButton tone="dim" icon={Clock} label="Extend 15 minutes" disabled={loading} onPress={onExtend} /> : null}
          </View>
          {layoverNote}

          <View style={styles.infoRow}>
            <Bell size={23} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.infoText}>
              {audiences.length ? `Missed check-in alerts enabled for ${audiences.join(', ')}.` : 'Missed check-in alerts are set for you only.'}
            </Text>
          </View>
          {session.liveShareEnabled && (
            <View style={styles.infoRow}>
              <MapPin size={23} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.infoText}>Approximate area sharing enabled</Text>
            </View>
          )}

          {/* Safety live-location action — generic glyph on purpose, not PortavaShareIcon. See note at import. */}
          <SafetyButton tone="soft" icon={Share2} label="Share Location Now" busy={shareLoading} disabled={shareLoading} onPress={onShareLocation} />
          <SafetyButton tone="soft" icon={MessageCircle} label="Message Trusted Circle" onPress={onMessageCircle} />
          {shareControls}
          {canCancel(session) ? <Pressable accessibilityRole="button" style={({ pressed }) => [styles.cancelLink, pressed && safety.pressed]} onPress={onCancel} disabled={loading}>
            <Text style={styles.cancelLinkText}>Cancel Safe Return</Text>
          </Pressable> : null}
        </ScrollView>
        {/* In reach wherever the sheet is scrolled to. */}
        <View style={styles.modalFoot}>
          <SafetyButton tone="emergency" icon={PhoneCall} label="Emergency Help" onPress={onEmergency} />
        </View>
      </View>
      {children}
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  inkWords: { color: brand.ink },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 76, backgroundColor: brand.ink, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 14, marginVertical: 8 },
  bannerMissed: { backgroundColor: brand.orange },
  /** Nobody watches this timer yet, so it does not look like one that runs. */
  bannerWaiting: { backgroundColor: brand.soft },
  bannerStatus: { ...voice.card, color: brand.paper },
  bannerCountdown: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.onInk, fontVariant: ['tabular-nums'] },

  card: { backgroundColor: brand.soft, borderRadius: corner.card, overflow: 'hidden', marginVertical: 8 },
  cardTop: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 20, gap: 10 },
  cardRest: { padding: 16, gap: 10 },
  state: { gap: 4, paddingBottom: 6 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusMissed: { alignSelf: 'flex-start', backgroundColor: brand.orange, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, marginBottom: 6 },
  status: { flexShrink: 1, ...voice.card, color: brand.paper },
  countdownRow: { flexDirection: 'row' },
  countdown: { color: brand.paper, fontVariant: ['tabular-nums'] },
  countdownMissed: { color: brand.accent },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  safeBtn: { flexGrow: 9, flexShrink: 1 },
  safeText: { fontSize: 19, lineHeight: 24 },
  /** Beside the answer it keeps to its words. On a line of its own it fills it. */
  extendBtn: { flexGrow: 1, paddingHorizontal: 20 },
  quickActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  quickBtn: { flexGrow: 1, flexBasis: 140, minHeight: 52, backgroundColor: brand.paper, paddingHorizontal: 14, paddingVertical: 12, gap: 9 },
  quickBtnText: { fontSize: 15, lineHeight: 20 },
  cancelLink: { alignItems: 'center', justifyContent: 'center', minHeight: 48, paddingVertical: 12 },
  cancelLinkText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },

  modalRoot: { flex: 1, backgroundColor: brand.paper },
  modalHeader: { width: '100%', maxWidth: 720, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 14 },
  modalTitle: { ...displayText(32), flex: 1, color: brand.ink },
  modalClose: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  modalBody: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 24, gap: 12 },
  modalInk: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 22, gap: 12 },
  modalSafe: { minHeight: 66, borderRadius: 33 },
  modalFoot: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 12, paddingBottom: 30, backgroundColor: brand.paper },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 4 },
  infoText: { ...StyleSheet.flatten(safety.body), flex: 1 },
});
