import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Alert, Switch, Linking, ActivityIndicator,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, Shield, AlertTriangle, MapPin, Phone,
  Flag, CheckCircle, Plus, X, Zap, Users,
} from 'lucide-react-native';
import { color, space, radius, type as t, shadow, layout, avatar } from '../../src/theme/tokens';
import { TravelLoadingState, TravelErrorState } from '../../src/components/primitives'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { getBooking, addExtraTime, reportBooking, setSafeReturnCheckIn, endBookingEarly, type BuddyBooking, bookingErrorCopy, completeBooking, getReviewRight, submitCheckIn, triggerEmergencyPhrase, type EmergencyPhraseOption } from '../../src/services/rentABuddy';
import { changeNotice, mayHaveArrived, noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { StaleNote } from '../../src/components/rentabuddy/StaleNote'; import { DANGER, EmergencyStrip, NO_PROMISE, SafetyAlertPanel, alertInstead, askAndAlert, callForHelp, loginEnded, type Told } from '../../src/components/rentabuddy/SafetyAlertPanel'; import { whyNotEnded } from '../../src/services/rentABuddySafetyBooking'; import { currentAccountKey } from '../../src/services/observedOwnerSnapshot';
import { describeGateRefusal, type GateRefusal } from '../../src/services/rentABuddyGates';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState'; import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import {
  getActiveSession,
  startLiveShare,
  getSessionContacts,
  type SessionContact,
} from '../../src/services/safeReturn'; import { liveShareNoticeCopy, LIVE_SHARE_NOT_STARTED } from '../../src/lib/liveShareRecipient.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStickyBarInset } from '../../src/hooks/useBottomInset';
import { SessionShares } from '../../src/components/safeReturn/LiveShareStatusCard.tsx'; import { SAFE_RETURN_CHECK_IN, SAFE_RETURN_CHECK_IN_SUB } from '../../src/lib/buddySafeReturnCopy.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';

function pad(n: number) { return String(n).padStart(2, '0'); }

function formatElapsed(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`;
  return `${pad(m)}:${pad(s)}`;
}

function ContactPickerModal({
  visible, contacts, onClose, onSelect, loading, loadError,
}: {
  visible: boolean;
  contacts: SessionContact[];
  onClose: () => void;
  onSelect: (contact: SessionContact) => void;
  loading: boolean;
  /** True when the contact list could not be READ — not "there are none". */
  loadError: boolean;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs }}>
            <Users size={18} color={color.success} />
            <Text style={modal.title}>Share with…</Text>
          </View>
          <Text style={modal.sub}>Select a trusted contact to receive your live location.</Text>
          {loading ? (
            <ActivityIndicator color={color.success} style={{ marginVertical: space.lg }} />
          ) : loadError ? (
            <Text style={[modal.sub, { color: color.mute, marginTop: space.md }]}>
              Couldn&apos;t load your contacts.
            </Text>
          ) : contacts.length === 0 ? (
            <Text style={[modal.sub, { color: color.mute, marginTop: space.md }]}>
              No eligible contacts found. Add trusted contacts with live location access to your Safe Return session.
            </Text>
          ) : (
            <View style={{ gap: space.sm, marginTop: space.sm }}>
              {contacts.map((c) => (
                <Pressable accessibilityRole="button"
                  key={c.id}
                  style={({ pressed }) => [picker.contactRow, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={() => onSelect(c)}
                >
                  <View style={picker.avatar}>
                    <Text style={picker.avatarText}>{(c.contactName?.replace(/^@/, '') || 'C')[0].toUpperCase()}</Text>
                  </View>
                  <Text style={picker.contactName}>{c.contactName ?? 'Trusted contact'}</Text>
                  <View style={picker.livePill}>
                    <Text style={picker.livePillText}>LIVE</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          )}
          <Pressable accessibilityRole="button" style={[modal.stackBtn, { marginTop: space.md }]} onPress={onClose}>
            <Text style={modal.cancelBtnText}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function AddTimeModal({ visible, other, onClose, onAdd }: { visible: boolean; other: string; onClose: () => void; onAdd: (h: number) => void }) {
  const [hours, setHours] = useState(1);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>Add time</Text>
          <Text style={modal.sub}>Extend your session with your {other}. Rate: same as booked.</Text>
          <View style={modal.stepper}>
            <Pressable accessibilityRole="button" accessibilityLabel="One hour less" style={modal.stepBtn} onPress={() => setHours(h => Math.max(1, h - 1))}>
              <Text style={modal.stepBtnText}>−</Text>
            </Pressable>
            <Text style={modal.stepVal}>{hours} hour{hours !== 1 ? 's' : ''}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="One hour more" style={modal.stepBtn} onPress={() => setHours(h => Math.min(6, h + 1))}>
              <Text style={modal.stepBtnText}>+</Text>
            </Pressable>
          </View>
          <View style={modal.actions}>
            <Pressable accessibilityRole="button" style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={modal.addBtn} onPress={() => { onAdd(hours); onClose(); }}>
              <Text style={modal.addBtnText}>Add {hours}h</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function EndModal({ visible, other, onClose, onEnd }: { visible: boolean; other: string; onClose: () => void; onEnd: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>End session?</Text>
          <Text style={modal.sub}>Are you sure you want to end your meetup with your {other}? Make sure any cash balance has been settled.</Text>
          <View style={modal.actions}>
            <Pressable accessibilityRole="button" style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>Keep going</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[modal.addBtn, { backgroundColor: color.signal }]} onPress={onEnd}>
              <Text style={modal.addBtnText}>End session</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The emergency phrase's private prompt (PLAT-F45). Only the traveller ever
 * sees it — the server returns it to the traveller alone and never tells the
 * buddy — so it must look like an ordinary sheet, not an alarm.
 */
function EmergencyPhraseModal({ prompt, options, onChoose, onClose }: {
  prompt: string | null;
  options: EmergencyPhraseOption[];
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal visible={prompt !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={modal.overlay}>
        <View style={modal.sheet} testID="emergency-phrase-sheet">
          <Text style={modal.title}>{prompt}</Text>
          {options.map((o) => (
            <Pressable accessibilityRole="button" key={o.id} style={modal.stackBtn} onPress={() => onChoose(o.id)} testID={`phrase-option-${o.id}`}>
              <Text style={modal.cancelBtnText}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}

export default function RentABuddyActive() {
  const insets = useSafeAreaInsets();
  const { inset: barInset, onBarLayout } = useStickyBarInset();
  const params = useLocalSearchParams<{ bookingId?: string }>();
  const bookingId = params.bookingId ?? '';

  const [booking, setBooking] = useState<BuddyBooking | null>(null);
  const [loading, setLoading] = useState(!!bookingId);
  const [error, setError] = useState<string | null>(null);

  const [now, setNow] = useState(Date.now);
  const [addedH, setAddedH] = useState(0), [stale, setStale] = useState<'old' | 'checking' | null>(null); // as on the booking page: until the booking was read, no more time
  const [changing, setChanging] = useState<boolean | null>(null), changes = useRef(0); // what Safe Return check-in is being changed to, and how often that was answered
  const [shareOwner] = useState(captureMessagingOwnerRequest);
  const [shareRevision, setShareRevision] = useState(0);
  const [circleShareLoading, setCircleShareLoading] = useState(false);
  const shareAttempt = useRef(0);
  const selectOnce = useOneAtATime();
  const [safeReturnSessionId, setSafeReturnSessionId] = useState<string | null>(null);
  const [contactPickerVisible, setContactPickerVisible] = useState(false);
  const [contactPickerLoading, setContactPickerLoading] = useState(false);
  const [sessionContacts, setSessionContacts] = useState<SessionContact[]>([]);
  // True when the session's contact list could not be read, so the picker says
  // so instead of asserting "no eligible contacts found".
  const [sessionContactsError, setSessionContactsError] = useState(false);
  const [addTimeVisible, setAddTimeVisible] = useState(false);
  const once = useOneAtATime();
  const [endVisible, setEndVisible] = useState(false);
  // A refusal by a Rent-a-Buddy gate, shown as its own card (testing mode, lane tm-rab).
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [phrasePrompt, setPhrasePrompt] = useState<string | null>(null);
  const [phraseOptions, setPhraseOptions] = useState<EmergencyPhraseOption[]>([]);
  const [ending, setEnding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null), shown = useRef(false); shown.current = !!booking;

  const load = useCallback(async () => {
    if (!bookingId) return;
    if (!shown.current) setLoading(true); setError(null); // SOS and the safety panel stay on screen while it is read again
    const before = changes.current, res = await getBooking(bookingId);
    setLoading(false);
    if (!res.ok) { if (shown.current && isTemporaryFailure(res) && !describeGateRefusal(res.error, res.gate)) { setStale('old'); return; }
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setGate(g); return; }
      setError(bookingErrorCopy(res.error, "Couldn't load this session."));
      return;
    }
    const read = res.data.booking; setBooking((had) => (read && had && changes.current !== before ? { ...read, safeReturnCheckIn: had.safeReturnCheckIn } : read)); setAddedH(0); setStale(null); return read ?? undefined; // a read that began before a change was answered has the old choice
  }, [bookingId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    timerRef.current = setInterval(() => setNow(Date.now()), 1000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, []);

  // The server's sender list is authoritative, including after a lost start reply.
  useEffect(() => {
    if (!shareOwner) return;
    const ticket = ++shareAttempt.current;
    const isCurrent = () => ticket === shareAttempt.current && shareOwner.isCurrent();
    void getActiveSession({owner: shareOwner, isCurrent}).then(({session}) => {
      if (isCurrent() && session?.liveShareEnabled) setSafeReturnSessionId(session.id);
    }).catch(() => {});
    return () => { ++shareAttempt.current; };
  }, [shareOwner]);

  const chooseRecipient = async () => {
    if (!shareOwner?.isCurrent()) {
      Alert.alert('Sign in required', 'Sign in again and reopen this booking to check location sharing.');
      return;
    }
    const ticket = ++shareAttempt.current;
    const isCurrent = () => ticket === shareAttempt.current && shareOwner.isCurrent();
    const context = {owner: shareOwner, isCurrent};
    setCircleShareLoading(true);
    setContactPickerLoading(true);
    setSessionContacts([]);
    setContactPickerVisible(true);
    try {
      const {session, unavailable} = await getActiveSession(context);
      if (!isCurrent()) return;
      if (unavailable) throw new Error('Session unavailable');
      if (!session?.liveShareEnabled) {
        setSafeReturnSessionId(null);
        setContactPickerVisible(false);
        Alert.alert('Safe Return required', 'Start a Safe Return timer with “Share my approximate area” first. Then come back and choose again.', [{ text: 'Not now', style: 'cancel' }, { text: 'Start Safe Return', onPress: () => router.push({ pathname: '/safety-history' as any, params: { setup: '1' } }) }]);
        return;
      }
      setSafeReturnSessionId(session.id);
      const contacts = await getSessionContacts(session.id, context);
      if (!isCurrent()) return;
      setSessionContactsError(contacts === null);
      setSessionContacts((contacts ?? []).filter(c => c.contactUserId && c.canReceiveLiveLocation));
    } catch {
      if (isCurrent()) setSessionContactsError(true);
    } finally {
      if (isCurrent()) {
        setContactPickerLoading(false);
        setCircleShareLoading(false);
      }
    }
  };

  const handleContactSelected = (contact: SessionContact) => selectOnce(async () => {
    if (!safeReturnSessionId || !contact.contactUserId || !shareOwner?.isCurrent()) return;
    const ticket = ++shareAttempt.current;
    const isCurrent = () => ticket === shareAttempt.current && shareOwner.isCurrent();
    setContactPickerVisible(false);
    setCircleShareLoading(true);
    const res = await startLiveShare(safeReturnSessionId, {
      recipientContactId: contact.id, reviewedRecipientUserId: contact.contactUserId, durationMinutes: 60, receipt: contact.shareReceipts,
    }, {owner: shareOwner, isCurrent});
    if (!isCurrent()) return;
    setCircleShareLoading(false);
    setShareRevision(value => value + 1);
    if (res.ok && res.share) {
      const notice = liveShareNoticeCopy(res, contact.contactName);
      if (notice) Alert.alert(res.replayed ? 'Sharing confirmed' : 'Contact not notified', notice);
    } else if (res.error === 'share_changed') {
      Alert.alert('Check your shares', 'We could not confirm the earlier share. Check who can see your area before starting a new share.');
      return;
    } else if (res.error === 'recipient_changed') {
      Alert.alert('Contact changed', 'Review your trusted contacts before choosing again.');
    } else if (res.error === 'not_started') {
      Alert.alert(...LIVE_SHARE_NOT_STARTED);
    } else {
      Alert.alert('Sharing not confirmed', 'Location sharing may be active. Check the shares below or in Safe Return before trying again.');
    }
  });

  // The server's start counts, not the moment this page was opened. A page opened before the start, or after the end, runs no clock.
  const running = booking?.status === 'in_progress', from = Date.parse(booking?.startedAt ?? ''), to = running ? now : Date.parse(booking?.completedAt ?? '');
  // Both sides come here: the traveller from the booking, the Buddy from "Safety" above the chat.
  const forBuddy = booking?.viewerIsTraveler === false, other = forBuddy ? 'traveller' : 'Buddy';
  // The server's rules: a session that is over takes no more time and has no end to set; a reviewed offer keeps its length.
  const open = !booking || ['confirmed', 'scheduled', 'in_progress'].includes(booking.status), canAddTime = open && !booking?.quoteVersion;
  const elapsed = Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, Math.floor((to - from) / 1000)) : null;
  const totalDurationS = ((booking?.durationH ?? 0) + addedH) * 3600;
  // As on the booking page: what the server says is due, and only until one of the two has confirmed it.
  const cashBalance = !booking || booking.settlementHold || booking.cashBalanceConfirmedByBuddy || booking.cashBalanceConfirmedByTraveler ? 0 : booking.cashBalanceUsd ?? 0;

  // "End session" COMPLETES the booking on the server (the traveller's completion
  // is final; the buddy's opens the traveller's confirmation window). It used to
  // only navigate to the review screen, so the booking stayed in_progress forever
  // and the review was refused.
  /** The review form only for a booking that the server says can be reviewed. The booking page offers the review as well, with a retry: so also when that could not be read. */
  const leaveEnded = async (id: string, account: ReturnType<typeof currentAccountKey>) => {
    setEnding(true); const right = await getReviewRight(id);
    setEnding(false); if (loginEnded(account)) return;
    if (right.ok && right.data.eligible) router.replace({ pathname: '/(rent-a-buddy)/review' as any, params: { bookingId: id } });
    else router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } });
  };
  const handleEnd = async () => {
    setEndVisible(false);
    if (!booking || ending) return;
    setEnding(true);
    const account = currentAccountKey(), res = await completeBooking(booking.id);
    setEnding(false); if (loginEnded(account)) return;
    if (res.ok) {
      // A Buddy's "end" waits for the traveller's confirmation, and a review is open only after it: the booking says so.
      if (forBuddy) router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: booking.id } });
      else await leaveEnded(booking.id, account);
      return;
    }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); return; }
    if (noReply(res)) {
      const now = await load(); if (loginEnded(account)) return;
      if (now?.status === 'completed') { await leaveEnded(booking.id, account); return; }
      if (now?.status === 'completed_pending_traveler_confirmation') { router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: booking.id } }); return; }
      Alert.alert('No reply yet', now ? 'Rumazi did not answer, and the session is still open. You can end it again.' : 'Rumazi did not answer, so the session may or may not have ended. You can end it again: it ends only once.');
      return;
    }
    Alert.alert("Couldn't end the session", bookingErrorCopy(res.error, 'The session could not be completed. Please try again.'));
  };

  /** Changes the stored choice. The switch shows what the server has: after a refusal it is back where it was, and when nobody knows what became of the change there is none until the page was read again. */
  const changeSafeReturn = async (on: boolean, say = true): Promise<boolean> => {
    if (!bookingId) return false;
    setChanging(on);
    const account = currentAccountKey(), res = await setSafeReturnCheckIn(bookingId, on).catch(() => ({ ok: false as const, error: 'no_answer' }));
    setChanging(null); if (loginEnded(account)) return false;
    const unknown = !res.ok && mayHaveArrived(res), over = !res.ok && res.error === 'invalid_transition'; changes.current += 1;
    if (res.ok || unknown) setBooking((b) => b && { ...b, safeReturnCheckIn: res.ok ? on : undefined });
    if (res.ok) return true;
    const [title, text] = over ? ['This session is over', 'We do not ask you about it any more.'] : changeNotice(res,
      unknown ? 'The change may not be saved' : on ? 'Safe Return check-in is not on' : 'Safe Return check-in is still on',
      unknown ? 'Something went wrong at Rumazi. This page looks again and shows what is saved.' : 'We could not save the change. Please try again.',
      'Rumazi did not answer, so your change may or may not have been saved. This page looks again.');
    if (say) Alert.alert(title, text);
    if (unknown || over) void load();
    return false;
  };

  const recordCheckIn = async (type: 'arrival' | 'check_ok' | 'start_safe_return', done: string | Promise<string>) => {
    if (!bookingId) return false;
    const account = currentAccountKey(), res = await submitCheckIn(bookingId, type, booking?.city); if (loginEnded(account)) return false;
    if (res.ok) { Alert.alert('Check-in recorded', await done); return true; }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); return false; }
    Alert.alert(...changeNotice(res, "Check-in didn't save", 'Please try again. If you feel unsafe, use the SOS button.', 'Rumazi did not answer, so your check-in may or may not have been recorded. You can send it again. If you feel unsafe, use the SOS button.')); return false;
  };

  const handlePhrase = async () => {
    if (!bookingId) return;
    const account = currentAccountKey(), res = await triggerEmergencyPhrase(bookingId); if (loginEnded(account)) return;
    if (res.ok) {
      setPhraseOptions(res.data.options ?? []);
      setPhrasePrompt(res.data.prompt ?? 'Are you okay? Only you can see this message.');
      return;
    }
    // Never leave a person who reached for the duress phrase with nothing: where it is refused, or nobody knows whether it was recorded, an alert
    // about this booking goes out, once: two for one press are better than none. The emergency number is there, whatever went wrong.
    const unknown = mayHaveArrived(res), alone = res.error === 'unauthenticated' ? undefined : await alertInstead(bookingId, unknown ? 'Emergency phrase. The app could not tell whether it was recorded, so it may be in the list too.' : 'Emergency phrase, refused for the booking.'); if (alone !== undefined && loginEnded(account)) return; Alert.alert(
      noReply(res) ? 'No reply yet' : unknown ? 'Safety check may not be recorded' : 'Safety check not recorded',
      unknown ? `${noReply(res) ? 'Rumazi did not answer' : 'Something went wrong at Rumazi'}, so your safety check may or may not have been recorded. ${alone ? `Our safety team has an alert too.${alone.names && ` ${alone.names}`} ${NO_PROMISE}` : 'We also tried to send an alert to our safety team, and we do not know that it arrived.'} ${DANGER}` : alone ? `It could not be recorded for this session. Our safety team has an alert instead.${alone.names && ` ${alone.names}`} ${NO_PROMISE} ${DANGER}` : res.error === 'unauthenticated' ? 'Rumazi did not answer. If you are in danger, call emergency services now.' : bookingErrorCopy(res.error, 'If you are in danger, call emergency services now.'),
      [
        { text: 'OK' }, ...(alone?.another ?? []),
        { text: 'Call emergency services', style: 'destructive', onPress: () => Linking.openURL('tel:112') },
      ],
    );
  };

  /** The server refused to end it: read it again, and say what is true. `told`: the news of an alert, which this dialog can push away, so it is said again. */
  const sayWhyNotEnded = async (told?: Told | null) => {
    const account = currentAccountKey(), { title, text, cancel } = whyNotEnded((await load())?.status); if (loginEnded(account)) return;
    Alert.alert(title, `${told ? `${told.said} ` : ''}${text} ${DANGER}`, [{ text: 'OK' }, ...(told?.another.length ? told.another : cancel ? [{ text: 'Open the booking', onPress: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } }) }] : []), callForHelp]);
  };

  /** Ends the session after an alert, and says what became of it. `told`: the news of the alert, which this dialog can push away, so it is said again. */
  const endAfterAlert = async (told?: Told | null) => {
    const account = currentAccountKey(), res = await endBookingEarly(bookingId, 'unsafe_behavior').catch(() => ({ ok: false as const, error: 'no_answer' })); if (loginEnded(account)) return;
    // Over, or over without this second report: the alert says why.
    if (res.ok || res.error === 'report_not_stored' || res.error === 'exit_report_unconfirmed') { Alert.alert('The session has ended', `${told ? `${told.said} ` : ''}${DANGER}`, [{ text: 'OK' }, ...(told?.another ?? []), callForHelp]); void load(); return; }
    if (res.error === 'invalid_transition') { await sayWhyNotEnded(told); return; }
    Alert.alert('The session may still be open', `${told ? `${told.said} ` : ''}We could not make sure that it ended. You can end it with "End session". ${DANGER}`, [{ text: 'OK' }, ...(told?.another ?? []), callForHelp]);
  };

  const choosePhraseOption = async (id: string) => {
    setPhrasePrompt(null);
    if (id === 'ok') { await recordCheckIn('check_ok', "Glad you're okay. Recorded privately."); return; }
    if (id === 'end_booking') {
      const account = currentAccountKey(), r = await endBookingEarly(bookingId, 'emergency_phrase'); if (loginEnded(account)) return;
      if (r.ok) {
        Alert.alert('Session ended', 'The session has been ended and our safety team can see why.');
        router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } });
      } else if (r.error === 'report_not_stored' || r.error === 'exit_report_unconfirmed') { const leave = () => router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } }); Alert.alert(r.error === 'exit_report_unconfirmed' ? 'Session ended, report unconfirmed' : 'Session ended, report not sent', bookingErrorCopy(r.error), [{ text: 'Not now', style: 'cancel', onPress: leave }, { text: 'Call emergency services', style: 'destructive', onPress: () => { void Linking.openURL('tel:112'); leave(); } }, { text: 'Send it again', onPress: () => { void choosePhraseOption(id); } }]); } else if (r.error === 'invalid_transition') { await sayWhyNotEnded(); } else {
        Alert.alert(noReply(r) ? 'No reply yet' : 'Could not end the session', (noReply(r) ? 'The session may or may not have ended, and our safety team may not know why. ' : '') + 'Please call emergency services if you are in danger.', [
          { text: 'OK' },
          { text: 'Call emergency services', style: 'destructive', onPress: () => Linking.openURL('tel:112') },
        ]);
      }
      return;
    }
    if (id === 'share_location') { void chooseRecipient(); return; }
    if (id === 'safe_return') { // both at once: the call for help does not wait for the switch. Said as on only when Rumazi stored it
      await recordCheckIn('start_safe_return', changeSafeReturn(true, false).then((on) => (on ? 'Safe Return check-in is on for this session.' : 'We could not make sure that Safe Return check-in is on. You can see it in the Safety panel.')));
      return;
    }
    if (id === 'contact_support') {
      const account = currentAccountKey(), r = await reportBooking(bookingId, { reason: 'safety_concern' }); if (loginEnded(account)) return;
      Alert.alert(
        r.ok ? 'Support contacted' : noReply(r) ? 'No reply yet' : 'Could not reach support',
        r.ok ? 'Our safety team will review this session.' : `${noReply(r) ? 'Your report may or may not have arrived. ' : ''}Please call emergency services if you are in danger.`,
        r.ok ? undefined : [{ text: 'OK' }, { text: 'Call emergency services', style: 'destructive', onPress: () => { void Linking.openURL('tel:112'); } }],
      );
      return;
    }
    if (id === 'emergency') { Linking.openURL('tel:112'); }
  };

  const withHelp = (state: React.ReactNode) => <View style={{ flex: 1, paddingBottom: insets.bottom, backgroundColor: color.paper }}><BuddyPageHeader title="Session" /><View style={{ flex: 1 }}>{state}</View><SafetyAlertPanel bookingId={bookingId || null} /></View>; if (loading) return withHelp(<TravelLoadingState label="Loading session…" />);
  if (!bookingId) return withHelp(<TravelErrorState title="No session is open" sub="Open it from your booking." />);
  if (gate && !booking) return withHelp(<RabGateRefusalState refusal={gate} onRetry={() => { setGate(null); void load(); }} />);
  if (error) return withHelp(<TravelErrorState title="Couldn't load session" sub={error} onRetry={load} />);

  return (
    <View style={styles.page}>
      {/* Header — dark for immersive feel */}
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={4}
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}
        >
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <View style={styles.headerCenter}>
          <View style={styles.liveBadge}>
            {running ? <Zap size={10} color={color.success} fill={color.success} /> : null}
            <Text style={[styles.liveText, !running && { color: color.onInk }]}>{running ? 'LIVE SESSION' : booking?.startedAt ? 'SESSION OVER' : 'NOT STARTED'}</Text>
          </View>
          <Text style={styles.headerTitle}>{(buddyServiceName(booking?.category) || 'Meetup').toUpperCase()}</Text>
        </View>
        <Pressable accessibilityRole="button" style={styles.emergencyBtn} onPress={() => {
          Alert.alert('Emergency Services', 'Open your phone dialer to call emergency services (112 / 911)?', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Call emergency services', style: 'destructive', onPress: () => Linking.openURL('tel:112') },
          ]);
        }}>
          <Phone size={14} color={color.signal} />
          <Text style={styles.emergencyText}>SOS</Text>
        </Pressable>
      </View>

      <EmergencyStrip bookingId={bookingId || undefined} /><StaleNote show={stale === 'old'} onRetry={() => { void load(); }} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: barInset }}
        showsVerticalScrollIndicator={false}
      >
        {gate ? (
          <View style={{ marginHorizontal: space.lg, marginTop: space.md }}>
            <RabGateRefusalState refusal={gate} compact onRetry={() => { setGate(null); void load(); }} testID="active-gate" />
          </View>
        ) : null}

        {/* Buddy card */}
        <View style={styles.buddyCard}>
          <View style={styles.buddyAvatar}>
            <Text style={styles.buddyInitial}>{forBuddy ? 'T' : 'B'}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.buddyName}>Your {other}</Text>
            <Text style={styles.buddyCity}>{booking?.city ?? '—'}</Text>
          </View>
        </View>

        {/* Timer */}
        <View style={styles.timerBlock}>
          <Text style={styles.timerLabel}>TIME ELAPSED</Text>
          <Text style={styles.timerElapsed}>{elapsed === null ? '--:--' : formatElapsed(elapsed)}</Text>
          {elapsed === null ? (
            <Text style={styles.timerRemainingLabel}>{running || booking?.startedAt ? (Number.isFinite(from) ? 'The session is no longer running. Its end is not recorded.' : 'The start time could not be read') : 'The time runs from the start of the session'}</Text>
          ) : running && totalDurationS > 0 ? (<>
            <View style={styles.timerRow}>
              <Text style={styles.timerRemainingLabel}>Remaining</Text>
              <Text style={styles.timerRemaining}>{formatElapsed(Math.max(0, totalDurationS - elapsed))}</Text>
            </View>
            <View style={styles.timerBarBg}>
              <View style={[styles.timerBarFill, { width: `${Math.min(100, (elapsed / totalDurationS) * 100)}%` as any }]} />
            </View>
          </>) : null}
        </View>

        {/* Cash reminder */}
        {cashBalance > 0 && (
          <View style={[styles.cashBanner, { marginHorizontal: space.lg }]}>
            <AlertTriangle size={16} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={styles.cashTitle}>Cash balance: ${cashBalance.toFixed(2)}</Text>
              <Text style={styles.cashSub}>{forBuddy ? 'Your traveller pays you in cash at the end of the session. Never ask for it upfront.' : 'Pay your Buddy in cash at the end of the session. Never pay upfront.'}</Text>
            </View>
          </View>
        )}

        {/* Meetup location */}
        <View style={[styles.locationCard, { marginHorizontal: space.lg, marginTop: space.md }]}>
          <MapPin size={16} color={color.signal} />
          <View style={{ flex: 1 }}>
            <Text style={styles.locationLabel}>Meetup location</Text>
            <Text style={styles.locationVal}>{booking?.meetingPlace ?? booking?.city ?? 'Public location'}</Text>
          </View>
        </View>

        {/* Safety Panel — open by default */}
        <View style={[styles.safetyPanel, { marginHorizontal: space.lg, marginTop: space.lg }]}>
          <View style={styles.safetyHeader}>
            <Shield size={16} color={color.success} />
            <Text style={styles.safetyTitle}>Safety panel</Text>
          </View>
          <View style={styles.safetyBody}>
            {/* The choice of the checkout, as it is stored. Only the traveller has it, and only while the reminder can come: the server says so. */}
            {booking && booking.viewerIsTraveler !== false && (booking.safeReturnToCome ?? ['confirmed', 'scheduled', 'in_progress'].includes(booking.status)) && (
              <View style={styles.safetyToggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.safetyToggleLabel}>{SAFE_RETURN_CHECK_IN}</Text>
                  <Text style={styles.safetyToggleSub}>
                    {booking.safeReturnCheckIn === undefined ? 'We do not know whether it is on.' : SAFE_RETURN_CHECK_IN_SUB}
                  </Text>
                </View>
                {booking.safeReturnCheckIn === undefined ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Look again whether Safe Return check-in is on"
                    onPress={() => { void load(); }} style={{ padding: space.md }}>
                    <Text style={styles.safetyToggleLabel}>Look again</Text>
                  </Pressable>
                ) : (
                  <Switch
                    accessibilityLabel={SAFE_RETURN_CHECK_IN}
                    value={changing ?? booking.safeReturnCheckIn}
                    disabled={changing !== null}
                    onValueChange={(on) => void changeSafeReturn(on)}
                    trackColor={{ true: color.success, false: color.haze }}
                    thumbColor={color.paperRaised}
                  />
                )}
              </View>
            )}
            <View style={[styles.safetyToggleRow, { borderTopWidth: 1, borderTopColor: color.haze }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.safetyToggleLabel}>Share location with Trusted Circle</Text>
                <Text style={styles.safetyToggleSub}>
                  Choose a trusted contact to share your location for up to an hour.
                </Text>
              </View>
              {circleShareLoading ? (
                <ActivityIndicator accessible accessibilityLabel="Preparing location sharing" color={color.success} size="small" />
              ) : (
                <Pressable accessibilityRole="button" accessibilityLabel="Choose trusted contact"
                  onPress={chooseRecipient} style={{ padding: space.md }}>
                  <Text style={styles.safetyToggleLabel}>Choose</Text>
                </Pressable>
              )}
            </View>
            {safeReturnSessionId && shareOwner?.isCurrent() && (
              <SessionShares key={safeReturnSessionId + ':' + shareRevision} sessionId={safeReturnSessionId} />
            )}
            <Pressable accessibilityRole="button"
              style={styles.unsafeBtn}
              onPress={() => {
                // The alert is about the session the person has open. The end of the session comes after it and is told apart:
                // an alert must not depend on it, and what became of the alert is said as soon as it is known.
                // Only a session that was read as running can be ended.
                askAndAlert(bookingId || null, running ? ' about this session, and end the session' : bookingId ? ' about this booking' : '', (told) => { if (running) void endAfterAlert(told); },
                  // It was started after this screen read it: the server says so with the alert, and the end is offered then.
                  (about) => (!running && about.bookingId === bookingId && about.status === 'in_progress'
                    ? { button: { text: 'End the session', onPress: () => { void endAfterAlert(); } }, text: 'You can end it with "End session".' } : null));
              }}
            >
              <AlertTriangle size={13} color={color.signal} />
              <Text style={styles.unsafeBtnText}>I feel unsafe</Text>
            </Pressable>
            {/* Check-ins (POST …/check-in) and the emergency phrase (traveller-only; testing mode, lane tm-rab) */}
            <View style={[styles.safetyToggleRow, { borderTopWidth: 1, borderTopColor: color.haze, gap: space.sm }]}>
              <Pressable accessibilityRole="button" style={styles.reportBtn} onPress={() => recordCheckIn('arrival', "Recorded that you've arrived.")} testID="active-checkin-arrival">
                <MapPin size={13} color={color.deep} />
                <Text style={[styles.reportText, { color: color.deep }]}>I've arrived</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.reportBtn} onPress={() => recordCheckIn('check_ok', 'Recorded that all is well.')} testID="active-checkin-ok">
                <CheckCircle size={13} color={color.deep} />
                <Text style={[styles.reportText, { color: color.deep }]}>All good</Text>
              </Pressable>
            </View>
            {!forBuddy && <Pressable accessibilityRole="button"
              style={[styles.reportBtn, { borderTopWidth: 1, borderTopColor: color.haze }]}
              onPress={handlePhrase}
              testID="active-emergency-phrase"
              accessibilityHint="Opens a private safety check only you can see"
            >
              <Shield size={13} color={color.deep} />
              <Text style={[styles.reportText, { color: color.deep }]}>I need to check my passport</Text>
            </Pressable>}
            <Pressable accessibilityRole="button"
              style={[styles.reportBtn, { borderTopWidth: 1, borderTopColor: color.haze }]}
              onPress={() => {
                Alert.alert(
                  'Report an issue',
                  'Flag this session for a safety review?',
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Report',
                      style: 'destructive',
                      onPress: async () => {
                        const account = currentAccountKey(), res = await reportBooking(bookingId, { reason: 'safety_concern' }); if (loginEnded(account)) return;
                        if (res.ok) {
                          Alert.alert('Report submitted', 'Our safety team will review this session.');
                        } else if (noReply(res)) {
                          Alert.alert('No reply yet', 'Rumazi did not answer, so your report may or may not have arrived. If you send it again, our safety team may see it twice. That does no harm. If you are in danger, use the SOS button.');
                        } else {
                          Alert.alert('Error', 'Could not submit report. Please try again.');
                        }
                      },
                    },
                  ],
                );
              }}
            >
              <Flag size={13} color={color.signal} />
              <Text style={styles.reportText}>Report an issue</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>

      {/* Bottom actions */}
      {open && <View style={[styles.bottomBar, { paddingBottom: insets.bottom + space.sm }]} onLayout={onBarLayout}>
        {canAddTime && <Pressable accessibilityRole="button"
          style={({ pressed }) => [styles.addTimeBtn, (pressed || !!stale) && { opacity: layout.pressedOpacity }]}
          disabled={!!stale} accessibilityState={{ disabled: !!stale }}
          onPress={() => setAddTimeVisible(true)}
        >
          <Plus size={16} color={color.ink} />
          <Text style={styles.addTimeBtnText}>Add time</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel="End session" accessibilityState={{ busy: ending }}
          style={({ pressed }) => [styles.endBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={() => setEndVisible(true)}
        >
          {ending ? <ActivityIndicator color={color.onInk} size="small" /> : <X size={16} color={color.onInk} />}
          <Text style={styles.endBtnText}>End session</Text>
        </Pressable>
      </View>}

      <AddTimeModal visible={addTimeVisible} other={other} onClose={() => setAddTimeVisible(false)} onAdd={h => void once(async () => {
        const account = currentAccountKey(), res = await addExtraTime(bookingId, h, booking ? booking.durationH + addedH : undefined); if (loginEnded(account)) return;
        if (res.ok) setAddedH(a => a + h);
        else if (noReply(res)) { setStale('checking'); Alert.alert('No reply yet', 'The time may have been added. Check this booking before you try again.'); await load(); }
        else { Alert.alert('Error', bookingErrorCopy(res.error, 'Could not add time')); if (res.error === 'booking_changed') await load(); }
      })} />
      <EndModal visible={endVisible} other={other} onClose={() => setEndVisible(false)} onEnd={() => { void handleEnd(); }} />
      <EmergencyPhraseModal
        prompt={phrasePrompt}
        options={phraseOptions}
        onChoose={(id) => { void choosePhraseOption(id); }}
        onClose={() => setPhrasePrompt(null)}
      />
      <ContactPickerModal
        visible={contactPickerVisible}
        contacts={sessionContacts}
        loading={contactPickerLoading}
        loadError={sessionContactsError}
        onClose={() => {
          ++shareAttempt.current;
          setContactPickerVisible(false);
          setCircleShareLoading(false);
        }}
        onSelect={handleContactSelected}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.md,
    backgroundColor: color.ink,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerCenter: { flex: 1, alignItems: 'center' },
  liveBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 },
  liveText: { fontSize: 9, fontWeight: '800', color: color.success, fontFamily: 'Courier', letterSpacing: 1 },
  headerTitle: { fontSize: 13, fontWeight: '700', color: color.onInk, letterSpacing: 1 },
  emergencyBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: 'rgba(255,77,46,0.15)', borderRadius: radius.sm,
    borderWidth: 1, borderColor: color.signal,
    paddingHorizontal: space.sm, paddingVertical: space.xs,
  },
  emergencyText: { fontSize: 11, fontWeight: '800', color: color.signal, fontFamily: 'Courier' },
  scroll: { flex: 1, backgroundColor: color.paper },
  buddyCard: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, padding: space.lg,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  buddyAvatar: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center' },
  buddyInitial: { fontSize: 20, fontWeight: '700', color: color.onInk },
  buddyName: { ...t.bodyStrong, color: color.ink },
  buddyCity: { ...t.small, color: color.mute },
  timerBlock: {
    backgroundColor: color.ink, padding: space.xl,
    alignItems: 'center', gap: space.sm,
  },
  timerLabel: { fontSize: 10, fontWeight: '700', color: color.onInkMute, fontFamily: 'Courier', letterSpacing: 2 },
  timerElapsed: { fontSize: 56, fontWeight: '800', color: color.onInk, fontFamily: 'Courier', letterSpacing: -2 },
  timerRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  timerRemainingLabel: { ...t.small, color: color.onInkMute },
  timerRemaining: { ...t.bodyStrong, color: color.onInk, fontFamily: 'Courier' },
  timerBarBg: { width: '100%', height: 4, backgroundColor: 'rgba(250,249,246,0.15)', borderRadius: 2, overflow: 'hidden', marginTop: space.sm },
  timerBarFill: { height: '100%', backgroundColor: color.signal, borderRadius: 2 },
  cashBanner: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    backgroundColor: '#FFF8ED', borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: color.warn, marginTop: space.lg,
  },
  cashTitle: { ...t.small, fontWeight: '700', color: color.warn },
  cashSub: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 16 },
  locationCard: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  locationLabel: { ...t.small, color: color.mute },
  locationVal: { ...t.bodyStrong, color: color.ink },
  safetyPanel: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.success, overflow: 'hidden',
  },
  safetyHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  safetyTitle: { ...t.bodyStrong, color: color.ink, flex: 1 },
  safetyBody: { borderTopWidth: 1, borderTopColor: color.haze },
  safetyToggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md },
  safetyToggleLabel: { ...t.bodyStrong, color: color.ink },
  safetyToggleSub: { ...t.small, color: color.mute, marginTop: 2 },
  unsafeBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md,
    backgroundColor: '#FFF0EE', borderTopWidth: 1, borderTopColor: color.haze,
  },
  unsafeBtnText: { ...t.small, color: color.signal, fontWeight: '700' },
  reportBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  reportText: { ...t.small, color: color.signal, fontWeight: '600' },
  bottomBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    flexDirection: 'row', gap: space.md,
    backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze,
    paddingHorizontal: space.lg, paddingTop: space.md,
    ...shadow.float,
  },
  addTimeBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: radius.md, borderWidth: 1.5, borderColor: color.ink,
    paddingVertical: space.md,
  },
  addTimeBtnText: { ...t.bodyStrong, color: color.ink },
  endBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: radius.md, backgroundColor: color.signal, paddingVertical: space.md,
  },
  endBtnText: { ...t.bodyStrong, color: color.onInk },
});

const modal = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { backgroundColor: color.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: space.xl, gap: space.md },
  title: { ...t.title, color: color.ink },
  sub: { ...t.body, color: color.mute },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xl, paddingVertical: space.md },
  stepBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, borderWidth: 1.5, borderColor: color.haze, backgroundColor: color.paperRaised, alignItems: 'center', justifyContent: 'center' },
  stepBtnText: { fontSize: 22, color: color.ink, fontWeight: '600' },
  stepVal: { ...t.title, color: color.ink, minWidth: 100, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  cancelBtn: { flex: 1, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, alignItems: 'center' },
  // cancelBtn for a COLUMN of buttons. `flex: 1` shares a row's width, but stacked in a content-sized sheet it is a 0pt
  // basis: the emergency phrase's options (and the contact picker's Cancel) drew as 26pt slivers with their labels overhanging.
  stackBtn: { borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, alignItems: 'center' },
  cancelBtnText: { ...t.bodyStrong, color: color.ink },
  addBtn: { flex: 1, borderRadius: radius.md, backgroundColor: color.ink, padding: space.md, alignItems: 'center' },
  addBtnText: { ...t.bodyStrong, color: color.onInk },
});

const picker = StyleSheet.create({
  contactRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.md,
  },
  avatar: {
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '700', color: color.onInk },
  contactName: { ...t.bodyStrong, color: color.ink, flex: 1 },
  livePill: {
    backgroundColor: '#EEF8F3', borderRadius: 999,
    paddingHorizontal: space.sm, paddingVertical: 3,
  },
  livePillText: { fontSize: 9, fontWeight: '800', color: color.success, fontFamily: 'Courier', letterSpacing: 1 },
});
