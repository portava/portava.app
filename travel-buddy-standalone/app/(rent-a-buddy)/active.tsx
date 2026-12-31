import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Alert, Linking, ActivityIndicator, useWindowDimensions,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, Banknote, CheckCircle, ChevronRight, Flag, MapPin, Minus, Phone, Plus, Radio, Shield, TriangleAlert, X, type LucideIcon,
} from 'lucide-react-native';
import { avatar, maxTextScale } from '../../src/theme/tokens';
import { brand, corner, displayText, voice } from '../../src/theme/brand.ts';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx'; import { EmptyState } from '../../src/components/ui/EmptyState.tsx'; import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetRow, SheetSkeleton, sheetLook } from '../../src/components/ui/SheetParts.tsx';
import { SettingsButton, SettingsSwitch } from '../../src/components/settings/SettingsUI.tsx';
import { Big, HELP, PAD, Section, Words, aboveBar, column, lineSize } from '../../src/components/rentabuddy/BookingKit.tsx'; import { widthOf } from '../../src/components/rentBuddy/widthOf.ts';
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

/** The sheets of this page: large plain words and buttons one below the other, so that nobody has to aim. */
function Sheet({ visible, title, sub, onClose, children }: React.PropsWithChildren<{ visible: boolean; title: string; sub?: string; onClose: () => void }>) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
        <View style={sheetLook.page}>
          <SheetHandle />
          <SheetHeader title={title} />
          {sub ? <Words style={modal.sub}>{sub}</Words> : null}
          {children}
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

function ContactPickerModal({
  visible, contacts, onClose, onSelect, loading, loadError,
}: {
  visible: boolean;
  contacts: SessionContact[];
  onClose: () => void;
  onSelect: (contact: SessionContact) => void;
  loading: boolean;
  /** True when the contact list could not be READ, which is not "there are none". */
  loadError: boolean;
}) {
  return (
    <Sheet visible={visible} title="Share with…" sub="Select a trusted contact to receive your live location." onClose={onClose}>
      {loading ? (
        <SheetSkeleton rows={2} label="Loading contacts" />
      ) : loadError ? (
        <Words as="strong" style={modal.sub}>
          Couldn&apos;t load your contacts.
        </Words>
      ) : contacts.length === 0 ? (
        <Words as="strong" style={modal.sub}>
          No eligible contacts found. Add trusted contacts with live location access to your Safe Return session.
        </Words>
      ) : (
        <View>
          {contacts.map((c) => (
            <SheetRow
              key={c.id} chevron
              mark={<View style={modal.face}><Text style={modal.letter}>{(c.contactName?.replace(/^@/, '') || 'C')[0].toUpperCase()}</Text></View>}
              label={c.contactName ?? 'Trusted contact'} sub="Can receive your live location"
              onPress={() => onSelect(c)}
            />
          ))}
        </View>
      )}
      <SheetFoot><SheetButton tone="quiet" label="Cancel" onPress={onClose} /></SheetFoot>
    </Sheet>
  );
}

function AddTimeModal({ visible, other, onClose, onAdd }: { visible: boolean; other: string; onClose: () => void; onAdd: (h: number) => void }) {
  const [hours, setHours] = useState(1);
  return (
    <Sheet visible={visible} title="Add time" sub={`Extend your session with your ${other}. Rate: same as booked.`} onClose={onClose}>
      <View style={modal.stepper}>
        <Pressable accessibilityRole="button" accessibilityLabel="One hour less" hitSlop={4} style={({ pressed }) => [modal.stepBtn, pressed && styles.pressed]} onPress={() => setHours(h => Math.max(1, h - 1))}>
          <Minus size={24} strokeWidth={2.6} color={brand.ink} />
        </Pressable>
        <Big most={38} inset={2 * PAD + 152} style={modal.stepVal}>{`${hours} hour${hours !== 1 ? 's' : ''}`}</Big>
        <Pressable accessibilityRole="button" accessibilityLabel="One hour more" hitSlop={4} style={({ pressed }) => [modal.stepBtn, pressed && styles.pressed]} onPress={() => setHours(h => Math.min(6, h + 1))}>
          <Plus size={24} strokeWidth={2.6} color={brand.ink} />
        </Pressable>
      </View>
      <SheetFoot>
        <SheetButton label={`Add ${hours}h`} onPress={() => { onAdd(hours); onClose(); }} />
        <SheetButton tone="quiet" label="Cancel" onPress={onClose} />
      </SheetFoot>
    </Sheet>
  );
}

function EndModal({ visible, other, onClose, onEnd }: { visible: boolean; other: string; onClose: () => void; onEnd: () => void }) {
  return (
    <Sheet visible={visible} title="End session?" sub={`Are you sure you want to end your meetup with your ${other}? Make sure any cash balance has been settled.`} onClose={onClose}>
      <SheetFoot>
        <SheetButton label="End session" onPress={onEnd} />
        <SheetButton tone="quiet" label="Keep going" onPress={onClose} />
      </SheetFoot>
    </Sheet>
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
      <View style={sheetLook.scrimAround}>
        <View style={sheetLook.page} testID="emergency-phrase-sheet">
          <SheetHandle />
          <SheetHeader title={prompt ?? ''} />
          {/* A column of buttons, each as tall as its words: with `flex: 1` they once drew as slivers of 26pt. */}
          <SheetFoot>
            {options.map((o) => <SheetButton key={o.id} tone="quiet" label={o.label} onPress={() => onChoose(o.id)} testID={`phrase-option-${o.id}`} />)}
          </SheetFoot>
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

/** One tap that says how it goes. */
function Tile({ icon: Icon, label, onPress, testID }: { icon: LucideIcon; label: string; onPress: () => void; testID: string }) {
  const large = useWindowDimensions().fontScale > 1.6; // then one below the other: beside each other their words break
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [styles.tile, large && { flexBasis: '100%' }, pressed && styles.pressed]} onPress={onPress} testID={testID}>
      <Icon size={27} strokeWidth={2.3} color={brand.ink} />
      <Text style={styles.tileText}>{label}</Text>
    </Pressable>
  );
}

export default function RentABuddyActive() {
  const insets = useSafeAreaInsets();
  const { inset: barInset, onBarLayout } = useStickyBarInset();
  const { width: screenWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(720, screenWidth));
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
  const forBuddy = booking?.viewerIsTraveler === false, other = forBuddy ? 'traveler' : 'Buddy';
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

  const withHelp = (state: React.ReactNode) => <View style={{ flex: 1, paddingBottom: insets.bottom, backgroundColor: brand.paper }}><BuddyPageHeader title="Session" /><View style={{ flex: 1 }}>{state}</View><SafetyAlertPanel bookingId={bookingId || null} /></View>;
  if (loading) return withHelp(
    <View accessible accessibilityLabel="Loading session" accessibilityState={{ busy: true }} style={[column, styles.loading]}>
      <ShimmerBox width="100%" height={230} borderRadius={corner.card} />
      <Text style={styles.loadingText}>Loading session…</Text>
    </View>
  );
  if (!bookingId) return withHelp(<EmptyState icon={Shield} title="No session is open" description="Open it from your booking." />);
  if (gate && !booking) return withHelp(<RabGateRefusalState refusal={gate} onRetry={() => { setGate(null); void load(); }} />);
  if (error) return withHelp(<ErrorState message={error} onRetry={load} />);

  const clock = elapsed === null ? '--:--' : formatElapsed(elapsed);
  const feelUnsafeNow = () => {
    // The alert is about the session the person has open. The end of the session comes after it and is told apart:
    // an alert must not depend on it, and what became of the alert is said as soon as it is known.
    // Only a session that was read as running can be ended.
    askAndAlert(bookingId || null, running ? ' about this session, and end the session' : bookingId ? ' about this booking' : '', (told) => { if (running) void endAfterAlert(told); },
      // It was started after this screen read it: the server says so with the alert, and the end is offered then.
      (about) => (!running && about.bookingId === bookingId && about.status === 'in_progress'
        ? { button: { text: 'End the session', onPress: () => { void endAfterAlert(); } }, text: 'You can end it with "End session".' } : null));
  };
  const askToReport = () => {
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
              Alert.alert('There was a problem', 'Could not submit report. Please try again.');
            }
          },
        },
      ],
    );
  };

  return (
    <View style={styles.page}>
      {/* The way back, what this is, and the call for help. They stay while the rest scrolls. */}
      <View style={{ paddingTop: insets.top + 8, backgroundColor: brand.ink }}><FrontStatusBar style="light" />
        <View style={[column, styles.header]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={8}
            style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
            onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}
          >
            <ArrowLeft size={22} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
          <View style={styles.headerWords}>
            <Text accessibilityRole="header" style={styles.headerTitle} maxFontSizeMultiplier={maxTextScale.tight}>{running ? 'Live session' : booking?.startedAt ? 'Session over' : 'Not started'}</Text>
            <Text style={styles.headerSub} maxFontSizeMultiplier={maxTextScale.tight}>{buddyServiceName(booking?.category) || 'Meetup'}</Text>
          </View>
          <Pressable accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.sos, pressed && styles.pressed]} onPress={() => {
            Alert.alert('Emergency Services', 'Open your phone dialer to call emergency services (112 / 911)?', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Call emergency services', style: 'destructive', onPress: () => Linking.openURL('tel:112') },
            ]);
          }}>
            <Phone size={19} strokeWidth={2.5} color={brand.paper} />
            <Text style={styles.sosText}>SOS</Text>
          </Pressable>
        </View>
      </View>

      <View style={{ backgroundColor: brand.paper }}><View style={column}><EmergencyStrip bookingId={bookingId || undefined} /><StaleNote show={stale === 'old'} onRetry={() => { void load(); }} /></View></View>
      <ScrollView
        style={[styles.scroll, open && aboveBar(barInset)]}
        contentContainerStyle={{ paddingBottom: open ? barInset + 12 : insets.bottom + 32 }}
        showsVerticalScrollIndicator={false}
      >
        {/* The clock */}
        <View style={styles.night}>
          <View style={[column, styles.clock]} onLayout={widthOf(setWidth)}>
            <Text style={styles.clockLabel}>Time elapsed</Text>
            <Text style={[styles.clockTime, displayText(lineSize([clock.replace(/\d/g, '0')], width - 2 * PAD, fontScale, elapsed === null ? 62 : 118, 44))]}>{clock}</Text>
            {elapsed === null ? (
              <Text style={styles.clockSaid}>{running || booking?.startedAt ? (Number.isFinite(from) ? 'The session is no longer running. Its end is not recorded.' : 'The start time could not be read') : 'The time runs from the start of the session'}</Text>
            ) : running && totalDurationS > 0 ? (<>
              <View style={styles.barBg}>
                <View style={[styles.barFill, { width: `${Math.min(100, (elapsed / totalDurationS) * 100)}%` as any }]} />
              </View>
              <View style={styles.left}>
                <Text style={styles.leftLabel}>Remaining</Text>
                <Text style={styles.leftTime}>{formatElapsed(Math.max(0, totalDurationS - elapsed))}</Text>
              </View>
            </>) : null}
            <View style={styles.where}>
              <MapPin size={22} strokeWidth={2.3} color={brand.accent} />
              <View style={{ flex: 1 }}>
                <Text style={styles.whereLabel}>Meetup location</Text>
                <Text style={styles.whereName}>{booking?.meetingPlace ?? booking?.city ?? 'Public location'}</Text>
                <Text style={styles.whereLabel}>Your {other}{booking?.city && booking.meetingPlace ? ` · ${booking.city}` : ''}</Text>
              </View>
            </View>
          </View>
        </View>

        <View style={column}>
          {gate ? (
            <View style={styles.gate}>
              <RabGateRefusalState refusal={gate} compact onRetry={() => { setGate(null); void load(); }} testID="active-gate" />
            </View>
          ) : null}

          {/* Help first, then how it goes */}
          <View style={styles.help}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.unsafe, pressed && styles.pressed]} onPress={feelUnsafeNow}>
              <TriangleAlert size={27} strokeWidth={2.4} color={brand.ink} />
              <Text style={styles.unsafeText}>I feel unsafe</Text>
              <ChevronRight size={24} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
            {/* Check-ins (POST …/check-in) and the emergency phrase (traveller-only; testing mode, lane tm-rab) */}
            <View style={styles.tiles}>
              <Tile icon={MapPin} label="I've arrived" onPress={() => void recordCheckIn('arrival', "Recorded that you've arrived.")} testID="active-checkin-arrival" />
              <Tile icon={CheckCircle} label="All good" onPress={() => void recordCheckIn('check_ok', 'Recorded that all is well.')} testID="active-checkin-ok" />
            </View>
          </View>

          {/* Cash reminder */}
          {cashBalance > 0 && (
            <View style={styles.cash}>
              <Banknote size={27} strokeWidth={2.2} color={brand.ink} />
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.cashTitle}>Cash balance: ${cashBalance.toFixed(2)}</Text>
                <Text style={styles.cashText}>{forBuddy ? 'Your traveler pays you in cash at the end of the session. Never ask for it upfront.' : 'Pay your Buddy in cash at the end of the session. Never pay upfront.'}</Text>
              </View>
            </View>
          )}

          <Section title="Safety panel" style={{ gap: 20 }}>
            <View style={styles.setting}>
              <View style={styles.settingWords}>
                <Words as="strong">Share location with Trusted Circle</Words>
                <Words as="quiet">
                  Choose a trusted contact to share your location for up to an hour.
                </Words>
              </View>
              {circleShareLoading ? (
                <ActivityIndicator accessible accessibilityLabel="Preparing location sharing" color={brand.ink} size="small" style={styles.settingWait} />
              ) : <SettingsButton small tone="ink" label="Choose" accessibilityLabel="Choose trusted contact" onPress={() => void chooseRecipient()} />}
            </View>
            {safeReturnSessionId && shareOwner?.isCurrent() && (
              <SessionShares key={safeReturnSessionId + ':' + shareRevision} sessionId={safeReturnSessionId} />
            )}
            {/* The choice of the checkout, as it is stored. Only the traveller has it, and only while the reminder can come: the server says so. */}
            {booking && booking.viewerIsTraveler !== false && (booking.safeReturnToCome ?? ['confirmed', 'scheduled', 'in_progress'].includes(booking.status)) && (
              <View style={styles.setting}>
                <View style={styles.settingWords}>
                  <Words as="strong">{SAFE_RETURN_CHECK_IN}</Words>
                  <Words as="quiet">
                    {booking.safeReturnCheckIn === undefined ? 'We do not know whether it is on.' : SAFE_RETURN_CHECK_IN_SUB}
                  </Words>
                </View>
                {booking.safeReturnCheckIn === undefined ? (
                  <SettingsButton small tone="ink" label="Look again" accessibilityLabel="Look again whether Safe Return check-in is on" onPress={() => { void load(); }} />
                ) : (
                  <SettingsSwitch
                    accessibilityLabel={SAFE_RETURN_CHECK_IN}
                    value={changing ?? booking.safeReturnCheckIn}
                    disabled={changing !== null}
                    onValueChange={(on) => void changeSafeReturn(on)}
                  />
                )}
              </View>
            )}
          </Section>

          <View style={styles.rows}>
            {canAddTime && <SheetRow icon={Plus} label="Add time" disabled={!!stale} accessibilityState={{ disabled: !!stale }} onPress={() => setAddTimeVisible(true)} />}
            {!forBuddy && <SheetRow icon={Shield} label="I need to check my passport" onPress={() => void handlePhrase()} testID="active-emergency-phrase" accessibilityHint="Opens a private safety check only you can see" />}
            <SheetRow icon={Flag} label="Report an issue" onPress={askToReport} />
          </View>
        </View>
      </ScrollView>

      {/* Always in reach: sharing where one is, and the end of the session */}
      {open && <View style={[styles.foot, { paddingBottom: insets.bottom + 12 }]} onLayout={onBarLayout}>
        <View style={[column, styles.footRow]}>
          <SettingsButton tone="quiet" icon={Radio} label="Share location" busy={circleShareLoading} disabled={circleShareLoading} onPress={() => void chooseRecipient()} style={styles.footBtn} />
          <SettingsButton tone="main" icon={X} label="End session" busy={ending} onPress={() => setEndVisible(true)} style={styles.footBtn} />
        </View>
      </View>}

      <AddTimeModal visible={addTimeVisible} other={other} onClose={() => setAddTimeVisible(false)} onAdd={h => void once(async () => {
        const account = currentAccountKey(), res = await addExtraTime(bookingId, h, booking ? booking.durationH + addedH : undefined); if (loginEnded(account)) return;
        if (res.ok) setAddedH(a => a + h);
        else if (noReply(res)) { setStale('checking'); Alert.alert('No reply yet', 'The time may have been added. Check this booking before you try again.'); await load(); }
        else { Alert.alert('There was a problem', bookingErrorCopy(res.error, 'Could not add time')); if (res.error === 'booking_changed') await load(); }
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
  page: { flex: 1, backgroundColor: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  loading: { padding: PAD, gap: 16 },
  loadingText: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },

  header: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: PAD, paddingBottom: 12 },
  backBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  headerWords: { flex: 1 },
  headerTitle: { ...voice.card, color: brand.paper },
  headerSub: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  sos: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 52, borderRadius: 26, paddingHorizontal: 20, backgroundColor: HELP },
  sosText: { fontSize: 19, lineHeight: 24, fontWeight: '900', letterSpacing: -0.3, color: brand.paper },

  scroll: { flex: 1, backgroundColor: brand.paper },
  night: { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card },
  clock: { paddingHorizontal: PAD, paddingTop: 18, paddingBottom: 26 },
  clockLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.onInk },
  clockTime: { color: brand.paper, fontVariant: ['tabular-nums'] },
  clockSaid: { fontSize: 18, lineHeight: 25, fontWeight: '600', letterSpacing: -0.35, color: brand.paper },
  barBg: { height: 12, borderRadius: 6, backgroundColor: '#3A3A41', overflow: 'hidden', marginTop: 10 },
  barFill: { height: '100%', backgroundColor: brand.orange, borderRadius: 6 },
  left: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, marginTop: 12 },
  leftLabel: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.onInk },
  leftTime: { fontSize: 24, lineHeight: 30, fontWeight: '900', letterSpacing: -0.7, color: brand.paper, fontVariant: ['tabular-nums'] },
  where: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginTop: 26 },
  whereLabel: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  whereName: { fontSize: 21, lineHeight: 27, fontWeight: '800', letterSpacing: -0.6, color: brand.paper },

  gate: { marginHorizontal: PAD, marginTop: 20 },
  help: { paddingHorizontal: PAD, marginTop: 20, gap: 10 },
  unsafe: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 16, backgroundColor: brand.tint },
  unsafeText: { ...voice.card, fontSize: 23, lineHeight: 28, color: brand.ink, flex: 1 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexGrow: 1, flexBasis: 130, minHeight: 104, borderRadius: corner.tile, padding: 16, justifyContent: 'space-between', gap: 12, backgroundColor: brand.soft },
  tileText: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  cash: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginHorizontal: PAD, marginTop: 32 },
  cashTitle: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
  cashText: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink },
  setting: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 10 },
  settingWords: { flexGrow: 1, flexShrink: 1, flexBasis: 200, gap: 3 },
  settingWait: { width: 44, height: 44 },
  rows: { marginTop: 24 },

  foot: {
    position: 'absolute', bottom: 0, left: 0, right: 0, paddingTop: 12,
    backgroundColor: brand.paper, shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  footRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: PAD },
  footBtn: { flexGrow: 1, flexBasis: 150, minHeight: 58, paddingHorizontal: 14 },
});

const modal = StyleSheet.create({
  sub: { paddingHorizontal: PAD, paddingBottom: 10 },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: PAD, paddingVertical: 8 },
  stepBtn: { width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  stepVal: { color: brand.ink, textAlign: 'center', flexShrink: 1, fontVariant: ['tabular-nums'] },
  face: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  letter: { fontSize: 19, lineHeight: 24, fontWeight: '900', color: brand.paper },
});
