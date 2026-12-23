/**
 * ActiveSafeReturnCard
 *
 * Persistent banner showing the active Safe Return session countdown,
 * status, and action buttons. Render on the plan detail screen.
 * Tapping it expands to a full-screen modal.
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, Pressable, Modal, ScrollView, StyleSheet, Alert, ActivityIndicator,
} from 'react-native';
import { closeThenRun } from '../../lib/deferredNavigate.ts'; import { showAlert } from '../../lib/showAlert.ts';
import { useRouter } from 'expo-router';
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

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  session: SafeReturnSession;
  onSessionEnded?: () => void;
  onSessionUpdated?: (session: SafeReturnSession) => void;
  compact?: boolean; deadlineLocked?: boolean; onConfirmArrival?: () => Promise<{ok:boolean}>;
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
const ALREADY_CLOSED = ['Timer already closed', 'This timer was already closed, so there was nothing to cancel.'] as const;

/** The server closes a missed timer only by "I'm Safe". A cancellation of it is always refused. */
const canCancel = (session: SafeReturnSession) => session.status !== 'missed';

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

/**
 * The report of an arrival has no time limit of its own. On a stalled connection the person would get no answer,
 * and every button of the timer would stay locked. An answer that comes later still closes the timer.
 */
const ARRIVAL_LIMIT_MS = 20_000;
async function withinArrivalLimit(arrival: Promise<boolean>): Promise<boolean> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<false>(resolve => { limit = setTimeout(() => resolve(false), ARRIVAL_LIMIT_MS); });
  try { return await Promise.race([arrival, tooLong]); } finally { clearTimeout(limit); }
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
 * told as long as the login lasts. Only the page is not touched any more once the card has gone.
 */
function RunningTimer({ cardKey, ...props }: Props & { cardKey: string }) {
  const { session, onSessionEnded, onSessionUpdated, onConfirmArrival } = props;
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
    try {
      if (action === 'safe') {
        const confirm = async () => {
          const r = await (onConfirmArrival ? onConfirmArrival() : confirmSafe(session.id, {owner, isCurrent})).catch(() => ({ok:false}));
          // confirmSafe does this itself. An arrival may already have closed this card.
          if (r.ok && onConfirmArrival) void forgetShareStarts(owner.ownerId, session.id);
          if (r.ok && isCurrent()) {
            closed.current = true;
            if (live.current) { onEnded(); onSessionEnded?.(); }
          }
          return r.ok;
        };
        const confirmed = await (onConfirmArrival ? withinArrivalLimit(confirm()) : confirm());
        if (confirmed || !isCurrent()) return;
      } else {
        const r = await extendTimer(session.id, 15, {owner, isCurrent});
        if (!isCurrent()) return;
        if (r.ok && r.session) {
          if (live.current) onSessionUpdated?.(r.session);
          return;
        }
      }
      showAlert('Timer update not confirmed', 'Check Safe Return before trying again. Your contacts may still be alerted.');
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
    const answer = onConfirmArrival ? "I'm back at the airport" : "I'm Safe";
    if (now?.id === session.id) {
      if (live.current) onSessionUpdated?.(now);
      if (now.status === 'missed') showAlert('Not cancelled', `The check-in time has passed, so this timer can no longer be cancelled. Press "${answer}" to close it. Until then your contacts may be alerted.`);
      else showAlert('Not cancelled', 'Your timer is still running. Check it and try again.');
    } else if (unavailable) {
      showAlert('Not cancelled', `This timer can no longer be cancelled. If its check-in was missed, press "${answer}" to close it. Until then your contacts may be alerted.`);
    } else {
      closed.current = true;
      if (live.current) { onEnded(); onSessionEnded?.(); }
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
                  if (live.current) { onEnded(); onSessionEnded?.(); }
                } else if (closed.current) showAlert(...ALREADY_CLOSED); // By an arrival whose answer came late.
                else if (r.error === 'not_open') await tellNotOpen({ owner, isCurrent }, onEnded);
                // A failed cancel must not look like one that worked: the timer may still alert people.
                else showAlert(...CANCEL_NOT_CONFIRMED);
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

  return <ActiveCard key={cardKey} {...props} loading={loading} submitTimer={submitTimer} cancelTimer={cancelTimer} />;
}

function PendingCard({ session, onSessionEnded, onSessionUpdated, compact = false, onConfirmArrival }: Props) {
  const [expanded, setExpanded] = useState(false);
  const review = (
    <SafeReturnPendingReview
      session={session}
      linkedCard
      onStarted={(started) => onSessionUpdated?.(started)}
      onEnded={() => onSessionEnded?.()}
      onConfirmArrival={onConfirmArrival}
    />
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
        <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setExpanded(false)}>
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

function ActiveCard({ session, compact = false, deadlineLocked = false, onConfirmArrival, loading, submitTimer, cancelTimer }: Props & TimerActions) {
  const router = useRouter();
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
        recipientContactId: contact.id, reviewedRecipientUserId: contact.contactUserId,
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
      const notice = liveShareNoticeCopy(result, contact.contactName ?? 'Your contact');
      if (notice) Alert.alert(result.replayed ? 'Sharing confirmed' : 'Contact not notified', notice);
      else Alert.alert('Sharing started', `Your approximate area is now visible to ${contact.contactName ?? 'your contact'} for 1 hour.`);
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
  const statusColor = STATUS_COLOR[session.status] ?? color.mute;
  const statusLabel = STATUS_LABEL[session.status] ?? session.status;

  // ── Compact banner ────────────────────────────────────────────────────────

  if (compact) {
    return (
      <>
        <Pressable accessibilityRole="button" accessibilityLabel={`Open Safe Return, ${statusLabel}`} style={[styles.banner, { borderLeftColor: statusColor }]} onPress={() => setExpanded(true)}>
          <Shield size={16} color={statusColor} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.bannerStatus, { color: statusColor }]}>{statusLabel}</Text>
            {countdown ? <Text style={styles.bannerCountdown}>{countdown} remaining</Text> : null}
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
            onExtend={handleExtend} deadlineLocked={deadlineLocked} confirmationLabel={onConfirmArrival ? "I'm back at the airport" : "I'm Safe"}
            onCancel={handleCancel}
            onEmergency={() => setShowEmergency(true)}
            onShareLocation={handleShareLocation}
            onMessageCircle={handleMessageCircle}
          />
        )}
        <EmergencyHelpSheet visible={showEmergency} onClose={() => setShowEmergency(false)} tripId={session.tripId} onShareLocation={handleShareLocation} onMessageTrustedCircle={handleMessageCircle} />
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
            accessibilityLabel={onConfirmArrival ? "I'm back at the airport" : "I'm Safe"}
            accessibilityState={{ busy: Boolean(loading) }}
            style={styles.primaryBtn} onPress={handleConfirmSafe} disabled={loading}>
            {loading ? <ActivityIndicator color="#fff" size="small" /> : (
              <>
                <CheckCircle size={16} color="#fff" />
                <Text style={styles.primaryBtnText}>{onConfirmArrival ? "I'm back at the airport" : "I'm Safe"}</Text>
              </>
            )}
          </Pressable>
          {!deadlineLocked ? <Pressable style={styles.secondaryBtn} onPress={handleExtend} disabled={loading}>
            <Text style={styles.secondaryBtnText}>+15 min</Text>
          </Pressable> : null}
          <Pressable style={styles.emergencyBtn} onPress={() => setShowEmergency(true)} accessibilityRole="button" accessibilityLabel="Emergency help" testID="safe-return-emergency">
            <PhoneCall size={14} color={color.signal} />
          </Pressable>
        </View>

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
          <Pressable style={styles.quickBtn} onPress={handleMessageCircle}>
            <MessageCircle size={13} color={color.deep} />
            <Text style={styles.quickBtnText}>Message Circle</Text>
          </Pressable>
        </View>

        {shareControls}
        {canCancel(session) ? <Pressable style={styles.cancelLink} onPress={handleCancel} disabled={loading}>
          <Text style={styles.cancelLinkText}>Cancel Safe Return</Text>
        </Pressable> : null}
      </View>
      <EmergencyHelpSheet visible={showEmergency} onClose={() => setShowEmergency(false)} tripId={session.tripId} onShareLocation={handleShareLocation} onMessageTrustedCircle={handleMessageCircle} />
    </>
  );
}

// ── Full-screen expand modal ──────────────────────────────────────────────────

function SafeReturnModal({ session, countdown, statusLabel, statusColor, loading, shareLoading, shareControls, onClose, onConfirmSafe, onExtend, onCancel, onEmergency, onShareLocation, onMessageCircle, deadlineLocked, confirmationLabel }: {
  session: SafeReturnSession; deadlineLocked?: boolean; confirmationLabel?: string;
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
}) {
  const audiences = [
    session.trustedCircleEnabled && 'trusted contacts',
    session.notifyHostEnabled && 'trip host',
    session.notifyTripCrewEnabled && 'trip crew',
  ].filter(Boolean);
  return (
    <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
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
          {!deadlineLocked ? <Pressable style={styles.modalSecondaryBtn} onPress={onExtend} disabled={loading}>
            <Text style={styles.modalSecondaryBtnText}>Extend 15 minutes</Text>
          </Pressable> : null}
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
          <Pressable style={[styles.modalSecondaryBtn, styles.modalActionBtn]} onPress={onMessageCircle}>
            <MessageCircle size={16} color={color.deep} />
            <Text style={[styles.modalSecondaryBtnText, { color: color.deep }]}>Message Trusted Circle</Text>
          </Pressable>
          <Pressable style={styles.modalSecondaryBtn} onPress={onEmergency}>
            <Text style={[styles.modalSecondaryBtnText, { color: color.signal }]}>Emergency Help</Text>
          </Pressable>
          {shareControls}
          {canCancel(session) ? <Pressable style={styles.modalCancelLink} onPress={onCancel} disabled={loading}>
            <Text style={styles.cancelLinkText}>Cancel Safe Return</Text>
          </Pressable> : null}
        </ScrollView>
      </View>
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
