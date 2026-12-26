import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Modal, Switch, ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  Shield, AlertTriangle, MapPin, Phone,
  Flag, CheckCircle, Plus, X, Zap, Users,
} from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { color, space, radius, type as t, shadow, layout, avatar } from '../../src/theme/tokens';
import { TravelLoadingState, TravelErrorState } from '../../src/components/primitives'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { getBooking, addExtraTime, reportBooking, setSafeReturnCheckIn, endBookingEarly, type BuddyBooking, bookingErrorCopy, completeBooking, submitCheckIn, triggerEmergencyPhrase, type EmergencyPhraseOption } from '../../src/services/rentABuddy';
import { changeNotice, mayHaveArrived, noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors'; import { Alert, askToCall, useSessionIn } from '../../src/components/rentabuddy/emergencyCall'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { StaleNote } from '../../src/components/rentabuddy/StaleNote'; import { DANGER, EmergencyStrip, NO_PROMISE, SafetyAlertPanel, alertInstead, askAndAlert, callForHelp, loginEnded, type Told } from '../../src/components/rentabuddy/SafetyAlertPanel'; import { whyNotEnded } from '../../src/services/rentABuddySafetyBooking'; import { currentAccountKey } from '../../src/services/observedOwnerSnapshot';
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
import { SessionShares } from '../../src/components/safeReturn/LiveShareStatusCard.tsx'; import { meetingPlaceText } from '../../src/lib/rentBuddyPublicZones'; import { SAFE_RETURN_CHECK_IN, SAFE_RETURN_CHECK_IN_SUB } from '../../src/lib/buddySafeReturnCopy.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { buddyServiceName } from '../../src/lib/buddyServices.ts'; import { formatSpan, formatUsd, tr, sentenceGap, joinSentences } from '../../src/i18n/index.ts'; import { letterOf } from '../../src/lib/signNames.ts';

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
    <Modal visible={visible} transparent animationType="slide">
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs }}>
            <Users size={18} color={color.success} />
            <Text style={[modal.title, { flexShrink: 1 }]}>{tr('buddyHost.shareWith')}</Text>
          </View>
          <Text style={modal.sub}>{tr('buddyHost.selectTrustedContactReceiveLiveLocation')}</Text>
          {loading ? (
            <ActivityIndicator color={color.success} style={{ marginVertical: space.lg }} />
          ) : loadError ? (
            <Text style={[modal.sub, { color: color.mute, marginTop: space.md }]}>
              {tr('buddyHost.couldntLoadYourContacts')}
            </Text>
          ) : contacts.length === 0 ? (
            <Text style={[modal.sub, { color: color.mute, marginTop: space.md }]}>
              {tr('buddyHost.noEligibleContactsFoundAddTrustedContacts')}
            </Text>
          ) : (
            <View style={{ gap: space.sm, marginTop: space.sm }}>
              {contacts.map((c) => (
                <Pressable
                  key={c.id}
                  style={({ pressed }) => [picker.contactRow, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={() => onSelect(c)}
                >
                  <View style={picker.avatar}>
                    <Text style={picker.avatarText}>{letterOf(c.contactName ?? 'C')}</Text>
                  </View>
                  <Text style={picker.contactName}>{c.contactName ?? tr('buddyHost.trustedContact')}</Text>
                  <View style={picker.livePill}>
                    <Text style={picker.livePillText}>{tr('buddyHost.live')}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          )}
          <Pressable style={[modal.stackBtn, { marginTop: space.md }]} onPress={onClose}>
            <Text style={modal.cancelBtnText}>{tr('common.cancel')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function AddTimeModal({ visible, forBuddy, onClose, onAdd }: { visible: boolean; forBuddy: boolean; onClose: () => void; onAdd: (h: number) => void }) {
  const [hours, setHours] = useState(1);
  return (
    <Modal visible={visible} transparent animationType="slide">
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>{tr('buddyHost.addTime')}</Text>
          <Text style={modal.sub}>{forBuddy ? tr('buddyHost.extendSessionTravellerRateSame') : tr('buddyHost.extendSessionBuddyRateSameBooked')}</Text>
          <View style={modal.stepper}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.oneHourLess')} style={modal.stepBtn} onPress={() => setHours(h => Math.max(1, h - 1))}>
              <Text style={modal.stepBtnText}>−</Text>
            </Pressable>
            <Text style={modal.stepVal}>{formatSpan(hours, 'hour', 'long')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.oneHourMore')} style={modal.stepBtn} onPress={() => setHours(h => Math.min(6, h + 1))}>
              <Text style={modal.stepBtnText}>+</Text>
            </Pressable>
          </View>
          <View style={modal.actions}>
            <Pressable style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>{tr('common.cancel')}</Text>
            </Pressable>
            <Pressable style={modal.addBtn} onPress={() => { onAdd(hours); onClose(); }}>
              <Text style={modal.addBtnText}>{tr('buddyHost.add', { span: formatSpan(hours, 'hour') })}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function EndModal({ visible, forBuddy, onClose, onEnd }: { visible: boolean; forBuddy: boolean; onClose: () => void; onEnd: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="slide">
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>{tr('buddyHost.endSession')}</Text>
          <Text style={modal.sub}>{forBuddy ? tr('buddyHost.areSureWantEndMeetupTraveller') : tr('buddyHost.areSureWantEndMeetupBuddyMake')}</Text>
          <View style={modal.actions}>
            <Pressable style={modal.cancelBtn} onPress={onClose}>
              <Text style={modal.cancelBtnText}>{tr('buddyHost.keepGoing')}</Text>
            </Pressable>
            <Pressable style={[modal.addBtn, { backgroundColor: color.signal }]} onPress={onEnd}>
              <Text style={modal.addBtnText}>{tr('buddyHost.endSession2')}</Text>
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
            <Pressable key={o.id} style={modal.stackBtn} onPress={() => onChoose(o.id)} testID={`phrase-option-${o.id}`}>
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
      setError(bookingErrorCopy(res.error, tr('buddyHost.couldntLoadThisSession')));
      return;
    }
    const read = res.data.booking; setBooking((had) => (read && had && changes.current !== before ? { ...read, safeReturnCheckIn: had.safeReturnCheckIn } : read)); setAddedH(0); setStale(null); return read ?? undefined; // a read that began before a change was answered has the old choice
  }, [bookingId]);

  useEffect(() => { load(); }, [load]); useSessionIn(booking);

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
      Alert.alert(tr('buddyHost.signInRequired'), tr('buddyHost.signAgainReopenBookingCheckLocation'));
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
      if (unavailable) throw new Error('Session unavailable'); // i18n-ignore: caught below, never shown
      if (!session?.liveShareEnabled) {
        setSafeReturnSessionId(null);
        setContactPickerVisible(false);
        Alert.alert(tr('buddyHost.safeReturnRequired'), tr('buddyHost.startSafeReturnTimerFirst', { option: tr('safety.shareMyApproximateArea') }), [{ text: tr('common.notNow'), style: 'cancel' }, { text: tr('safety.startSafeReturn'), onPress: () => router.push({ pathname: '/safety-history' as any, params: { setup: '1' } }) }]);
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
      recipientContactId: contact.id, reviewedRecipientUserId: contact.contactUserId, durationMinutes: 60,
    }, {owner: shareOwner, isCurrent});
    if (!isCurrent()) return;
    setCircleShareLoading(false);
    setShareRevision(value => value + 1);
    if (res.ok && res.share) {
      const notice = liveShareNoticeCopy(res, contact.contactName);
      if (notice) Alert.alert(res.replayed ? tr('buddyHost.sharingConfirmed') : tr('buddyHost.contactNotNotified'), notice);
    } else if (res.error === 'share_changed') {
      Alert.alert(tr('buddyHost.checkYourShares'), tr('buddyHost.weCouldNotConfirmEarlierShareCheck'));
      return;
    } else if (res.error === 'recipient_changed') {
      Alert.alert(tr('buddyHost.contactChanged'), tr('buddyHost.reviewTrustedContactsBeforeChoosing'));
    } else if (res.error === 'not_started') {
      Alert.alert(...LIVE_SHARE_NOT_STARTED);
    } else {
      Alert.alert(tr('buddyHost.sharingNotConfirmed'), tr('buddyHost.locationSharingMayActiveCheckShares'));
    }
  });

  // The server's start counts, not the moment this page was opened. A page opened before the start, or after the end, runs no clock.
  const running = booking?.status === 'in_progress', from = Date.parse(booking?.startedAt ?? ''), to = running ? now : Date.parse(booking?.completedAt ?? '');
  // Both sides come here: the traveller from the booking, the Buddy from "Safety" above the chat.
  const forBuddy = booking?.viewerIsTraveler === false;
  // The server's rules: a session that is over takes no more time and has no end to set; a reviewed offer keeps its length.
  const open = !booking || ['confirmed', 'scheduled', 'in_progress'].includes(booking.status), canAddTime = open && !booking?.quoteVersion;
  const elapsed = Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, Math.floor((to - from) / 1000)) : null;
  const totalDurationS = ((booking?.durationH ?? 0) + addedH) * 3600;
  // As on the booking page: what the server says is due, and only until one of the two has confirmed it.
  const cashBalance = !booking || booking.settlementHold || booking.cashBalanceConfirmedByBuddy || booking.cashBalanceConfirmedByTraveler ? 0 : booking.cashBalanceUsd ?? 0;

  // "End session" COMPLETES the booking on the server (the traveller's completion
  // is final; the buddy's opens the traveller's confirmation window). It used to
  // only navigate to the review screen, so the booking stayed in_progress forever
  // and the review route — which requires `completed` — refused the review.
  const handleEnd = async () => {
    setEndVisible(false);
    if (!booking || ending) return;
    setEnding(true);
    const account = currentAccountKey(), res = await completeBooking(booking.id);
    setEnding(false); if (loginEnded(account)) return;
    if (res.ok) {
      // A Buddy's "end" waits for the traveller's confirmation, and a review is open only after it: the booking says so.
      if (forBuddy) router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: booking.id } });
      else router.replace({ pathname: '/(rent-a-buddy)/review' as any, params: { bookingId: booking.id } });
      return;
    }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); return; }
    if (noReply(res)) {
      const now = await load(); if (loginEnded(account)) return;
      if (now?.status === 'completed') { router.replace({ pathname: '/(rent-a-buddy)/review' as any, params: { bookingId: booking.id } }); return; }
      if (now?.status === 'completed_pending_traveler_confirmation') { router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: booking.id } }); return; }
      Alert.alert(tr('buddyHost.noReplyYet'), now ? tr('buddyHost.portavaDidNotAnswerSessionStillOpen') : tr('buddyHost.portavaDidNotAnswerSoSessionMay'));
      return;
    }
    Alert.alert(tr('buddyHost.couldntEndTheSession'), bookingErrorCopy(res.error, tr('buddyHost.theSessionCouldNotCompletedPleaseTry')));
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
    const [title, text] = over ? [tr('buddyHost.sessionOverTitle'), tr('buddyHost.sessionOverNotAsked')] : changeNotice(res,
      unknown ? tr('buddyHost.changeMayNotBeSaved') : on ? tr('buddyHost.safeReturnIsNotOn') : tr('buddyHost.safeReturnIsStillOn'),
      unknown ? tr('buddyHost.wentWrongPageLooksAgain') : tr('buddyHost.couldNotSaveChange'),
      tr('buddyHost.noAnswerChangePageLooksAgain'));
    if (say) Alert.alert(title, text);
    if (unknown || over) void load();
    return false;
  };

  const recordCheckIn = async (type: 'arrival' | 'check_ok' | 'start_safe_return', done: string | Promise<string>) => {
    if (!bookingId) return false;
    const account = currentAccountKey(), res = await submitCheckIn(bookingId, type, booking?.city); if (loginEnded(account)) return false;
    if (res.ok) { Alert.alert(tr('buddyHost.checkInRecorded'), await done); return true; }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); return false; }
    Alert.alert(...changeNotice(res, tr('buddyHost.checkInDidntSave'), tr('buddyHost.pleaseTryAgainIfFeelUnsafeUse'), tr('buddyHost.portavaDidNotAnswerSoCheckMay'))); return false;
  };

  const handlePhrase = async () => {
    if (!bookingId) return;
    const account = currentAccountKey(), res = await triggerEmergencyPhrase(bookingId); if (loginEnded(account)) return;
    if (res.ok) {
      setPhraseOptions(res.data.options ?? []);
      setPhrasePrompt(res.data.prompt ?? tr('buddyHost.areOkayOnlyCanSeeMessage'));
      return;
    }
    // Never leave a person who reached for the duress phrase with nothing: where it is refused, or nobody knows whether it was recorded, an alert about
    // this booking goes out, once: two for one press are better than none. The emergency number is there, whatever went wrong. i18n-ignore: the safety team reads what the alert says
    const unknown = mayHaveArrived(res), alone = res.error === 'unauthenticated' ? undefined : await alertInstead(bookingId, unknown ? 'Emergency phrase. The app could not tell whether it was recorded, so it may be in the list too.' : 'Emergency phrase, refused for the booking.'); if (alone !== undefined && loginEnded(account)) return; Alert.alert(
      noReply(res) ? tr('buddyHost.noReplyYet') : unknown ? tr('buddyHost.safetyCheckMayNotRecorded') : tr('buddyHost.safetyCheckNotRecorded'),
      unknown ? (noReply(res) ? alone ? tr('buddyHost.portavaDidNotAnswerSoSafetyCheck', { names: alone.names && `${sentenceGap()}${alone.names}`, noPromise: NO_PROMISE, danger: DANGER }) : tr('buddyHost.portavaDidNotAnswerSoSafetyCheck2', { danger: DANGER }) : alone ? tr('buddyHost.somethingWentWrongPortavaSoSafetyCheck', { names: alone.names && `${sentenceGap()}${alone.names}`, noPromise: NO_PROMISE, danger: DANGER }) : tr('buddyHost.somethingWentWrongPortavaSoSafetyCheck2', { danger: DANGER })) : alone ? tr('buddyHost.itCouldNotRecordedSessionOurSafety', { names: alone.names && `${sentenceGap()}${alone.names}`, noPromise: NO_PROMISE, danger: DANGER }) : res.error === 'unauthenticated' ? tr('buddyHost.portavaDidNotAnswerIfDangerCall') : bookingErrorCopy(res.error, tr('buddyHost.ifDangerCallEmergencyServicesNow')),
      [
        { text: tr('common.ok') }, ...(alone?.another ?? []),
        callForHelp,
      ],
    );
  };

  /** The server refused to end it: read it again, and say what is true. `told`: the news of an alert, which this dialog can push away, so it is said again. */
  const sayWhyNotEnded = async (told?: Told | null) => {
    const account = currentAccountKey(), { title, text, cancel } = whyNotEnded((await load())?.status); if (loginEnded(account)) return;
    Alert.alert(title, joinSentences(told?.said, text, DANGER), [{ text: tr('common.ok') }, ...(told?.another.length ? told.another : cancel ? [{ text: tr('buddyHost.openTheBooking'), onPress: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } }) }] : []), callForHelp]);
  };

  /** Ends the session after an alert, and says what became of it. `told`: the news of the alert, which this dialog can push away, so it is said again. */
  const endAfterAlert = async (told?: Told | null) => {
    const account = currentAccountKey(), res = await endBookingEarly(bookingId, 'unsafe_behavior').catch(() => ({ ok: false as const, error: 'no_answer' })); if (loginEnded(account)) return;
    // Over, or over without this second report: the alert says why.
    if (res.ok || res.error === 'report_not_stored' || res.error === 'exit_report_unconfirmed') { Alert.alert(tr('buddyHost.theSessionHasEnded'), joinSentences(told?.said, DANGER), [{ text: tr('common.ok') }, ...(told?.another ?? []), callForHelp]); void load(); return; }
    if (res.error === 'invalid_transition') { await sayWhyNotEnded(told); return; }
    Alert.alert(tr('buddyHost.theSessionMayStillOpen'), tr('buddyHost.weCouldNotMakeSureEndedCan', { value: told ? `${told.said}${sentenceGap()}` : '', danger: DANGER }), [{ text: tr('common.ok') }, ...(told?.another ?? []), callForHelp]);
  };

  const choosePhraseOption = async (id: string) => {
    setPhrasePrompt(null);
    if (id === 'ok') { await recordCheckIn('check_ok', tr('buddyHost.gladOkayRecordedPrivately')); return; }
    if (id === 'end_booking') {
      const account = currentAccountKey(), r = await endBookingEarly(bookingId, 'emergency_phrase'); if (loginEnded(account)) return;
      if (r.ok) {
        Alert.alert(tr('buddyHost.sessionEnded'), tr('buddyHost.theSessionHasBeenEndedOurSafety'));
        router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } });
      } else if (r.error === 'report_not_stored' || r.error === 'exit_report_unconfirmed') { const leave = () => router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } }); Alert.alert(r.error === 'exit_report_unconfirmed' ? tr('buddyHost.sessionEndedReportUnconfirmed') : tr('buddyHost.sessionEndedReportNotSent'), bookingErrorCopy(r.error), [{ text: tr('common.notNow'), style: 'cancel', onPress: leave }, { ...callForHelp, onPress: () => { callForHelp.onPress(); leave(); } }, { text: tr('buddyHost.sendItAgain'), onPress: () => { void choosePhraseOption(id); } }]); } else if (r.error === 'invalid_transition') { await sayWhyNotEnded(); } else {
        Alert.alert(noReply(r) ? tr('buddyHost.noReplyYet') : tr('buddyHost.couldNotEndSession'), noReply(r) ? tr('buddyHost.theSessionMayMayNotHaveEnded') : tr('buddyHost.pleaseCallEmergencyServicesIfDanger'), [
          { text: tr('common.ok') },
          callForHelp,
        ]);
      }
      return;
    }
    if (id === 'share_location') { void chooseRecipient(); return; }
    if (id === 'safe_return') { // both at once: the call for help does not wait for the switch. Said as on only when Rumazi stored it
      await recordCheckIn('start_safe_return', changeSafeReturn(true, false).then((on) => (on ? tr('buddyHost.safeReturnCheckInOn') : tr('buddyHost.notSureSafeReturnOn'))));
      return;
    }
    if (id === 'contact_support') {
      const account = currentAccountKey(), r = await reportBooking(bookingId, { reason: 'safety_concern' }); if (loginEnded(account)) return;
      Alert.alert(
        r.ok ? tr('buddyHost.supportContacted') : noReply(r) ? tr('buddyHost.noReplyYet') : tr('buddyHost.couldNotReachSupport'),
        r.ok ? tr('buddyHost.ourSafetyTeamWillReviewSession') : (noReply(r) ? tr('buddyHost.yourReportMayMayNotHaveArrived') : tr('buddyHost.pleaseCallEmergencyServicesIfDanger')),
        r.ok ? undefined : [{ text: tr('common.ok') }, callForHelp],
      );
      return;
    }
    if (id === 'emergency') callForHelp.onPress();
  };

  const withHelp = (state: React.ReactNode) => <View style={{ flex: 1, paddingBottom: insets.bottom, backgroundColor: color.paper }}><BuddyPageHeader title={tr('buddyBooking.session')} /><View style={{ flex: 1 }}>{state}</View><SafetyAlertPanel bookingId={bookingId || null} /></View>; if (loading) return withHelp(<TravelLoadingState label={tr('buddyHost.loadingSession')} />);
  if (!bookingId) return withHelp(<TravelErrorState title={tr('buddyHost.noSessionIsOpen')} sub={tr('buddyHost.openItFromYourBooking')} />);
  if (gate && !booking) return withHelp(<RabGateRefusalState refusal={gate} onRetry={() => { setGate(null); void load(); }} />);
  if (error) return withHelp(<TravelErrorState title={tr('buddyHost.couldntLoadSession')} sub={error} onRetry={load} />);

  return (
    <View style={styles.page}>
      {/* Header — dark for immersive feel */}
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')}
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}
        >
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <View style={styles.headerCenter}>
          <View style={styles.liveBadge}>
            {running ? <Zap size={10} color={color.success} fill={color.success} /> : null}
            <Text style={[styles.liveText, !running && { color: color.onInk }]}>{running ? tr('buddyHost.liveSession') : booking?.startedAt ? tr('buddyHost.sessionOver') : tr('buddyHost.sessionNotStarted')}</Text>
          </View>
          <Text style={styles.headerTitle}>{(buddyServiceName(booking?.category) || tr('buddyHost.meetup')).toUpperCase()}</Text>
        </View>
        <Pressable style={styles.emergencyBtn} onPress={askToCall}>
          <Phone size={14} color={color.signal} />
          <Text style={styles.emergencyText}>{tr('buddyHost.sos')}</Text>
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
            <Text style={styles.buddyInitial}>{letterOf(forBuddy ? tr('buddyHost.traveller') : tr('buddyHost.buddy'))}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.buddyName}>{forBuddy ? tr('buddyHost.yourTraveller') : tr('buddyHost.yourBuddy')}</Text>
            <Text style={styles.buddyCity}>{booking?.city ?? '—'}</Text>
          </View>
        </View>

        {/* Timer */}
        <View style={styles.timerBlock}>
          <Text style={styles.timerLabel}>{tr('buddyHost.timeElapsed')}</Text>
          <Text style={styles.timerElapsed}>{elapsed === null ? '--:--' : formatElapsed(elapsed)}</Text>
          {elapsed === null ? (
            <Text style={styles.timerRemainingLabel}>{running || booking?.startedAt ? (Number.isFinite(from) ? tr('buddyHost.sessionNoLongerRunningEndNotRecorded') : tr('buddyHost.startTimeCouldNotBeRead')) : tr('buddyHost.timeRunsFromStartOfSession')}</Text>
          ) : running && totalDurationS > 0 ? (<>
            <View style={styles.timerRow}>
              <Text style={styles.timerRemainingLabel}>{tr('buddyHost.remaining')}</Text>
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
              <Text style={styles.cashTitle}>{tr('buddyHost.cashBalance', { usd: formatUsd(cashBalance.toFixed(2)) })}</Text>
              <Text style={styles.cashSub}>{forBuddy ? tr('buddyHost.yourTravellerPaysYouInCash') : tr('buddyHost.payBuddyCashEndSessionNeverPay')}</Text>
            </View>
          </View>
        )}

        {/* Meetup location */}
        <View style={[styles.locationCard, { marginHorizontal: space.lg, marginTop: space.md }]}>
          <MapPin size={16} color={color.signal} />
          <View style={{ flex: 1 }}>
            <Text style={styles.locationLabel}>{tr('buddyHost.meetupLocation')}</Text>
            <Text style={styles.locationVal}>{booking?.meetingPlace ? meetingPlaceText(booking.meetingPlace) : booking?.city ?? tr('buddyHost.publicLocation')}</Text>
          </View>
        </View>

        {/* Safety Panel — open by default */}
        <View style={[styles.safetyPanel, { marginHorizontal: space.lg, marginTop: space.lg }]}>
          <View style={styles.safetyHeader}>
            <Shield size={16} color={color.success} />
            <Text style={styles.safetyTitle}>{tr('buddyHost.safetyPanel')}</Text>
          </View>
          <View style={styles.safetyBody}>
            {/* The choice of the checkout, as it is stored. Only the traveller has it, and only while the reminder can come: the server says so. */}
            {booking && booking.viewerIsTraveler !== false && (booking.safeReturnToCome ?? ['confirmed', 'scheduled', 'in_progress'].includes(booking.status)) && (
              <View style={styles.safetyToggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.safetyToggleLabel}>{SAFE_RETURN_CHECK_IN}</Text>
                  <Text style={styles.safetyToggleSub}>
                    {booking.safeReturnCheckIn === undefined ? tr('buddyHost.notKnownWhetherOn') : SAFE_RETURN_CHECK_IN_SUB}
                  </Text>
                </View>
                {booking.safeReturnCheckIn === undefined ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyHost.lookAgainWhetherOn')}
                    onPress={() => { void load(); }} style={{ padding: space.md }}>
                    <Text style={styles.safetyToggleLabel}>{tr('buddyHost.lookAgain')}</Text>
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
                <Text style={styles.safetyToggleLabel}>{tr('buddyHost.shareLocationTrustedCircle')}</Text>
                <Text style={styles.safetyToggleSub}>
                  {tr('buddyHost.chooseTrustedContactShareLocationUp')}
                </Text>
              </View>
              {circleShareLoading ? (
                <ActivityIndicator color={color.success} size="small" />
              ) : (
                <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyHost.chooseTrustedContact')}
                  onPress={chooseRecipient} style={{ padding: space.md }}>
                  <Text style={styles.safetyToggleLabel}>{tr('common.choose')}</Text>
                </Pressable>
              )}
            </View>
            {safeReturnSessionId && shareOwner?.isCurrent() && (
              <SessionShares key={safeReturnSessionId + ':' + shareRevision} sessionId={safeReturnSessionId} />
            )}
            <Pressable
              style={styles.unsafeBtn}
              onPress={() => {
                // The alert is about the session the person has open. The end of the session comes after it and is told apart:
                // an alert must not depend on it, and what became of the alert is said as soon as it is known.
                // Only a session that was read as running can be ended.
                askAndAlert(bookingId || null, running ? tr('buddyHost.aboutThisSessionAndEndIt') : bookingId ? tr('buddyHost.aboutThisBooking') : '', (told) => { if (running) void endAfterAlert(told); },
                  // It was started after this screen read it: the server says so with the alert, and the end is offered then.
                  (about) => (!running && about.bookingId === bookingId && about.status === 'in_progress'
                    ? { button: { text: tr('buddyHost.endTheSession'), onPress: () => { void endAfterAlert(); } }, text: tr('buddyHost.youCanEndEndSession') } : null));
              }}
            >
              <AlertTriangle size={13} color={color.signal} />
              <Text style={styles.unsafeBtnText}>{tr('buddyHost.iFeelUnsafe')}</Text>
            </Pressable>
            {/* Check-ins (POST …/check-in) and the emergency phrase (traveller-only; testing mode, lane tm-rab) */}
            <View style={[styles.safetyToggleRow, { borderTopWidth: 1, borderTopColor: color.haze, gap: space.sm }]}>
              <Pressable style={styles.reportBtn} onPress={() => recordCheckIn('arrival', tr('buddyHost.recordedArrived'))} testID="active-checkin-arrival">
                <MapPin size={13} color={color.deep} />
                <Text style={[styles.reportText, { color: color.deep }]}>{tr('buddyHost.iveArrived')}</Text>
              </Pressable>
              <Pressable style={styles.reportBtn} onPress={() => recordCheckIn('check_ok', tr('buddyHost.recordedAllWell'))} testID="active-checkin-ok">
                <CheckCircle size={13} color={color.deep} />
                <Text style={[styles.reportText, { color: color.deep }]}>{tr('buddyHost.allGood')}</Text>
              </Pressable>
            </View>
            {!forBuddy && <Pressable
              style={[styles.reportBtn, { borderTopWidth: 1, borderTopColor: color.haze }]}
              onPress={handlePhrase}
              testID="active-emergency-phrase"
              accessibilityHint={tr('buddyHost.opensPrivateSafetyCheckOnlyCanSee')}
            >
              <Shield size={13} color={color.deep} />
              <Text style={[styles.reportText, { color: color.deep }]}>{tr('buddyHost.iNeedCheckMyPassport')}</Text>
            </Pressable>}
            <Pressable
              style={[styles.reportBtn, { borderTopWidth: 1, borderTopColor: color.haze }]}
              onPress={() => {
                Alert.alert(
                  tr('buddyHost.reportAnIssue'),
                  tr('buddyHost.flagSessionSafetyReview'),
                  [
                    { text: tr('common.cancel'), style: 'cancel' },
                    {
                      text: tr('buddyBooking.sendIssueReport'),
                      style: 'destructive',
                      onPress: async () => {
                        const account = currentAccountKey(), res = await reportBooking(bookingId, { reason: 'safety_concern' }); if (loginEnded(account)) return;
                        if (res.ok) {
                          Alert.alert(tr('buddyBooking.issueReportSent'), tr('buddyHost.ourSafetyTeamWillReviewSession'));
                        } else if (noReply(res)) {
                          Alert.alert(tr('buddyHost.noReplyYet'), tr('buddyHost.portavaDidNotAnswerSoReportMay'));
                        } else {
                          Alert.alert(tr('common.error'), tr('buddyHost.couldNotSubmitReportPleaseTryAgain'));
                        }
                      },
                    },
                  ],
                );
              }}
            >
              <Flag size={13} color={color.signal} />
              <Text style={styles.reportText}>{tr('buddyHost.reportAnIssue')}</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>

      {/* Bottom actions */}
      {open && <View style={[styles.bottomBar, { paddingBottom: insets.bottom + space.sm }]} onLayout={onBarLayout}>
        {canAddTime && <Pressable
          style={({ pressed }) => [styles.addTimeBtn, (pressed || !!stale) && { opacity: layout.pressedOpacity }]}
          disabled={!!stale} accessibilityState={{ disabled: !!stale }}
          onPress={() => setAddTimeVisible(true)}
        >
          <Plus size={16} color={color.ink} />
          <Text style={styles.addTimeBtnText}>{tr('buddyHost.addTime')}</Text>
        </Pressable>}
        <Pressable
          style={({ pressed }) => [styles.endBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={() => setEndVisible(true)}
        >
          {ending ? <ActivityIndicator color={color.onInk} size="small" /> : <X size={16} color={color.onInk} />}
          <Text style={styles.endBtnText}>{tr('buddyHost.endSession2')}</Text>
        </Pressable>
      </View>}

      <AddTimeModal visible={addTimeVisible} forBuddy={forBuddy} onClose={() => setAddTimeVisible(false)} onAdd={h => void once(async () => {
        const account = currentAccountKey(), res = await addExtraTime(bookingId, h); if (loginEnded(account)) return;
        if (res.ok) setAddedH(a => a + h);
        else if (noReply(res)) { setStale('checking'); Alert.alert(tr('buddyHost.noReplyYet'), tr('buddyHost.theTimeMayHaveBeenAddedCheck')); await load(); }
        else Alert.alert(tr('common.error'), bookingErrorCopy(res.error, tr('buddyHost.couldNotAddTime')));
      })} />
      <EndModal visible={endVisible} forBuddy={forBuddy} onClose={() => setEndVisible(false)} onEnd={() => { void handleEnd(); }} />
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
  timerRemainingLabel: { ...t.small, color: color.onInkMute, textAlign: 'center' },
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
  unsafeBtnText: { ...t.small, color: color.signal, fontWeight: '700', flexShrink: 1 },
  reportBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  reportText: { ...t.small, color: color.signal, fontWeight: '600', flexShrink: 1 },
  bottomBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    flexDirection: 'row', gap: space.md,
    backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze,
    paddingHorizontal: space.lg, paddingTop: space.md,
    ...shadow.float,
  },
  addTimeBtn: {
    flex: 1, paddingHorizontal: space.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: radius.md, borderWidth: 1.5, borderColor: color.ink,
    paddingVertical: space.md,
  },
  addTimeBtnText: { ...t.bodyStrong, color: color.ink, flexShrink: 1 },
  endBtn: {
    flex: 1, paddingHorizontal: space.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: radius.md, backgroundColor: color.signal, paddingVertical: space.md,
  },
  endBtnText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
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
