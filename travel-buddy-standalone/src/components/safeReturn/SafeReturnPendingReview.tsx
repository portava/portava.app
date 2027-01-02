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
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Clock, Plane, RefreshCw, ShieldAlert, User } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SafetyButton, SafetyNotice, safety } from './safetyKit.tsx';
import {
  cancelSession, readTimerRecovery, resumePendingTimer,
  type SafeReturnSession, type SessionContact, type TimerRecoveryRead,
} from '../../services/safeReturn.ts';
import { captureMessagingLogin, captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { forgetShareStarts } from '../../services/safeReturnShareReceipt.ts';
import { showAlert } from '../../lib/showAlert.ts';
import { fmtClock } from '../layover/layoverFormat.ts';

interface Props {
  session: SafeReturnSession;
  /** Monitoring started for this timer (or its existing receipt was recovered). */
  onStarted: (session: SafeReturnSession) => void;
  /** The timer is no longer open (cancelled here or elsewhere). */
  onEnded: () => void;
  /** Layover: returning to the airport closes the timer under the airport rules. */
  onConfirmArrival?: () => Promise<{ ok: boolean }>;
  linkedCard?: boolean;
  /** The zone of a layover's airport, for a timer whose page gives every other time on the airport's clock. */
  timeZone?: string | null;
}

type Review = { session: SafeReturnSession; contacts: SessionContact[] | null };

const timeLabel = (iso: string, timeZone?: string | null) => {
  try { return new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: timeZone ?? undefined }); }
  catch { return fmtClock(iso, timeZone); } // a zone this phone does not know: the same words as on the airport's page
};

export function SafeReturnPendingReview({ session, onStarted, onEnded, onConfirmArrival, linkedCard, timeZone }: Props) {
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
      setNotice("We couldn't check this timer. Monitoring has not been confirmed. Check again.");
      return;
    }
    setReview({ session: read.session, contacts: read.contacts });
    setNotice(!changed ? null : read.contacts === null
      ? 'The saved setup could not be verified. Check again or cancel this timer and set up a new one.'
      : 'This timer changed since you reviewed it. Check the details before starting.');
  }, [onStarted, onEnded, linkedCard, session]);

  const check = useCallback(async () => {
    if (!context) { setNotice('Sign in again to review this timer.'); setChecking(false); return; }
    const ticket = ++attempt.current;
    setChecking(true);
    const read = await readTimerRecovery(context);
    if (!isCurrent() || ticket !== attempt.current) return;
    setChecking(false);
    apply(read);
  }, [apply]);

  useEffect(() => { void check(); return () => { ++attempt.current; }; }, []);

  const endsAt = review.session.timerEndAt;
  // A timer whose end passed before monitoring began is never started, here or
  // on the server: it would be marked missed at once and could alert contacts
  // for a window nobody monitored. It can be cancelled.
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
      setNotice("We couldn't confirm that monitoring started. Check again before relying on this timer.");
    }
  }

  // A dialog, because the question can outlive this review.
  const tellNotCancelled = () => showAlert('Timer not cancelled',
    'We could not check your sign-in, so nothing was sent. Open Safe Return again to check this timer.');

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
      setNotice('This timer was not cancelled. Try again.');
    } else {
      apply(read, read.kind === 'pending');
    }
  }

  function cancel() {
    if (busyRef.current) return;
    if (!isCurrent()) { tellNotCancelled(); return; }
    showAlert('Cancel this timer?', 'It has not started. No one will be alerted and it will be closed.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Cancel timer', style: 'destructive', onPress: () => { void cancelConfirmed(); } },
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
    if (!result.ok) showAlert('There was a problem', 'Could not confirm. Please try again.');
  }

  const s = review.session;
  const source = s.planItemId ? 'Linked to a plan item' : s.tripId ? 'Linked to a trip' : 'Not linked to a plan';
  const alerts = s.trustedCircleEnabled ? 'Check the contacts saved for missed check-ins below.'
    : s.notifyHostEnabled || s.notifyTripCrewEnabled ? 'Trusted circle alerts are off.'
    : 'Only you would be reminded. No one else is alerted.';

  return (
    <View style={styles.box} testID="safe-return-pending-review">
      <View style={styles.top}>
        <ShieldAlert size={30} strokeWidth={2.2} color={brand.ink} />
        <Text style={styles.title} accessibilityRole="header">Monitoring has not started</Text>
        <Text style={safety.body}>
          This Safe Return timer was set up but never started. No one is being alerted, and nothing happens at the end time unless you start it.
        </Text>
      </View>
      <View style={styles.rest}>
      <View style={styles.time}>
        <Clock size={24} strokeWidth={2.2} color={brand.ink} />
        <Text style={styles.timeText}>
          {endsAt === null ? 'End time: none (until you confirm)' : `${expired ? 'End time passed' : 'Ends'}: ${timeLabel(endsAt, timeZone)}`}
        </Text>
      </View>
      <Text style={safety.body}>{source}</Text>
      <Text style={safety.body}>{alerts}</Text>
      {s.liveShareEnabled ? <Text style={safety.body}>Live sharing is enabled for this timer.</Text> : null}
      {s.notifyHostEnabled ? <Text style={safety.body}>The trip host is notified if you miss the check-in.</Text> : null}
      {s.notifyTripCrewEnabled ? <Text style={safety.body}>The trip crew is notified if you miss the check-in.</Text> : null}
      {checking ? <ActivityIndicator accessible accessibilityLabel="Checking the timer" color={brand.ink} style={styles.wait} />
        : review.contacts === null ? <SafetyNotice polite>Couldn't load who this timer would alert. Check again before starting.</SafetyNotice>
        : review.contacts.length === 0 ? <Text style={safety.strong}>No contacts on this timer.</Text>
        : review.contacts.map(c => (
          <View key={c.id} style={styles.contact}>
            <User size={21} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.contactText}>
              {(c.contactName ?? 'Contact') + (c.canReceiveLiveLocation ? ' · can see approximate area' : '')}
            </Text>
          </View>
        ))}
      {unavailable ? <SafetyNotice alert polite>A contact cannot receive in-app alerts. Cancel this timer and choose in-app contacts.</SafetyNotice> : null}
      {expired ? (
        <SafetyNotice alarm alert polite>This timer&apos;s end time passed before monitoring started. Cancel it and set up a new one.</SafetyNotice>
      ) : null}
      {notice ? <SafetyNotice polite>{notice}</SafetyNotice> : null}
      <View style={styles.buttons}>
      {!expired ? (
        <SafetyButton tone="ink" label="Start monitoring" busy={busy} disabled={busy || !reviewComplete} onPress={start} />
      ) : null}
      {(!reviewComplete || notice) && !checking ? (
        <SafetyButton tone="soft" style={styles.second} icon={RefreshCw} label="Check again" disabled={busy} onPress={() => { setNotice(null); void check(); }} />
      ) : null}
      {onConfirmArrival ? (
        <SafetyButton tone="soft" style={styles.second} icon={Plane} label="I'm back at the airport" disabled={busy || checking} onPress={arrive} />
      ) : null}
      <SafetyButton tone="soft" style={styles.second} label="Cancel this timer" disabled={busy || checking} onPress={cancel} />
      </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: brand.soft, borderRadius: corner.card, overflow: 'hidden', marginVertical: 8 },
  // It looks unlike a running timer on purpose: that one is ink.
  top: { backgroundColor: brand.orange, padding: 20, gap: 10 },
  title: { ...voice.section, color: brand.ink },
  rest: { padding: 20, gap: 12 },
  time: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  timeText: { ...voice.card, flex: 1, color: brand.ink },
  contact: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, borderRadius: 18, backgroundColor: brand.paper, paddingHorizontal: 15, paddingVertical: 14 },
  contactText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  wait: { alignSelf: 'flex-start', marginVertical: 8 },
  buttons: { gap: 10, marginTop: 6 },
  second: { backgroundColor: brand.paper },
});
