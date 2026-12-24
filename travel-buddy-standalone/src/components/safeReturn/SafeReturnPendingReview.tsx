/**
 * SafeReturnPendingReview
 *
 * Shown for a timer that was created but never started (status `pending`): the
 * app closed, or the start reply was lost, between the two steps. Monitoring has
 * NOT started and nobody is being alerted. The traveler reviews the SAME timer —
 * its original end time, what it is linked to, who it would alert and what they
 * could see — and then explicitly starts monitoring or cancels it.
 *
 * Never starts, extends, replaces or re-sends anything on its own. An end time
 * that has already passed can only be cancelled. A review that could not be
 * completed (contacts unreadable, offline) must be checked again first. Every
 * reply is bound to the account that asked for it.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import {
  cancelSession, readTimerRecovery, resumePendingTimer,
  type SafeReturnSession, type SessionContact, type TimerRecoveryRead,
} from '../../services/safeReturn.ts';
import { captureMessagingLogin, captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { forgetShareStarts } from '../../services/safeReturnShareReceipt.ts';
import { showAlert } from '../../lib/showAlert.ts'; import { formatDateTime, tr } from '../../i18n/index.ts';

interface Props {
  session: SafeReturnSession;
  /** Monitoring started for this timer (or its existing receipt was recovered). */
  onStarted: (session: SafeReturnSession) => void;
  /** The timer is no longer open (cancelled here or elsewhere). */
  onEnded: () => void;
  /** Layover: returning to the airport closes the timer under the airport rules. */
  onConfirmArrival?: () => Promise<{ ok: boolean }>;
  linkedCard?: boolean;
}

type Review = { session: SafeReturnSession; contacts: SessionContact[] | null };

const timeLabel = (iso: string) => formatDateTime(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

export function SafeReturnPendingReview({ session, onStarted, onEnded, onConfirmArrival, linkedCard }: Props) {
  // As in the setup sheet: a failed token refresh makes Discovery anonymous, not the person.
  const [owner] = useState(() => captureMessagingOwnerRequest() ?? captureMessagingLogin());
  const mounted = useRef(true);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrent = () => mounted.current && owner?.isCurrent() === true;
  const context = owner ? { owner, isCurrent } : null;

  const [review, setReview] = useState<Review>({ session, contacts: null });
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const busyRef = useRef(false);
  const attempt = useRef(0);

  const apply = useCallback((read: TimerRecoveryRead, changed = false) => {
    if (!isCurrent()) return;
    if (linkedCard && 'session' in read && read.session.id !== session.id) {
      setReview({ session, contacts: null });
      onEnded();
      return;
    }
    if (read.kind === 'running') { onStarted(read.session); return; }
    if (read.kind === 'none') { onEnded(); return; }
    if (read.kind === 'unresolved') {
      setReview(previous => ({ ...previous, contacts: null }));
      setNotice(tr('safety.weCouldntCheckTimerMonitoringHasNot'));
      return;
    }
    setReview({ session: read.session, contacts: read.contacts });
    setNotice(!changed ? null : read.contacts === null
      ? tr('safety.theSavedSetupCouldNotVerifiedCheck')
      : tr('safety.thisTimerChangedSinceReviewedCheckDetails'));
  }, [onStarted, onEnded, linkedCard, session]);

  const check = useCallback(async () => {
    if (!context) { setNotice(tr('safety.signAgainReviewTimer')); setChecking(false); return; }
    const ticket = ++attempt.current;
    setChecking(true);
    const read = await readTimerRecovery(context);
    if (!isCurrent() || ticket !== attempt.current) return;
    setChecking(false);
    apply(read);
  }, [apply]);

  useEffect(() => { void check(); return () => { ++attempt.current; }; }, []);

  const endsAt = review.session.timerEndAt;
  // A timer whose end passed before monitoring began is never started here: it
  // would be marked missed at once and could alert contacts for a window nobody
  // monitored. It can be cancelled. (Server policy for such a start is open.)
  const [expiredSeen, setExpiredSeen] = useState(false);
  const expired = expiredSeen || (endsAt !== null && Date.parse(endsAt) <= Date.now());
  const unavailable = review.session.trustedCircleEnabled && review.contacts?.some(c => !c.contactUserId);
  const reviewComplete = review.contacts !== null && !checking && !unavailable;

  async function start() {
    if (!context || busyRef.current || !reviewComplete || expired || review.contacts === null) return;
    busyRef.current = true; setBusy(true); setNotice(null);
    const outcome = await resumePendingTimer({ session: review.session, contacts: review.contacts }, context);
    if (!isCurrent()) return;
    busyRef.current = false; setBusy(false);
    if (outcome.kind === 'started') onStarted(outcome.session);
    else if (outcome.kind === 'expired') setExpiredSeen(true);
    else if (outcome.kind === 'review') apply(outcome.read, true);
    else {
      setReview(previous => ({ ...previous, contacts: null }));
      setNotice(tr('safety.weCouldntConfirmMonitoringStartedCheck'));
    }
  }

  // A dialog, because the question can outlive this review.
  const tellNotCancelled = () => showAlert(tr('safety.timerNotCancelled'),
    tr('safety.weCouldNotCheckSignSoNothing'));

  async function cancelConfirmed() {
    if (busyRef.current || checking) return;
    if (!context || !isCurrent()) { tellNotCancelled(); return; }
    busyRef.current = true; setBusy(true); setNotice(null);
    ++attempt.current;
    const result = await cancelSession(review.session.id, context, 'pending');
    if (!isCurrent()) return;
    if (result.ok) { busyRef.current = false; setBusy(false); onEnded(); return; }
    // A lost or refused cancel reply is settled by reading, not by sending it again.
    const read = await readTimerRecovery(context);
    if (!isCurrent()) return;
    busyRef.current = false; setBusy(false);
    if (read.kind === 'pending' && read.session.id === review.session.id) {
      setReview({ session: read.session, contacts: read.contacts });
      setNotice(tr('safety.thisTimerNotCancelledTryAgain'));
    } else {
      apply(read, read.kind === 'pending');
    }
  }

  function cancel() {
    if (busyRef.current) return;
    if (!isCurrent()) { tellNotCancelled(); return; }
    showAlert(tr('safety.cancelThisTimer'), tr('safety.itHasNotStartedNoOneWill'), [
      { text: tr('safety.keepIt'), style: 'cancel' },
      { text: tr('safety.cancelTimer'), style: 'destructive', onPress: () => { void cancelConfirmed(); } },
    ]);
  }

  async function arrive() {
    if (!onConfirmArrival || busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const result = await onConfirmArrival().catch(() => ({ ok: false }));
    // The arrival may already have closed this review.
    if (result.ok && owner) void forgetShareStarts(owner.ownerId, session.id);
    if (!isCurrent()) return;
    busyRef.current = false; setBusy(false);
    if (!result.ok) showAlert(tr('common.error'), tr('safety.couldNotConfirmPleaseTryAgain'));
  }

  const s = review.session;
  const source = s.planItemId ? tr('safety.linkedPlanItem') : s.tripId ? tr('safety.linkedToATrip') : tr('safety.notLinkedPlan');
  const alerts = s.trustedCircleEnabled ? tr('safety.checkContactsSavedMissedCheckInsBelow')
    : s.notifyHostEnabled || s.notifyTripCrewEnabled ? tr('safety.trustedCircleAlertsOff')
    : tr('safety.onlyWouldRemindedNoOneElseAlerted');

  return (
    <View style={styles.box} testID="safe-return-pending-review">
      <Text style={styles.title} accessibilityRole="header">{tr('safety.monitoringHasNotStarted')}</Text>
      <Text style={styles.body}>
        {tr('safety.thisSafeReturnTimerSetUpBut')}
      </Text>
      <Text style={styles.row}>
        {endsAt === null ? tr('safety.endTimeNoneUntilConfirm') : expired ? tr('safety.endTimePassedAt', { time: timeLabel(endsAt) }) : tr('safety.endsAt', { time: timeLabel(endsAt) })}
      </Text>
      <Text style={styles.row}>{source}</Text>
      <Text style={styles.row}>{alerts}</Text>
      {s.liveShareEnabled ? <Text style={styles.row}>{tr('safety.liveSharingEnabledTimer')}</Text> : null}
      {s.notifyHostEnabled ? <Text style={styles.row}>{tr('safety.theTripHostNotifiedIfMissCheck')}</Text> : null}
      {s.notifyTripCrewEnabled ? <Text style={styles.row}>{tr('safety.theTripCrewNotifiedIfMissCheck')}</Text> : null}
      {checking ? <ActivityIndicator color={color.deep} style={{ marginVertical: space.sm }} />
        : review.contacts === null ? <Text style={styles.warn}>{tr('safety.couldntLoadWhoTimerWouldAlertCheck')}</Text>
        : review.contacts.length === 0 ? <Text style={styles.row}>{tr('safety.noContactsTimer')}</Text>
        : review.contacts.map(c => (
          <Text key={c.id} style={styles.contact}>
            {c.canReceiveLiveLocation ? tr('safety.contactCanSeeArea', { name: c.contactName ?? tr('safety.contact') }) : c.contactName ?? tr('safety.contact')}
          </Text>
        ))}
      {unavailable ? <Text accessibilityRole="alert" style={styles.warn}>{tr('safety.aContactCannotReceiveAppAlertsCancel')}</Text> : null}
      {expired ? (
        <Text style={styles.warn}>{tr('safety.thisTimersEndTimePassedBeforeMonitoring')}</Text>
      ) : null}
      {notice ? <Text style={styles.warn} accessibilityLiveRegion="polite">{notice}</Text> : null}
      {!expired ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.startMonitoring')} accessibilityState={{ disabled: busy || !reviewComplete, busy }}
          disabled={busy || !reviewComplete} onPress={start} style={[styles.primary, (busy || !reviewComplete) && { opacity: 0.5 }]}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{tr('safety.startMonitoring')}</Text>}
        </Pressable>
      ) : null}
      {(!reviewComplete || notice) && !checking ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.checkAgain')} disabled={busy} onPress={() => { setNotice(null); void check(); }} style={styles.secondary}>
          <Text style={styles.secondaryText}>{tr('safety.checkAgain')}</Text>
        </Pressable>
      ) : null}
      {onConfirmArrival ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.imBackAirport')} disabled={busy || checking} onPress={arrive} style={styles.secondary}>
          <Text style={styles.secondaryText}>{tr('safety.imBackAirport')}</Text>
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.cancelThisTimer2')} disabled={busy || checking} onPress={cancel} style={styles.secondary}>
        <Text style={styles.secondaryText}>{tr('safety.cancelThisTimer2')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: '#F5A623', padding: space.md, marginVertical: space.sm, gap: 6 },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  body: { ...t.small, color: color.ink, fontSize: 13, lineHeight: 18 },
  row: { ...t.small, color: color.mute, fontSize: 12 },
  contact: { ...t.small, color: color.ink, fontSize: 12 },
  warn: { ...t.small, color: color.signal, fontSize: 12 },
  primary: { backgroundColor: color.deep, borderRadius: radius.md, padding: space.md, alignItems: 'center', marginTop: space.sm },
  primaryText: { ...t.bodyStrong, color: '#fff', fontSize: 14 },
  secondary: { borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.sm, alignItems: 'center' },
  secondaryText: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
});
